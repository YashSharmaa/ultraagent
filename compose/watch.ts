/**
 * What the gate knows about one call out: how long it took, how it ended, and what the wire
 * saw. The way out of the process is the one place that sees every request an adapter
 * makes, so every request is counted (`wire_calls`), and a vendor's host is known with no
 * adapter saying so. A retry is counted where it is made, through `ctl.noteRetry` (GRL5): the
 * wire cannot tell a second message read from a second try at the first. A browsed host never appears: the page reader connects by a pinned
 * address, and its span carries a keyed hash of the domain instead.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import {
  bytesBucket,
  errorTagOf,
  stoppedTagOf,
} from "@core/telemetry/sanitize";
import { rootSpanIdOf } from "@core/telemetry/trace";
import type { PortId } from "@core/control-plane/types";
import { PortUnsupportedError, VendorStatusError } from "@core/ports/common";
import { readAllText } from "@core/ports/read-body";
import type { CallUsage, Ctl, VendorReason } from "@core/ports/common";
import type { AccountFailureKind } from "@core/ports/llm";
import { searchFoundNothing } from "@core/ports/search";
import { videoLinkNotHandled } from "@core/ports/video-links";
import { refusalStatuses } from "@core/ports/telemetry";
import type {
  SpanName,
  SpanOutcome,
  TelemetryFields,
} from "@core/ports/telemetry";
import type { Meter } from "./metering";
import type { TelemetryHub } from "./telemetry";

/** How a request on the wire ended. A vendor bills for neither a refusal nor nothing at all. */
type WireEnding = "answered" | "refused" | "failed";

interface WireScope {
  readonly noteWire: (host: string, ending: WireEnding) => void;
  /** The market the call is for, so a refused account opens its incident where it was seen. */
  readonly market: string;
}

const wireScope = new AsyncLocalStorage<WireScope>();

const namedRefusals: ReadonlySet<number> = new Set(refusalStatuses);

/**
 * A vendor's 4xx as a code from a closed list (OV12): the status alone, never a body. A retired
 * model is a 404, an oversized photo a 413, a tool schema a vendor won't take a 400 or a 422.
 */
export function refusalTag(status: number) {
  return namedRefusals.has(status) ? `status_${String(status)}` : "status_4xx";
}

/**
 * A vendor's own code on a 429 that says the account's quota or billing is spent, not a rate
 * (decision RAP1): read from the error object's `code` or `type`, a closed list, never its words.
 */
const quotaCodes: ReadonlySet<string> = new Set([
  "insufficient_quota",
  "billing_hard_limit_reached",
  "billing_not_active",
]);

/** The most of a 429's body read for its code: an error object is far smaller. */
const quotaBodyBytes = 16_384;

/**
 * What an answer says of our own account, from an adapter that calls with our key (AL6, RAP1,
 * RAP11): a 402 is credit run out; a 401 our key, or the account behind it, refused, which it does
 * not say; a 403 the same only where the adapter's own mapper reads it so (`forbiddenIsTheKey`),
 * since elsewhere a 403 is about the target (a person who blocked the bot, a recipient refused, a
 * resource this call may not have), which anyone could cause. On a payment port a 402 is the
 * payer's (a declined card, a bank that wants the cardholder: `paymentRequiredIsThePayer`,
 * RAP14), never our credit, so it names nothing either. Anything else says nothing of it.
 */
function accountKindOf(
  status: number,
  forbiddenIsTheKey: boolean,
  paymentRequiredIsThePayer: boolean
): AccountFailureKind | undefined {
  if (status === 402) {
    return paymentRequiredIsThePayer ? undefined : "out_of_credit";
  }
  if (status === 401 || (status === 403 && forbiddenIsTheKey)) return "refused";
  return undefined;
}

/** Says a spent quota once a 429's copy is read, and nothing for any other 429. */
async function reportSpentQuota(response: Response, report: () => void) {
  if (await quotaSpent(response)) report();
}

/** A vendor's error object, as far as its code: the fields a spent quota is named in. */
const errorCodeSchema = z.object({
  error: z.object({
    code: z.string().nullish(),
    type: z.string().nullish(),
  }),
});

/** What a 429's copy past `quotaBodyBytes` is: no error object, so no spent quota. */
const quotaBodyTooLarge = {
  code: "account.quota_body_too_large",
  message: "A 429's body was larger than an error object.",
} as const;

/**
 * Whether a 429's body names a spent quota by its code, read from a copy the caller never sees, and
 * never more than `quotaBodyBytes` of it, declared or not: the copy stops there.
 */
async function quotaSpent(response: Response) {
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > quotaBodyBytes) return false;
  try {
    const text = await readAllText(
      response.clone(),
      quotaBodyBytes,
      quotaBodyTooLarge
    );
    const parsed = errorCodeSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return false;
    const { code, type } = parsed.data.error;
    return [code, type].some(
      (value) => value !== undefined && value !== null && quotaCodes.has(value)
    );
  } catch {
    return false;
  }
}

/**
 * A failed wire's labels: its adapter and tag, and the market the call was for where a gate's
 * watch is around it, so the one point it counts (AL5) says where, as the gate's would have.
 */
function errorLabels(
  scope: WireScope | undefined,
  adapter: string,
  tag: string
): TelemetryFields {
  return scope
    ? { market: scope.market, adapter, error_tag: tag }
    : { adapter, error_tag: tag };
}

/** A request's method, upper case, as fetch reads it: GET where nothing says otherwise. */
function methodOf(target: Parameters<typeof fetch>[0], init?: RequestInit) {
  return (
    init?.method ?? (target instanceof Request ? target.method : "GET")
  ).toUpperCase();
}

/** Every request an adapter makes, seen once, with nothing but its host and how it ended. */
export function watchedFetch(input: {
  readonly fetch: typeof fetch;
  readonly adapter: string;
  readonly telemetry: () => TelemetryHub | undefined;
  /** A model's stream outlives any one call, so its span asks where this adapter went. */
  readonly noteHost?: ((adapter: string, host: string) => void) | undefined;
  /**
   * False for our own code that fetches whatever page someone named: a site's 404 is not a
   * vendor refusing us, and counting it would page about the web.
   */
  readonly countRefusals?: boolean | undefined;
  /**
   * Set only for an adapter that calls with the deployment's own key (`config/costs.ts`), with the
   * kind the answer names and the host that gave it (decisions BAL2, RAP1, RAP3, RAP11, RAP14): a
   * 402 is credit run out except on a payment port (`paymentRequiredIsThePayer`), a 401 a refusal that says neither credit nor key, a 403 the same only where
   * `forbiddenIsTheKey` says the adapter reads it so, and a 429 whose own code says the quota is
   * spent is credit too. Any other 429 is a rate, and no account failure.
   */
  readonly onAccountRefused?:
    | ((market: string, kind: AccountFailureKind, host: string) => void)
    | undefined;
  /**
   * The same adapter's vendor took a paid call again (decision BAL4): a POST it answered 2xx, by
   * when it was sent and the host that answered (RAP3), so a call sent before the last failure
   * proves nothing. A GET such as a model list can answer on an account with no credit left, and
   * never counts.
   */
  readonly onAccountAnswered?:
    | ((sentAt: number, host: string) => void)
    | undefined;
  /** The clock `onAccountAnswered` is read by. Left out, the system's. */
  readonly now?: (() => number) | undefined;
  /**
   * The adapter's routes whose refusal is that route's alone (`routeOnlyRefusals`, OLK4): a 401,
   * 402 or 403 there opens no account incident, and is still counted as a refusal.
   */
  readonly routeOnly?: ((url: URL) => boolean) | undefined;
  /**
   * The adapter's own mapper reads a 403 as our key refused (`forbiddenIsTheKey`, RAP11). Left
   * out, a 403 is about the target, and raises nothing.
   */
  readonly forbiddenIsTheKey?: boolean | undefined;
  /**
   * The adapter takes payments (RAP14): its 402 is a payer's card or bank declining, which anyone
   * with a card can cause, and raises nothing. Left out, a 402 is our credit run out.
   */
  readonly paymentRequiredIsThePayer?: boolean | undefined;
}): typeof fetch {
  const { adapter } = input;
  return async (target, init) => {
    const address = new URL(target instanceof Request ? target.url : target);
    const { host } = address;
    input.noteHost?.(adapter, host);
    const scope = wireScope.getStore();
    const sentAt = (input.now ?? Date.now)();
    try {
      const response = await input.fetch(target, init);
      const failed = response.status >= 500;
      const refused = !failed && response.status >= 400;
      scope?.noteWire(
        host,
        failed ? "failed" : refused ? "refused" : "answered"
      );
      if (failed) {
        input
          .telemetry()
          ?.metric(
            "vendor.errors",
            1,
            errorLabels(scope, adapter, `status_${String(response.status)}`)
          );
      }
      if (refused && input.countRefusals !== false) {
        input.telemetry()?.metric("vendor.refusals", 1, {
          adapter,
          error_tag: refusalTag(response.status),
        });
      }
      // Quota cut, key revoked, `insufficient_quota`: the same incident and line as today (AL6).
      const market = scope?.market ?? "deployment";
      const onRefused = input.onAccountRefused;
      if (onRefused !== undefined && input.routeOnly?.(address) !== true) {
        const kind = accountKindOf(
          response.status,
          input.forbiddenIsTheKey === true,
          input.paymentRequiredIsThePayer === true
        );
        if (kind !== undefined) {
          onRefused(market, kind, host);
        } else if (response.status === 429) {
          // Read from a copy after the answer is handed on, so the caller waits on nothing.
          void reportSpentQuota(response, () => {
            onRefused(market, "out_of_credit", host);
          });
        }
      }
      if (
        response.ok &&
        input.onAccountAnswered !== undefined &&
        methodOf(target, init) === "POST" &&
        input.routeOnly?.(address) !== true
      ) {
        input.onAccountAnswered(sentAt, host);
      }
      return response;
    } catch (cause) {
      scope?.noteWire(host, "failed");
      input
        .telemetry()
        ?.metric(
          "vendor.errors",
          1,
          errorLabels(scope, adapter, errorTagOf(cause))
        );
      throw cause;
    }
  };
}

/**
 * The kind an unreported call's row takes, by what its port bills for (AFB1). Which calls are
 * billed is `billedToUs` in `./metering`, read from `config/costs.ts` (cold audit 89).
 */
function abandonedKind(port: PortId) {
  if (port === "voice") return "transcribe";
  if (port === "sound") return "speech";
  if (port === "channel") return "message";
  return "search";
}

export interface CallWatch {
  /** The caller's control, with this span as the parent and the account seam on it. */
  readonly ctl: Ctl;
  /** Run the call so what it does on the wire is seen. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** What only the result can say, for the span: a count, a bucket, a keyed hash. */
  readonly note: (attributes: TelemetryFields) => void;
  /** It ended well. */
  finish(outcome?: SpanOutcome): void;
  fail(cause: unknown): void;
}

export interface WatchInput {
  readonly span: SpanName | undefined;
  readonly port: PortId;
  readonly adapter: string;
  readonly ctl: Ctl;
  readonly policyVersion: string;
  /** True for a third party billed per call, where no report means unknown, not free. */
  readonly billed: boolean;
}

export function createCallWatches(deps: {
  readonly telemetry: TelemetryHub;
  readonly meter: Meter;
  readonly now: () => number;
  readonly cell: () => string | undefined;
  /** The prompt registry's version set a turn pinned, for a quick decision's span (design 7). */
  readonly artifactSetOf?:
    | ((turnKey: string | undefined) => string | undefined)
    | undefined;
}) {
  const { telemetry, meter, now } = deps;

  /** The account seam, for a call whose span someone else owns: a model bound for later. */
  function accountFor(input: {
    readonly port: PortId;
    readonly adapter: string;
    readonly ctl: Ctl;
  }): Ctl {
    return {
      ...input.ctl,
      account: (usage: CallUsage) => {
        meter.account(usage, {
          port: input.port,
          adapter: input.adapter,
          ctl: input.ctl,
        });
      },
    };
  }

  function watch(input: WatchInput): CallWatch {
    const { port, adapter, ctl, span, billed } = input;
    const startedAt = now();
    const spanId = telemetry.newSpanId();
    const trace = ctl.trace;
    const attributes = {
      market: ctl.market,
      port,
      adapter,
      policy_version: input.policyVersion,
      turn_key: trace?.turnKey,
      tool_call_id: trace?.toolCallId,
      // Every span inside a trace says its population (OV26). Never the person: `personRef`
      // rides the trace only to reach the cost row (OV27).
      population: trace?.population,
      // Which prompt versions the call's turn read, on a quick decision's span (design 7).
      artifact_set:
        span === "triage.decide"
          ? (trace?.artifactSet ?? deps.artifactSetOf?.(trace?.turnKey))
          : undefined,
    };
    /** What the call adds as it goes: what it cost, and what only its result can say. */
    let noted: TelemetryFields = {};
    let host: string | undefined;
    let wireCalls = 0;
    /** Tries again an adapter said it made (`ctl.noteRetry`), which is not requests less one. */
    let retries = 0;
    /** The largest answer an adapter said it read (`ctl.noteAnswerBytes`, RLY54), or none. */
    let largestAnswer: number | undefined;
    /** Why the vendor last turned a request away, as a closed code (GRL3). */
    let vendorReason: VendorReason | undefined;
    let lastWire: WireEnding | undefined;
    let accounted = false;
    let ended = false;

    const scoped: Ctl = {
      ...ctl,
      // What the call makes hangs off this call's span only where one is written. A port with no
      // span of its own (the content screen's guard checks) leaves its model calls hanging off the
      // caller's parent, as its neighbours do: off a span id nobody writes, each hung off nothing
      // (the v0.33.33 gate's trace, once a search's results were screened inside `web_search`).
      trace: trace
        ? span
          ? { ...trace, parentSpanId: spanId }
          : trace
        : undefined,
      noteRetry: (reason) => {
        retries += 1;
        vendorReason = reason;
      },
      noteAnswerBytes: (bytes) => {
        if (!Number.isFinite(bytes) || bytes < 0) return;
        largestAnswer = Math.max(largestAnswer ?? 0, bytes);
      },
      account: (usage) => {
        accounted = true;
        meter.account(usage, {
          port,
          adapter,
          ctl: scoped,
          onPriced: (priced) => {
            noted = { ...noted, ...priced };
          },
        });
      },
    };

    const end = (outcome: SpanOutcome, errorTag?: string) => {
      if (ended) return;
      ended = true;
      // The requests a call to someone's own mailbox put on the wire, by the consumer it served
      // (round 7, R7-7): the count the calls a person a day are read from, traced or not.
      if (port === "mail" && wireCalls > 0) {
        telemetry.metric("mail.calls", wireCalls, {
          market: ctl.market,
          kind: ctl.consumer ?? (trace === undefined ? "other" : "turn"),
          population: trace?.population,
        });
      }
      // The largest answer's size, as an order of magnitude, where an adapter read one (RLY54); a
      // size the call noted itself (a relayed answer, RLY44) stands.
      if (largestAnswer !== undefined && noted.bytes_bucket === undefined) {
        noted = { ...noted, bytes_bucket: bytesBucket(largestAnswer) };
      }
      if (trace && span) {
        telemetry.span({
          traceId: trace.traceId,
          spanId,
          parentSpanId: trace.parentSpanId ?? rootSpanIdOf(trace.traceId),
          name: span,
          startedAt,
          durationMs: now() - startedAt,
          outcome,
          errorTag,
          attributes: {
            ...attributes,
            ...noted,
            host,
            // Retries are counted where they are made, and requests on the wire apart (GRL5): a
            // search that reads ten messages is eleven requests and no retry.
            retry_count: retries > 0 ? retries : undefined,
            wire_calls: wireCalls > 0 ? wireCalls : undefined,
            vendor_reason: vendorReason,
          },
        });
      }
    };

    return {
      ctl: scoped,
      note: (extra) => {
        noted = { ...noted, ...extra };
      },
      run: (work) =>
        wireScope.run(
          {
            noteWire(seen, ending) {
              wireCalls += 1;
              host = seen;
              lastWire = ending;
            },
            market: ctl.market,
          },
          work
        ),
      finish(outcome = "ok") {
        // It reached a vendor and nobody said what that used. That is unknown, not free.
        if (billed && !accounted && wireCalls > 0) {
          meter.account(
            {
              kind: abandonedKind(port),
              state: "abandoned",
              reason: "usage_not_reported",
            },
            { port, adapter, ctl: scoped }
          );
          noted = { ...noted, cost_unknown: true };
        }
        end(outcome);
      },
      fail(cause) {
        // A send stopped by its own time limit is named as that, and a stop before it apart, on
        // the span and the counters (2026-11-30); the vendor's tag stays on everything else.
        const tag =
          (port === "channel"
            ? stoppedTagOf(cause, {
                signal: ctl.signal,
                deadlineAt: ctl.deadlineAt,
                now: now(),
              })
            : undefined) ?? errorTagOf(cause);
        if (cause instanceof VendorStatusError) vendorReason = cause.reason;
        // One point per failed call (AL5): a failure on the wire was counted there, with this
        // market, and a vendor that found nothing, so the next is asked (RS5), is an answer. So is
        // a video link an adapter does not read, so the next is asked, and an operation an adapter
        // does not have, refused before any call: neither is a vendor's error (found by the soak,
        // LS16).
        const declined =
          tag === searchFoundNothing ||
          tag === videoLinkNotHandled ||
          (cause instanceof PortUnsupportedError && wireCalls === 0);
        if (lastWire !== "failed" && !declined) {
          telemetry.metric("vendor.errors", 1, {
            market: ctl.market,
            adapter,
            error_tag: tag,
          });
        }
        // It reached a vendor, and whatever went wrong happened after that: an answer that would
        // not parse has been billed for, so it is unknown and not free. A 4xx is the one case
        // here a vendor has said it did nothing, and a person's ceiling should not pay for it.
        if (billed && !accounted && lastWire && lastWire !== "refused") {
          meter.account(
            {
              kind: abandonedKind(port),
              state: "abandoned",
              reason:
                lastWire === "failed"
                  ? "vendor_unanswered"
                  : "usage_not_reported",
            },
            { port, adapter, ctl: scoped }
          );
        }
        end("failed", tag);
      },
    };
  }

  return { watch, accountFor };
}

export type CallWatches = ReturnType<typeof createCallWatches>;
