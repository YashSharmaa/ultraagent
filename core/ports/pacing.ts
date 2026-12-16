/**
 * One chat at a time, one message at a time, a minimum gap apart. A provider answers 429
 * past some rate per chat, so the gap is kept here, and everything bound for a chat waits
 * its turn so that a person reads bubbles in the order written.
 */
import { z } from "zod";
import { PortError, VendorStatusError } from "./common";
import type { Ctl, VendorCallPolicy, VendorReason } from "./common";

interface Lane {
  tail: Promise<unknown>;
  nextSendAt: number;
  users: number;
}

const idleLanesKept = 1000;

export class ChatLanes {
  readonly #lanes = new Map<string, Lane>();
  readonly #now: () => number;
  readonly #minGapMs: number;

  constructor(now: () => number, minGapMs: number) {
    this.#now = now;
    this.#minGapMs = minGapMs;
  }

  #lane(chat: string) {
    const existing = this.#lanes.get(chat);
    if (existing) return existing;
    if (this.#lanes.size >= idleLanesKept) this.#forgetIdle();
    const lane: Lane = { tail: Promise.resolve(), nextSendAt: 0, users: 0 };
    this.#lanes.set(chat, lane);
    return lane;
  }

  #forgetIdle() {
    const now = this.#now();
    for (const [chat, lane] of this.#lanes) {
      if (lane.users === 0 && lane.nextSendAt <= now) this.#lanes.delete(chat);
    }
  }

  /** Runs after whatever is already going to this chat, whether or not that worked. */
  async exclusive<T>(chat: string, work: () => Promise<T>): Promise<T> {
    const lane = this.#lane(chat);
    lane.users += 1;
    const run = lane.tail.then(work, work);
    lane.tail = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      lane.users -= 1;
    }
  }

  /** How long the next send to this chat has to wait. */
  remainingMs(chat: string) {
    return Math.max(0, this.#lane(chat).nextSendAt - this.#now());
  }

  /**
   * Call once a message has gone. A provider counts arrivals, so the gap runs from when it
   * started if the caller says. Otherwise the wait for an answer gets added to every gap.
   */
  sent(chat: string, startedAt = this.#now()) {
    const lane = this.#lane(chat);
    lane.nextSendAt = Math.max(lane.nextSendAt, startedAt + this.#minGapMs);
  }

  /** The provider said when it will take the next one. Everything for this chat waits for it. */
  holdUntil(chat: string, at: number) {
    const lane = this.#lane(chat);
    lane.nextSendAt = Math.max(lane.nextSendAt, at);
  }
}

export function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * At most `limit` calls in any `windowMs`, per key (decision CDT4). A vendor that counts calls per
 * key per window (Granola's 5 a second, Fireflies' free plan at 30 a minute) answers 429 past it,
 * so a call waits here for the oldest one in the window to age out before it goes. The key is
 * whatever the vendor counts by, usually the person's own key, and lives only on this instance.
 */
export class RateWindow {
  readonly #calls = new Map<string, number[]>();
  readonly #now: () => number;
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #wait: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(
    limits: { readonly limit: number; readonly windowMs: number },
    now: () => number,
    wait: (ms: number, signal: AbortSignal) => Promise<void> = sleep
  ) {
    this.#limit = Math.max(1, Math.floor(limits.limit));
    this.#windowMs = Math.max(1, limits.windowMs);
    this.#now = now;
    this.#wait = wait;
  }

  #recent(key: string) {
    const since = this.#now() - this.#windowMs;
    const kept = (this.#calls.get(key) ?? []).filter((at) => at > since);
    if (kept.length === 0) this.#calls.delete(key);
    else this.#calls.set(key, kept);
    if (this.#calls.size > idleLanesKept) {
      for (const [other, times] of this.#calls) {
        if (times.every((at) => at <= since)) this.#calls.delete(other);
      }
    }
    return kept;
  }

  /** Waits until this key has room in its window, then counts the call as gone. */
  async take(key: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      const recent = this.#recent(key);
      if (recent.length < this.#limit) {
        recent.push(this.#now());
        this.#calls.set(key, recent);
        return;
      }
      const oldest = recent[0] ?? this.#now();
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each wait depends on the window after the last.
      await this.#wait(
        Math.max(1, oldest + this.#windowMs - this.#now() + 1),
        signal
      );
    }
  }

  /** The vendor said when it will take the next one (a 429's `Retry-After`): hold the key till then. */
  holdUntil(key: string, at: number) {
    const filler = Array.from(
      { length: this.#limit },
      () => at - this.#windowMs
    );
    this.#calls.set(key, filler);
  }
}

/**
 * Whose a request against a quota is (decision LQC7): `person`, a person's own action (a send, a
 * label change, a draft they asked for) or a read their own chat turn waits on; `background`, every
 * other read (a job's count, a watch, a brief). A person's own is served ahead of every background
 * request waiting, and may take the whole window, where background work takes it less a reserve.
 * Its caller decides it from what the code holds about the call (the method and path of a write, the
 * turn that made it), never from words.
 */
export type QuotaTurn = "person" | "background";

/** Whether a caller has stopped, read afresh each time it is asked (a wait may have passed). */
const stopped = (signal: AbortSignal) => signal.aborted;

/** Units counted against a window at `at`, which stop counting once the window has passed them. */
export interface QuotaSpend {
  readonly at: number;
  readonly units: number;
  /** A person's own spend, which counts toward the reserve kept for them. */
  readonly person: boolean;
}

/** A quota's limits as a window keeps them: whole units, and a reserve under the window. */
export interface QuotaLimits {
  readonly units: number;
  readonly windowMs: number;
  /** Units background requests leave for a person's own. */
  readonly reserve: number;
}

/** The limits a caller gave, made whole: at least one unit, a reserve under the window. */
export function quotaLimitsOf(limits: {
  readonly units: number;
  readonly windowMs: number;
  readonly reserve?: number | undefined;
}): QuotaLimits {
  const units = Math.max(1, Math.floor(limits.units));
  return {
    units,
    reserve: Math.min(units - 1, Math.max(0, Math.floor(limits.reserve ?? 0))),
    windowMs: Math.max(1, limits.windowMs),
  };
}

/**
 * The units a request may hold the window to, given what is in it: the whole of it for a person's
 * own; for background work, less what of the reserve their own have not spent in it already, so
 * the reserve is room kept for them and never room nobody may use once they have had it.
 */
export function quotaRoomOf(
  limits: QuotaLimits,
  turn: QuotaTurn,
  held: readonly QuotaSpend[]
) {
  if (turn === "person") return limits.units;
  const theirs = held
    .filter((spend) => spend.person)
    .reduce((sum, spend) => sum + spend.units, 0);
  return limits.units - Math.max(0, limits.reserve - theirs);
}

/**
 * Whether `units` more fit what is `held` in the window now, for a request of `turn`: within its
 * room, or alone in an empty window, which is how one larger than the window still goes.
 */
export function quotaFits(
  limits: QuotaLimits,
  units: number,
  turn: QuotaTurn,
  held: readonly QuotaSpend[]
) {
  const used = held.reduce((sum, spend) => sum + spend.units, 0);
  return used + units <= quotaRoomOf(limits, turn, held) || held.length === 0;
}

/**
 * When `waiter` can take its units, with `line` ahead of it served first and nothing new coming:
 * each in turn at the first moment the window, the spends ahead of it in this reckoning included,
 * holds it, or is empty for one larger than the window. `stamp` is when a take at a moment is
 * counted: that moment for a window of its own, the end of its bucket for a shared one (GQS3).
 */
export function quotaTurnAt(
  limits: QuotaLimits,
  now: number,
  recent: readonly QuotaSpend[],
  line: readonly { readonly units: number; readonly turn: QuotaTurn }[],
  waiter: { readonly units: number; readonly turn: QuotaTurn },
  stamp: (at: number) => number = (at) => at
) {
  const spends = recent.map((spend) => ({ ...spend }));
  let at = now;
  for (const next of [...line, waiter]) {
    const fits = (when: number) =>
      quotaFits(
        limits,
        next.units,
        next.turn,
        spends.filter((spend) => spend.at > when - limits.windowMs)
      );
    const ends = spends
      .map((spend) => spend.at + limits.windowMs)
      .filter((end) => end > at)
      .toSorted((a, b) => a - b);
    at = [at, ...ends].find(fits) ?? at;
    spends.push({
      at: stamp(at),
      units: next.units,
      person: next.turn === "person",
    });
  }
  return at;
}

interface QuotaWaiter {
  readonly units: number;
  readonly turn: QuotaTurn;
  /** Aborted to have it look again: the line ahead of it moved. */
  wake: AbortController;
}

interface QuotaLane {
  spent: QuotaSpend[];
  /** Who waits, in the order served: every person's own first, each class in the order asked. */
  readonly queue: QuotaWaiter[];
}

/**
 * At most `units` of a vendor's quota in any `windowMs`, per key (decision LQC2): a vendor that
 * prices each kind of request in quota units against a per-user window (Gmail's 6,000 a user a
 * minute, a message's headers 20 and a listing 5) answers 429 past it, so a request takes its units
 * here first, waiting for the oldest in the window to age out where they would not fit. A request
 * larger than the window goes alone once the window is empty, so nothing waits for ever.
 *
 * Served in order, never whoever wakes first (decision LQC7): each key keeps one line of waiters, a
 * person's own ahead of every background request and each class first come, first served, and only
 * the head of the line takes. Background requests take the window less the part of `reserve` a
 * person's own has not spent in it yet, so a person's own send or the read their chat turn waits on
 * finds room at once while a count reads on (the adapter sizes `reserve` to one chat turn's own
 * minute, LQC12); a person's own may take the whole window. Before LQC7 each waiter slept until
 * enough was free for itself, so a count's 20-unit reads took every slot that freed and a 100-unit
 * send the person said yes to waited behind them until its caller gave up.
 *
 * Its keys are whatever the vendor counts by, the account and never a token that a refresh renews
 * (L1 of the LQC check), and live only on this instance: what a single process or a test uses. The
 * server's processes keep one account's window together through `SharedQuotaWindow`
 * (`quota-shared.ts`, GQS1), which keeps these same rules over a shared store and uses this window
 * as its own record of what its process spent. A vendor's own 429 still ends in `withVendorRetries`, and
 * one that says the quota itself is spent fills the window until the vendor's interval turns
 * (`refusedUntil`).
 */
export class QuotaWindow {
  readonly #lanes = new Map<string, QuotaLane>();
  readonly #now: () => number;
  readonly #limits: QuotaLimits;
  readonly #wait: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(
    limits: {
      readonly units: number;
      readonly windowMs: number;
      /** Units background requests leave for a person's own. Left out, none. */
      readonly reserve?: number | undefined;
    },
    now: () => number,
    wait: (ms: number, signal: AbortSignal) => Promise<void> = sleep
  ) {
    this.#limits = quotaLimitsOf(limits);
    this.#now = now;
    this.#wait = wait;
  }

  #lane(key: string) {
    const held = this.#lanes.get(key);
    if (held) return held;
    if (this.#lanes.size >= idleLanesKept) {
      const since = this.#now() - this.#limits.windowMs;
      for (const [other, lane] of this.#lanes) {
        if (
          lane.queue.length === 0 &&
          lane.spent.every(({ at }) => at <= since)
        ) {
          this.#lanes.delete(other);
        }
      }
    }
    const lane: QuotaLane = { spent: [], queue: [] };
    this.#lanes.set(key, lane);
    return lane;
  }

  #recent(lane: QuotaLane) {
    const since = this.#now() - this.#limits.windowMs;
    lane.spent = lane.spent.filter(({ at }) => at > since);
    return lane.spent;
  }

  /** The units this key has spent in the window now. */
  spentNow(key: string) {
    const lane = this.#lanes.get(key);
    return lane === undefined
      ? 0
      : this.#recent(lane).reduce((sum, { units }) => sum + units, 0);
  }

  /** Each waiter looks again: the head of the line changed, or someone left it. */
  static #wakeAll(lane: QuotaLane) {
    for (const waiter of lane.queue) waiter.wake.abort();
  }

  /**
   * Waits its turn until this key's window holds `units` more, then counts them as spent. A wait that
   * would end at or past `deadlineAt` is not begun: it throws at once, and nothing is counted. A
   * `person` request goes ahead of every `background` one waiting (`QuotaTurn`).
   */
  async take(
    key: string,
    units: number,
    signal: AbortSignal,
    deadlineAt?: number,
    turn: QuotaTurn = "background"
  ): Promise<void> {
    const asked = Math.max(0, units);
    const lane = this.#lane(key);
    const me: QuotaWaiter = { units: asked, turn, wake: new AbortController() };
    // A person's own goes behind any other person's and ahead of every background request.
    const behind =
      turn === "person"
        ? lane.queue.findIndex((waiter) => waiter.turn !== "person")
        : -1;
    if (behind === -1) lane.queue.push(me);
    else lane.queue.splice(behind, 0, me);
    QuotaWindow.#wakeAll(lane);
    try {
      for (;;) {
        if (stopped(signal)) throw new Error("aborted");
        const recent = this.#recent(lane);
        const place = lane.queue.indexOf(me);
        if (place === 0 && quotaFits(this.#limits, asked, turn, recent)) {
          recent.push({
            at: this.#now(),
            units: asked,
            person: turn === "person",
          });
          return;
        }
        // What goes before it is spent before it, so its turn comes after theirs.
        const freeAt = quotaTurnAt(
          this.#limits,
          this.#now(),
          recent,
          lane.queue.slice(0, Math.max(0, place)),
          me
        );
        if (deadlineAt !== undefined && freeAt >= deadlineAt) {
          throw new Error("The quota has no room before the deadline.");
        }
        me.wake = new AbortController();
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Each wait depends on the window after the last.
          await this.#wait(
            Math.max(1, freeAt - this.#now() + 1),
            AbortSignal.any([signal, me.wake.signal])
          );
        } catch (cause) {
          // Their own stop ends it; a wake only has it look again.
          if (stopped(signal)) throw cause;
        }
      }
    } finally {
      const at = lane.queue.indexOf(me);
      if (at !== -1) lane.queue.splice(at, 1);
      QuotaWindow.#wakeAll(lane);
    }
  }

  /**
   * The vendor said this key's quota is spent (a 429 that names the quota, never one for requests in
   * flight): nothing more of it goes before `at`, when the vendor's interval turns. Every waiter
   * looks again, and one whose deadline comes first gives up at once.
   */
  refusedUntil(key: string, at: number) {
    if (at <= this.#now()) return;
    const lane = this.#lane(key);
    this.#recent(lane).push({
      at: at - this.#limits.windowMs,
      units: this.#limits.units,
      person: false,
    });
    lane.spent.sort((a, b) => a.at - b.at);
    QuotaWindow.#wakeAll(lane);
  }

  /**
   * Counts `units` as spent on this key now, with no wait and no line: what another window already
   * let go, as `SharedQuotaWindow` keeps its own mirror of what this process spent (GQS5).
   */
  note(key: string, units: number, turn: QuotaTurn) {
    this.#recent(this.#lane(key)).push({
      at: this.#now(),
      units: Math.max(0, units),
      person: turn === "person",
    });
  }
}

// Connector calls against one account (decisions GRL1 to GRL4) -------------------------------

/**
 * The pacing a connector call takes when the composition hands it none. `vendorCalls` in
 * `config/settings.ts` is the one to change; a test in `compose/tests` holds the two the same.
 */
export const vendorCallDefaults: VendorCallPolicy = Object.freeze({
  inFlight: 4,
  attempts: 4,
  firstWaitMs: 1000,
  longestWaitMs: 10_000,
});

/**
 * Whether a request may go again. `safe` reads, and writes that land the same however often they
 * run (a label change, a delete); `refused_only` a send or a create, which goes again only where
 * the vendor said it did nothing (a 429 or a rate's 403), never after a 5xx or a lost answer.
 */
export type RepeatSafety = "safe" | "refused_only";

/** The wait a `Retry-After` names, in seconds or as a date, or undefined where it names none. */
export function retryAfterMsOf(value: string | null | undefined, now: number) {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (/^\d{1,7}$/u.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** The machine-readable reasons a vendor's error body may carry, each to its closed code. */
const reasonCodes: ReadonlyMap<string, VendorReason> = new Map([
  // Google's `error.errors[].reason` (Gmail and Calendar's error guides, GRL3).
  ["userRateLimitExceeded", "rate_user"],
  ["rateLimitExceeded", "rate"],
  ["quotaExceeded", "quota"],
  ["dailyLimitExceeded", "quota_day"],
  ["backendError", "backend"],
  ["internalError", "backend"],
  // Google's `error.status`, the canonical codes (AIP-193).
  ["RESOURCE_EXHAUSTED", "rate"],
  ["UNAVAILABLE", "backend"],
  ["INTERNAL", "backend"],
  // Microsoft Graph's `error.code`.
  ["TooManyRequests", "rate"],
  ["activityLimitReached", "rate_user"],
  ["serviceNotAvailable", "backend"],
  ["generalException", "backend"],
]);

const reasonOfCode = (value: string | undefined) =>
  value === undefined ? undefined : reasonCodes.get(value);

/** A field that is a code, or nothing: a number, an object or a sentence's shape is not read. */
const codeField = z.string().max(64).optional().catch(undefined);

/** The machine-readable fields of the error model most vendors share. Its words are not read. */
const errorBodySchema = z.looseObject({
  error: z.looseObject({
    errors: z
      .array(z.looseObject({ reason: codeField }).catch({ reason: undefined }))
      .optional()
      .catch(undefined),
    status: codeField,
    code: codeField,
    // Google's `error.details[]`: an `ErrorInfo`'s reason and domain (AIP-193), as codes alone.
    details: z
      .array(
        z
          .looseObject({ reason: codeField, domain: codeField })
          .catch({ reason: undefined, domain: undefined })
      )
      .optional()
      .catch(undefined),
  }),
});

/** A vendor's error body as its codes, parsed where it is read. */
export type VendorErrorBody = z.infer<typeof errorBodySchema>;

/**
 * Why a vendor turned a call away, from its status and the machine-readable fields of its body
 * (`error.errors[0].reason`, then `error.status`, then `error.code`), never its message. Anything
 * not on the list is `other`, and a 5xx with nothing to say is `backend`.
 */
export function vendorReasonOf(
  status: number,
  body: VendorErrorBody | undefined
): VendorReason {
  const fields = body?.error;
  return (
    reasonOfCode(fields?.errors?.[0]?.reason) ??
    reasonOfCode(fields?.status) ??
    reasonOfCode(fields?.code) ??
    (status >= 500 ? "backend" : "other")
  );
}

/** A vendor's error body is read this far and no further, and never kept. */
const errorBodyBytes = 16 * 1024;

/** A failed answer as the codes it carries: its status, a closed reason and the wait it named. */
export interface VendorFailure {
  readonly status: number;
  readonly reason: VendorReason;
  readonly retryAfterMs: number | undefined;
  /** The vendor said a rate quota is spent, not that too much was in flight (`rateQuotaSpent`). */
  readonly rateQuota?: boolean | undefined;
}

/**
 * Whether a refusal says a Google rate quota is spent, from its codes alone (decision LQC8), so a
 * window that keeps that quota can hold everything of the key until its interval turns, and a 429
 * for too many requests in flight holds nothing. Read 2026-12-02:
 *
 * - Google's API design rules (AIP-193, google.aip.dev/193): every error carries an `ErrorInfo` in
 *   `error.details`, whose `reason` and `domain` together are its machine-readable identity; its
 *   reasons for the `googleapis.com` domain (`google/api/error_reason.proto`) say a spent rate quota
 *   as `RATE_LIMIT_EXCEEDED` ("not enough rate quota for the consumer", a per-minute limit in its
 *   examples), with `quota_metric` and `quota_limit` beside it.
 * - Gmail's error guide (developers.google.com/workspace/gmail/api/guides/handle-errors): a 403
 *   `userRateLimitExceeded` is "the per-user limit" and `rateLimitExceeded` "the maximum request
 *   rate"; a 429 "Too many requests" may be a day's sending limit, a bandwidth limit or "Too many
 *   concurrent requests for user", and it names no reason field for any of them.
 *
 * So a quota is spent where the body's `ErrorInfo` says `RATE_LIMIT_EXCEEDED` in `googleapis.com`, or
 * a 403 names one of Gmail's two rate reasons. A 429 with only `rateLimitExceeded` in its `errors`
 * may be the in-flight limit, and is not read as the quota: the call still tries again as before.
 */
export function rateQuotaSpent(
  status: number,
  body: VendorErrorBody | undefined
) {
  const fields = body?.error;
  const info = (fields?.details ?? []).some(
    (detail) =>
      detail.reason === "RATE_LIMIT_EXCEEDED" &&
      detail.domain === "googleapis.com"
  );
  const legacy = fields?.errors?.[0]?.reason;
  return (
    ((status === 429 || status === 403) && info) ||
    (status === 403 &&
      (legacy === "userRateLimitExceeded" || legacy === "rateLimitExceeded"))
  );
}

/** The codes of a failed answer's body text, or none where it is not the shared error model. */
export function vendorErrorBodyOf(text: string): VendorErrorBody | undefined {
  try {
    return errorBodySchema.safeParse(JSON.parse(text.slice(0, errorBodyBytes)))
      .data;
  } catch {
    return undefined;
  }
}

/**
 * A failed response's status, closed reason and named wait. The body is read for its codes and
 * dropped: no word of it reaches an error, a log or telemetry (GRL3). An adapter that reads the
 * body itself as well passes `response.clone()`.
 */
export async function vendorFailureOf(
  response: Response,
  now: number
): Promise<VendorFailure> {
  const text = await response.text().catch(() => "");
  const body = vendorErrorBodyOf(text);
  const failure: VendorFailure = {
    status: response.status,
    reason: vendorReasonOf(response.status, body),
    retryAfterMs: retryAfterMsOf(response.headers.get("retry-after"), now),
  };
  // Said only where it is so, a code like the rest.
  return rateQuotaSpent(response.status, body)
    ? { ...failure, rateQuota: true }
    : failure;
}

/**
 * A failure that is a vendor's limit or its own fault, as the error a connector throws: a 429 or a
 * 403 that names a rate or a quota (`connector.rate_limited`, which a day's quota ends), or a 5xx
 * (`connector.status`). Undefined for anything else, which the adapter maps as it always has (a
 * refused token, no access, nothing by that id). The message is ours, with `vendor` and the code.
 */
export function vendorLimitError(failure: VendorFailure, vendor: string) {
  const { status, reason, retryAfterMs } = failure;
  const limit =
    status === 429 ||
    (status === 403 &&
      (reason === "rate_user" ||
        reason === "rate" ||
        reason === "quota" ||
        reason === "quota_day"));
  if (limit) {
    return new VendorStatusError(
      "connector.rate_limited",
      `${vendor} limited this call (${reason}).`,
      { status, reason, retryAfterMs, retryable: reason !== "quota_day" }
    );
  }
  if (status >= 500) {
    return new VendorStatusError(
      "connector.status",
      `${vendor} answered ${String(status)}.`,
      { status, reason, retryAfterMs, retryable: true }
    );
  }
  return undefined;
}

/** Whether a failure is one a request may go again for, given how safe it is to repeat. */
function mayRepeat(cause: unknown, safety: RepeatSafety) {
  if (cause instanceof VendorStatusError) {
    if (!cause.retryable) return false;
    return safety === "safe" || cause.refusedBeforeWork;
  }
  return (
    safety === "safe" &&
    cause instanceof PortError &&
    cause.retryable &&
    cause.code === "connector.unreachable"
  );
}

const reasonOfFailure = (cause: unknown): VendorReason =>
  cause instanceof VendorStatusError ? cause.reason : "unreachable";

/**
 * One call's shared state against one account: no request of it goes before `until` (epoch ms),
 * and its tries again come from one budget (GRV1). `tokens` starts at a try again for every try
 * again each request in flight may make, each refusal spends one and each answer gives back
 * `1 / inFlight`, the per-client retry budget of Google's SRE book ("Handling Overload") and gRPC's
 * retry throttling (gRFC A6). Once it is spent, or the vendor names a wait past the longest, the
 * call is `spent` and starts nothing new; past its deadline, after a refusal, nothing new either.
 * `last` is the latest refusal, which a request not started gives as its failure.
 */
export interface CallPace {
  until: number;
  tokens: number;
  readonly most: number;
  readonly refund: number;
  spent: boolean;
  last: { readonly cause: unknown } | undefined;
}

export function callPace(
  policy: VendorCallPolicy = vendorCallDefaults
): CallPace {
  const inFlight = Math.max(1, Math.floor(policy.inFlight));
  const most = Math.max(1, Math.floor(policy.attempts) - 1) * inFlight;
  return {
    until: 0,
    tokens: most,
    most,
    refund: 1 / inFlight,
    spent: false,
    last: undefined,
  };
}

/**
 * Requests in flight for one account across every call an adapter instance serves (GRV2): a person's
 * own read, a monitor and the morning brief at once still keep to `limit` for that account, as
 * Gmail's per-user limit on requests in flight counts them. A slot is handed on in the order asked,
 * a person's own ahead of background work (LQC7), and a call has at most `limit` requests waiting,
 * so a big read and a small one take turns and the small one is not starved. A slot is held only
 * while a request is on the wire, never through a wait. The lane goes once nothing holds or waits
 * for it. Lives on the adapter's instance.
 */
export class AccountSlots {
  readonly #limit: number;
  readonly #lanes = new Map<
    string,
    {
      busy: number;
      readonly waiting: { readonly turn: QuotaTurn; readonly go: () => void }[];
    }
  >();

  constructor(limit: number) {
    this.#limit = Math.max(1, Math.floor(limit));
  }

  /**
   * `work` in one of the key's slots. A person's own request (`QuotaTurn`, LQC7) waits behind any
   * other person's and ahead of every background one; each class is served in the order asked.
   */
  async run<T>(
    key: string,
    signal: AbortSignal,
    work: () => Promise<T>,
    turn: QuotaTurn = "background"
  ) {
    let lane = this.#lanes.get(key);
    if (!lane) {
      lane = { busy: 0, waiting: [] };
      this.#lanes.set(key, lane);
    }
    const held = lane;
    if (held.busy < this.#limit) {
      held.busy += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("aborted"));
          return;
        }
        const onAbort = () => {
          const at = held.waiting.indexOf(handed);
          if (at !== -1) held.waiting.splice(at, 1);
          reject(new Error("aborted"));
        };
        const handed = {
          turn,
          go: () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          },
        };
        const behind =
          turn === "person"
            ? held.waiting.findIndex((waiter) => waiter.turn !== "person")
            : -1;
        if (behind === -1) held.waiting.push(handed);
        else held.waiting.splice(behind, 0, handed);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    try {
      return await work();
    } finally {
      const next = held.waiting.shift();
      if (next) {
        // The slot goes straight to the one first in line, so the count does not change.
        next.go();
      } else {
        held.busy -= 1;
        if (held.busy === 0) this.#lanes.delete(key);
      }
    }
  }
}

/** Why a call's next request must not start: spent, or past its deadline after a refusal. */
function pacedOut(pace: CallPace, ctl: Ctl, now: number) {
  if (!pace.last) return undefined;
  if (pace.spent) return pace.last;
  return ctl.deadlineAt !== undefined && now >= ctl.deadlineAt
    ? pace.last
    : undefined;
}

/**
 * One request, tried again on a 429, a rate's 403, a 5xx or no answer, as `safety` allows: after
 * `firstWaitMs`, doubling, with up to half again of jitter, and never sooner than a `Retry-After`
 * names. It stops at `attempts`, at a named wait past `longestWaitMs`, before any wait that would
 * leave less than `firstWaitMs` for its try before the caller's deadline, and once the caller has
 * stopped, and then the last failure
 * is what the caller gets, its reason and named wait on it. Each try again is told to
 * `ctl.noteRetry`, so the span counts retries (GRL2, GRL5).
 */
export async function withVendorRetries<T>(
  attempt: () => Promise<T>,
  input: {
    readonly ctl: Ctl;
    readonly now: () => number;
    readonly safety: RepeatSafety;
    readonly policy?: VendorCallPolicy | undefined;
    /**
     * Shared by every request of one call (`callPace`): a wait one of them was told holds the
     * others too, so a call slows down as a whole rather than each request finding the limit.
     */
    readonly pace?: CallPace | undefined;
    readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly random?: () => number;
  }
): Promise<T> {
  const policy = input.policy ?? vendorCallDefaults;
  const wait = input.wait ?? sleep;
  const random = input.random ?? Math.random;
  const attempts = Math.max(1, Math.floor(policy.attempts));
  const { pace } = input;
  for (let tried = 1; ; tried += 1) {
    const deadlineAt = input.ctl.deadlineAt;
    // A call the vendor has turned away for good, or one past its deadline after a refusal,
    // starts nothing more: the request goes no further than the last refusal (GRV1).
    const before = pace && pacedOut(pace, input.ctl, input.now());
    if (before) throw before.cause;
    const held = pace ? pace.until - input.now() : 0;
    if (
      held > 0 &&
      (deadlineAt === undefined || input.now() + held < deadlineAt)
    ) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Held by the call's last named wait.
      await wait(held, input.ctl.signal).catch(() => undefined);
      const after = pace && pacedOut(pace, input.ctl, input.now());
      if (after) throw after.cause;
    }
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A try again waits on the last one.
      const answer = await attempt();
      if (pace) pace.tokens = Math.min(pace.most, pace.tokens + pace.refund);
      return answer;
    } catch (cause) {
      const repeatable = mayRepeat(cause, input.safety);
      if (pace && repeatable) {
        pace.last = { cause };
        pace.tokens -= 1;
        if (pace.tokens <= 0) pace.spent = true;
      }
      if (
        tried >= attempts ||
        input.ctl.signal.aborted ||
        !repeatable ||
        pace?.spent === true
      ) {
        throw cause;
      }
      const backoff = policy.firstWaitMs * 2 ** (tried - 1);
      const jittered = Math.min(
        policy.longestWaitMs,
        backoff + random() * backoff * 0.5
      );
      const named =
        cause instanceof VendorStatusError ? cause.retryAfterMs : undefined;
      if (named !== undefined && named > policy.longestWaitMs) {
        // The vendor said the account waits longer than any call does: the call stops asking.
        if (pace) pace.spent = true;
        throw cause;
      }
      const ms = Math.max(jittered, named ?? 0);
      // Room for the wait and for the try after it, a first wait's worth, so the answer comes
      // by the deadline and not just the request.
      if (
        deadlineAt !== undefined &&
        input.now() + ms + policy.firstWaitMs >= deadlineAt
      ) {
        throw cause;
      }
      if (pace) pace.until = Math.max(pace.until, input.now() + ms);
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- The wait is the point.
        await wait(ms, input.ctl.signal);
      } catch {
        // The caller stopped while this waited: what the vendor said is the truer failure.
        throw cause;
      }
      input.ctl.noteRetry?.(reasonOfFailure(cause));
    }
  }
}

/**
 * An item `boundedSettled` never started, because its caller stopped first: a request that was
 * never made, so a read that keeps what it had counts it as unread, as it counts one with no
 * answer (decision LQC9).
 */
export class NotStartedError extends Error {
  constructor() {
    super("Stopped before it ran.");
    this.name = "NotStartedError";
  }
}

/**
 * `work` over every item, never more than `limit` at once, each one's ending kept in order, as
 * `Promise.allSettled` keeps them. Nothing new starts once `signal` has stopped; what never
 * started is a rejection that says so (`NotStartedError`).
 */
export async function boundedSettled<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<PromiseSettledResult<R>[]> {
  const endings = new Map<number, PromiseSettledResult<R>>();
  // One queue every worker takes from, so each item is taken once and in order.
  const queue = items.entries();
  const worker = async () => {
    for (const [index, item] of queue) {
      if (signal?.aborted) {
        endings.set(index, {
          status: "rejected",
          reason: new NotStartedError(),
        });
        continue;
      }
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One worker takes one item at a time.
        const value = await work(item, index);
        endings.set(index, { status: "fulfilled", value });
      } catch (reason) {
        endings.set(index, { status: "rejected", reason });
      }
    }
  };
  const workers = Math.max(1, Math.min(Math.floor(limit), items.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return items.map(
    (_, index): PromiseSettledResult<R> =>
      endings.get(index) ?? {
        status: "rejected",
        reason: new Error("Not run."),
      }
  );
}

/**
 * `Promise.all(items.map(work))`, with never more than `limit` at once: what an adapter uses over
 * a list a vendor returned. The first failure is what it rejects with, and nothing new starts
 * after it.
 */
export async function boundedAll<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const stop = new AbortController();
  let failure: { readonly cause: unknown } | undefined;
  const settled = await boundedSettled(
    items,
    limit,
    async (item, index) => {
      try {
        return await work(item, index);
      } catch (cause) {
        failure ??= { cause };
        stop.abort();
        throw cause;
      }
    },
    stop.signal
  );
  if (failure) throw failure.cause;
  return settled.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}
