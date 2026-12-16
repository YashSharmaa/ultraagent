/**
 * A chain's words as its store keeps them (`createChain`; the cold check on batch 7b's fixes, R2),
 * for a test that words a leg as the conductor does: the plan's words framed as `plan_errand` frames
 * the model's (`modelPlanWords`), and their request as theirs, each kept by its pieces and read back
 * through the store's own reader (`stepWordsOf`), so what a test words a leg from is what a chain's
 * row holds. Tests alone import this.
 */
import { modelPlanWords } from "@agent/lib/errands/plan-words";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import {
  isSeedPiece,
  nothingKept,
  storedOf,
} from "@core/control-plane/registry/pieces";
import type { ChainPlan } from "@core/errands/plan";
import { stepWordsOf } from "@db/services/chains";

/** A step's words, its place from 1, as the conductor reads them off its chain's rows. */
export function keptLegWords(
  plan: ChainPlan,
  place: number,
  request: string | null
) {
  const words = modelPlanWords(plan);
  const step = words.steps[place - 1];
  if (step === undefined) throw new Error(`No step ${String(place)}.`);
  const read = stepWordsOf(
    {
      asked:
        request === null || request === ""
          ? nothingKept()
          : storedOf([{ framed: framedFromPerson(request), read: "turn" }]),
      named: storedOf([{ framed: words.label, read: "plan" }]),
    },
    {
      named: storedOf([{ framed: step.label, read: "plan" }]),
      assigned:
        step.told === undefined
          ? nothingKept()
          : storedOf([{ framed: step.told, read: "plan" }]),
      address:
        step.address === undefined
          ? nothingKept()
          : storedOf([{ framed: step.address, read: "plan" }]),
      site:
        step.site === undefined
          ? nothingKept()
          : storedOf([{ framed: step.site, read: "plan" }]),
    }
  );
  if (read.outcome !== "read") {
    throw new Error("A chain's words did not read back.");
  }
  // A leg is worded by the model's own words, as the conductor's `startLeg` reads them: a seed in
  // their place, a plan built in code's, starts no leg (PRG288).
  const { planLabel, stepLabel, told } = read;
  if (
    isSeedPiece(planLabel) ||
    isSeedPiece(stepLabel) ||
    (told !== undefined && isSeedPiece(told))
  ) {
    throw new Error("A leg's words are the model's own.");
  }
  return { ...read, planLabel, stepLabel, told };
}
