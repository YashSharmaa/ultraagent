/**
 * When a job's result is tried again (OR-RESULTS-ONCE, decisions RW1 to RW3; orchestration review
 * area 1). Pure, on a clock the caller passes in: the caller reads the result's row and the time the
 * job's earliest worker ended, and this says whether to send now, wait, or stop.
 *
 * - A failure that provably never left (`resendable`) is tried 1, 3, 7, 15, 31 and 55 minutes after
 *   the earliest worker ended: seven tries in all, the last 5 minutes inside the evidence purge, and
 *   never sooner than a minute after the try before or a provider's own wait.
 * - One that may have landed, on a channel with no key of ours, is resent once, 60 seconds on, by
 *   the founders' rule P/(1 − P) (RW2): that amends T6 for results alone. A second ambiguous failure
 *   stops.
 * - A refusal that would hold every time stops at once, as before.
 * - A row left `sending` past its lease was never tried if it has no stamp, so it is sent; with one
 *   it is an ambiguous try, and the one resend decides.
 */

/** Minutes after the earliest worker's end, one for each try after the first. */
const resultRetryMinutes = [1, 3, 7, 15, 31, 55] as const;
/** How long after a try that may have landed its one resend waits (RW2). */
const ambiguousResendMs = 60_000;
/**
 * How long a result's row is its sender's, from when it was reserved or taken back: longer than any
 * one try, since its pictures go first and each may take a file's whole 120 s transfer limit
 * (`compose/gated-ports/channel.ts`). Past it, whoever had it is gone, and the row says how far it got.
 * The root's own delivery lease is shorter, so a sweep may look sooner, and then it waits for this.
 */
export const resultLeaseMs = 5 * 60_000;

const minuteMs = 60_000;

/** A result's row as the policy reads it: closed fields, no words. */
export interface ResultRowState {
  readonly status:
    | "sending"
    | "sent"
    | "failed"
    | "deferred"
    | "suppressed"
    | "received";
  /** When it was reserved or last taken back, which is its lease's start. Epoch ms. */
  readonly takenAt: number;
  /** When its last try reached for the provider. Epoch ms. */
  readonly stampedAt?: number | undefined;
  readonly tries: number;
  readonly resends: number;
  readonly failure?:
    | {
        readonly transient: boolean;
        readonly resendable: boolean;
        /** Epoch ms. */
        readonly at: number;
        /** Epoch ms. */
        readonly retryAt?: number | undefined;
      }
    | undefined;
}

export type ResultTry =
  /** Nothing more for a retry to do: it went, or the provider's own hold has it, or it went stale. */
  | { readonly action: "landed" }
  /** Take it back and send what is still owed, now. `resend` when that may say it twice. */
  | { readonly action: "retake"; readonly resend: boolean }
  /** Not yet. */
  | { readonly action: "wait"; readonly until: number }
  /** Over: a refusal that holds, or every try used. Only `lost` counts as a result lost. */
  | { readonly action: "stop"; readonly why: "refused" | "lost" };

function waitOrRetake(at: number, now: number, resend: boolean): ResultTry {
  return at > now
    ? { action: "wait", until: at }
    : { action: "retake", resend };
}

export function nextResultTry(
  row: ResultRowState,
  clock: {
    readonly now: number;
    /** When the job's earliest worker ended. Epoch ms. */
    readonly endedAt: number;
  }
): ResultTry {
  const { now, endedAt } = clock;
  switch (row.status) {
    case "sending": {
      const leaseEnds = row.takenAt + resultLeaseMs;
      if (now <= leaseEnds) return { action: "wait", until: leaseEnds + 1000 };
      // Every try used, each dying where it stood.
      if (row.tries > resultRetryMinutes.length) {
        return { action: "stop", why: "lost" };
      }
      // It died before the provider was called: nobody has heard it, so it goes.
      if (row.stampedAt === undefined) {
        return { action: "retake", resend: false };
      }
      if (row.resends >= 1) return { action: "stop", why: "lost" };
      return waitOrRetake(row.stampedAt + ambiguousResendMs, now, true);
    }
    case "failed": {
      const failure = row.failure;
      // A refusal from before RW1, or one that would hold every time.
      if (!failure?.transient) return { action: "stop", why: "refused" };
      if (!failure.resendable) {
        if (row.resends >= 1) return { action: "stop", why: "lost" };
        return waitOrRetake(
          Math.max(failure.at + ambiguousResendMs, failure.retryAt ?? 0),
          now,
          true
        );
      }
      const retries = Math.max(0, row.tries - 1);
      const slot = resultRetryMinutes[retries];
      if (slot === undefined) return { action: "stop", why: "lost" };
      return waitOrRetake(
        Math.max(
          endedAt + slot * minuteMs,
          failure.at + minuteMs,
          failure.retryAt ?? 0
        ),
        now,
        false
      );
    }
    default:
      return { action: "landed" };
  }
}
