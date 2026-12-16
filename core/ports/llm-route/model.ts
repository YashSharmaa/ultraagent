/**
 * The model the framework drives, for any vendor. It looks like one model and is really
 * a route: it applies what the vendor needs on every call, keeps to a wall-clock budget,
 * retries and fails over before any output exists, keeps tools off where the route says
 * so, and turns the work sentinel into a transparent re-run with tools on.
 *
 * Nothing here knows a vendor. An adapter hands in a `RouteVendor`, and the shapes below
 * are the part of the framework's model interface this layer reads. Everything else on a
 * call or a stream part passes through untouched.
 */
import { z } from "zod";
import { jsonValueSchema } from "../../control-plane/types";
import { mediaLimits } from "../../media/limits";
import { claimsToHaveKept } from "../../memory/worth-keeping";
import { claimsItCannot } from "../../turn/cannot";
import { claimsDoneInWords } from "../../judge/chat";
import { firstBubbleReader } from "../../turn/style-guard";
import { asksForThreadMarks } from "../../turn/threads";
import { answersFromTheRecord } from "../../rights/record-tools";
import { toolListFingerprint } from "../../telemetry/counters";
import { toolCallFaultOf } from "../../telemetry/turn-tools";
import { replayedTurnAt } from "../../turn/compaction";
import {
  holdsDigits,
  scanForCards,
  scrubCardsInJson,
} from "../../safety/card-guard";
import { withoutSecrets } from "../../safety/secret-slots";
import type {
  JsonObject,
  JsonValue,
  LlmRoute,
  LlmRouteSpec,
  MarketId,
} from "../../control-plane/types";
import { noResponseReason, PortError } from "../common";
import {
  accountFailureKindOf,
  containsWorkSentinel,
  couldBeOnlySentinel,
  LlmUnavailableError,
  sentinelTailLength,
  stripWorkSentinel,
  truncationMarker,
} from "../llm";
import type {
  FirstBubbleCut,
  HeldFirstBubble,
  HostedToolUse,
  ModelCallGate,
  ModelObservation,
  SentinelKind,
  TierDegradation,
  ToolCallGate,
} from "../llm";
import type { CallUsage } from "../common";
import { registeredWords } from "../registered-text";
import type { RegisteredText, RegistryWords } from "../registered-text";
import { sessionParagraphs } from "../session-words";
import { routeNotes, videoLookTool } from "./notes";
import type { RouteNotes } from "./notes";

interface RouteMessage {
  readonly role: string;
  readonly content: unknown;
}

interface RouteTool {
  readonly type: string;
  readonly name: string;
  readonly id?: string;
  /** A function tool's description, only counted here, never read (`codeTextsOf`). */
  readonly description?: string;
  /** A function tool's JSON Schema, read only for its shape (`toolCallFaultOf`). */
  readonly inputSchema?: unknown;
}

interface RouteToolChoice {
  readonly type: string;
  readonly toolName?: string;
}

type VendorOption =
  | null
  | string
  | number
  | boolean
  | readonly VendorOption[]
  | VendorOptions;

/** JSON, apart from an option the framework left as undefined. */
interface VendorOptions {
  readonly [name: string]: VendorOption | undefined;
}

export interface RouteCall {
  readonly prompt: readonly RouteMessage[];
  readonly abortSignal?: AbortSignal;
  readonly tools?: readonly RouteTool[];
  readonly toolChoice?: RouteToolChoice;
  readonly reasoning?: string;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  /** By vendor. What is inside is the adapter's to parse. */
  readonly providerOptions?: Readonly<Record<string, VendorOptions>>;
  readonly includeRawChunks?: boolean;
  readonly maxOutputTokens?: number;
  readonly responseFormat?: {
    readonly type: string;
    readonly name?: string;
    readonly schema?: unknown;
  };
}

export interface RoutePart {
  readonly type: string;
}

interface RouteUsage {
  readonly inputTokens: {
    readonly total?: number | undefined;
    readonly cacheRead?: number | undefined;
    readonly cacheWrite?: number | undefined;
  };
  readonly outputTokens: {
    readonly total?: number | undefined;
    readonly reasoning?: number | undefined;
  };
}

interface RouteFinishReason {
  readonly unified: string;
}

export interface RouteGenerated {
  readonly content: readonly RoutePart[];
  readonly finishReason: RouteFinishReason;
  readonly usage: RouteUsage;
  readonly response?: { readonly id?: string; readonly body?: unknown };
}

interface RouteStreamed {
  readonly stream: ReadableStream<RoutePart>;
}

export interface RouteLanguageModel {
  readonly specificationVersion: string;
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls: unknown;
  doGenerate(call: RouteCall): PromiseLike<RouteGenerated>;
  doStream(call: RouteCall): PromiseLike<RouteStreamed>;
}

type TextPart = RoutePart & { readonly type: "text"; readonly text: string };
type TextDeltaPart = RoutePart & {
  readonly type: "text-delta";
  readonly id: string;
  readonly delta: string;
};
type TextEndPart = RoutePart & {
  readonly type: "text-end";
  readonly id: string;
};
type TextStartPart = RoutePart & {
  readonly type: "text-start";
  readonly id: string;
};
type FinishPart = RoutePart & {
  readonly type: "finish";
  readonly finishReason: RouteFinishReason;
  readonly usage: RouteUsage;
};
type ErrorPart = RoutePart & {
  readonly type: "error";
  readonly error: unknown;
};
type RawPart = RoutePart & { readonly type: "raw"; readonly rawValue: unknown };
type ToolInputDeltaPart = RoutePart & {
  readonly type: "tool-input-delta";
  readonly id: string;
  readonly delta: string;
};
type ToolInputEndPart = RoutePart & {
  readonly type: "tool-input-end";
  readonly id: string;
};
type ToolCallPart = RoutePart & {
  readonly type: "tool-call";
  readonly input?: unknown;
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly providerExecuted?: boolean;
};
type ResponseMetadataPart = RoutePart & {
  readonly type: "response-metadata";
  readonly id?: string;
};

const isTextPart = (part: RoutePart): part is TextPart => part.type === "text";
const isTextDelta = (part: RoutePart): part is TextDeltaPart =>
  part.type === "text-delta";
const isTextEnd = (part: RoutePart): part is TextEndPart =>
  part.type === "text-end";
const isTextStart = (part: RoutePart): part is TextStartPart =>
  part.type === "text-start";
const isFinish = (part: RoutePart): part is FinishPart =>
  part.type === "finish";
const isError = (part: RoutePart): part is ErrorPart => part.type === "error";
const isRaw = (part: RoutePart): part is RawPart => part.type === "raw";
const isToolInputDelta = (part: RoutePart): part is ToolInputDeltaPart =>
  part.type === "tool-input-delta";
const isToolInputEnd = (part: RoutePart): part is ToolInputEndPart =>
  part.type === "tool-input-end";
const isToolCall = (part: RoutePart): part is ToolCallPart =>
  part.type === "tool-call";
const isResponseMetadata = (part: RoutePart): part is ResponseMetadataPart =>
  part.type === "response-metadata";
const startsToolCall = (part: RoutePart) =>
  part.type === "tool-input-start" || part.type === "tool-call";
const textDelta = (id: string, delta: string): TextDeltaPart => ({
  type: "text-delta",
  id,
  delta,
});
const withDelta = (part: TextDeltaPart, delta: string): TextDeltaPart => ({
  ...part,
  delta,
});
const errorPart = (error: ModelStreamError): ErrorPart => ({
  type: "error",
  error,
});
const withText = (part: TextPart, text: string): TextPart => ({
  ...part,
  text,
});

/** What one vendor needs, and what only it can read. An adapter supplies this. */
export interface RouteVendor {
  /** The vendor's model for one id. Its fetch is the adapter's wire guard. */
  open(modelId: string): RouteLanguageModel;
  /**
   * The call as it goes to this vendor, whatever the caller passed. It says what it
   * could not honour, and nothing may be dropped without saying so here.
   */
  prepare(input: {
    readonly spec: LlmRouteSpec;
    readonly modelId: string;
    readonly call: RouteCall;
    readonly promptCacheKey: string | undefined;
    /**
     * Nothing on this call will be read again, so it should write nothing to a cache where this
     * vendor can say so: a summary of the conversation (decision CS2). A vendor that cannot, or
     * that caches only when asked, leaves the call as it was, which costs what it always did.
     */
    readonly cacheWrites?: "none" | undefined;
  }): {
    readonly call: RouteCall;
    readonly degraded: readonly TierDegradation[];
  };
  /**
   * Whether this vendor's model family takes the chat-style note on a call that writes to a
   * person, where that family drifts from the product's chat style (KC10): markdown, long replies,
   * unasked emoji, a planning note sent as a bubble. The note's words are the registry's
   * (`wire-note/chat-style`, registry batch 6, PRG191), so a vendor says only which models take it and
   * never writes words of its own. Left out, or false, adds nothing.
   */
  takesChatStyle?(modelId: string): boolean;
  /** The options a framework should pass along, stated for it and enforced anyway. */
  bindingOptions(input: {
    readonly spec: LlmRouteSpec;
    readonly promptCacheKey: string | undefined;
  }): JsonObject;
  /**
   * That a failed call's body says the account has nothing left, which can look like a rate limit
   * or a bad request from its status alone. See `llm.billing` in `core/ports/llm.ts`.
   */
  saysOutOfCredit?(responseBody: string): boolean;
  /**
   * That a refused call's body says one of the route's settings, such as its reasoning effort, is
   * not one this model takes. Another model on the route may take it, so the route moves on to
   * the next rather than failing every call on it (decision EQ77).
   */
  refusesSetting?(responseBody: string): boolean;
  /** A refusal, seen in a raw stream chunk. */
  isRefusalChunk?(rawValue: JsonValue): boolean;
  /**
   * The words a refusal's raw stream chunk carries, which the SDK hands on as the text delta that
   * follows it, so the route can keep them out of the reply (decision DEP2).
   */
  refusalWordsIn?(rawValue: JsonValue): string | undefined;
  /**
   * The words of each refusal in the body of a call that did not stream, which the SDK hands on
   * as text parts of their own, so the route can keep them out of the reply (decision DEP2).
   */
  refusalsInBody?(body: JsonValue): readonly string[];
  /** Which adapter's declaration covers a hosted tool. Anything else has none. */
  hostedTool?(id: string, name: string): HostedToolUse;
  /**
   * The call with every tool still described and only `names` callable, one of them required: what
   * keeps a step near its limit on the same cached prefix as the steps before it (decision LQC4).
   * Left out, a vendor that cannot say so has the other tools taken off the call instead, which
   * holds the same rule and costs the cache.
   */
  allowsOnly?(call: RouteCall, names: readonly string[]): RouteCall;
  /**
   * Check what the vendor says about a call, against the model it was asked for. Throwing discards
   * the output, and the error is the attempt's failure as thrown (ORV2).
   */
  verifyChunk?(rawValue: JsonValue, modelId: string): void;
  verifyBody?(body: JsonValue, modelId: string): void;
}

export interface RouteRuntime {
  readonly vendor: RouteVendor;
  readonly market: MarketId;
  /**
   * What this route is called, for what a call is accounted against: a cost row's route, which
   * `cost_daily` holds to the code pattern, so only a route of the plane's own (CMC3).
   */
  readonly route?: LlmRoute | undefined;
  /** The route this model was bound to. */
  readonly spec: LlmRouteSpec;
  /** Where a tools-off route goes when the model says the request needs tools. */
  readonly toolsSpec: () => LlmRouteSpec;
  readonly promptCacheKey?: string | undefined;
  readonly deadlineAt?: number | undefined;
  readonly now: () => number;
  readonly observe?: ((observation: ModelObservation) => void) | undefined;
  /** Told when an attempt has its first output, held or not (decision BV2). See the port's request. */
  readonly outputStarted?: (() => void) | undefined;
  readonly admitCall?: ModelCallGate | undefined;
  /** Asked before a tool call a model made is let go. It can stop the call from ever running. */
  readonly admitToolCall?: ToolCallGate | undefined;
  /** The one accounting seam. Every try reports here, including one the caller never sees. */
  readonly account?: ((usage: CallUsage) => void) | undefined;
  /** The framework's words at the head of a summary, pinned by the agent (XD5). */
  readonly summaryHead?: string | undefined;
  /** The framework's first words on the call that writes a summary, pinned by the agent (CS2). */
  readonly summaryCallHead?: string | undefined;
  /** Another adapter stands behind this one in the market's chain (ORV1). See the port's request. */
  readonly behindIt?: boolean | undefined;
  /** No person writes into this call's session (PRG225). See the port's request. */
  readonly noPerson?: boolean | undefined;
  /** The ledger's keyed digest of a paragraph, as the gate hands it (PRG266). See the port's request. */
  readonly ledgerDigest?: ((paragraph: string) => string) | undefined;
  /** How a held reply's first bubble is read (C1, BOB3). See the port's request. */
  readonly firstBubble?: HeldFirstBubble | undefined;
  /** A held reply hands over to tools once it holds the work sentinel (BOB10). See the request. */
  readonly handOverAtSentinel?: boolean | undefined;
  /**
   * The prompt registry's words for the route's own notes on this call (registry batch 6, decision
   * PRG190; `notes.ts`), as the composition hands them to the adapter (`AdapterDeps.prompts`).
   * Absent, a call that needs a note fails where it needs it (fail closed).
   */
  readonly words?: RegistryWords | undefined;
}

/** Applied when a route does not say. Long enough for anything but a real stall. */
const defaultBudgetMs = 60_000;
const defaultFirstOutputMs = 30_000;
/** Not worth starting an attempt with less than this left. */
const minimumAttemptMs = 250;
const attemptsPerModel = 2;
const backoffBaseMs = 150;
/**
 * The longest wait a vendor's own `retry-after` may ask of a call with another adapter behind it in
 * the market's chain. Past this, this model's tries end and the route moves on (its next model, then
 * the adapter behind) rather than the person waiting for this one to be ready again (decision ORV1):
 * a 503 or a 429 asking for 20 s cost a founder up to half the route's budget before the adapter
 * behind was asked.
 */
const longestWaitWithOneBehindMs = 1000;

/**
 * Whether the route a held reply would be re-run on has tools (PSC3). A crisis pause re-runs on the
 * reply route itself, so a reply there that says it cannot do something is not sent round again.
 * A route that cannot be read is taken as having none, so nothing is re-run on a guess.
 */
function reRunHasTools(runtime: RouteRuntime) {
  try {
    return runtime.toolsSpec().toolChoice !== "none";
  } catch {
    return false;
  }
}

/** An attempt went quiet for too long. Failover, not retry: it will likely stall again. */
class AttemptTimeoutError extends Error {
  constructor() {
    super("The model did not produce output in time.");
    this.name = "AttemptTimeoutError";
  }
}

/**
 * What the framework may learn about a stream that broke once output had started. It
 * logs what it is handed, and the SDK's own error holds the whole request, which is the
 * person's conversation. So it gets a code and a retry signal, and nothing else.
 */
class ModelStreamError extends PortError {
  /** The field the framework reads to decide whether to run the step again. */
  readonly isRetryable: boolean;

  constructor(reason: string, isRetryable: boolean) {
    super("llm.stream_broken", `The model stream broke (${reason}).`);
    this.name = "ModelStreamError";
    this.isRetryable = isRetryable;
  }
}

const apiErrorSchema = z.looseObject({
  statusCode: z.number().optional(),
  responseHeaders: z.record(z.string(), z.string()).optional(),
  // Only ever put to the vendor's `saysOutOfCredit` and `refusesSetting`, and never kept or passed on.
  responseBody: z.string().optional(),
});

type FailureClass =
  | {
      readonly kind: "retry";
      readonly reason: string;
      readonly retryAfterMs?: number;
    }
  | { readonly kind: "next_model"; readonly reason: string }
  | { readonly kind: "fatal"; readonly reason: string };

function retryAfterMs(headers: Readonly<Record<string, string>> | undefined) {
  const milliseconds = Number(headers?.["retry-after-ms"]);
  if (Number.isFinite(milliseconds) && milliseconds > 0) return milliseconds;
  const seconds = Number(headers?.["retry-after"]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

function classifyFailure(cause: unknown, vendor: RouteVendor): FailureClass {
  if (cause instanceof AttemptTimeoutError) {
    return { kind: "next_model", reason: "first_output_timeout" };
  }
  // Our own refusals, such as the wire guard, are never worth another try. One that says only this
  // model could not be served, such as one no endpoint serves privately, moves on to the route's
  // next model, and never back to this one (decision BM3).
  if (cause instanceof LlmUnavailableError) {
    return cause.modelOnly
      ? { kind: "next_model", reason: cause.reason }
      : { kind: "fatal", reason: cause.reason };
  }
  if (cause instanceof PortError) return { kind: "fatal", reason: cause.code };
  const parsed = apiErrorSchema.safeParse(cause);
  const status = parsed.success ? parsed.data.statusCode : undefined;
  if (status === 401 || status === 403) {
    return { kind: "fatal", reason: "auth" };
  }
  if (
    status === 402 ||
    ((status === 429 || status === 400) &&
      vendor.saysOutOfCredit?.(
        (parsed.success ? parsed.data.responseBody : undefined) ?? ""
      ) === true)
  ) {
    return { kind: "fatal", reason: "billing" };
  }
  if (status === 404) return { kind: "next_model", reason: "model_not_found" };
  if (
    status === 400 &&
    vendor.refusesSetting?.(
      (parsed.success ? parsed.data.responseBody : undefined) ?? ""
    ) === true
  ) {
    return { kind: "next_model", reason: "unsupported_setting" };
  }
  // A stream can break after a successful start. The status is still the 200 it began with.
  if (status !== undefined && status < 300) {
    return { kind: "retry", reason: "stream_broken" };
  }
  if (status === 429 || status === 408 || status === 409) {
    return {
      kind: "retry",
      reason: "rate_limited",
      retryAfterMs: retryAfterMs(
        parsed.success ? parsed.data.responseHeaders : undefined
      ),
    };
  }
  if (status !== undefined && status >= 500) {
    return {
      kind: "retry",
      reason: "server_error",
      retryAfterMs: retryAfterMs(
        parsed.success ? parsed.data.responseHeaders : undefined
      ),
    };
  }
  if (status !== undefined) return { kind: "fatal", reason: "bad_request" };
  return { kind: "retry", reason: "network" };
}

function isAbort(cause: unknown) {
  return (
    cause instanceof Error &&
    (cause.name === "AbortError" || cause.name === "TimeoutError")
  );
}

/** Never the SDK's error object. See `ModelStreamError`. */
function contentFreeError(cause: unknown, vendor: RouteVendor) {
  const failure = classifyFailure(cause, vendor);
  return new ModelStreamError(failure.reason, failure.kind === "retry");
}

function abortError() {
  return new DOMException("The call was aborted.", "AbortError");
}

function wait(ms: number, signal: AbortSignal | undefined) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("The call was aborted.", "AbortError"));
      },
      { once: true }
    );
  });
}

function report(runtime: RouteRuntime, observation: ModelObservation) {
  try {
    runtime.observe?.(observation);
  } catch {
    // An observer must never break a model call.
  }
}

/**
 * Failures a vendor answered with a refusal never ran, so they were not billed. Anything else
 * was sent and not answered: it may well have been, by an amount nobody here knows.
 */
const unbilledFailures: ReadonlySet<string> = new Set([
  "auth",
  "billing",
  "model_not_found",
  "unsupported_setting",
  "rate_limited",
  "bad_request",
]);

type AttemptKind = NonNullable<CallUsage["attempt"]>;

/**
 * One try at a model, on the record. Each ends exactly once: the vendor reported usage, or
 * the try was sent and never reported on, which goes down as an unknown and never as nothing.
 * Every try counts, because a vendor bills a sentinel's first run and a retry all the same.
 */
function attemptMeter(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  modelId: string,
  kind: AttemptKind,
  /** What this one call served, where that is not what its trace says (a summary, CS2). */
  work?: CallUsage["work"]
) {
  const startedAt = runtime.now();
  let responseStartAt: number | undefined;
  let firstOutputAt: number | undefined;
  let responseId: string | undefined;
  let carried: Pick<
    CallUsage,
    "fixedTokens" | "unsentToolTokens" | "toolsFingerprint"
  > = {};
  let answered = false;
  let ended = false;
  const send = (usage: Partial<CallUsage> & Pick<CallUsage, "state">) => {
    if (ended) return;
    ended = true;
    try {
      runtime.account?.({
        kind: "model",
        model: modelId,
        route: runtime.route,
        serviceTier: spec.serviceTier,
        attempt: kind,
        work,
        ...carried,
        startedAt,
        responseStartAt,
        firstOutputAt,
        endedAt: runtime.now(),
        providerResponseId: responseId,
        ...usage,
      });
    } catch {
      // Accounting must never break a model call.
    }
  };
  return {
    /** What went on the wire, as counts and a fingerprint of the tool list's names (CX-COUNT). */
    sawWire(fixed: ReturnType<typeof fixedOf>, wire: RouteCall) {
      carried = {
        fixedTokens: fixed.fixedTokens,
        unsentToolTokens: fixed.unsentToolTokens,
        // Which list it was, by its names alone (CX-COUNT). No list on the wire, no fingerprint.
        toolsFingerprint:
          wire.tools === undefined || wire.tools.length === 0
            ? undefined
            : toolListFingerprint(wire.tools.map(({ name }) => name)),
      };
    },
    /** The vendor's first byte. A call with none of these came back with nothing at all. */
    sawResponseStart() {
      answered = true;
      responseStartAt ??= runtime.now();
    },
    sawOutput() {
      firstOutputAt ??= runtime.now();
    },
    sawResponse(id: string | undefined) {
      responseId ??= id;
    },
    finished(
      usage: RouteUsage,
      finishReason: string,
      overrides: Pick<CallUsage, "attempt" | "sentinel"> = {}
    ) {
      send({
        state: "finished",
        inputTokens: usage.inputTokens.total,
        cachedInputTokens: usage.inputTokens.cacheRead,
        cacheWriteTokens: usage.inputTokens.cacheWrite,
        outputTokens: usage.outputTokens.total,
        reasoningTokens: usage.outputTokens.reasoning,
        finishReason,
        ...overrides,
      });
    },
    abandoned(cause: unknown) {
      const reason = isAbort(cause)
        ? "aborted"
        : classifyFailure(cause, runtime.vendor).reason;
      if (cause instanceof PortError || unbilledFailures.has(reason)) {
        ended = true;
        return;
      }
      send({
        state: "abandoned",
        reason: answered ? reason : noResponseReason,
      });
    },
  };
}

async function admitTool(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  part: ToolCallPart
) {
  // What a vendor ran itself has already run, and is priced as the model call it was part of.
  if (part.providerExecuted === true) return;
  // The route asked for none, so one that comes anyway goes no further. Asking is all a route can
  // do on the wire, and a crisis pause stands on this route having no tools whatever a vendor does.
  if (spec.toolChoice === "none") {
    throw new LlmUnavailableError("tool_call_with_tools_off");
  }
  try {
    await runtime.admitToolCall?.({
      toolName: part.toolName ?? "",
      toolCallId: part.toolCallId ?? "",
    });
  } catch (error) {
    // A tool this call does not hold, which nothing after here sees (TOOL-TURN-COUNTS, CS5).
    if (error instanceof PortError && error.code === "llm.tool_not_granted") {
      report(runtime, {
        type: "tool_not_granted",
        at: runtime.now(),
        modelId: spec.model,
      });
    }
    throw error;
  }
}

/**
 * What one call's model did with tools, read off its own stream (TOOL-TURN-COUNTS, decision CS5).
 * A call naming a tool this call never offered, or with input that does not fit the tool's
 * schema, is answered by the framework itself with an error, and nothing after this layer sees it
 * as a call: here is the one place it shows, said as it passes. Our own tool names and closed
 * codes only, never what a call was given.
 */
function toolCallCount(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  modelId: string,
  call: RouteCall
) {
  const offered = new Map(
    (call.tools ?? []).map((tool) => [tool.name, tool.inputSchema] as const)
  );
  return {
    saw(part: RoutePart) {
      if (!isToolCall(part) || part.providerExecuted === true) return;
      const fault = toolCallFaultOf(
        { toolName: part.toolName ?? "", input: part.input },
        offered
      );
      if (fault !== undefined) {
        report(runtime, {
          type: "tool_call_fault",
          at: runtime.now(),
          modelId,
          fault,
        });
      }
    },
    /** Said as the call ends: what it let the model call. */
    counted(wire: RouteCall) {
      return {
        toolsOffered:
          spec.toolChoice === "none"
            ? []
            : (wire.tools ?? []).flatMap((tool) =>
                tool.type === "function" ? [tool.name] : []
              ),
      };
    },
  };
}

/**
 * A vendor's stream with its refusals' own words taken out. The SDK hands a refusal on as text: a
 * text delta of those words, made from the chunk that comes to the route as a raw part just before
 * it (decision DEP2). Those words are never a reply. The raw part still goes on, so the route
 * still knows it was refused, and a refusal with no other words is said as one.
 */
function withoutRefusalWords(
  runtime: RouteRuntime,
  stream: ReadableStream<RoutePart>
) {
  const { vendor } = runtime;
  if (vendor.refusalWordsIn === undefined) return stream;
  let refusalWords: string | undefined;
  return stream.pipeThrough(
    new TransformStream<RoutePart, RoutePart>({
      transform(part, controller) {
        if (isRaw(part)) {
          const raw = jsonValueSchema.safeParse(part.rawValue);
          refusalWords = raw.success
            ? vendor.refusalWordsIn?.(raw.data)
            : undefined;
        } else if (
          refusalWords !== undefined &&
          isTextDelta(part) &&
          part.delta === refusalWords
        ) {
          refusalWords = undefined;
          return;
        }
        controller.enqueue(part);
      },
    })
  );
}

/** The vendor's own answer, for the hooks that can read it. */
function rawBody(result: RouteGenerated): JsonValue | undefined {
  const parsed = jsonValueSchema.safeParse(result.response?.body);
  return parsed.success ? parsed.data : undefined;
}

/** The route's cap on what one call may write, or the caller's, whichever is lower. */
export function cappedOutput(
  spec: Pick<LlmRouteSpec, "maxOutputTokens">,
  asked: number | undefined
) {
  if (spec.maxOutputTokens === undefined) return asked;
  return asked === undefined
    ? spec.maxOutputTokens
    : Math.min(asked, spec.maxOutputTokens);
}

/** What a route forces on every call, whatever the caller passed. */
function wireCall(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  modelId: string,
  call: RouteCall,
  /** A summary's call is never read again, so it writes nothing to a cache (CS2). */
  summary = false
): RouteCall {
  const { call: prepared, degraded } = runtime.vendor.prepare({
    spec,
    modelId,
    promptCacheKey: runtime.promptCacheKey,
    cacheWrites: summary ? "none" : undefined,
    call: {
      ...call,
      // Framework attribution headers are for a gateway we do not use.
      headers: undefined,
      ...(spec.toolChoice === "none" && spec.listTools === false
        ? // Nothing it could call rides along. Tool calls already in the history still read.
          { tools: undefined, toolChoice: undefined }
        : {
            toolChoice:
              spec.toolChoice === "none" ? { type: "none" } : call.toolChoice,
          }),
      maxOutputTokens: cappedOutput(spec, call.maxOutputTokens),
    },
  });
  for (const degradation of degraded) {
    report(runtime, {
      type: "tier_degraded",
      at: runtime.now(),
      modelId,
      ...degradation,
    });
  }
  return prepared;
}

/** About how many tokens these are, at four bytes a token, as the framework estimates them. */
function tokensOf(value: readonly RouteMessage[] | readonly RouteTool[]) {
  return Math.ceil(
    new TextEncoder().encode(JSON.stringify(value)).byteLength / 4
  );
}

/**
 * What a call carries apart from the conversation, in tokens: its system text and the tool list
 * that went on the wire, and the framework's tools the route left off it (IC1). The channel asks
 * for a compaction from what was said, not from what the agent is (decision XD5).
 */
function fixedOf(given: RouteCall, wire: RouteCall) {
  const system = tokensOf(
    wire.prompt.filter((message) => message.role === "system")
  );
  const sent = wire.tools === undefined ? 0 : tokensOf(wire.tools);
  const handed = given.tools === undefined ? 0 : tokensOf(given.tools);
  return {
    fixedTokens: system + sent,
    unsentToolTokens: Math.max(0, handed - sent),
  };
}

/** A route's wall-clock limit when it does not state one is this. */
export function routeBudgetMs(spec: LlmRouteSpec) {
  return spec.budgetMs ?? defaultBudgetMs;
}

/** How long a route's attempt waits for its first output when the route does not say. */
export function routeFirstOutputMs(spec: LlmRouteSpec) {
  return spec.firstOutputMs ?? defaultFirstOutputMs;
}

/**
 * How much longer this call may take because of what it carries. A route's limits were set for a
 * short text, and a whole paper is not one: `first_output_timeout` ended one here that would have
 * been answered. A stall is still caught, because a call with no first byte still gets its second
 * try, a little later. Only what is new on this call counts: what came before it is mostly cached.
 * What it reads is how many and how long, and never what they say.
 */
const fileExtra = { firstOutputMs: 12_000, budgetMs: 20_000 } as const;
const imageExtra = { firstOutputMs: 1500, budgetMs: 3000 } as const;
/** A long paste, per this many characters past the first of them. */
const pasteStepChars = 8000;
const pasteExtra = { firstOutputMs: 1000, budgetMs: 2000 } as const;
/** Past this there is something wrong besides size, however much it carries. */
const mostExtra = { firstOutputMs: 60_000, budgetMs: 120_000 } as const;

const askedPartsSchema = z.array(
  z.looseObject({
    type: z.string(),
    mediaType: z.string().optional(),
    text: z.string().optional(),
  })
);

/** What a call says since a model last did, however a caller shaped it. */
export function extraTimeFor(prompt: readonly unknown[] | undefined) {
  let chars = 0;
  let files = 0;
  let images = 0;
  for (const item of (prompt ?? []).toReversed()) {
    const message = z
      .looseObject({ role: z.string(), content: z.unknown() })
      .safeParse(item);
    if (!message.success) break;
    if (message.data.role === "assistant") break;
    if (message.data.role === "user") {
      const asText = z.string().safeParse(message.data.content);
      if (asText.success) chars += asText.data.length;
      const parts = askedPartsSchema.safeParse(message.data.content);
      for (const part of parts.success ? parts.data : []) {
        if (part.type === "text") chars += part.text?.length ?? 0;
        if (part.type === "file") {
          if (part.mediaType?.startsWith("image/")) images += 1;
          else files += 1;
        }
      }
    }
  }
  const steps = Math.floor(chars / pasteStepChars);
  const sum = (key: "firstOutputMs" | "budgetMs") =>
    Math.min(
      mostExtra[key],
      files * fileExtra[key] +
        images * imageExtra[key] +
        steps * pasteExtra[key]
    );
  return { firstOutputMs: sum("firstOutputMs"), budgetMs: sum("budgetMs") };
}

/** The route as this call runs on it. Nothing changes for a short text. */
function scaledFor(spec: LlmRouteSpec, call: RouteCall): LlmRouteSpec {
  const extra = extraTimeFor(call.prompt);
  if (extra.firstOutputMs === 0 && extra.budgetMs === 0) return spec;
  return {
    ...spec,
    budgetMs: routeBudgetMs(spec) + extra.budgetMs,
    budgetWithOneBehindMs:
      spec.budgetWithOneBehindMs === undefined
        ? undefined
        : spec.budgetWithOneBehindMs + extra.budgetMs,
    firstOutputMs:
      (spec.firstOutputMs ?? defaultFirstOutputMs) + extra.firstOutputMs,
    hedgeAfterMs:
      spec.hedgeAfterMs === undefined
        ? undefined
        : spec.hedgeAfterMs + Math.floor(extra.firstOutputMs / 2),
  };
}

/**
 * The attempt budget for a route: its wall-clock limit from now, never past the
 * caller's own deadline. With another adapter behind it, a route that says so gives up sooner
 * (MFV2); alone, it keeps its whole budget.
 */
function budgetFor(runtime: RouteRuntime, spec: LlmRouteSpec) {
  const own =
    runtime.behindIt === true && spec.budgetWithOneBehindMs !== undefined
      ? Math.min(routeBudgetMs(spec), spec.budgetWithOneBehindMs)
      : routeBudgetMs(spec);
  const route = runtime.now() + own;
  return Math.min(route, runtime.deadlineAt ?? Number.POSITIVE_INFINITY);
}

function modelChain(spec: LlmRouteSpec) {
  return [...new Set([spec.model, ...(spec.fallbacks ?? [])])];
}

/**
 * Try the route's models in order until one opens, inside the budget. A retryable
 * failure gets one more go on the same model, and a stall moves straight on.
 */
async function withFailover<T>(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  signal: AbortSignal | undefined,
  attempt: (
    modelId: string,
    limits: {
      readonly firstOutputMs: number;
      readonly totalMs: number;
      readonly retry: boolean;
    }
  ) => Promise<T>
): Promise<T> {
  const deadline = budgetFor(runtime, spec);
  let lastReason = "budget_exhausted";
  // The last model's own words, where the adapter said only that model could not be served: the
  // route ends with them, so the model stays named (decisions ORA5 and BM3).
  let lastOwn: LlmUnavailableError | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Retries and failover run one at a time, in order, by definition. */
  for (const modelId of modelChain(spec)) {
    for (let tries = 1; tries <= attemptsPerModel; tries += 1) {
      const remaining = deadline - runtime.now();
      if (remaining < minimumAttemptMs) {
        throw lastOwn ?? new LlmUnavailableError(lastReason);
      }
      try {
        const opened = await attempt(modelId, {
          firstOutputMs: Math.min(
            spec.firstOutputMs ?? defaultFirstOutputMs,
            remaining
          ),
          totalMs: remaining,
          retry: tries > 1,
        });
        // The route's own model could not answer and its fallback did: the turn says so.
        if (modelId !== spec.model) {
          report(runtime, {
            type: "tier_degraded",
            at: runtime.now(),
            modelId,
            setting: "model",
            asked: spec.model,
            sent: modelId,
          });
        }
        return opened;
      } catch (error) {
        // A caller's abort surfaces as an abort error, and it is not ours to retry.
        if (signal?.aborted || isAbort(error)) throw abortError();
        const failure = classifyFailure(error, runtime.vendor);
        lastReason = failure.reason;
        lastOwn =
          error instanceof LlmUnavailableError && error.modelOnly
            ? error
            : undefined;
        // What it was sent is wrong for this model, which no retry fixes: said, and moved past.
        if (failure.reason === "unsupported_setting") {
          report(runtime, {
            type: "vendor_refused",
            at: runtime.now(),
            modelId,
          });
        }
        if (failure.kind === "fatal") {
          if (failure.reason === "bad_request") {
            report(runtime, {
              type: "vendor_refused",
              at: runtime.now(),
              modelId,
            });
          }
          if (failure.reason === "billing" || failure.reason === "auth") {
            report(runtime, {
              type: "account_failed",
              at: runtime.now(),
              modelId,
              kind: accountFailureKindOf(failure.reason),
            });
          }
          // An adapter that already said why keeps its own words and its own retry signal, such as
          // a model no private endpoint serves (decision ORA5). Anything else gets the reason alone.
          throw error instanceof LlmUnavailableError
            ? error
            : new LlmUnavailableError(failure.reason);
        }
        if (failure.kind === "next_model" || tries === attemptsPerModel) break;
        const delay =
          failure.retryAfterMs ??
          backoffBaseMs * 2 ** (tries - 1) + Math.random() * 100;
        if (delay >= deadline - runtime.now() - minimumAttemptMs) break;
        // With another adapter behind it, a long wait the vendor asks for is not sat out: this
        // model's tries end here, as they would on a wait past the budget (ORV1). A short one is
        // honoured as it always was, so a 429 gets the route's usual patience (ORV10).
        if (runtime.behindIt === true && delay > longestWaitWithOneBehindMs) {
          break;
        }
        report(runtime, {
          type: "retry",
          at: runtime.now(),
          modelId,
          reason: failure.reason,
        });
        await wait(delay, signal);
      }
    }
    report(runtime, {
      type: "failover",
      at: runtime.now(),
      modelId,
      reason: lastReason,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw lastOwn ?? new LlmUnavailableError(lastReason);
}

/**
 * Abort controller for one attempt, tied to the caller and to the attempt's limits. `onOutput` hears
 * once that the attempt has its first output, held or not, so the caller's own clock on this
 * attempt's first output can stop then too (decision BV2). An observer never breaks the call. With
 * `stallMs`, a route's whole budget bounds only an attempt that has said nothing yet: once its first
 * output has come, it ends only when no part has come for `stallMs` (EVA3), at the route's output
 * cap, which the vendor holds it to, or at `ceilingMs` from its start (EVA8), so a healthy long
 * answer is never cut halfway (BU-7) and one that trickles is still bounded. The caller's own
 * deadline and abort still end it.
 */
function attemptController(
  signal: AbortSignal | undefined,
  limits: {
    readonly firstOutputMs: number;
    readonly totalMs: number;
    readonly stallMs?: number | undefined;
    /** With `stallMs`, the longest the attempt may run from now, output or not (EVA8). */
    readonly ceilingMs?: number | undefined;
    /** The caller's own deadline, from now, which a stream still writing does not outlast. */
    readonly callerMs?: number | undefined;
  },
  onOutput?: () => void
) {
  const controller = new AbortController();
  const fail = () => {
    controller.abort(new AttemptTimeoutError());
  };
  const firstOutput = setTimeout(fail, limits.firstOutputMs);
  const total = setTimeout(fail, limits.totalMs);
  const caller =
    limits.callerMs === undefined
      ? undefined
      : setTimeout(fail, Math.max(0, limits.callerMs));
  // Before the first output the budget is the sooner limit; after it, this is what is left (EVA8).
  const ceiling =
    limits.stallMs === undefined || limits.ceilingMs === undefined
      ? undefined
      : setTimeout(fail, limits.ceilingMs);
  let stall: ReturnType<typeof setTimeout> | undefined;
  const follow = () => {
    controller.abort(signal?.reason);
  };
  if (signal?.aborted) follow();
  signal?.addEventListener("abort", follow, { once: true });
  let told = false;
  return {
    signal: controller.signal,
    outputStarted() {
      clearTimeout(firstOutput);
      if (told) return;
      told = true;
      if (limits.stallMs !== undefined && !controller.signal.aborted) {
        clearTimeout(total);
        stall = setTimeout(fail, limits.stallMs);
      }
      try {
        onOutput?.();
      } catch {
        // An observer must never break a model call.
      }
    },
    /** A part came: a stream that is still writing has not stalled (EVA3). */
    sawPart() {
      if (stall === undefined || controller.signal.aborted) return;
      clearTimeout(stall);
      stall = setTimeout(fail, limits.stallMs);
    },
    done() {
      clearTimeout(firstOutput);
      clearTimeout(total);
      clearTimeout(stall);
      clearTimeout(ceiling);
      clearTimeout(caller);
      signal?.removeEventListener("abort", follow);
    },
  };
}

/** Every part of a stream, as it is read, told to its attempt's stall clock (EVA3). */
function partsTold(
  stream: ReadableStream<RoutePart>,
  control: ReturnType<typeof attemptController>
) {
  return stream.pipeThrough(
    new TransformStream<RoutePart, RoutePart>({
      transform(part, controller) {
        control.sawPart();
        controller.enqueue(part);
      },
    })
  );
}

/** Text already let go, kept for the words beside a number that comes later. */
const scrubContextChars = 48;
/** Where a word could still be turning into "four" when a delta ends. */
const wordInProgress = /[\p{L}\p{M}\p{Cf}]{1,12}$/u;

/**
 * Takes card details out of what a model says before the framework has a word of it, which
 * is what keeps them out of its rows. Text flows until something appears that could be part
 * of a number, and from there it is held to the end of the part, because a person sees a
 * finished bubble either way.
 */
function createCardHold() {
  let waiting = "";
  let said = "";
  let holding = false;
  return {
    push(delta: string) {
      waiting += delta;
      if (!holding && holdsDigits(waiting)) holding = true;
      if (holding) return "";
      const tail = wordInProgress.exec(waiting)?.[0] ?? "";
      const safe = waiting.slice(0, waiting.length - tail.length);
      waiting = tail;
      said = (said + safe).slice(-scrubContextChars);
      return safe;
    },
    flush() {
      const text = waiting;
      const context = said;
      waiting = "";
      said = "";
      holding = false;
      if (text === "") return "";
      const scrubbed = scanForCards(`${context}${text}`).scrubbed;
      let same = 0;
      while (
        same < context.length &&
        scrubbed.charCodeAt(same) === context.charCodeAt(same)
      ) {
        same += 1;
      }
      return scrubbed.slice(same);
    },
  };
}

/** What a tool is called with, the same way. A model can put a number there too. */
function scrubbedToolCall(part: ToolCallPart): ToolCallPart {
  const parsed = z.string().safeParse(part.input);
  if (!parsed.success) return part;
  try {
    const value = jsonValueSchema.parse(JSON.parse(parsed.data));
    return { ...part, input: JSON.stringify(scrubCardsInJson(value)) };
  } catch {
    return { ...part, input: scanForCards(parsed.data).scrubbed };
  }
}

/**
 * Takes the sentinel out of streaming text, whatever form it arrives in and even when
 * split across deltas, and holds a part's end until the next part, so a reply the vendor
 * cut off can still say so before it closes. A summary is read by the framework and nobody
 * else, which stores what it is handed as the conversation's checkpoint, so it never gets the
 * marker (`markCut` false, decision CS2).
 */
function createOutputFilter(markCut = true) {
  let pending = "";
  let heldEnd: TextEndPart | undefined;
  let lastTextId: string | undefined;
  let sawSentinel = false;
  let sawTool = false;
  const cards = createCardHold();
  const toolInputs = new Map<string, string>();

  const scrub = (text: string) => {
    const clean = stripWorkSentinel(text);
    if (clean !== text) sawSentinel = true;
    return clean;
  };
  const release = (): readonly RoutePart[] => {
    const end = heldEnd;
    heldEnd = undefined;
    return end ? [end] : [];
  };

  return {
    get sawSentinel() {
      return sawSentinel;
    },
    get sawTool() {
      return sawTool;
    },
    /** What is left of a held part, when an upstream stops without finishing. */
    drain(): readonly RoutePart[] {
      const left = cards.flush();
      return [
        ...(left && lastTextId ? [textDelta(lastTextId, left)] : []),
        ...release(),
      ];
    },
    push(part: RoutePart): readonly RoutePart[] {
      if (isRaw(part)) return [];
      if (isTextDelta(part)) {
        lastTextId = part.id;
        pending = scrub(pending + part.delta);
        const held = sentinelTailLength(pending);
        const delta = cards.push(pending.slice(0, pending.length - held));
        pending = pending.slice(pending.length - held);
        return delta ? [...release(), withDelta(part, delta)] : [];
      }
      if (isTextEnd(part)) {
        const cleared = cards.push(scrub(pending));
        pending = "";
        const delta = `${cleared}${cards.flush()}`;
        heldEnd = part;
        return delta ? [textDelta(part.id, delta)] : [];
      }
      if (isToolInputDelta(part)) {
        toolInputs.set(
          part.id,
          `${toolInputs.get(part.id) ?? ""}${part.delta}`
        );
        return [];
      }
      if (isToolInputEnd(part)) {
        const input = toolInputs.get(part.id) ?? "";
        toolInputs.delete(part.id);
        const whole: ToolInputDeltaPart = {
          type: "tool-input-delta",
          id: part.id,
          delta: scanForCards(input).scrubbed,
        };
        return [...release(), ...(input ? [whole] : []), part];
      }
      if (isToolCall(part)) {
        sawTool = true;
        return [...release(), scrubbedToolCall(part)];
      }
      if (isFinish(part)) {
        const end = heldEnd;
        const cut = markCut && part.finishReason.unified === "length" && end;
        return [
          ...(cut ? [textDelta(end.id, truncationMarker)] : []),
          ...release(),
          part,
        ];
      }
      if (startsToolCall(part)) sawTool = true;
      return [...release(), part];
    },
  };
}

/**
 * Output that a person could end up seeing. Nothing can be retried after it. A tool call goes once
 * it is whole, never at its first byte: one cut off while its arguments were still coming has run
 * nothing and shown nothing, so the attempt can still fail cleanly, be tried again and move to the
 * next adapter (ORF4).
 */
function commitsOutput(part: RoutePart, text: string) {
  if (isTextDelta(part)) return !couldBeOnlySentinel(text);
  return isToolCall(part) || part.type === "file";
}

/** Where a delta may finish a sentence or a line, so the first bubble is worth reading again. */
const mayEndAUnit = /[\s.!?\u0964\u0965\u061f\u3002\uff01\uff1f]/u;

/**
 * A held reply's settled first bubble, read as it is written (C1, decision BOB2): the words
 * `firstBubbleOf` would send as the first bubble, once they are settled and only if they are not
 * the work sentinel and claim nothing kept, impossible or done, which would send the reply round
 * again or have it checked whole. It is decided once an attempt: a first bubble that fails any of
 * these is never read again, so a later one can never stand in for it.
 */
function heldFirstBubble(asked: HeldFirstBubble) {
  let decided = false;
  // Read again only where the first bubble could have changed (BOG3).
  const reader = firstBubbleReader(asked.allowance, asked.cap);
  return {
    /** The first bubble, the one time it settles and may go first; otherwise nothing. */
    read(text: string, delta: string): string | undefined {
      if (decided || !mayEndAUnit.test(delta)) return undefined;
      const bubble = reader.read(text);
      if (bubble === undefined) return undefined;
      decided = true;
      return couldBeOnlySentinel(bubble) ||
        containsWorkSentinel(bubble) ||
        claimsToHaveKept(bubble) ||
        claimsItCannot(bubble) ||
        claimsDoneInWords(bubble)
        ? undefined
        : bubble;
    },
  };
}

/**
 * The rest of a held reply that already handed over to tools at its work sentinel (decision BOB10),
 * read to its end out of the way and never shown to anyone, only so its usage reaches the ledger
 * as it did when the hand-over waited for it: `finished` with the vendor's own counts and attempt
 * `sentinel`, or `abandoned` for the same reasons an attempt is today. Its own limits still hold
 * it, and the caller's abort still stops it.
 */
async function meterTheRest(
  runtime: RouteRuntime,
  modelId: string,
  reader: ReadableStreamDefaultReader<RoutePart>,
  meter: ReturnType<typeof attemptMeter>,
  control: ReturnType<typeof attemptController>
) {
  try {
    /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        meter.abandoned(new AttemptTimeoutError());
        return;
      }
      if (isError(value)) {
        meter.abandoned(value.error);
        return;
      }
      if (isRaw(value)) {
        const raw = jsonValueSchema.safeParse(value.rawValue);
        if (raw.success) runtime.vendor.verifyChunk?.(raw.data, modelId);
        continue;
      }
      if (isResponseMetadata(value)) meter.sawResponse(value.id);
      if (isFinish(value)) {
        meter.finished(value.usage, value.finishReason.unified, {
          attempt: "sentinel",
          sentinel: "work",
        });
        return;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } catch (error) {
    meter.abandoned(
      control.signal.aborted && control.signal.reason instanceof Error
        ? control.signal.reason
        : error
    );
  } finally {
    control.done();
    await reader.cancel().catch(() => undefined);
  }
}

/**
 * The held parts of a reply split at its settled first bubble, for C1 step 2 (decision BOB12):
 * what goes to the framework now, put through a fresh output guard that then stays with the rest of
 * the reply, and what stays held. Nothing goes unless the guard lets the bubble through exactly as
 * written: where it holds anything back (what could be a card number, the start of the sentinel),
 * or where the reply's text is not one part, the whole reply stays held, as it always was.
 */
function releasedHead(
  held: readonly RoutePart[],
  bubble: string,
  markCut: boolean
) {
  const head: RoutePart[] = [];
  const tail: RoutePart[] = [];
  let said = 0;
  let textId: string | undefined;
  for (const part of held) {
    if (isTextEnd(part) || startsToolCall(part)) return undefined;
    if (!isTextDelta(part)) {
      (said < bubble.length ? head : tail).push(part);
      continue;
    }
    if (textId !== undefined && part.id !== textId) return undefined;
    textId = part.id;
    const room = bubble.length - said;
    if (room <= 0) {
      tail.push(part);
    } else if (part.delta.length <= room) {
      head.push(part);
      said += part.delta.length;
    } else {
      head.push(withDelta(part, part.delta.slice(0, room)));
      tail.push(withDelta(part, part.delta.slice(room)));
      said += room;
    }
  }
  if (textId === undefined || said !== bubble.length) return undefined;
  const filter = createOutputFilter(markCut);
  const out = head.flatMap((part) => filter.push(part));
  const shown = out
    .filter(isTextDelta)
    .map(({ delta }) => delta)
    .join("");
  return shown === bubble
    ? { filter, out, tail, textId, said: bubble }
    : undefined;
}

type StreamOutcome =
  | { readonly kind: "stream"; readonly result: RouteStreamed }
  /** Handed over to a run with tools, and why, by its closed code (SP-T). */
  | { readonly kind: "sentinel"; readonly sentinel: SentinelKind };

interface AttemptLimits {
  readonly firstOutputMs: number;
  readonly totalMs: number;
  readonly retry?: boolean;
  /** The second copy of a hedged call, metered as `hedge` and never as a retry (HEDGE, SS3). */
  readonly hedge?: boolean;
  /** The vendor has started answering this one. */
  readonly onResponseStart?: () => void;
}

interface AttemptOptions {
  readonly continuation?: boolean;
  readonly rerun?: boolean;
  /** The framework writing a summary of the conversation, which is nobody's reply (CS2). */
  readonly summary?: boolean;
}

/**
 * Open one attempt. With tools off the whole reply is held until it is complete:
 * messaging shows finished bubbles, so this costs nothing, and it means a failure
 * or a steer can still restart cleanly at any point. With tools on, output flows as
 * soon as it cannot be the sentinel.
 */
async function openAttempt(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  modelId: string,
  call: RouteCall,
  limits: AttemptLimits,
  options: AttemptOptions = {}
): Promise<StreamOutcome> {
  const holdAll = spec.toolChoice === "none";
  const summary = options.summary === true;
  // With tools off a reply saying it kept something has nothing to keep it with, so that goes
  // the way the sentinel does, once: a re-run that says so again has had its chance. A summary
  // is nobody's reply: what it says about the conversation is never a request for tools (CS2).
  // So does one saying it cannot make, send or do something, where the re-run would have tools
  // (PSC3): "I can't send a GIF directly" from a turn read as chat. A crisis pause's re-run has
  // none, so there it goes out as written, and nothing is ever said twice: the held reply is
  // dropped whole before the re-run, which is the turn's one hand-over and never hands back.
  const askedForTools = (
    words: string
  ): NonNullable<CallUsage["sentinel"]> | undefined => {
    if (summary) return undefined;
    if (containsWorkSentinel(words)) return "work";
    if (!holdAll || options.rerun || options.continuation) return undefined;
    if (claimsToHaveKept(words)) return "kept";
    return claimsItCannot(words) && reRunHasTools(runtime)
      ? "cannot"
      : undefined;
  };
  const wantsTools = (words: string) => askedForTools(words) !== undefined;
  // A summary's timings are its own, on its own span, and never a person's turn's (CS2).
  const timing = (observation: ModelObservation) => {
    if (!summary) report(runtime, observation);
  };
  // A held reply and a summary say nothing until they are whole, so whoever holds a clock on this
  // attempt's first output hears of it here, the moment it comes (decision BV2).
  const control = attemptController(
    call.abortSignal,
    {
      ...limits,
      stallMs: spec.stallMs,
      ceilingMs: spec.ceilingMs,
      callerMs:
        spec.stallMs === undefined || runtime.deadlineAt === undefined
          ? undefined
          : runtime.deadlineAt - runtime.now(),
    },
    runtime.outputStarted
  );
  timing({ type: "request", at: runtime.now(), modelId });
  const meter = attemptMeter(
    runtime,
    spec,
    modelId,
    options.rerun || options.continuation
      ? "rerun"
      : limits.hedge
        ? "hedge"
        : limits.retry
          ? "retry"
          : "first",
    summary ? "compaction" : undefined
  );
  try {
    const wire = wireCall(
      runtime,
      spec,
      modelId,
      withChatStyle(runtime, modelId, call, summary),
      summary
    );
    const fixed = fixedOf(call, wire);
    const tools = toolCallCount(runtime, spec, modelId, call);
    meter.sawWire(fixed, wire);
    const { stream, ...opened } = await runtime.vendor.open(modelId).doStream({
      ...wire,
      // A refusal is told apart from a reply by its raw events alone (DEP2).
      includeRawChunks: true,
      abortSignal: control.signal,
    });
    meter.sawResponseStart();
    limits.onResponseStart?.();
    const reader = withoutRefusalWords(
      runtime,
      partsTold(stream, control)
    ).getReader();
    const held: RoutePart[] = [];
    // Only a person's reply held whole is read for its first bubble: never a summary, and never a
    // re-run, which is the turn's one hand-over and already follows a first attempt (BOB2).
    const firstBubble =
      holdAll &&
      !summary &&
      options.rerun !== true &&
      options.continuation !== true &&
      runtime.firstBubble !== undefined
        ? heldFirstBubble(runtime.firstBubble)
        : undefined;
    // A person's held reply that writes the work sentinel needs tools whatever follows it, since a
    // held text that holds the sentinel always re-runs once whole: so it hands over then, and the
    // rest is only metered (BOB10). Never a summary or a re-run, and never once a tool call came.
    const handOverEarly =
      holdAll &&
      !summary &&
      options.rerun !== true &&
      options.continuation !== true &&
      runtime.handOverAtSentinel === true;
    // C1 step 2: the first bubble goes once settled, on a person's chat reply where the market
    // says so (BOB12). Never on a re-run, a summary or a reply that called a tool. Asked, it is
    // still held on a turn whose replies already said something (BOV10: this call carries on from
    // those words), and on a burst asked to answer each message in its own thread, whose lead-in
    // belongs with the first answer (BOV12); there it is reported held, as a guard's hold is.
    const releaseAsked =
      firstBubble !== undefined && runtime.firstBubble?.release === true;
    const releaseFirstBubble =
      releaseAsked &&
      (runtime.firstBubble.alreadySaid?.length ?? 0) === 0 &&
      !asksForThreadMarks(sinceOurLastWords(call.prompt));
    let text = "";
    let sawFirstText = false;
    let sawRefusal = false;
    let finished = false;

    /**
     * The reply once its first bubble has gone (BOB12). The rest is held to its end, as the whole
     * reply was, and a rest that is fine follows the bubble through the same output guard. A bubble
     * that went cannot be called back, so nothing that would say it again may follow it: no re-run
     * of the reply, no retry and no failover. A rest that asked for tools (the work sentinel, a kept
     * or cannot claim), claimed something done in its own words, or broke is dropped instead, and a
     * run with tools carries on from the bubble in this same stream and text part, told what already
     * went, so the bubble is never a promise nobody keeps (decision BOV3; on the route with tools
     * this is what `continueWithTools` does). Where that run cannot carry on, or breaks once its
     * own words began, the reply ends where it is: the framework is told it is complete, never that
     * it failed, since a failure after words went would have it run the step again. Only the
     * caller's own stop is an abort.
     */
    const afterReleasedBubble = (
      released: NonNullable<ReturnType<typeof releasedHead>>
    ) => {
      const rest: RoutePart[] = [...released.tail];
      let restText = released.tail
        .filter(isTextDelta)
        .map(({ delta }) => delta)
        .join("");
      // The bubble's text part is still open until a text-end goes for it.
      let partOpen = true;
      let finishSent = false;
      let carrying:
        | {
            readonly reader: ReadableStreamDefaultReader<RoutePart>;
            /** The carrying run's own text part that continues the bubble's. */
            mapped?: string;
            begun: boolean;
          }
        | undefined;
      const endPart = (
        controller: ReadableStreamDefaultController<RoutePart>
      ) => {
        if (!partOpen) return;
        partOpen = false;
        const partEnd: TextEndPart = { type: "text-end", id: released.textId };
        controller.enqueue(partEnd);
      };
      const endAtTheBubble = (
        controller: ReadableStreamDefaultController<RoutePart>,
        reason: FirstBubbleCut,
        usage: RouteUsage = { inputTokens: {}, outputTokens: {} }
      ) => {
        report(runtime, {
          type: "first_bubble_cut",
          at: runtime.now(),
          modelId,
          reason,
        });
        endPart(controller);
        if (!finishSent) {
          finishSent = true;
          const end: FinishPart = {
            type: "finish",
            finishReason: { unified: "stop" },
            usage,
          };
          controller.enqueue(end);
        }
        control.done();
        controller.close();
      };
      // The caller's own stop (a steer, the turn's end), told apart from a time limit.
      const callerStopped = () => call.abortSignal?.aborted === true;
      /** Whether the rest is dropped for a run with tools that carries on from the bubble. */
      const carriesOn = () =>
        askedForTools(text) !== undefined || claimsDoneInWords(restText);
      /** Opens the run with tools that carries on from the bubble, or ends the reply there. */
      const carryOn = async (
        controller: ReadableStreamDefaultController<RoutePart>
      ) => {
        try {
          const toolsSpec = scaledFor(runtime.toolsSpec(), call);
          report(runtime, {
            type: "rerun_with_tools",
            at: runtime.now(),
            modelId: toolsSpec.model,
            // A rest that says it did something in words has, like a claim to have kept something,
            // nothing it could have done it with: `kept` (SP-T). Behind `chatFirstBubbleEarly`.
            sentinel: askedForTools(text) ?? "kept",
          });
          const carriedOn = withWhatWentNote(
            runtime,
            call.prompt,
            released.said
          );
          const next = await withFailover(
            runtime,
            toolsSpec,
            call.abortSignal,
            (nextModel, nextLimits) =>
              openHedged(
                runtime,
                toolsSpec,
                nextModel,
                { ...call, prompt: carriedOn },
                nextLimits,
                { continuation: true, rerun: true }
              )
          );
          if (next.kind !== "stream") {
            endAtTheBubble(controller, "failed");
            return;
          }
          carrying = { reader: next.result.stream.getReader(), begun: false };
        } catch {
          if (callerStopped()) {
            controller.error(abortError());
            return;
          }
          endAtTheBubble(controller, "failed");
        }
      };
      /**
       * One part of the run that carries on, as the bubble's own: its first text part continues the
       * bubble's (no second start, the bubble's id, a blank line between them where the bubble has
       * none), and anything else first ends the bubble's part, as a vendor ends text before a call.
       */
      const carried = (
        controller: ReadableStreamDefaultController<RoutePart>,
        value: RoutePart,
        run: NonNullable<typeof carrying>
      ): boolean => {
        if (value.type === "stream-start") return false;
        if (isTextStart(value) && partOpen && run.mapped === undefined) {
          run.mapped = value.id;
          return false;
        }
        if (isTextEnd(value) && value.id === run.mapped) {
          const open = partOpen;
          endPart(controller);
          return open;
        }
        if (isTextDelta(value) && value.id === run.mapped) {
          const lead = !run.begun && !/\s$/u.test(released.said) ? "\n\n" : "";
          run.begun = true;
          const continued: TextDeltaPart = {
            ...withDelta(value, `${lead}${value.delta}`),
            id: released.textId,
          };
          controller.enqueue(continued);
          return true;
        }
        if (!isResponseMetadata(value) && !isRaw(value)) endPart(controller);
        if (isFinish(value)) finishSent = true;
        // A later part that happens to share the bubble's id is told apart from it.
        if (
          (isTextStart(value) || isTextDelta(value) || isTextEnd(value)) &&
          value.id === released.textId
        ) {
          const apart: TextStartPart | TextDeltaPart | TextEndPart = {
            ...value,
            id: `${value.id}-more`,
          };
          controller.enqueue(apart);
          return true;
        }
        controller.enqueue(value);
        return true;
      };
      /** Reads the run that carries on until a part goes, as a pull must, or it ends. */
      const readCarried = async (
        controller: ReadableStreamDefaultController<RoutePart>,
        run: NonNullable<typeof carrying>
      ) => {
        try {
          /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
          for (;;) {
            const { done, value } = await run.reader.read();
            if (done) {
              endPart(controller);
              controller.close();
              return;
            }
            if (isError(value)) {
              // Its words, or the bubble, already went: never an error the framework re-runs.
              await run.reader.cancel().catch(() => undefined);
              endAtTheBubble(controller, "failed");
              return;
            }
            if (carried(controller, value, run)) return;
          }
          /* oxlint-enable eslint/no-await-in-loop */
        } catch {
          if (callerStopped()) {
            controller.error(abortError());
            return;
          }
          endAtTheBubble(controller, "failed");
        }
      };
      /** Drops the rest, opens the run that carries on, and reads it, in the same pull. */
      const dropAndCarryOn = async (
        controller: ReadableStreamDefaultController<RoutePart>
      ) => {
        await carryOn(controller);
        if (carrying) await readCarried(controller, carrying);
      };
      return new ReadableStream<RoutePart>({
        start(controller) {
          for (const part of released.out) controller.enqueue(part);
        },
        async pull(controller) {
          if (carrying) {
            await readCarried(controller, carrying);
            return;
          }
          try {
            /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
            for (;;) {
              const { done, value } = await reader.read();
              if (done) {
                meter.abandoned(new AttemptTimeoutError());
                control.done();
                await dropAndCarryOn(controller);
                return;
              }
              if (isError(value)) throw value.error;
              if (isRaw(value)) {
                const raw = jsonValueSchema.safeParse(value.rawValue);
                if (raw.success)
                  runtime.vendor.verifyChunk?.(raw.data, modelId);
                continue;
              }
              if (isResponseMetadata(value)) meter.sawResponse(value.id);
              rest.push(value);
              if (isTextDelta(value)) {
                text += value.delta;
                restText += value.delta;
              }
              if (!isFinish(value)) continue;
              timing({
                type: "finished",
                at: runtime.now(),
                modelId,
                inputTokens: value.usage.inputTokens.total,
                ...fixed,
                ...tools.counted(wire),
              });
              const tool = rest.some(startsToolCall);
              const asked = tool ? undefined : askedForTools(text);
              // Billed whatever comes of it. Its bubble was said, so never a `sentinel` attempt:
              // what it asked for is kept beside it, so a reader can tell (BOB12).
              meter.finished(
                value.usage,
                value.finishReason.unified,
                asked === undefined ? {} : { sentinel: asked }
              );
              if (tool) {
                endAtTheBubble(controller, "tool", value.usage);
                return;
              }
              if (carriesOn()) {
                control.done();
                await dropAndCarryOn(controller);
                return;
              }
              // What follows the bubble goes as a held reply's words always went, a refusal's
              // included, through the guard that let the bubble through.
              for (const part of rest) {
                for (const clean of released.filter.push(part)) {
                  controller.enqueue(clean);
                }
              }
              control.done();
              controller.close();
              return;
            }
            /* oxlint-enable eslint/no-await-in-loop */
          } catch (error) {
            const failure =
              control.signal.aborted && control.signal.reason instanceof Error
                ? control.signal.reason
                : error;
            meter.abandoned(failure);
            control.done();
            // The caller stopped it (a steer, the turn's end): that is the framework's to handle.
            if (isAbort(failure) && !(failure instanceof AttemptTimeoutError)) {
              controller.error(abortError());
              return;
            }
            await dropAndCarryOn(controller);
          }
        },
        cancel(reason) {
          meter.abandoned(new DOMException("Cancelled.", "AbortError"));
          control.done();
          return Promise.all([
            reader.cancel(reason),
            carrying?.reader.cancel(reason),
          ]).then(() => undefined);
        },
      });
    };
    /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (isError(value)) throw value.error;
      if (isRaw(value)) {
        const raw = jsonValueSchema.safeParse(value.rawValue);
        if (raw.success) {
          runtime.vendor.verifyChunk?.(raw.data, modelId);
          if (runtime.vendor.isRefusalChunk?.(raw.data)) sawRefusal = true;
        }
        continue;
      }
      held.push(value);
      if (isResponseMetadata(value)) meter.sawResponse(value.id);
      if (isTextDelta(value)) {
        text += value.delta;
        if (!sawFirstText) {
          sawFirstText = true;
          control.outputStarted();
          meter.sawOutput();
          timing({ type: "first_text", at: runtime.now(), modelId });
        }
        // A time and never words (C1 step 1); with step 2 on, the bubble goes now (BOB12).
        const bubble = firstBubble?.read(text, value.delta);
        if (bubble !== undefined) {
          const released =
            releaseFirstBubble && !sawRefusal
              ? releasedHead(held, bubble, !summary)
              : undefined;
          // Where it was asked to go early, how much went: 0 where the output guard held it.
          const settledAt = runtime.now();
          timing(
            releaseAsked
              ? {
                  type: "first_bubble_settled",
                  at: settledAt,
                  modelId,
                  released: released === undefined ? 0 : bubble.length,
                }
              : { type: "first_bubble_settled", at: settledAt, modelId }
          );
          if (released !== undefined) {
            return {
              kind: "stream",
              result: { ...opened, stream: afterReleasedBubble(released) },
            };
          }
        }
        if (
          handOverEarly &&
          containsWorkSentinel(text) &&
          !held.some(startsToolCall)
        ) {
          // The person's call ends here, so the marks keep their order (the first call finished,
          // then the re-run was asked); its tokens are not known yet, and its ledger row waits for
          // them, as it always has.
          timing({
            type: "finished",
            at: runtime.now(),
            modelId,
            ...fixed,
            ...tools.counted(wire),
          });
          void meterTheRest(runtime, modelId, reader, meter, control);
          return { kind: "sentinel", sentinel: "work" };
        }
      }
      if (startsToolCall(value)) {
        control.outputStarted();
        meter.sawOutput();
      }
      if (isFinish(value)) {
        finished = true;
        if (value.finishReason.unified === "content-filter") sawRefusal = true;
        timing({
          type: "finished",
          at: runtime.now(),
          modelId,
          inputTokens: value.usage.inputTokens.total,
          ...fixed,
          ...tools.counted(wire),
        });
        // It was billed whatever comes of it, a sentinel's first run included.
        meter.finished(
          value.usage,
          value.finishReason.unified,
          !held.some(startsToolCall) && wantsTools(text)
            ? { attempt: "sentinel", sentinel: askedForTools(text) }
            : {}
        );
        break;
      }
      if (!holdAll && commitsOutput(value, text)) break;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const usedTools = held.some(startsToolCall);
    const handedOver = finished && !usedTools ? askedForTools(text) : undefined;
    if (handedOver !== undefined) {
      control.done();
      await reader.cancel().catch(() => undefined);
      return { kind: "sentinel", sentinel: handedOver };
    }
    if (finished && !usedTools && sawRefusal && text.trim() === "") {
      control.done();
      await reader.cancel().catch(() => undefined);
      // No more attempts: the person gets the honest line, not silence.
      throw new LlmUnavailableError("refused");
    }

    const filter = createOutputFilter(!summary);
    let spliced: ReadableStreamDefaultReader<RoutePart> | undefined;

    /**
     * Words already flowed and then the model asked for tools with no call to show for
     * it, which would leave a promise nobody keeps. Nothing has reached the person yet,
     * so the answer carries on in this same stream, from a run with tools on.
     */
    const continueWithTools = async () => {
      const toolsSpec = runtime.toolsSpec();
      // Only the work sentinel, written after words had flowed, carries on this way.
      report(runtime, {
        type: "rerun_with_tools",
        at: runtime.now(),
        modelId: toolsSpec.model,
        sentinel: "work",
      });
      const toolsOn = withToolsOnNote(runtime, call.prompt);
      const rerun = await withFailover(
        runtime,
        toolsSpec,
        call.abortSignal,
        (nextModel, nextLimits) =>
          openHedged(
            runtime,
            toolsSpec,
            nextModel,
            { ...call, prompt: toolsOn },
            nextLimits,
            { continuation: true, rerun: true }
          )
      );
      if (rerun.kind !== "stream") {
        throw new LlmUnavailableError("sentinel_with_tools_on");
      }
      return rerun.result.stream.getReader();
    };

    return {
      kind: "stream",
      result: {
        ...opened,
        stream: new ReadableStream<RoutePart>({
          async start(controller) {
            try {
              /* oxlint-disable eslint/no-await-in-loop -- A tool call is held until its row is written. */
              for (const part of held) {
                if (isToolCall(part)) {
                  await admitTool(runtime, spec, part);
                  tools.saw(part);
                }
                for (const clean of filter.push(part)) {
                  controller.enqueue(clean);
                }
              }
              /* oxlint-enable eslint/no-await-in-loop */
            } catch (error) {
              // No row, no action: the call goes no further, and the turn says so.
              control.done();
              finished = true;
              controller.enqueue(
                errorPart(contentFreeError(error, runtime.vendor))
              );
              controller.close();
              return;
            }
            if (finished) {
              control.done();
              controller.close();
            }
          },
          async pull(controller) {
            if (finished) return;
            try {
              // A pull that enqueues nothing is never called again, so keep going
              // while the filter is holding text back.
              /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
              for (;;) {
                if (spliced) {
                  const next = await spliced.read();
                  if (next.done) {
                    finished = true;
                    controller.close();
                    return;
                  }
                  // The stream already started, once, on the attempt before this one.
                  if (next.value.type === "stream-start") continue;
                  controller.enqueue(next.value);
                  return;
                }
                const { done, value } = await reader.read();
                if (done) {
                  meter.abandoned(new AttemptTimeoutError());
                  for (const part of filter.drain()) controller.enqueue(part);
                  control.done();
                  controller.close();
                  return;
                }
                if (isError(value)) throw value.error;
                if (isResponseMetadata(value)) meter.sawResponse(value.id);
                if (isTextDelta(value) && !sawFirstText) {
                  sawFirstText = true;
                  meter.sawOutput();
                  timing({
                    type: "first_text",
                    at: runtime.now(),
                    modelId,
                  });
                }
                if (startsToolCall(value)) meter.sawOutput();
                // A summary keeps its words with the sentinel taken out, and nothing is spliced on.
                if (
                  isFinish(value) &&
                  filter.sawSentinel &&
                  !filter.sawTool &&
                  !options.continuation &&
                  !summary
                ) {
                  // Words had already flowed, and the vendor billed for them.
                  meter.finished(value.usage, value.finishReason.unified, {
                    attempt: "sentinel",
                    sentinel: "work",
                  });
                  for (const part of filter.drain()) controller.enqueue(part);
                  control.done();
                  spliced = await continueWithTools();
                  continue;
                }
                if (isToolCall(value)) {
                  await admitTool(runtime, spec, value);
                  tools.saw(value);
                }
                const clean = filter.push(value);
                for (const part of clean) controller.enqueue(part);
                if (isFinish(value)) {
                  finished = true;
                  meter.finished(value.usage, value.finishReason.unified);
                  timing({
                    type: "finished",
                    at: runtime.now(),
                    modelId,
                    inputTokens: value.usage.inputTokens.total,
                    ...fixed,
                    ...tools.counted(wire),
                  });
                  control.done();
                  controller.close();
                  return;
                }
                if (clean.length > 0) return;
              }
              /* oxlint-enable eslint/no-await-in-loop */
            } catch (error) {
              meter.abandoned(error);
              control.done();
              for (const part of filter.drain()) controller.enqueue(part);
              // An abort reads as an abort upstream. Anything else is the framework's to handle.
              if (error instanceof AttemptTimeoutError || !isAbort(error)) {
                controller.enqueue(
                  errorPart(contentFreeError(error, runtime.vendor))
                );
                controller.close();
              } else {
                controller.error(abortError());
              }
            }
          },
          cancel(reason) {
            meter.abandoned(new DOMException("Cancelled.", "AbortError"));
            control.done();
            return Promise.all([
              reader.cancel(reason),
              spliced?.cancel(reason),
            ]).then(() => undefined);
          },
        }),
      },
    };
  } catch (error) {
    control.done();
    // The timer aborted the fetch, and the abort reason says why.
    const failure =
      control.signal.aborted && control.signal.reason instanceof Error
        ? control.signal.reason
        : error;
    meter.abandoned(failure);
    throw failure;
  }
}

/** A second upload of a whole document is not worth it, and it takes time to get a first byte. */
function carriesDocument(call: RouteCall) {
  return call.prompt.some((message) =>
    contentParts(message).some(
      (part) => part.type === "file" && part.mediaType === "application/pdf"
    )
  );
}

/**
 * Two tries at one model, the second only if the first has not had a first byte by `hedgeAfterMs`.
 * What hung in 831 real calls never got one, and a healthy call nearly always has by then, so
 * this is rarely a second bill, and a stall costs a person seconds where it cost 8 to 20. The
 * first to answer is the one that goes on, and the other is stopped.
 */
async function openHedged(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  modelId: string,
  call: RouteCall,
  limits: AttemptLimits,
  options: AttemptOptions = {}
): Promise<StreamOutcome> {
  const hedgeAfterMs = spec.hedgeAfterMs;
  if (
    hedgeAfterMs === undefined ||
    hedgeAfterMs >= limits.firstOutputMs ||
    carriesDocument(call)
  ) {
    return openAttempt(runtime, spec, modelId, call, limits, options);
  }
  const { promise, resolve, reject } = Promise.withResolvers<StreamOutcome>();
  const stops = [new AbortController(), new AbortController()] as const;
  let decided = false;
  let running = 0;
  let fired = false;
  const started = [false, false];
  // The copy's own account waits until the race is run, so it can say how it ended (HEDGE, SS3):
  // the copy that lost is stopped, and its account can come before anyone knows both hung.
  const race = heldHedgeAccount(runtime.account);
  const run = async (which: 0 | 1) => {
    running += 1;
    const signals = [stops[which].signal];
    if (call.abortSignal) signals.push(call.abortSignal);
    try {
      const outcome = await openAttempt(
        which === 0 ? runtime : { ...runtime, account: race.account },
        spec,
        modelId,
        { ...call, abortSignal: AbortSignal.any(signals) },
        which === 0
          ? {
              ...limits,
              onResponseStart() {
                started[0] = true;
                clearTimeout(second);
              },
            }
          : {
              // The same deadlines, so a second try cannot stretch them.
              firstOutputMs: limits.firstOutputMs - hedgeAfterMs,
              totalMs: limits.totalMs - hedgeAfterMs,
              hedge: true,
              onResponseStart() {
                started[1] = true;
              },
            },
        options
      );
      running -= 1;
      if (decided) {
        // Beaten to it, with an answer nobody will read.
        if (outcome.kind === "stream") {
          await outcome.result.stream.cancel().catch(() => undefined);
        }
        return;
      }
      decided = true;
      clearTimeout(second);
      if (fired) race.settle(which === 1 ? "won" : "lost");
      stops[which === 0 ? 1 : 0].abort();
      resolve(outcome);
    } catch (error) {
      running -= 1;
      // The other one can still answer. If this is the only one, it goes back to be retried.
      if (decided || running > 0) return;
      decided = true;
      clearTimeout(second);
      // Both tries ended with no answer. "Both hung" only where neither had a first byte and the
      // caller had not given up, which is the case F7 measured, and not a stream that broke.
      race.settle(
        fired &&
          !started[0] &&
          !started[1] &&
          call.abortSignal?.aborted !== true
          ? "both_hung"
          : undefined
      );
      reject(error);
    }
  };
  const second = setTimeout(() => {
    if (decided) return;
    fired = true;
    report(runtime, {
      type: "hedge",
      at: runtime.now(),
      modelId,
      reason: noResponseReason,
    });
    void run(1);
  }, hedgeAfterMs);
  void run(0);
  return promise;
}

type HedgeOutcome = NonNullable<CallUsage["hedge"]>;

/**
 * A hedge copy's account, held until the race between the two tries is run, then sent once with
 * how the copy ended. Each try still ends exactly once on the record: a copy whose account came
 * first is sent when the race settles, and one that ends later is sent as it ends.
 */
function heldHedgeAccount(account: RouteRuntime["account"]) {
  let held: CallUsage | undefined;
  let raceRun = false;
  let outcome: HedgeOutcome | undefined;
  const release = () => {
    if (held === undefined) return;
    const usage = held;
    held = undefined;
    try {
      account?.(outcome === undefined ? usage : { ...usage, hedge: outcome });
    } catch {
      // Accounting must never break a model call.
    }
  };
  return {
    account: (usage: CallUsage) => {
      held = usage;
      if (raceRun) release();
    },
    settle(how: HedgeOutcome | undefined) {
      if (raceRun) return;
      raceRun = true;
      outcome = how;
      release();
    },
  };
}

/**
 * The routes whose words reach a person as chat, which a vendor's chat-style note is for. Not a
 * summary, a decision, a worker or a report: those write for something else (KC10).
 */
const chatRoutes: ReadonlySet<string> = new Set(["reply", "coordinator"]);

/**
 * The call with the vendor's chat-style note for its model as the last system line, on a chat
 * route's free-text call only. Last, so the product prompt's cached prefix is the same.
 */
export function withChatStyle(
  runtime: Pick<RouteRuntime, "route" | "vendor" | "words">,
  modelId: string,
  call: RouteCall,
  summary: boolean
): RouteCall {
  if (summary || runtime.route === undefined || !chatRoutes.has(runtime.route))
    return call;
  if (call.responseFormat !== undefined && call.responseFormat.type !== "text")
    return call;
  if (runtime.vendor.takesChatStyle?.(modelId) !== true) return call;
  const note = routeNotes(runtime.words).chatStyle();
  const lastSystem = call.prompt.findLastIndex(
    (message) => message.role === "system"
  );
  const prompt = [...call.prompt];
  prompt.splice(lastSystem + 1, 0, {
    role: "system",
    content: registeredWords(note),
  });
  return { ...call, prompt };
}

const promptTextSchema = z.array(
  z.looseObject({ type: z.string(), text: z.string().optional() })
);

/** A message's own words: its text parts, joined. */
function wordsOfMessage(message: RouteMessage) {
  const plain = z.string().safeParse(message.content);
  if (plain.success) return plain.data;
  const parsed = promptTextSchema.safeParse(message.content);
  return parsed.success
    ? parsed.data
        .flatMap(({ type, text }) =>
          type === "text" && text !== undefined ? [text] : []
        )
        .join("\n")
    : "";
}

/** Everything after the model's last words in a call's history: this turn's asks and notes. */
function sinceOurLastWords(prompt: RouteCall["prompt"]) {
  const ours = prompt.findLastIndex(({ role }) => role === "assistant");
  return prompt
    .slice(ours + 1)
    .map((message) => wordsOfMessage(message))
    .join("\n");
}

/**
 * Words as a sender may have reworded them, compared by their letters and digits only: a dash
 * taken out or a capital changed is the same words (BOV10).
 */
function comparableWords(words: string) {
  return words
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * A call on a turn whose replies already put words in front of the person (decision BOV10): words
 * its history does not hold after the person's last message are handed to it as its own last
 * words, with the note to carry on from them. That is the framework running a step again after a
 * process stopped between a released bubble and the rest, or a new call after a stop or steer: the
 * framework keeps no unfinished reply, so without this the call would answer afresh and say the
 * bubble again. A later step of the same turn already holds its words, and is asked as before.
 */
function withWordsAlreadySaid(
  runtime: RouteRuntime,
  call: RouteCall
): RouteCall {
  const said = runtime.firstBubble?.alreadySaid ?? [];
  if (said.length === 0) return call;
  const person = call.prompt.findLastIndex(({ role }) => role === "user");
  const held = comparableWords(
    call.prompt
      .slice(person + 1)
      .filter(({ role }) => role === "assistant")
      .map((message) => wordsOfMessage(message))
      .join(" ")
  );
  const unseen = said.filter((words) => {
    const comparable = comparableWords(words);
    return comparable !== "" && !held.includes(comparable);
  });
  if (unseen.length === 0) return call;
  return {
    ...call,
    prompt: [
      ...call.prompt,
      {
        role: "assistant",
        content: [{ type: "text", text: unseen.join("\n\n").trimEnd() }],
      },
      {
        role: "system",
        content: registeredWords(routeNotes(runtime.words).alreadySaid()),
      },
    ],
  };
}

function withToolsOnNote(
  runtime: Pick<RouteRuntime, "words">,
  prompt: RouteCall["prompt"]
): RouteCall["prompt"] {
  return [
    ...prompt,
    {
      role: "system",
      content: registeredWords(routeNotes(runtime.words).toolsOn()),
    },
  ];
}

/**
 * For the run that carries on after a chat reply's first bubble went early (decision BOV3): the
 * bubble as the model's own words so far, exactly as they went, and the note to carry on from them.
 */
function withWhatWentNote(
  runtime: Pick<RouteRuntime, "words">,
  prompt: RouteCall["prompt"],
  said: string
): RouteCall["prompt"] {
  return [
    ...prompt,
    { role: "assistant", content: [{ type: "text", text: said.trimEnd() }] },
    {
      role: "system",
      content: registeredWords(routeNotes(runtime.words).whatWent()),
    },
  ];
}

const contentPartsSchema = z.array(
  z.looseObject({
    type: z.string(),
    mediaType: z.string().optional(),
    output: z
      .looseObject({
        type: z.string(),
        value: z.unknown(),
      })
      .optional(),
  })
);

const toolOutputItemsSchema = z.array(z.looseObject({ type: z.string() }));

function contentParts(message: RouteMessage) {
  const parts = contentPartsSchema.safeParse(message.content);
  return parts.success ? parts.data : [];
}

/** File parts count wherever they sit, including in what a tool returned. */
function messageHasFile(message: RouteMessage) {
  if (message.role === "system") return false;
  return contentParts(message).some((part) => {
    if (part.type === "file") return true;
    if (part.type !== "tool-result" || part.output?.type !== "content") {
      return false;
    }
    const items = toolOutputItemsSchema.safeParse(part.output.value);
    return items.success && items.data.some((item) => item.type !== "text");
  });
}

/** A user message with each file it carried as the line saying it is not available here. */
function withoutFiles(
  message: RouteMessage,
  omitted: () => RegisteredText
): RouteMessage {
  if (message.role !== "user") return message;
  return {
    ...message,
    content: contentParts(message).map((part) =>
      part.type === "file"
        ? { type: "text", text: registeredWords(omitted()) }
        : part
    ),
  };
}

/** What a text part that carries no string stands as: no door hands a session this. */
const notText = "\u0000not a text";

/**
 * The texts a message carries: a string with words, or each of its text parts. A text part's text
 * is a string; one that is not stands as a form no door hands a session, so the ledger lacks it.
 */
function textsIn(message: RouteMessage) {
  const whole = z.string().safeParse(message.content);
  if (whole.success) return whole.data.trim() === "" ? [] : [whole.data];
  return contentParts(message).flatMap((part) => {
    if (part.type !== "text") return [];
    const text = z.string().safeParse(part.text);
    return [text.success ? text.data : notText];
  });
}

/**
 * A digest no door wrote, for a call handed no ledger key: one by the text's place, so each counts
 * as a text the ledger lacks (fail closed), and none says anything of the words.
 */
function unkeyedDigest(place: number) {
  return `swk-${place.toString(16).padStart(64, "0")}`;
}

/**
 * Each paragraph's keyed digest of these messages' texts, as the door puts them on the ledger
 * (PRG266): under the gate's key, or, with none handed in, a digest no door wrote for each text.
 */
function paragraphDigestsOf(
  messages: readonly RouteMessage[],
  digest: ((paragraph: string) => string) | undefined
) {
  const texts = messages.flatMap((message) => textsIn(message));
  if (digest === undefined)
    return texts.map((_text, place) => unkeyedDigest(place));
  return [
    ...new Set(
      texts.flatMap((words) => {
        // A part that carries no string, or no words at all, stands whole: no door hands one.
        const paragraphs = words === notText ? [] : sessionParagraphs(words);
        return paragraphs.length === 0
          ? [digest(words)]
          : paragraphs.map((paragraph) => digest(paragraph));
      })
    ),
  ];
}

/**
 * Where the code's words stand on a call, counted for the registry's gate (PRG22): each system
 * message's text, a string or each text part, and the function tools that carry a description;
 * and each user message's text, by its paragraphs' keyed digests alone (PRG266), which the gate
 * looks up in the ledger of what the door handed that session (registry batch 7, PRG225; batch 7b,
 * PRG246): on a session no person writes into, as `session`, and on a person's own, as `person`,
 * every user-role text the call carries, its earlier turns and whatever `history` seeded among
 * them, which the door handed it too, their own words among them (PRG257; every one since the fix
 * round's cold check found a forged earlier turn read nowhere, c15, PRG265).
 */
function codeTextsOf(runtime: RouteRuntime, call: RouteCall) {
  const texts = (role: RouteMessage["role"]) =>
    call.prompt
      .filter((message) => message.role === role)
      .flatMap((message) => textsIn(message));
  const system = texts("system").length;
  const describedTools = (call.tools ?? []).flatMap((tool) =>
    tool.type === "function" && (tool.description ?? "").trim() !== ""
      ? [tool.name]
      : []
  );
  const users = paragraphDigestsOf(
    call.prompt.filter((message) => message.role === "user"),
    runtime.ledgerDigest
  );
  const noPerson = runtime.noPerson === true;
  return {
    system,
    describedTools,
    session: noPerson ? users : [],
    person: noPerson ? [] : users,
  };
}

/**
 * Ask the gate about this one call, then send only what it allowed. Each hosted tool is
 * a data path of its own, and images are a feature, so neither can be decided when a
 * model is bound to a route. A hosted tool nobody declared never leaves here.
 */
async function admitted(
  runtime: RouteRuntime,
  call: RouteCall
): Promise<RouteCall> {
  if (!runtime.admitCall) return call;
  const tools = call.tools ?? [];
  const lastUser = call.prompt.findLastIndex((item) => item.role === "user");
  const hasFile = call.prompt.some(messageHasFile);
  const admission = await runtime.admitCall({
    features: hasFile ? ["vision"] : [],
    hostedTools: tools.flatMap((tool): readonly HostedToolUse[] => {
      if (tool.type !== "provider") return [];
      return [
        runtime.vendor.hostedTool?.(tool.id ?? "", tool.name) ?? {
          name: tool.name,
        },
      ];
    }),
    tools: tools.flatMap((tool) =>
      tool.type === "function" ? [tool.name] : []
    ),
    codeTexts: codeTextsOf(runtime, call),
  });

  if (admission.refusal) {
    report(runtime, {
      type: "refused_by_policy",
      at: runtime.now(),
      modelId: runtime.spec.model,
      feature: admission.refusal,
    });
    throw new LlmUnavailableError(admission.refusal);
  }

  if (admission.deniedFeatures.includes("vision")) {
    const newest = call.prompt[lastUser];
    if (newest && messageHasFile(newest)) {
      report(runtime, {
        type: "refused_by_policy",
        at: runtime.now(),
        modelId: runtime.spec.model,
        feature: "vision",
      });
      throw new LlmUnavailableError("refused_by_policy");
    }
  }
  const dropped = new Set(admission.droppedTools);
  const held = tools.filter((tool) => !dropped.has(tool.name));
  // A step near its limit may call only some of what it holds (LQC4): said to a vendor that can
  // take it with every tool still described, so the prefix stays cached; taken off the call where
  // the vendor cannot, as before.
  const callable = callableOf(held, admission.callableTools);
  const restricts =
    callable !== undefined &&
    callable.length > 0 &&
    runtime.vendor.allowsOnly !== undefined;
  const kept =
    callable === undefined || restricts
      ? held
      : held.filter(
          (tool) => tool.type !== "function" || callable.includes(tool.name)
        );
  const choice = call.toolChoice;
  const admittedCall: RouteCall = {
    ...call,
    prompt: admission.deniedFeatures.includes("vision")
      ? call.prompt.map((message) =>
          withoutFiles(message, routeNotes(runtime.words).omittedFile)
        )
      : call.prompt,
    tools: kept.length > 0 ? kept : undefined,
    toolChoice:
      kept.length === 0 ||
      (choice?.type === "tool" &&
        choice.toolName !== undefined &&
        (dropped.has(choice.toolName) ||
          (callable !== undefined && !callable.includes(choice.toolName))))
        ? undefined
        : choice,
  };
  return restricts && runtime.vendor.allowsOnly !== undefined
    ? runtime.vendor.allowsOnly(admittedCall, callable)
    : admittedCall;
}

/** The function tools of `held` this call may call, in its order, or undefined for every one. */
function callableOf(
  held: readonly RouteTool[],
  callableTools: readonly string[] | undefined
) {
  if (callableTools === undefined) return undefined;
  return held.flatMap((tool) =>
    tool.type === "function" && callableTools.includes(tool.name)
      ? [tool.name]
      : []
  );
}

const promptPartsSchema = z.array(
  z.looseObject({
    type: z.string(),
    text: z.string().optional(),
    input: z.json().optional(),
    output: z
      .looseObject({ type: z.string(), value: z.json().optional() })
      .optional(),
  })
);

function partWithoutCards(part: z.infer<typeof promptPartsSchema>[number]) {
  const { text, input, output } = part;
  return {
    ...part,
    text: text === undefined ? undefined : scanForCards(text).scrubbed,
    input: input === undefined ? undefined : scrubCardsInJson(input),
    output:
      output?.value === undefined
        ? output
        : { ...output, value: scrubCardsInJson(output.value) },
  };
}

function messageWithoutCards(message: RouteMessage): RouteMessage {
  const asText = z.string().safeParse(message.content);
  if (asText.success) {
    return { ...message, content: scanForCards(asText.data).scrubbed };
  }
  const parts = promptPartsSchema.safeParse(message.content);
  return parts.success
    ? { ...message, content: parts.data.map(partWithoutCards) }
    : message;
}

/**
 * Whatever is in the prompt by now, no card goes on to a vendor: not in what a tool read
 * from a page, a summary, or an old turn. A file's bytes are not text, and whatever a
 * vendor gave us to hand back stays as it was. See `card-guard`.
 */
function withoutCardDetails(call: RouteCall): RouteCall {
  return { ...call, prompt: call.prompt.map(messageWithoutCards) };
}

/**
 * How many of a session's files still go with a call. The framework sends every one of them
 * every time, and a session can last for weeks. Measured on 8 photos, each one past the first
 * cost about 75 ms to first text and 270 KB of upload, on every later message, a plain "ok"
 * included. See decision S4. A message's album goes as one picture under it (F91, SFC5).
 */
const { filesKeptOnACall } = mediaLimits;

/**
 * Where a dropped file stood: true whether or not the market keeps files for code, since where it
 * does, a note in the turn the file came with names it as kept, and a code job can still open it
 * (decision HX14). Its words are the registry's (`wire-note/dropped-file`, `notes.ts`), as registered
 * text, so a note of the code's own does not compile in its place (PRG200).
 */
type DroppedFileNote = () => RegisteredText;

/**
 * The pictures a code agent's own `read_file` showed it ride on every later call too, and count
 * toward the files a request may carry (FL21). The newest few stay; an older one becomes its path,
 * which the agent can open again.
 */
const readPicturesKeptOnACall = 4;

/** A tool result's items, once its output is a list of parts, with which of them are pictures. */
function readFilePictureCount(part: {
  type: string;
  toolName?: unknown;
  output?: { type: string; value: unknown } | undefined;
}) {
  if (part.type !== "tool-result" || part.toolName !== "read_file") return 0;
  if (part.output?.type !== "content") return 0;
  const items = toolOutputItemsSchema.safeParse(part.output.value);
  return items.success
    ? items.data.filter((item) => item.type !== "text").length
    : 0;
}

/** Oldest first, so a prompt that has not grown stays exactly as it was and keeps its cache. */
function withRecentReadPicturesOnly(
  call: RouteCall,
  toolPicture: RouteNotes["toolPicture"]
): RouteCall {
  const total = call.prompt
    .flatMap(contentParts)
    .reduce((sum, part) => sum + readFilePictureCount(part), 0);
  if (total <= readPicturesKeptOnACall) return call;
  let toDrop = total - readPicturesKeptOnACall;
  return {
    ...call,
    prompt: call.prompt.map((message) => {
      if (toDrop <= 0 || message.role !== "tool") return message;
      const parts = contentParts(message);
      if (!parts.some((part) => readFilePictureCount(part) > 0)) return message;
      return {
        ...message,
        content: parts.map((part) => {
          if (
            toDrop <= 0 ||
            readFilePictureCount(part) === 0 ||
            part.output === undefined
          ) {
            return part;
          }
          const items = toolOutputItemsSchema.parse(part.output.value);
          const said = items
            .map((item) => z.string().safeParse(item.text).data)
            .find((words) => words !== undefined);
          const path = /(?:Image|PDF) (\/\S+)/u.exec(said ?? "")?.[1];
          const value = items.map((item) => {
            if (item.type === "text" || toDrop <= 0) return item;
            toDrop -= 1;
            return { type: "text", text: registeredWords(toolPicture(path)) };
          });
          return Object.assign({}, part, {
            output: Object.assign({}, part.output, { value }),
          });
        }),
      };
    }),
  };
}

/**
 * A video's close look (`look_at_video`, decision MVQ5) shows up to a dozen stills, which would
 * ride on every later call as a read picture does. Only the newest look keeps its pictures; an
 * older look's become a line saying to look again, and the times it cited stay in its words.
 */
function isVideoLook(part: {
  type: string;
  toolName?: unknown;
  output?: { type: string; value: unknown } | undefined;
}) {
  return (
    part.type === "tool-result" &&
    part.toolName === videoLookTool &&
    part.output?.type === "content"
  );
}

function withNewestVideoLookOnly(
  call: RouteCall,
  olderLook: RouteNotes["olderLook"]
): RouteCall {
  const looks = call.prompt.flatMap(contentParts).filter(isVideoLook).length;
  if (looks <= 1) return call;
  let older = looks - 1;
  return {
    ...call,
    prompt: call.prompt.map((message) => {
      if (older <= 0 || message.role !== "tool") return message;
      const parts = contentParts(message);
      if (!parts.some(isVideoLook)) return message;
      return {
        ...message,
        content: parts.map((part) => {
          if (older <= 0 || !isVideoLook(part) || part.output === undefined) {
            return part;
          }
          older -= 1;
          const items = toolOutputItemsSchema.parse(part.output.value);
          let noted = false;
          const value = items.flatMap((item) => {
            if (item.type === "text") return [item];
            if (noted) return [];
            noted = true;
            return [{ type: "text", text: registeredWords(olderLook()) }];
          });
          return Object.assign({}, part, {
            output: Object.assign({}, part.output, { value }),
          });
        }),
      };
    }),
  };
}

const isDocumentPart = (part: {
  type: string;
  mediaType?: string | undefined;
}) => part.type === "file" && part.mediaType === "application/pdf";

/**
 * A whole document goes with the turn it came with, on every call of that turn, and not after.
 * Held on later turns it cost 1 to 3 s to first text and its whole upload on every later message,
 * whatever they said (decision H10). What a document's words can do for a later call, its words
 * do: `core/media/inbound.ts` sends them as text wherever there are enough of them, so this is
 * what has none to speak of.
 */
function withoutOldDocuments(
  call: RouteCall,
  droppedFile: DroppedFileNote
): RouteCall {
  const newest = call.prompt.findLastIndex(
    (message) =>
      message.role === "user" &&
      contentParts(message).some((part) => part.type === "file")
  );
  if (newest === -1) return call;
  // The turn is still being answered while no message of theirs follows it and the call does
  // not end on an answer: its own tool calls and their results are part of it. Dropping the file
  // at its first tool call left the next step with a note and no file, and it asked them to send
  // it again (the sim lane's PDF turns, 2026-11-11).
  const theirsAfter = call.prompt.some(
    (message, index) => index > newest && message.role === "user"
  );
  const answered = call.prompt.at(-1)?.role === "assistant";
  const lastToKeep = theirsAfter || answered ? -1 : newest;
  return {
    ...call,
    prompt: call.prompt.map((message, index) => {
      if (message.role !== "user" || index === lastToKeep) return message;
      const parts = contentParts(message);
      if (!parts.some(isDocumentPart)) return message;
      return {
        ...message,
        content: parts.map((part) =>
          isDocumentPart(part)
            ? { type: "text", text: registeredWords(droppedFile()) }
            : part
        ),
      };
    }),
  };
}

function withoutOldFiles(
  message: RouteMessage,
  toDrop: { left: number },
  droppedFile: DroppedFileNote
) {
  if (message.role !== "user" || toDrop.left <= 0) return message;
  const parts = contentParts(message);
  if (!parts.some((part) => part.type === "file")) return message;
  return {
    ...message,
    content: parts.map((part) => {
      if (part.type !== "file" || toDrop.left <= 0) return part;
      toDrop.left -= 1;
      return { type: "text", text: registeredWords(droppedFile()) };
    }),
  };
}

/** What goes is always the oldest, so a prompt that has not grown stays exactly as it was. */
function withRecentFilesOnly(
  call: RouteCall,
  droppedFile: DroppedFileNote
): RouteCall {
  const files = call.prompt
    .filter((message) => message.role === "user")
    .flatMap(contentParts)
    .filter((part) => part.type === "file").length;
  if (files <= filesKeptOnACall) return call;
  const toDrop = { left: files - filesKeptOnACall };
  return {
    ...call,
    prompt: call.prompt.map((message) =>
      withoutOldFiles(message, toDrop, droppedFile)
    ),
  };
}

/** A message's own words, its text parts joined, or a system message's text. */
function wordsOf(message: RouteMessage) {
  const plain = z.string().safeParse(message.content);
  if (plain.success) return plain.data;
  return contentParts(message)
    .map((part) => z.string().safeParse(part.text).data ?? "")
    .join("");
}

/**
 * After a summary the framework replays the last thing they sent, files included, and on the next
 * turn that copy read as the turn's own, so the turn before's PDF went again with a message that
 * never carried it (decision XD5). The replay goes without its documents once a newer message of
 * theirs follows it (`replayedTurnAt`).
 */
function withoutReplayedDocuments(
  call: RouteCall,
  head: string | undefined,
  droppedFile: DroppedFileNote
) {
  if (head === undefined) return call;
  const at = replayedTurnAt(
    call.prompt.map((message) => ({
      role: message.role,
      text: wordsOf(message),
      hasDocument: contentParts(message).some(isDocumentPart),
    })),
    head
  );
  if (at === undefined) return call;
  return {
    ...call,
    prompt: call.prompt.map((message, index) =>
      index === at
        ? {
            ...message,
            content: contentParts(message).map((part) =>
              isDocumentPart(part)
                ? { type: "text", text: registeredWords(droppedFile()) }
                : part
            ),
          }
        : message
    ),
  };
}

/**
 * A value the person gave for a secret slot, such as a locked file's password, goes on no call
 * after the one that passed it on: not in their message, nor in the call, nor in anything that
 * repeated it (F68, decision KE2). See `core/safety/secret-slots.ts`.
 */
function withoutSecretSlots(call: RouteCall): RouteCall {
  const prompt = withoutSecrets(call.prompt);
  return prompt === call.prompt ? call : { ...call, prompt };
}

function preparedPrompt(runtime: RouteRuntime, call: RouteCall) {
  // The route's notes for what no longer goes, each read from the registry only where one stands.
  const notes = routeNotes(runtime.words);
  return withNewestVideoLookOnly(
    withRecentReadPicturesOnly(
      withRecentFilesOnly(
        withoutOldDocuments(
          withoutReplayedDocuments(
            withoutCardDetails(withoutSecretSlots(call)),
            runtime.summaryHead,
            notes.droppedFile
          ),
          notes.droppedFile
        ),
        notes.droppedFile
      ),
      notes.toolPicture
    ),
    notes.olderLook
  );
}

/** The most a summary may write, on any route: a reply's cap is set for a reply (CS2). */
const summaryOutputTokens = 4000;

/**
 * Whether this call is the framework writing a summary of the conversation: it offers no tools,
 * and its first system message opens with the framework's own summary prompt, which the agent
 * pins (`summaryCallHead`). Only the framework writes a system message, so nothing a person says
 * can make a call read as one, and a crisis pause's call, tools-off too, opens with our own
 * instructions. Left unpinned, no call is one, which is how every call ran before (CS2).
 */
function writesSummary(runtime: RouteRuntime, call: RouteCall) {
  const head = runtime.summaryCallHead;
  if (head === undefined || head === "" || (call.tools?.length ?? 0) > 0) {
    return false;
  }
  const first = call.prompt.find((message) => message.role === "system");
  return first !== undefined && wordsOf(first).startsWith(head);
}

/** The route a summary runs on: the turn's own, with a summary's room to write (CS2). */
function summarySpec(spec: LlmRouteSpec): LlmRouteSpec {
  return { ...spec, maxOutputTokens: summaryOutputTokens };
}

/**
 * A summary of the conversation, which the framework writes on the turn's own route between turns
 * and reads as the checkpoint every later call starts from (decision CS2). It is nobody's reply,
 * and its words about what was said ("they saved…", a copied note) would trip a reply's rules, so
 * it runs once: the sentinel and the kept-claim rule never send it back, a copied sentinel is
 * taken out of its words rather than spliced over with tools on, and a cut-off one carries no
 * marker into the checkpoint. It writes nothing to a cache, since nothing reads it twice, and it is
 * billed as `compaction` with timings of its own.
 */
async function streamSummary(
  runtime: RouteRuntime,
  call: RouteCall
): Promise<RouteStreamed> {
  const spec = summarySpec(scaledFor(runtime.spec, call));
  const outcome = await withFailover(
    runtime,
    spec,
    call.abortSignal,
    (modelId, limits) =>
      openHedged(runtime, spec, modelId, call, limits, { summary: true })
  );
  // A summary never asks for tools, so this is only ever a stream.
  if (outcome.kind === "stream") return outcome.result;
  throw new LlmUnavailableError("sentinel_with_tools_on");
}

async function streamRoute(
  runtime: RouteRuntime,
  given: RouteCall
): Promise<RouteStreamed> {
  const admittedCall = await admitted(runtime, preparedPrompt(runtime, given));
  if (writesSummary(runtime, given)) {
    return streamSummary(runtime, admittedCall);
  }
  // Told what this turn already said where its history lacks it, before any attempt, so a re-run
  // with tools is told too (BOV10).
  const call = withWordsAlreadySaid(runtime, admittedCall);
  const spec = scaledFor(runtime.spec, call);
  const first = await withFailover(
    runtime,
    spec,
    call.abortSignal,
    (modelId, limits) => openHedged(runtime, spec, modelId, call, limits)
  );
  if (first.kind === "stream") return first.result;

  // The model said this needs tools. The caller never learns that it asked.
  const toolsSpec = scaledFor(runtime.toolsSpec(), call);
  report(runtime, {
    type: "rerun_with_tools",
    at: runtime.now(),
    modelId: toolsSpec.model,
    sentinel: first.sentinel,
  });
  const toolsOn = withToolsOnNote(runtime, call.prompt);
  const rerun = await withFailover(
    runtime,
    toolsSpec,
    call.abortSignal,
    (modelId, limits) =>
      openHedged(
        runtime,
        toolsSpec,
        modelId,
        { ...call, prompt: toolsOn },
        limits,
        { rerun: true }
      )
  );
  if (rerun.kind === "stream") return rerun.result;
  throw new LlmUnavailableError("sentinel_with_tools_on");
}

const usedATool = (result: RouteGenerated) =>
  result.content.some((part) => part.type === "tool-call");

function contentText(result: RouteGenerated) {
  return result.content
    .filter(isTextPart)
    .map((part) => part.text)
    .join("");
}

async function generateAttempt(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  modelId: string,
  call: RouteCall,
  limits: {
    readonly firstOutputMs: number;
    readonly totalMs: number;
    readonly retry?: boolean;
  },
  options: { readonly rerun?: boolean; readonly summary?: boolean } = {}
) {
  const summary = options.summary === true;
  // A summary's timings are its own, on its own span, and never a person's turn's (CS2).
  const timing = (observation: ModelObservation) => {
    if (!summary) report(runtime, observation);
  };
  const control = attemptController(call.abortSignal, {
    firstOutputMs: limits.totalMs,
    totalMs: limits.totalMs,
  });
  timing({ type: "request", at: runtime.now(), modelId });
  const meter = attemptMeter(
    runtime,
    spec,
    modelId,
    options.rerun ? "rerun" : limits.retry ? "retry" : "first",
    summary ? "compaction" : undefined
  );
  try {
    const wire = wireCall(
      runtime,
      spec,
      modelId,
      withChatStyle(runtime, modelId, call, summary),
      summary
    );
    const fixed = fixedOf(call, wire);
    meter.sawWire(fixed, wire);
    const result = await runtime.vendor.open(modelId).doGenerate({
      ...wire,
      abortSignal: control.signal,
    });
    meter.sawResponse(result.response?.id);
    const tools = toolCallCount(runtime, spec, modelId, call);
    // Billed before anything below can decide to throw its answer away.
    meter.finished(
      result.usage,
      result.finishReason.unified,
      !summary &&
        !usedATool(result) &&
        containsWorkSentinel(contentText(result))
        ? { attempt: "sentinel", sentinel: "work" }
        : {}
    );
    const body = rawBody(result);
    if (body !== undefined) runtime.vendor.verifyBody?.(body, modelId);
    timing({
      type: "finished",
      at: runtime.now(),
      modelId,
      inputTokens: result.usage.inputTokens.total,
      ...fixed,
      ...tools.counted(wire),
    });
    return result;
  } catch (error) {
    const failure =
      control.signal.aborted && control.signal.reason instanceof Error
        ? control.signal.reason
        : error;
    meter.abandoned(failure);
    throw failure;
  } finally {
    control.done();
  }
}

/** The same on a call that did not stream: the framework never holds what was taken out. */
function withoutSentinel(result: RouteGenerated): RouteGenerated {
  return {
    ...result,
    content: result.content.map((part) => {
      if (isToolCall(part)) return scrubbedToolCall(part);
      return isTextPart(part)
        ? withText(part, scanForCards(stripWorkSentinel(part.text)).scrubbed)
        : part;
    }),
  };
}

/**
 * A generated result with its refusals' own words taken out, and whether it was refused. The SDK
 * hands each refusal on as a text part of its own (decision DEP2), and those words are never a
 * reply: what is left is, and with nothing left the refusal is said as one.
 */
function withoutRefusals(runtime: RouteRuntime, result: RouteGenerated) {
  const body = rawBody(result);
  const refusals =
    body === undefined ? [] : (runtime.vendor.refusalsInBody?.(body) ?? []);
  const unmatched = [...refusals];
  const content = result.content.filter((part) => {
    if (!isTextPart(part)) return true;
    const at = unmatched.indexOf(part.text);
    if (at === -1) return true;
    unmatched.splice(at, 1);
    return false;
  });
  return {
    refused:
      result.finishReason.unified === "content-filter" || refusals.length > 0,
    kept: { ...result, content },
  };
}

/**
 * A generated reply can be refused or cut off too. See the streaming path. A summary is never
 * marked as cut off: the framework keeps what it is handed as the checkpoint (CS2).
 */
function settled(
  runtime: RouteRuntime,
  result: RouteGenerated,
  markCut = true
) {
  const { refused, kept } = withoutRefusals(runtime, result);
  if (contentText(kept).trim() === "" && refused) {
    throw new LlmUnavailableError("refused");
  }
  const clean = withoutSentinel(kept);
  if (!markCut || result.finishReason.unified !== "length") return clean;
  const last = clean.content.findLastIndex(isTextPart);
  const marked = clean.content.slice();
  const lastPart = marked[last];
  if (lastPart && isTextPart(lastPart)) {
    marked[last] = withText(lastPart, `${lastPart.text}${truncationMarker}`);
  }
  return { ...clean, content: marked };
}

/** Nothing a model asked for leaves here until the gate has seen each call. */
async function admitTools(
  runtime: RouteRuntime,
  spec: LlmRouteSpec,
  result: RouteGenerated,
  call: RouteCall
) {
  const tools = toolCallCount(runtime, spec, spec.model, call);
  /* oxlint-disable eslint/no-await-in-loop -- In order, so the first refusal stops the rest. */
  for (const part of result.content) {
    if (isToolCall(part)) {
      await admitTool(runtime, spec, part);
      tools.saw(part);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

async function generateRoute(
  runtime: RouteRuntime,
  given: RouteCall
): Promise<RouteGenerated> {
  const call = await admitted(runtime, preparedPrompt(runtime, given));
  if (writesSummary(runtime, given)) {
    // The same rules as a streamed summary (`streamSummary`): one try, its own name, no marker.
    const spec = summarySpec(runtime.spec);
    const result = await withFailover(
      runtime,
      spec,
      call.abortSignal,
      (modelId, limits) =>
        generateAttempt(runtime, spec, modelId, call, limits, {
          summary: true,
        })
    );
    // It offered none, so nothing should come of this, and what came anyway still asks first.
    await admitTools(runtime, spec, result, call);
    return settled(runtime, result, false);
  }
  const first = await withFailover(
    runtime,
    runtime.spec,
    call.abortSignal,
    (modelId, limits) =>
      generateAttempt(runtime, runtime.spec, modelId, call, limits)
  );
  // The same hand-over as a streamed call's, once: the sentinel, or a tools-off reply that says it
  // cannot make, send or do something where the re-run has tools (PSC3).
  const firstText = contentText(first);
  const handsOver: SentinelKind | undefined = usedATool(first)
    ? undefined
    : containsWorkSentinel(firstText)
      ? "work"
      : runtime.spec.toolChoice === "none" &&
          claimsItCannot(firstText) &&
          reRunHasTools(runtime)
        ? "cannot"
        : undefined;
  if (handsOver === undefined) {
    await admitTools(runtime, runtime.spec, first, call);
    return settled(runtime, first);
  }
  const toolsSpec = runtime.toolsSpec();
  report(runtime, {
    type: "rerun_with_tools",
    at: runtime.now(),
    modelId: toolsSpec.model,
    sentinel: handsOver,
  });
  const toolsOn = withToolsOnNote(runtime, call.prompt);
  const rerun = await withFailover(
    runtime,
    toolsSpec,
    call.abortSignal,
    (modelId, limits) =>
      generateAttempt(
        runtime,
        toolsSpec,
        modelId,
        { ...call, prompt: toolsOn },
        limits,
        { rerun: true }
      )
  );
  if (!usedATool(rerun) && containsWorkSentinel(contentText(rerun))) {
    throw new LlmUnavailableError("sentinel_with_tools_on");
  }
  await admitTools(runtime, toolsSpec, rerun, call);
  return settled(runtime, rerun);
}

const isWords = (part: RoutePart) =>
  part.type === "text" ||
  part.type === "text-start" ||
  isTextDelta(part) ||
  isTextEnd(part);

const callsARecordTool = (parts: readonly RoutePart[]) =>
  parts.some(
    (part) => isToolCall(part) && answersFromTheRecord(part.toolName ?? "")
  );

/**
 * A response that calls a tool answering from our records says nothing else: a model's own account
 * of what it did or remembers is what that answer stands instead of. The call comes after the
 * words, so where such a tool is on offer a response is held until it ends, and only then does
 * the framework see any of it. Nothing reaches a person before a text part is whole in any case.
 */
function withNoWordsBesideTheRecord(stream: ReadableStream<RoutePart>) {
  const held: RoutePart[] = [];
  const release = (controller: TransformStreamDefaultController<RoutePart>) => {
    const silent = callsARecordTool(held);
    for (const part of held) {
      if (!silent || !isWords(part)) controller.enqueue(part);
    }
    held.length = 0;
  };
  return stream.pipeThrough(
    new TransformStream<RoutePart, RoutePart>({
      transform(part, controller) {
        if (part.type === "stream-start" || isResponseMetadata(part)) {
          controller.enqueue(part);
        } else if (isFinish(part) || isError(part)) {
          release(controller);
          controller.enqueue(part);
        } else {
          held.push(part);
        }
      },
      flush: release,
    })
  );
}

export function createRouteModel(runtime: RouteRuntime): RouteLanguageModel {
  const inner = runtime.vendor.open(runtime.spec.model);
  return {
    specificationVersion: inner.specificationVersion,
    // The framework reads this to apply what it knows about the vendor's models.
    provider: inner.provider,
    modelId: runtime.spec.model,
    supportedUrls: inner.supportedUrls,
    doGenerate: async (call) => {
      const result = await generateRoute(runtime, call);
      return callsARecordTool(result.content)
        ? {
            ...result,
            content: result.content.filter((part) => !isWords(part)),
          }
        : result;
    },
    doStream: async (call) => {
      const result = await streamRoute(runtime, call);
      return call.tools?.some(({ name }) => answersFromTheRecord(name))
        ? { ...result, stream: withNoWordsBesideTheRecord(result.stream) }
        : result;
    },
  };
}
