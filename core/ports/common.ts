/**
 * What every port shares: the per-call control object, the typed errors, and the
 * adapter definition each vendor folder exports. No vendor nouns live here.
 */
import { dataHandlingSchema } from "../control-plane/types";
import type { ConversationActivity, ConversationRef } from "./channel";
import type { TierDegradation } from "./llm";
import type { RegistryWords } from "./registered-text";
import type { QuotaLedger } from "./quota-shared";
import type { TelemetrySink } from "./telemetry";
import type { VendorItemSink } from "./vendor-items";
import type {
  DataHandling,
  DataHandlingInput,
  PaymentMode,
  DecisionReason,
  JsonObject,
  JsonValue,
  LlmRoute,
  LlmRouteSpec,
  MarketId,
  PortId,
} from "../control-plane/types";

/** Where this call sits in the trace of the message that caused it. */
export interface CallTrace {
  /** 32 hex characters, one per inbound message. Never reaches a vendor. */
  readonly traceId: string;
  /** The span this call is part of. Left out, it hangs off the trace's root. */
  readonly parentSpanId?: string | undefined;
  /** The tool call this is for, so what it read can be traced from a delivered message. */
  readonly toolCallId?: string | undefined;
  /** The turn this is for, where there is one. */
  readonly turnKey?: string | undefined;
  /**
   * The unit of work this call served, a code from `core/telemetry/work.ts` (`job.code` for a code
   * job), never derived from what anyone said (observability plan 3.3.1, join J1).
   */
  readonly work?: string | undefined;
  /** Who the trace is for, as a group and never a person: founder, tester, public, synthetic or none. */
  readonly population?: string | undefined;
  /** A keyed reference to the account. It reaches the cost row only, never a span or a point. */
  readonly personRef?: string | undefined;
  /**
   * The prompt registry's version set the turn read (`ps-<16 hex>`, design 7): a closed code over
   * `id@version` pairs, on the cost row and the model's spans, never the words.
   */
  readonly artifactSet?: string | undefined;
  /**
   * On a read done ahead (`work` is `speculation`, decision SXS2-S1-1): its kind and what started
   * it, closed codes from `core/speed/speculation/kinds.ts`. A gated port refuses a read ahead
   * that names neither, or a kind of another port's method. Never reaches a vendor.
   */
  readonly ahead?:
    | { readonly kind: string; readonly trigger: string }
    | undefined;
}

/**
 * A model call that came back with nothing at all: not a first byte, or only a vendor's error.
 * It stays on the ledger as an unknown, because nobody here can say a vendor did not bill it,
 * and it does not count against the person: they got nothing for it, and a vendor failing is
 * not them spending.
 */
export const noResponseReason = "no_response";

/**
 * What one call to a vendor used, as the vendor reported it. A figure the vendor did not
 * report stays undefined, and is never written as zero: unknown is not zero.
 */
export interface CallUsage {
  readonly kind:
    | "model"
    | "transcribe"
    | "speech"
    | "search"
    | "message"
    | "browser"
    | "image"
    // A machine held for a code job (decision HX36): its size times the seconds it was held.
    | "compute"
    // One tool call through the apps port's connection service, priced per call (apps plan 3.2).
    | "app-call";
  readonly model?: string | undefined;
  readonly route?: string | undefined;
  readonly serviceTier?: string | undefined;
  readonly inputTokens?: number | undefined;
  readonly cachedInputTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  /** Seconds of audio, for what is billed by the minute. */
  readonly audioSeconds?: number | undefined;
  /** Pictures made, for what is billed by the picture. */
  readonly images?: number | undefined;
  /** Billed calls, for what is billed by the call. */
  readonly calls?: number | undefined;
  /**
   * A machine's CPUs times the seconds it was held for this call, for what is billed by the
   * machine (`compute`). Held, not busy: the slot is what the runner gives up.
   */
  readonly cpuSeconds?: number | undefined;
  /** The same machine's memory, in GiB, times the seconds it was held. */
  readonly memoryGbSeconds?: number | undefined;
  /**
   * `finished` is a call the vendor reported on. `abandoned` was sent and never reported
   * on, such as a stream cut off or a timeout: it may well have been billed, by an amount
   * nobody here knows, and it counts as an unknown rather than as nothing.
   */
  readonly state: "finished" | "abandoned";
  /**
   * Which try this was, in closed terms. A sentinel's first run is a billed call too. `hedge` is
   * the second copy a route starts when the first has had no first byte by `hedgeAfterMs`, told
   * apart from a retry so its cost and its kill rule can be read off the ledger (HEDGE, SS3).
   * `speculative` is a read done ahead's first try, made before anyone asked: the meter writes it
   * for a call whose work is `speculation` (SXS2-S1-2), so what reads ahead cost is the ledger's
   * rows with this code.
   */
  readonly attempt?:
    | "first"
    | "sentinel"
    | "rerun"
    | "retry"
    | "hedge"
    | "speculative"
    | undefined;
  /**
   * On a hedge copy: what came of it once both tries were run. `won`, it answered first; `lost`,
   * the first try did; `both_hung`, neither had a first byte. A closed code, never anything said.
   */
  readonly hedge?: "won" | "lost" | "both_hung" | undefined;
  /**
   * Why a try went down as `sentinel`: it wrote the work sentinel, or, with tools off, it claimed
   * to have kept something, or said it cannot make, send or do something on a turn whose re-run has
   * tools (PSC3) (SENTINEL-RECALL counts the first, decision CS5). A closed code.
   */
  readonly sentinel?: "work" | "kept" | "cannot" | undefined;
  /**
   * What this one call served, where that is not what its trace says. Only a summary of the
   * conversation is: the framework writes it on the turn's own route, and it is nobody's reply
   * (decision CS2). A closed code, never anything said.
   */
  readonly work?: "compaction" | undefined;
  /**
   * What a model call carried apart from the conversation (CX-COUNT, decision CS5): its system
   * text and the tool list on the wire, and the tool list the route left off it, in tokens at
   * four bytes a token; and which tool list it was, as 8 hex characters over its names. Counts
   * and a fingerprint, never words.
   */
  readonly fixedTokens?: number | undefined;
  readonly unsentToolTokens?: number | undefined;
  readonly toolsFingerprint?: string | undefined;
  /** Why an abandoned call was. A closed code. */
  readonly reason?: string | undefined;
  readonly finishReason?: string | undefined;
  readonly providerResponseId?: string | undefined;
  readonly startedAt?: number | undefined;
  /** When the vendor's headers came, which is what a hedge waits for (HEDGE). A time, no more. */
  readonly responseStartAt?: number | undefined;
  readonly firstOutputAt?: number | undefined;
  readonly endedAt?: number | undefined;
  /** Set by a vendor who says what a call cost. It wins over a price list. */
  readonly costMicros?: number | undefined;
}

/** Every port method takes this as its last argument. */
export interface Ctl {
  readonly market: MarketId;
  readonly signal: AbortSignal;
  /** Epoch ms. Adapters stop retrying past it. */
  readonly deadlineAt?: number;
  /** Never a phone number or user id in clear. */
  readonly correlationHash?: string | undefined;
  /** Never reaches a vendor. It says which inbound message this work is for. */
  readonly trace?: CallTrace | undefined;
  /**
   * The one accounting seam. An adapter says here what each billed call used, including a
   * try the caller never sees, such as a sentinel's first run. Set by the gate.
   */
  readonly account?: ((usage: CallUsage) => void) | undefined;
  /**
   * The second seam: an adapter is about to send a request again, and why, as a closed code
   * (`withVendorRetries` in `pacing.ts` calls it). Set by the gate's watch, so a span's
   * `retry_count` is the number of retries and not the number of requests (GRL5).
   */
  readonly noteRetry?: ((reason: VendorReason) => void) | undefined;
  /**
   * The third seam: how many bytes an answer's body held, as an adapter read it whole or found it
   * past its cap (`readAllBytes` in `read-body.ts` calls it, RLY54). Set by the gate's watch, so
   * the call's span carries the largest answer's size as an order of magnitude (`bytes_bucket`),
   * on every source and never only where an answer once filled a process. Never what it said.
   */
  readonly noteAnswerBytes?: ((bytes: number) => void) | undefined;
  /**
   * What a call to a person's own mailbox serves where no turn asked for it, a code from
   * `mailConsumers` (round 7, R7-7), so the calls a day are counted by consumer (`mail.calls`).
   * Never reaches a vendor, and never names a person.
   */
  readonly consumer?: MailConsumer | undefined;
  /**
   * A person is waiting on this call's answer in their own chat turn (decision LQC7): set by the
   * turn's stack from the turn's own key, never from words, and on nothing a job, a watch or a
   * routine makes. An adapter that paces an account's quota serves it ahead of background work.
   * Never reaches a vendor.
   */
  readonly personWaiting?: true | undefined;
}

/**
 * Who a call to someone's own mailbox is for (round 7, R7-7): a person's turn, the mailbox's push
 * look or its safety read, the watch's renewal, a reply watch or chaser, an errand watch, inbox
 * filing, help, a followed order, a brief, or anything else.
 */
export const mailConsumers = [
  "turn",
  "push",
  "safety",
  "renew",
  "reply",
  "errand",
  "filing",
  "help",
  "orders",
  "brief",
  "other",
] as const;
export type MailConsumer = (typeof mailConsumers)[number];

// Errors --------------------------------------------------------------------

/**
 * Why a vendor turned a call away, as a closed code read from the status and the machine-readable
 * fields of its error body (`reason`, `status`, `code`), never from its words (GRL3). `rate_user`
 * is one person's rate, `rate` a rate the vendor does not say whose, `quota` and `quota_day` a
 * quota (the day's will not come back within any call), `backend` the vendor's own fault,
 * `unreachable` no answer at all, and `other` anything else.
 */
export const vendorReasons = [
  "rate_user",
  "rate",
  "quota",
  "quota_day",
  "backend",
  "unreachable",
  "other",
] as const;
export type VendorReason = (typeof vendorReasons)[number];

/** A port failure. `retryable` lets the gate try the next adapter in the chain. */
export class PortError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(
    code: string,
    message: string,
    options: { retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message, { cause: options.cause });
    this.name = "PortError";
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

/**
 * A vendor answered with a status that says it did not do the work: a rate or a quota, or its own
 * fault. `reason` is a closed code and `retryAfterMs` the wait it named, if any. The message is
 * ours, and nothing of the vendor's body is kept (GRL3).
 */
export class VendorStatusError extends PortError {
  readonly status: number;
  readonly reason: VendorReason;
  readonly retryAfterMs: number | undefined;

  constructor(
    code: string,
    message: string,
    options: {
      readonly status: number;
      readonly reason: VendorReason;
      readonly retryAfterMs?: number | undefined;
      readonly retryable: boolean;
    }
  ) {
    super(code, message, { retryable: options.retryable });
    this.name = "VendorStatusError";
    this.status = options.status;
    this.reason = options.reason;
    this.retryAfterMs = options.retryAfterMs;
  }

  /**
   * The vendor turned it away before doing anything: a 429, or a 403 that names a rate or a
   * quota. Only then may a call that is not safe to repeat, such as a send, go again (GRL2).
   */
  get refusedBeforeWork() {
    return (
      this.status === 429 ||
      (this.status === 403 &&
        (this.reason === "rate_user" ||
          this.reason === "rate" ||
          this.reason === "quota" ||
          this.reason === "quota_day"))
    );
  }
}

/** Nothing may serve this call. The user gets `userMessage`, never a global route. */
export class EmptyChainError extends PortError {
  readonly market: string;
  readonly port: PortId;
  readonly reasons: readonly DecisionReason[];
  readonly userMessage = "I can't do that in your region right now.";

  constructor(
    market: string,
    port: PortId,
    reasons: readonly DecisionReason[]
  ) {
    super(
      "chain.empty",
      `No adapter can serve port "${port}" in market "${market}".`
    );
    this.name = "EmptyChainError";
    this.market = market;
    this.port = port;
    this.reasons = reasons;
  }
}

/** The action itself is denied, whichever adapter would have run it. */
export class PortDeniedError extends PortError {
  readonly reasons: readonly DecisionReason[];

  constructor(reasons: readonly DecisionReason[]) {
    super(
      reasons[0]?.code ?? "denied",
      `Denied: ${reasons.map((reason) => reason.code).join(", ") || "no reason"}.`
    );
    this.name = "PortDeniedError";
    this.reasons = reasons;
  }
}

/** A rule wants the user to approve this. The caller asks in chat, then retries. */
export class ApprovalRequiredError extends PortError {
  readonly rule: string | undefined;

  constructor(rule: string | undefined) {
    super("rules.require_approval", "This action needs the user's approval.");
    this.name = "ApprovalRequiredError";
    this.rule = rule;
  }
}

/** A required wire parameter is missing. Thrown before any network call. */
export class RequiredParamMissingError extends PortError {
  readonly adapter: string;
  readonly param: string;

  constructor(adapter: string, param: string) {
    super(
      "adapter.required_param_missing",
      `Adapter "${adapter}" refused to send a request without required parameter "${param}".`
    );
    this.name = "RequiredParamMissingError";
    this.adapter = adapter;
    this.param = param;
  }
}

export class AdapterNotBuiltError extends PortError {
  constructor(adapter: string) {
    super("adapter.not_built", `Adapter "${adapter}" is declared, not built.`, {
      retryable: true,
    });
    this.name = "AdapterNotBuiltError";
  }
}

export class PortUnsupportedError extends PortError {
  constructor(adapter: string, capability: string) {
    super(
      "adapter.unsupported",
      `Adapter "${adapter}" does not support ${capability}.`,
      { retryable: true }
    );
    this.name = "PortUnsupportedError";
  }
}

export class PortDeadlineError extends PortError {
  constructor() {
    super("ctl.deadline_passed", "The deadline passed before this call ran.");
    this.name = "PortDeadlineError";
  }
}

// Required parameters -------------------------------------------------------

function requiredParamsOf(handling: DataHandling): JsonObject {
  return {
    ...handling.training.requiredParams,
    ...handling.retention.zdr.requiredParams,
  };
}

/**
 * Apply a declaration's required parameters over a wire body. Injected values
 * win, so a call site cannot drop or flip them.
 */
export function withRequiredParams(
  handling: DataHandling,
  body: JsonObject
): JsonObject {
  return { ...body, ...requiredParamsOf(handling) };
}

/** Throw before the network call if a declared parameter is absent or different. */
export function assertRequiredParams(
  handling: DataHandling,
  body: JsonObject
): void {
  for (const [name, expected] of Object.entries(requiredParamsOf(handling))) {
    const actual: JsonValue | undefined = body[name];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new RequiredParamMissingError(handling.adapterId, name);
    }
  }
}

// Adapter definitions -------------------------------------------------------

/** The variables an adapter declared. Compose passes nothing else. */
export type AdapterEnv = Readonly<Record<string, string | undefined>>;

/** One address a name resolved to, once somebody has checked it. */
export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/**
 * The way out for an adapter that fetches what someone named. A name can answer one way
 * when it is checked and another way when it is fetched, so it is resolved once, and the
 * connection goes to the address that was checked and nowhere else.
 */
export interface PinnedEgress {
  /** What a name resolves to right now. Rejects when it will not resolve. */
  readonly resolve: (host: string) => Promise<readonly ResolvedAddress[]>;
  /** Connects to this address, whatever the name says by then. TLS still checks the name. */
  readonly fetch: (
    url: URL,
    init: RequestInit,
    to: ResolvedAddress
  ) => Promise<Response>;
  /**
   * Outside production only, with a logging proxy (trace mode): where a browser's https tunnel
   * goes, asked for by name. `resolve` then answers a placeholder that is nobody's site, so a
   * tunnel straight to it would leave this machine and reach nothing made up (F02, KX5). Unset
   * everywhere else, and production never sets it.
   */
  readonly traceTunnel?:
    | { readonly host: string; readonly port: number }
    | undefined;
}

/**
 * A WebSocket the composition opens for an adapter, for a vendor that speaks over one, such as
 * OpenAI's Realtime API for speech (decision FI8). Adapters do not open one themselves.
 */
export interface AdapterSocket {
  send(data: string): void;
  close(): void;
  addEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: {
      readonly data?: string | ArrayBuffer | Blob | undefined;
    }) => void
  ): void;
}

/** `vendorCalls` in `config/settings.ts`, as an adapter reads it (GRL1). */
export interface VendorCallPolicy {
  /** Requests one call has in flight for one account at most. */
  readonly inFlight: number;
  /** Tries of one request in all, the first included. */
  readonly attempts: number;
  /** The first wait before a try again; each after doubles, with jitter. */
  readonly firstWaitMs: number;
  /** The longest one wait may be. A vendor that names a longer one ends the tries. */
  readonly longestWaitMs: number;
  /**
   * The most one answer's body may hold, in bytes (RLY9): past it the call fails as too large and
   * nothing of it is handed on. Absent, `answerBytesDefault` in `read-body.ts` applies.
   */
  readonly answerBytes?: number | undefined;
}

/** How the content screen asks and where it draws its line (decisions GU3, GU4, GU6). */
export interface ContentScreenTuning {
  readonly mode: "stock" | "policy-v1" | "policy";
  readonly threshold: number;
  readonly maxChars: number;
  readonly timeoutMs: number;
  readonly model: string;
  /**
   * A hosted screen with no answer this long into a try sends the same request once more, inside
   * the same `timeoutMs` (GHD), and reads the first answer from either copy. The second copy's own
   * failure to answer decides nothing; the first copy's ends the try at once, as with no second
   * copy. Absent, no second copy.
   */
  readonly hedgeAfterMs?: number | undefined;
  /** The most of those second copies one screen has in flight at once; absent, none. */
  readonly hedgesInFlight?: number | undefined;
}

export interface AdapterDeps {
  readonly env: AdapterEnv;
  /** The composition's egress path. Adapters do not reach for a global fetch. */
  readonly fetch: typeof fetch;
  /** The composition's socket. Absent where nothing may open one, and then that call is off. */
  readonly openSocket?:
    | ((
        url: string,
        init: { readonly headers: Readonly<Record<string, string>> }
      ) => AdapterSocket)
    | undefined;
  /** Absent means nothing can be pinned here, so such an adapter reaches no name at all. */
  readonly pinnedEgress?: PinnedEgress | undefined;
  /** The current route for a market. Read per call, since config can change. */
  readonly routeFor: (route: LlmRoute, market: MarketId) => LlmRouteSpec;
  readonly now: () => number;
  /**
   * How a connector call paces itself against one account: how many requests it has in flight,
   * and how often and how long it tries again (`vendorCalls` in `config/settings.ts`, GRL1).
   * Absent, `vendorCallDefaults` in `pacing.ts` applies.
   */
  readonly vendorCalls?: VendorCallPolicy | undefined;
  /**
   * The content screen's measured tuning, from `contentScreenConfig` in `config/settings.ts`, the
   * one place it is set (AF6). Absent, the screen reads nothing as clean.
   */
  readonly contentScreen?: ContentScreenTuning | undefined;
  /** Undefined when nothing is known about the conversation. May reject. */
  readonly conversationActivity?:
    | ((
        conversation: ConversationRef
      ) => Promise<ConversationActivity | undefined>)
    | undefined;
  /** This deployment's own Postgres, for the adapter that writes telemetry there. */
  readonly telemetrySink?: TelemetrySink | undefined;
  /**
   * The deployment's shared record of each account's vendor quota (decision GQS1), so every process
   * of the server keeps one account's minute together. Absent, an adapter keeps it in its own
   * process alone (`QuotaWindow`), as a test or a single process does.
   */
  readonly quotaLedger?: QuotaLedger | undefined;
  /**
   * Where an adapter whose vendor keeps what it makes records each item by the vendor's id, so a
   * job deletes it there (decision DVC1). Absent, nothing is recorded.
   */
  readonly vendorItems?: VendorItemSink | undefined;
  /**
   * The prompt registry's words for one call (registry batch 6, decision PRG190): a guard's policy,
   * a reader's or a speech model's instructions, the route model's own notes on the wire. Read per
   * call, so a call on a turn reads that turn's pinned view. Absent, an adapter that needs words of
   * the registry's refuses the call (`registryWordsFor`, fail closed) and never sends words of its
   * own in their place.
   */
  readonly prompts?: ((at: PromptsAt) => Promise<RegistryWords>) | undefined;
}

/**
 * What an adapter whose calls send the registry's words is built from (registry batch 6's second
 * cold check, decision PRG203): the same deps with the reader required, so deps built by hand with
 * none (a live eval's, a research harness's) do not compile where they would refuse every call at
 * run time. The composition hands every adapter one; `registryWordsFor` still refuses a call whose
 * deps came round the type.
 */
export interface AdapterDepsWithPrompts extends AdapterDeps {
  readonly prompts: (at: PromptsAt) => Promise<RegistryWords>;
}

/** Whom a call's registry words are read for: its market and its trace's turn and population. */
export interface PromptsAt {
  readonly market?: MarketId | undefined;
  readonly trace?: CallTrace | undefined;
}

/** The registry's words were not in reach of a call that needs them, so it does not go. */
export const registryWordsMissing = "registry.unavailable";

/**
 * The registry's words for a call, or a refusal where the composition handed none (registry batch
 * 6, PRG190): a call that needs its words from the registry never goes with words of its own.
 */
export async function registryWordsFor(
  prompts: AdapterDeps["prompts"],
  at: PromptsAt
): Promise<RegistryWords> {
  if (prompts === undefined) {
    throw new PortError(
      registryWordsMissing,
      "The prompt registry's words are not in reach of this call.",
      { retryable: false }
    );
  }
  return prompts(at);
}

/**
 * What an adapter says about one route, before any call is made. `refused` means it
 * will not send this at all, because the route would break what its declaration claims.
 */
export type RouteIssue =
  | ({
      readonly kind: "degraded";
      readonly modelId: string;
    } & TierDegradation)
  | {
      readonly kind: "refused";
      readonly modelId: string;
      readonly why: string;
    };

/**
 * How `pnpm ctl keys` learns whether this adapter's deployment credential still answers (decision
 * GDB3): one free read, or the adapter whose read proves the same key, or why there is none. The
 * fresh-eyes audit found a dead key under its name that "env ok" called fine. The adapter declares
 * it; the command makes the call, so nothing here reaches the network and the offline doctor
 * never does.
 */
export type CredentialProbe =
  | {
      readonly kind: "status-call";
      /** The declared names this read proves: all the command prints of them. */
      readonly proves: readonly string[];
      /**
       * The one GET, from this adapter's own declared env: free (a models list, an account read,
       * `getMe`), and sending nothing about anyone. It may throw on settings it cannot use.
       */
      readonly request: (env: AdapterEnv) => {
        readonly url: string;
        readonly headers?: Readonly<Record<string, string>>;
      };
    }
  | {
      /** Another adapter's read proves the same key, with the same settings beside it. */
      readonly kind: "same-as";
      readonly adapter: string;
    }
  | {
      /** No free read proves it, and why, in a sentence an operator reads. */
      readonly kind: "none";
      readonly why: string;
    };

/** The reasons many adapters share for having no free read (GDB3), so each says it the same way. */
export const noFreeProbe = {
  oauthClient: {
    kind: "none",
    why: "An OAuth client's id and secret are checked only when a person connects or a token is refreshed, so no free read proves them without someone's account.",
  },
  signed: {
    kind: "none",
    why: "Every request is signed with the key, and this check sends plain reads only, so its first real call is what proves it.",
  },
  metered: {
    kind: "none",
    why: "Every call it makes is a billed or metered query, so there is no free read.",
  },
  ownService: {
    kind: "none",
    why: "A service of our own at an address we set, not a vendor's key: its own health check is what proves it.",
  },
  relayed: {
    kind: "none",
    why: "It holds no key of its own: every request it makes goes through the app-connection service's adapter, whose own status call proves that key.",
  },
  local: {
    kind: "none",
    why: "A program or model host on this machine, not a vendor's key.",
  },
  tokenExchange: {
    kind: "none",
    why: "Its key is proved only by asking for an access token, a POST, and this check makes plain reads only.",
  },
  unconfirmed: {
    kind: "none",
    why: "No read known to be free and to carry nobody's data has been confirmed for this vendor yet, so it is left unprobed rather than guessed.",
  },
} as const satisfies Readonly<Record<string, CredentialProbe>>;

export type AdapterAvailability =
  | { readonly available: true }
  | {
      readonly available: false;
      readonly reason: "missing_env" | "not_built";
      /** Names only, never values. */
      readonly missingEnv: readonly string[];
    };

/**
 * What each `adapters/<port>/<vendor>/` folder exports.
 * `planned` means the declaration exists and the vendor code does not yet: the
 * data policy can be evaluated against it, and it can never serve a call. `TDeps` is what
 * `create` takes: `AdapterDepsWithPrompts` for an adapter whose calls send the registry's words
 * (PRG203), which is still one of any adapter's where a list of them is held.
 */
export interface AdapterDefinition<
  TPortId extends PortId,
  TPort,
  TDeps extends AdapterDeps = AdapterDeps,
> {
  readonly id: string;
  readonly port: TPortId;
  readonly status: "built" | "planned";
  readonly devOnly: boolean;
  readonly handling: DataHandling;
  readonly requiredEnv: readonly string[];
  readonly optionalEnv: readonly string[];
  /** The stack's route table this adapter reads. Its own id unless it shares one. */
  readonly routesFrom: string;
  /**
   * The vendor folder this adapter lives in, when it is one offering among several from
   * the same code, each with a declaration of its own. Its own id otherwise.
   */
  readonly family?: string | undefined;
  /** What this adapter would do with a route, so the doctor can say before a market moves. */
  readonly checkRoute?:
    | ((spec: LlmRouteSpec) => readonly RouteIssue[])
    | undefined;
  /** How this one establishes age, for a market that only takes some ways of doing that. */
  readonly ageMethod?: "self_declare" | "estimate" | "verify" | undefined;
  /** It answers quick questions and nothing else, so no model chain may list it. */
  readonly decideOnly?: boolean | undefined;
  /** A payment rail's way of moving money. A market runs only the modes it lists. */
  readonly paymentMode?: PaymentMode | undefined;
  /**
   * How long its host lets an idle connection stay, for one that keeps them longer than most. It
   * is held a little under that, so this side closes first and never writes to one just shut.
   */
  readonly keepsIdleConnection?:
    | { readonly origin: string; readonly ms: number }
    | undefined;
  /**
   * What a call costs in millionths of a dollar, from the vendor's list. Undefined means
   * this adapter cannot say, and that is recorded as an unknown cost, never as nothing.
   */
  readonly pricing?: ((usage: CallUsage) => number | undefined) | undefined;
  /**
   * Models it names on its own usage that no route in the plane names, such as a speech or image
   * model it picks itself, so telemetry's closed list of models holds them (decision B4X).
   */
  readonly usageModels?: readonly string[] | undefined;
  /**
   * Variables that, set and still refused by availability, the doctor names as an error
   * (`adapter.env_refused`), by name only: a set value this adapter will not use means the next
   * adapter on its port answers instead, and nothing else would say so (SNC1).
   */
  readonly refusedEnvIsError?: readonly string[] | undefined;
  /** How `pnpm ctl keys` proves its credential answers, or why it cannot (GDB3). */
  readonly probe?: CredentialProbe | undefined;
  /**
   * Requests whose 401, 402 or 403 refuses that one route and says nothing of the deployment's
   * key (OLK4): such a refusal opens no account incident (AL6), so one route the vendor will not
   * carry never pages the whole port as refused. Every other request counts as before.
   */
  readonly routeOnlyRefusals?: ((url: URL) => boolean) | undefined;
  /**
   * This adapter's own mapper reads every 403 it is answered as the deployment's key, or the
   * account behind it, refused (RAP11): so a 403 raises the account alarm as a 401 does. Left out,
   * a 403 raises nothing, since on most vendors it is about the target (a person who blocked the
   * bot, a recipient, a resource), which anyone could cause, and a bad key answers 401.
   */
  readonly forbiddenIsTheKey?: true | undefined;
  /**
   * The adapter every request of this one goes through, where it has no wire of its own (OLK2):
   * our Outlook adapters on an account the app-connection service holds. What it carries is that
   * adapter's to declare, so the public record says it on that adapter's line, not on a second one.
   */
  readonly relayedThrough?: string | undefined;
  availability(env: AdapterEnv): AdapterAvailability;
  create(deps: TDeps): TPort;
}

function missingFrom(
  env: AdapterEnv,
  names: readonly string[],
  usable: AdapterOptions<PortId>["usableEnv"] = {}
) {
  return names.filter((name) => {
    const value = env[name]?.trim();
    if (!value) return true;
    return Object.hasOwn(usable, name)
      ? usable[name]?.(value, env) === false
      : false;
  });
}

interface AdapterOptions<TPortId extends PortId> {
  readonly handling: DataHandlingInput & { readonly port: TPortId };
  readonly requiredEnv?: readonly string[];
  readonly optionalEnv?: readonly string[];
  readonly devOnly?: boolean;
  readonly routesFrom?: string;
  readonly family?: string;
  /**
   * A required variable set to something this adapter must not use counts as missing,
   * so availability names it and nothing ever runs on it. The check sees the adapter's own
   * declared env beside the value, for a value that is good only against another one (SNC1).
   */
  readonly usableEnv?: Readonly<
    Record<string, (value: string, env: AdapterEnv) => boolean>
  >;
  /**
   * Variables that, set and still refused, are an error for the doctor and not only a missing
   * key: another adapter on the port would quietly serve in this one's place (SNC1).
   */
  readonly refusedEnvIsError?: readonly string[];
  readonly checkRoute?: (spec: LlmRouteSpec) => readonly RouteIssue[];
  readonly pricing?: (usage: CallUsage) => number | undefined;
  readonly usageModels?: readonly string[];
  readonly ageMethod?: "self_declare" | "estimate" | "verify";
  readonly decideOnly?: boolean;
  readonly paymentMode?: PaymentMode;
  readonly keepsIdleConnection?: {
    readonly origin: string;
    readonly ms: number;
  };
  readonly probe?: CredentialProbe;
  readonly routeOnlyRefusals?: (url: URL) => boolean;
  readonly forbiddenIsTheKey?: true;
  readonly relayedThrough?: string;
}

/**
 * An adapter a port's own helper defines, with how its key is proved (GDB3). The helpers build
 * their definitions from a fixed set of options, so the probe is put on what they return.
 */
export function withProbe<TDefinition extends { readonly id: string }>(
  definition: TDefinition,
  probe: CredentialProbe
): TDefinition & { readonly probe: CredentialProbe } {
  return { ...definition, probe };
}

/**
 * Define a working adapter. The declaration is validated here, at import. An adapter whose calls
 * send the registry's words types `create`'s deps as `AdapterDepsWithPrompts` (PRG203).
 */
export function defineAdapter<
  TPortId extends PortId,
  TPort,
  TDeps extends AdapterDeps = AdapterDeps,
>(
  options: AdapterOptions<TPortId> & {
    readonly create: (deps: TDeps) => TPort;
  }
): AdapterDefinition<TPortId, TPort, TDeps> {
  const requiredEnv = options.requiredEnv ?? [];
  return {
    id: options.handling.adapterId,
    port: options.handling.port,
    status: "built",
    devOnly: options.devOnly ?? false,
    handling: dataHandlingSchema.parse(options.handling),
    requiredEnv,
    optionalEnv: options.optionalEnv ?? [],
    routesFrom: options.routesFrom ?? options.handling.adapterId,
    family: options.family,
    checkRoute: options.checkRoute,
    ageMethod: options.ageMethod,
    decideOnly: options.decideOnly,
    paymentMode: options.paymentMode,
    keepsIdleConnection: options.keepsIdleConnection,
    pricing: options.pricing,
    usageModels: options.usageModels,
    refusedEnvIsError: options.refusedEnvIsError,
    probe: options.probe,
    routeOnlyRefusals: options.routeOnlyRefusals,
    forbiddenIsTheKey: options.forbiddenIsTheKey,
    relayedThrough: options.relayedThrough,
    availability(env) {
      const missingEnv = missingFrom(env, requiredEnv, options.usableEnv);
      return missingEnv.length === 0
        ? { available: true }
        : { available: false, reason: "missing_env", missingEnv };
    },
    create: options.create,
  };
}

/**
 * Declare an adapter before its vendor code exists. Policy can be evaluated and
 * explained, and it can never serve a call: availability says `not_built`.
 */
export function plannedAdapter<TPortId extends PortId, TPort>(
  options: AdapterOptions<TPortId>
): AdapterDefinition<TPortId, TPort> {
  const requiredEnv = options.requiredEnv ?? [];
  return {
    id: options.handling.adapterId,
    port: options.handling.port,
    status: "planned",
    devOnly: options.devOnly ?? false,
    handling: dataHandlingSchema.parse(options.handling),
    requiredEnv,
    optionalEnv: options.optionalEnv ?? [],
    routesFrom: options.routesFrom ?? options.handling.adapterId,
    paymentMode: options.paymentMode,
    availability(env) {
      return {
        available: false,
        reason: "not_built",
        missingEnv: missingFrom(env, requiredEnv),
      };
    },
    create() {
      throw new AdapterNotBuiltError(options.handling.adapterId);
    },
  };
}
