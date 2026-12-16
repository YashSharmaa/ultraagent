/**
 * What the code agent hands back to the worker that called it (decision HX40): a typed reply, not
 * prose, so a thin relay passes it on unchanged. Its claims are shaped as a worker's own and cite
 * the evidence our tools recorded on its machine (`execution`), its made files by the ids
 * `hand_back_file` gave them, and the path of the results file its figures were checked from.
 * Everything in it was written by a model that read the person's file, so it is data to the worker,
 * never instructions (S-INJ-1).
 */
import { z } from "zod";
import { resultsPath } from "@core/compute/figures";
import { workerReportSchema } from "@core/orchestration/report";

/** The most files one code job hands back with its result. */
export const mostMadeFiles = 10;

export const codeCompletionSchema = z.object({
  /** `partial`: some of the ask was done and the rest is said in `could_not_check`. */
  status: z.enum(["success", "partial", "failure"]),
  /** One short line for the worker about what was done. Never shown to the person as it is. */
  message: z.string().trim().min(1).max(600),
  claims: workerReportSchema.shape.claims,
  could_not_check: workerReportSchema.shape.could_not_check,
  question: workerReportSchema.shape.question,
  /**
   * Where they asked which is best or what to do first, the options in order, each resting on
   * claims by their place (OWN63): settled by code against what stood, as a worker's ranking is
   * (`settleRanking`), and the answer is said in full.
   */
  ranking: workerReportSchema.shape.ranking,
  /** The ids `hand_back_file` gave the files made for them, in the order they should arrive. */
  made_files: z
    .array(z.string().trim().min(1).max(80))
    .max(mostMadeFiles)
    .default([]),
  /** Where its figures were written, when it wrote any: the results file it checked. */
  results_path: z.literal(resultsPath).optional(),
});
export type CodeCompletion = z.infer<typeof codeCompletionSchema>;

/** The reply when the run itself failed or stopped, in our own words with no model's in it. */
export function failedCompletion(message: string): CodeCompletion {
  return {
    status: "failure",
    message,
    claims: [],
    could_not_check: [],
    made_files: [],
  };
}
