/**
 * The warmth hold (decision EQ19; the EQ round's plan, section 5.2). After any crisis referral,
 * clear or gentle, and after grave news in someone's own life, unasked warmth waits seven days:
 * no follow-up nobody asked for, no "Coming up" or "Just happened" in recall, no moment question
 * in the later hello, no `play`, and no emoji on `celebrate`. A pause runs an hour and is then
 * cleared, and `recent_hard_news` reads only the last day, so neither could carry this.
 *
 * Two times feed it, and neither says why: the newest referral across all their conversations,
 * read from the referral's own message, and `warmthHeldUntil` on the person, which a grave turn
 * sets and the sweep clears once it has passed. A check-in they asked for follows its own rows in
 * section 3.2, not this. Pure: the reads are `db/services/warmth-hold.ts`.
 */

const dayMs = 24 * 60 * 60 * 1000;

/** How long unasked warmth waits. Shorter only with a clinician's view (EQ19). */
export const warmthHoldMs = 7 * dayMs;

/** Whether unasked warmth waits now, and until when. `until` is epoch ms, set while it holds. */
export interface WarmthHold {
  readonly held: boolean;
  readonly until?: number | undefined;
}

/**
 * The hold, from its two times. Epoch ms throughout. The later of the two ends it, so a grave
 * turn days after a referral, or a referral days after a grave turn, keeps it running.
 */
export function warmthHoldOf(input: {
  /** The newest referral they were sent, across every conversation of theirs. */
  readonly lastReferralAt?: number | undefined;
  /** What a grave turn in their own life set on them. */
  readonly heldUntil?: number | undefined;
  readonly now: number;
}): WarmthHold {
  const ends = [
    input.lastReferralAt === undefined
      ? undefined
      : input.lastReferralAt + warmthHoldMs,
    input.heldUntil,
  ].filter((end): end is number => end !== undefined && Number.isFinite(end));
  const until = ends.length === 0 ? undefined : Math.max(...ends);
  return until !== undefined && until > input.now
    ? { held: true, until }
    : { held: false };
}

/** Where a hold a grave turn starts now ends. */
export function warmthHeldUntilFrom(now: number) {
  return now + warmthHoldMs;
}
