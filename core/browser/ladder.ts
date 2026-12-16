/**
 * The press ladder (wave 3c L), as the worker reads it. How a press gets to its element, gentlest
 * way first, with a fixed number of rungs:
 * - `dom`: the element's own action through its selector, after every readiness check (visible,
 *   enabled, steady, nothing on top). Most presses end here.
 * - `input`: trusted protocol input at the middle of the node, found by the node itself through
 *   the pierced document, so it reaches inside a closed shadow root, after scrolling it into view
 *   and checking that the middle hits it.
 * - `point`: a click at a point on its rendered box that hits it, for one whose middle is covered
 *   or is a gap.
 *
 * The climbing rule is part of the port's contract (`nextRung` in `core/ports/browser.ts`), so every
 * adapter climbs alike: a rung is climbed only when the one before sent nothing, and once any may
 * have delivered the press the ladder stops, whatever the page then shows. Each rung is one click
 * at one point: no path, no jitter, no pause shaped like a person's.
 *
 * The idea is a reference coding harness's input ladder (its ladder.rs, which also climbs only on a refuted rung); nothing is copied.
 */
import { mayHaveDelivered, nextRung } from "@core/ports/browser";
import type { RungOutcome, RungTried } from "@core/ports/browser";

export { maxRungs, nextRung } from "@core/ports/browser";

/** The rung that delivered the press, when one may have. */
export function deliveredBy(tried: readonly RungTried[]) {
  return tried.find(({ outcome }) => mayHaveDelivered(outcome))?.rung;
}

/**
 * A code for the trace, with no page content: `dom`, `dom.unreachable:input`. It is a telemetry
 * code (a span's `stage`), so the rungs are joined by `:`; a `>` is no code, and the hub dropped
 * every press that climbed and counted it as a leak, which pages AL8 (decision B4X).
 */
export function ladderCode(tried: readonly RungTried[]) {
  return tried
    .map(({ rung, outcome }) =>
      mayHaveDelivered(outcome) ? rung : `${rung}.${outcome}`
    )
    .join(":");
}

/** Every way a rung can go. */
const rungOutcomes = [
  "delivered",
  "unknown",
  "unreachable",
  "not-ready",
  "covered",
] as const satisfies readonly RungOutcome[];

/** Every ladder the climbing rule allows from here, this one and each it can climb on to. */
function laddersFrom(
  tried: readonly RungTried[]
): readonly (readonly RungTried[])[] {
  const rung = nextRung(tried);
  if (rung === undefined) return [tried];
  return [
    tried,
    ...rungOutcomes.flatMap((outcome) =>
      laddersFrom([...tried, { rung, outcome }])
    ),
  ];
}

/**
 * Every code `ladderCode` can write, for the span's closed list (`spanStageNames`): each ladder the
 * climbing rule (`nextRung`) allows, and each one cut short by an adapter on the way.
 */
export const ladderCodes: readonly string[] = [
  ...new Set(
    laddersFrom([])
      .filter((tried) => tried.length > 0)
      .map((tried) => ladderCode(tried))
  ),
];
