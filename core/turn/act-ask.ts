/**
 * Act, ask or hand off, for one step, from the decision layer's typed chance that the step reads
 * the person right (decision KA2; research round 2026-11-14, item 1). The chance comes from Jev's
 * calibrated probability, never from the language model's own words about its confidence.
 *
 * | the step                                        | its chance and the questions asked     | call      |
 * | pays, books with a fee, cannot be undone, crisis | any                                    | hand_off  |
 * | otherwise                                       | no chance in time, a question fixes it | ask       |
 * | otherwise                                       | no chance in time, nothing would fix it| hand_off  |
 * | otherwise                                       | wrong × cost < right × ask cost        | act       |
 * | otherwise                                       | a question fixes it, under the cap     | ask       |
 * | otherwise                                       | a question fixes it, at the cap        | act, said |
 * | otherwise                                       | no question would fix it               | hand_off  |
 *
 * A hand-off never means the step is dropped: the person decides, through the commit gate's yes
 * for anything that pays or books. The costs and the question cap default to `actAskThresholds`;
 * a caller in `agent/` passes the ones the conformal thresholds file holds
 * (`agent/lib/decisions/thresholds.ts`, decision WVR6), with the field's certified line: a step
 * whose stated chance is under its line never acts on its own, whatever the costs say. Pure.
 */
import { actAskThresholds } from "./questions";

/** What a step does, by how much a wrong one costs to take back. */
export type StepWeight =
  | "light"
  | "reversible"
  | "lasting"
  /** Always the person's: the commit gate asks whatever any reading says. */
  | "pays"
  | "books_with_fee"
  | "irreversible"
  | "crisis";

export type StepCall =
  | { readonly call: "act"; readonly assumed: boolean }
  | { readonly call: "ask" }
  | { readonly call: "hand_off" };

type Weighed = "light" | "reversible" | "lasting";

/** Whether a wrong step of this weight can be priced at all, or is always the person's. */
const weighed = (weight: StepWeight): weight is Weighed =>
  weight === "light" || weight === "reversible" || weight === "lasting";

export interface ActAskThresholds {
  readonly askCost: number;
  readonly wrongCost: Readonly<Record<Weighed, number>>;
  readonly questionsAtMost: number;
}

export function decideStep(
  step: {
    readonly weight: StepWeight;
    /** The decision layer's chance that the reading the step rests on is right; undefined if late. */
    readonly rightChance: number | undefined;
    /** One question to them would settle what the step is unsure of. */
    readonly askFixes: boolean;
    /** Questions already asked in this task. */
    readonly asked: number;
    /**
     * The conformal gate's certified line for this reading, on the decision layer's own stated
     * chance (above 1: nothing certified, so it never acts unasked). Left out, no line applies.
     */
    readonly line?: number | undefined;
    /** The stated chance the line was fitted on, before any market's map. Left out, `rightChance`. */
    readonly statedChance?: number | undefined;
  },
  thresholds: ActAskThresholds = actAskThresholds
): StepCall {
  const { weight } = step;
  if (!weighed(weight)) return { call: "hand_off" };
  const underCap = step.asked < thresholds.questionsAtMost;
  const chance = step.rightChance;
  // A reading that did not come back is not a yes: fail closed.
  if (chance === undefined || !Number.isFinite(chance)) {
    return step.askFixes && underCap ? { call: "ask" } : { call: "hand_off" };
  }
  const right = Math.min(1, Math.max(0, chance));
  const wrongCost = thresholds.wrongCost[weight];
  const stated = step.statedChance ?? chance;
  // Under the certified line the measured bound does not cover acting on it (SX5).
  const belowLine = step.line !== undefined && !(stated >= step.line);
  if (!belowLine && (1 - right) * wrongCost < right * thresholds.askCost) {
    return { call: "act", assumed: false };
  }
  if (!step.askFixes) return { call: "hand_off" };
  // Never a nag: past the cap, the best guess goes ahead and says what it assumed, but only where
  // a line still certifies acting; under it the person decides.
  if (underCap) return { call: "ask" };
  return belowLine ? { call: "hand_off" } : { call: "act", assumed: true };
}
