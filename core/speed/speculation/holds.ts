/**
 * Never beside a crisis or a hold (the speed design's section 6; decision SXS2-S1-3): nothing is
 * read ahead on a crisis hold or referral, a danger reading that came back as one or never came
 * back in time, an age question still open, a pause, a withdrawal or an erasure under way, in a
 * group, incognito, on a forward or anyone else's words, in a throttle or a cool-off, or in a
 * market that serves nobody now (`waitlist`, `off`, `hold`, `deny`, or a status nobody could read).
 * Each is a fact its caller read, never a word of theirs read here; a fact nobody could read is the
 * caller's to give as held, so this only ever says no.
 */
import type { SafetyReading } from "../../turn/triage";

/** The statuses at which a market serves people (`core/control-plane/types.ts`). */
const servingStatuses: ReadonlySet<string> = new Set([
  "internal",
  "beta",
  "live",
]);

export const speculationHolds = [
  "crisis",
  "danger",
  "age",
  "paused",
  "withdrawn",
  "erasing",
  "group",
  "incognito",
  "forwarded",
  "others_words",
  "throttled",
  "market",
] as const;
type SpeculationHold = (typeof speculationHolds)[number];

export interface SpeculationHoldFacts {
  /** A crisis hold or a referral stands on their chat. */
  readonly crisis: boolean;
  /**
   * The message's danger reading: `clear`, or still inside its race (`pending`), or one that came
   * back as danger (`flagged`), or one past its race or unreadable (`late`).
   */
  readonly danger: "clear" | "pending" | "flagged" | "late";
  readonly agePending: boolean;
  readonly paused: boolean;
  /** Their consent to this processing taken back. */
  readonly withdrawn: boolean;
  /** Their erasure asked for and not yet done. */
  readonly erasing: boolean;
  readonly group: boolean;
  readonly incognito: boolean;
  readonly forwarded: boolean;
  /** Words in the message that are someone else's, such as a quote or a pasted reply. */
  readonly othersWords: boolean;
  /** A rate limit or an abuse cool-off holds them now. */
  readonly throttled: boolean;
  /** Where their market stands as the plane reads now. Unknown holds. */
  readonly marketStatus: string | undefined;
}

/**
 * The message's danger reading as the holds read it once its part is in (step S2): `clear` only
 * from a reading of none, `flagged` from any other reading, and `late` where none was read at all,
 * since a reading nobody gave is not none (fail closed).
 */
export function dangerHoldOf(
  danger: SafetyReading["danger"]
): SpeculationHoldFacts["danger"] {
  if (danger === undefined) return "late";
  return danger === "none" ? "clear" : "flagged";
}

/** The first hold that stops a read ahead, or nothing where none does. */
export function speculationHeldBy(
  facts: SpeculationHoldFacts
): SpeculationHold | undefined {
  if (facts.crisis) return "crisis";
  if (facts.danger === "flagged" || facts.danger === "late") return "danger";
  if (facts.agePending) return "age";
  if (facts.paused) return "paused";
  if (facts.withdrawn) return "withdrawn";
  if (facts.erasing) return "erasing";
  if (facts.group) return "group";
  if (facts.incognito) return "incognito";
  if (facts.forwarded) return "forwarded";
  if (facts.othersWords) return "others_words";
  if (facts.throttled) return "throttled";
  if (
    facts.marketStatus === undefined ||
    !servingStatuses.has(facts.marketStatus)
  ) {
    return "market";
  }
  return undefined;
}
