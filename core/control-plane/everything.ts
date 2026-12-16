/**
 * Who gets everything (the founders, 2026-11-24, decisions FD2 and CBT1): "every user gets
 * everything founders get". A tester the founders accept from the waitlist stands where the
 * founders stand, at `internal` (the founders' answer (a)), so FD1's overlay, the vendor
 * exceptions that key on a market's standing and every feature added later reach them the day they
 * reach the founders. One rule, and nothing to list.
 *
 * What still differs (answer (b)) is the few reads of `internal` that relax a protection for the
 * founders, or that are the founders' own: those ask `foundersOnly`, which needs the person to be
 * one INTERNAL_SUBJECTS lists, so abuse and safety handling stay on for a tester.
 * `tests/control-plane/status-reads.test.ts` fails on any other read of `internal` it does not
 * name, so a new relaxation has to choose. Pure.
 */

/**
 * Whether this person is a founder, or how to find out: asked only where the market stands at
 * `internal`, so nothing about the person is read anywhere else.
 */
export type FounderCheck = boolean | (() => boolean);

/** Whether a relaxation the founders have at `internal` applies to this person: theirs alone. */
export function foundersOnly(
  status: string | undefined,
  founder: FounderCheck
) {
  return (
    status === "internal" &&
    (founder === true || (founder !== false && founder()))
  );
}
