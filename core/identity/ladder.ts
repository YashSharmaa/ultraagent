/**
 * The urgent ladder (bet 19, G6; decision ID7). Something marked as one that will not wait, sent to
 * one of their chats, climbs once to another of their linked chats when nothing says they saw it in
 * time: no message, tap or reaction from them anywhere since, and no read receipt where a channel
 * gives one. It climbs one rung, says where it came from, and goes through every rule any message
 * we start goes through, so a stop, a crisis pause or their cap still holds it. Calls are the next
 * rung, once a calls vendor exists (9F). Pure.
 */

export const ladderLimits = {
  /** How long an urgent message waits for a sign they saw it before it climbs. */
  climbAfterMs: 10 * 60 * 1000,
  /** Past this it is old news, and climbing would only be noise. */
  climbUntilMs: 3 * 60 * 60 * 1000,
} as const;

export interface ClimbRoute {
  readonly conversationId: string;
  readonly channel: string;
  /** Epoch ms of the last thing they sent there, when they ever have. */
  readonly lastInboundAt?: number | undefined;
}

export type ClimbStep =
  | { readonly action: "wait"; readonly until: number }
  | { readonly action: "climb"; readonly to: ClimbRoute }
  | {
      readonly action: "settle";
      readonly reason: "seen" | "answered" | "no_route" | "too_late";
    };

/**
 * What to do with one urgent message now. `routes` are their other direct chats on other channels,
 * never the one it went to, and the one they used last comes first.
 */
export function decideClimb(input: {
  readonly sentAt: number;
  readonly now: number;
  /** A message, a tap or a reaction from them, on any of their chats, after it went. */
  readonly answeredSince: boolean;
  /** A read receipt for it, where the channel gives them. */
  readonly seen: boolean;
  readonly fromChannel: string;
  readonly routes: readonly ClimbRoute[];
}): ClimbStep {
  if (input.seen) return { action: "settle", reason: "seen" };
  if (input.answeredSince) return { action: "settle", reason: "answered" };
  const due = input.sentAt + ladderLimits.climbAfterMs;
  if (input.now < due) return { action: "wait", until: due };
  if (input.now > input.sentAt + ladderLimits.climbUntilMs) {
    return { action: "settle", reason: "too_late" };
  }
  const [to] = input.routes
    .filter((route) => route.channel !== input.fromChannel)
    .toSorted((a, b) => (b.lastInboundAt ?? 0) - (a.lastInboundAt ?? 0));
  return to
    ? { action: "climb", to }
    : { action: "settle", reason: "no_route" };
}

/** Whole minutes since it went, as the climbed line says them. Never "0". */
export function minutesSince(sentAt: number, now: number) {
  return Math.max(1, Math.round((now - sentAt) / 60_000));
}
