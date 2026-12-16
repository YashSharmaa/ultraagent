/**
 * Whether a model may hear this person right now, from what our own records already hold: when
 * their latest messages landed, and when their latest turns were read as a trap, abuse or junk.
 * Pure, and it costs no call. Past a limit they hear one short line, at most once an hour, and
 * then nothing until it lifts. What they say is still stored, and the next turn is told.
 */
import { abuseLimits } from "./limits";

export type Throttle =
  | { readonly outcome: "ok" }
  | {
      readonly outcome: "quiet";
      readonly reason: "rate" | "cool_off";
      /** When a message sent now would be heard again, in epoch ms. */
      readonly liftsAt: number;
      /**
       * The one line's key, where a line goes now; it goes once, since the same key is the same
       * line. The rate's is its clock hour's. A cool-off's is its own end's, and there is none
       * where a cool-off line went in the last hour, or where when one went could not be read.
       */
      readonly noticeKey: string | undefined;
    };

/**
 * When this conversation's last cool-off line went, as `throttleNow` reads it from the outbound
 * record on the quiet path: at a time in epoch ms, never, or not known (not read, or a read that
 * failed), which says no line, since the promise is at most once an hour (registry batch 7b).
 */
export type LastCoolOffLine = { readonly at: number } | "never" | "unknown";

/** What every cool-off line's key starts with, which the outbound record is read by. */
export const coolOffKeyPrefix = "cool-off:";

/** Whether the cool-off's line may go now: none went in the last hour, by when the last one did. */
function coolOffLineDue(line: LastCoolOffLine, now: number) {
  if (line === "never") return true;
  if (line === "unknown") return false;
  return line.at <= now - abuseLimits.standing.lineEveryMs;
}

/** When fewer than `limit` arrivals sit inside `windowMs`, given no new ones. */
function liftsAt(
  newestFirst: readonly number[],
  limit: number,
  windowMs: number
) {
  const pivot = newestFirst[limit];
  return pivot === undefined ? 0 : pivot + windowMs;
}

/**
 * Over the per-minute or per-hour limit. `arrivals` are when their latest inbound messages were
 * stored, this one included, in any order. The database's clock can run a little ahead of this
 * process's, so an arrival stamped later than now counts as now, and is never left out.
 */
export function rateVerdict(
  arrivals: readonly number[],
  now: number,
  limits: typeof abuseLimits.rate = abuseLimits.rate
):
  | { readonly over: false }
  | { readonly over: true; readonly liftsAt: number } {
  const newestFirst = arrivals
    .map((at) => Math.min(at, now))
    .toSorted((left, right) => right - left);
  const within = (windowMs: number) =>
    newestFirst.filter((at) => at > now - windowMs).length;
  const lifts = [
    within(limits.minuteMs) > limits.perMinute
      ? liftsAt(newestFirst, limits.perMinute, limits.minuteMs)
      : 0,
    within(limits.hourMs) > limits.perHour
      ? liftsAt(newestFirst, limits.perHour, limits.hourMs)
      : 0,
  ];
  const latest = Math.max(...lifts);
  return latest > now ? { over: true, liftsAt: latest } : { over: false };
}

export type Standing =
  | { readonly kind: "normal" }
  | { readonly kind: "shorter" }
  | { readonly kind: "cool_off"; readonly until: number };

/**
 * How someone stands after their latest turns read as a trap, abuse or junk. `flagged` are when
 * those turns were opened, before this one. The first gets the small model's reply, the next a
 * short fixed line, and after the fourth in an hour nothing runs for half an hour from the latest.
 */
export function abuseStanding(
  flagged: readonly number[],
  now: number,
  limits: typeof abuseLimits.standing = abuseLimits.standing
): Standing {
  const recent = flagged.filter(
    (at) => at <= now && at > now - limits.withinMs
  );
  const latest = Math.max(0, ...recent);
  if (recent.length >= limits.coolOffFrom && latest + limits.coolOffMs > now) {
    return { kind: "cool_off", until: latest + limits.coolOffMs };
  }
  // This turn would be the next flagged one, so it counts.
  return recent.length + 1 >= limits.shorterFrom
    ? { kind: "shorter" }
    : { kind: "normal" };
}

/**
 * The one reading the turn pipeline acts on. Each check runs only where its toggle holds. A
 * cool-off's line is keyed by the cool-off's end, so a cool-off says it at most once, and it goes
 * only where `lastCoolOffLine` shows none went in the last hour, so two cool-offs inside an hour,
 * or one across a clock hour's turn, still say it once (registry batch 7b, design 4).
 */
export function throttleFor(input: {
  readonly conversationId: string;
  readonly now: number;
  readonly arrivals: readonly number[];
  readonly flagged: readonly number[];
  readonly rateLimit: boolean;
  readonly abuseGuard: boolean;
  readonly lastCoolOffLine: LastCoolOffLine;
}): Throttle {
  const hour = String(Math.floor(input.now / abuseLimits.rate.hourMs));
  if (input.rateLimit) {
    const rate = rateVerdict(input.arrivals, input.now);
    if (rate.over) {
      return {
        outcome: "quiet",
        reason: "rate",
        liftsAt: rate.liftsAt,
        noticeKey: `rate-limit:${input.conversationId}:${hour}`,
      };
    }
  }
  if (input.abuseGuard) {
    const standing = abuseStanding(input.flagged, input.now);
    if (standing.kind === "cool_off") {
      return {
        outcome: "quiet",
        reason: "cool_off",
        liftsAt: standing.until,
        noticeKey: coolOffLineDue(input.lastCoolOffLine, input.now)
          ? `${coolOffKeyPrefix}${input.conversationId}:${String(standing.until)}`
          : undefined,
      };
    }
  }
  return { outcome: "ok" };
}
