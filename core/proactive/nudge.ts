/**
 * The follow-ups to someone who joined and never asked for anything: one at about four hours and
 * one a day later, each with one concrete thing to try, and then never again (V-24, decision ID10,
 * which amends PH6's one; the founders' answer F16, C3B4). Pure. Whether either may go at all is
 * `decideInitiate`'s, as kind `nudge`; this only says which is due.
 */

const hourMs = 60 * 60_000;

/** The first, the same day: about four hours after they joined. */
const firstNudgeAfterMs = 4 * hourMs;
/** A day after they joined. */
export const nudgeAfterMs = 24 * hourMs;
/**
 * The day's goes only in the day after the first day. Past this it is too late to be "a day
 * later", and it is never said: a sweep that was down, or a deploy, never sends it on day 5
 * (F16, C3B4; a pass that runs again is bounded to what its first run would have taken).
 */
export const secondNudgeUntilMs = 48 * hourMs;

export function nudgeDue(input: {
  /** Epoch ms of when they first got in, on any channel. */
  readonly joinedAt: number;
  readonly now: number;
  /** Turns a model ran for them, which a ready answer to the first questions is not. */
  readonly turns: number;
}) {
  const since = input.now - input.joinedAt;
  return (
    input.turns === 0 && since >= nudgeAfterMs && since < secondNudgeUntilMs
  );
}

/**
 * Which of the two is due: the same day's at about four hours, until the day is up, and then the
 * day's. Each is keyed once, so a sweep that comes round again says neither twice.
 */
export function nudgeStageDue(input: {
  readonly joinedAt: number;
  readonly now: number;
  readonly turns: number;
}): "first" | "second" | undefined {
  if (nudgeDue(input)) return "second";
  const since = input.now - input.joinedAt;
  return input.turns === 0 && since >= firstNudgeAfterMs && since < nudgeAfterMs
    ? "first"
    : undefined;
}
