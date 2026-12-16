/**
 * A row's kept words as a test plants them (the cold check on batch 7b, decision PRG255): in code
 * that ships, only `storedOf` makes kept words, of words checked by class, and a column's own read;
 * a test that plants a row as a store would have read it back writes its JSON here, checked against
 * the row's own schema first, so no shape a row cannot keep is planted. Tests alone import this.
 */
import { storedWordsSchema } from "@core/control-plane/registry/pieces";
import type {
  KeptWords,
  StoredPiece,
} from "@core/control-plane/registry/pieces";
import type { ErrandPlan, errandPlanSchema } from "@core/errands/model";
import { z } from "zod";

/** Pieces as a row keeps them: one at least, or none for a field a job's end cleared. */
const plantedSchema = z.union([z.tuple([]), storedWordsSchema]);

/** A row's JSON, as kept words, for a test that plants the row or reads one back raw. */
export function plantedWords(json: readonly StoredPiece[]): KeptWords {
  const read = plantedSchema.parse(json);
  // SAFETY: a test's own planting, read through the row's schema first; kept words are, at run
  // time, the very JSON a row keeps.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- A test plants a row as its store reads it back.
  return read as unknown as KeptWords;
}

/** An errand's plan as its row keeps it, read back raw and parsed, as its store reads it (PRG255). */
export function plantedPlan(
  plan: z.infer<typeof errandPlanSchema>
): ErrandPlan {
  return {
    ...plan,
    asked: plantedWords(plan.asked),
    told: plantedWords(plan.told),
    partsTold: plan.partsTold?.map((told) => plantedWords(told)),
  };
}
