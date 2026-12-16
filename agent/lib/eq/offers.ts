/**
 * What the EQ read tells an unasked offer of ours (decisions EQ18 and SXR19 to SXR21): one answer,
 * whether an offer may ride this turn's reply, as a yes or a no. Yes only on a turn proved light
 * (`provenLight`: a `play`, or a `plain` the read proved light, with no crisis pause, no warmth
 * hold and no health yes), whose message a danger reading found clear, on which no referral
 * stands, and that is not theirs: a goodbye keeps no hook, a repair answers a mistake of ours, and
 * a win is about them (IMO3). As the reply goes, it is asked again with the hold read fresh (PSV7).
 *
 * An offer reads this, and never the mode, the hold, the moments or the follow-ups behind it: a no
 * only ever holds an offer back, and a yes or a no gives nothing to aim one by.
 * `tests/safety/eq-boundary.test.ts` holds both, and keeps whatever asks it out of where money,
 * limits and growth are decided.
 */
import type { EqMode } from "@core/turn/eq/modes";
import { provenLight } from "../messaging/attributes";
import type { TurnAttributes } from "../messaging/attributes";
import { offersWait } from "../messaging/intro";

/** What the answer reads of a turn, and all it reads. */
type TurnRead = Pick<
  TurnAttributes,
  | "crisis"
  | "referred"
  | "dangerRead"
  | "warmthHeld"
  | "health"
  | "eqMode"
  | "light"
>;

/** Light, but theirs (the cold check of IMO3): nothing unasked of ours rides them. */
const theirs: ReadonlySet<EqMode> = new Set([
  "farewell",
  "repair",
  "celebrate",
]);

/**
 * Whether an unasked offer of ours may ride this turn, from the turn's own read, with nothing else
 * read: cheap, so an offer asks it before anything it would have to read.
 */
export function offerMayRide(turn: TurnRead): boolean {
  if (turn.dangerRead !== true || turn.referred === true) return false;
  if (!provenLight(turn)) return false;
  return turn.eqMode !== undefined && !theirs.has(turn.eqMode);
}

/**
 * The same answer as the reply is about to go, with the hold read fresh (PSV7): a read late for the
 * reply's note has landed by then and may have started the hold after grave news, and a hold that
 * cannot be read holds. An offer asks it last, after everything cheaper.
 */
export async function offerMayRideNow(
  turn: TurnRead,
  userId: string
): Promise<boolean> {
  return offerMayRide(turn) && !(await offersWait(turn, userId));
}
