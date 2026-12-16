/**
 * Each claim a code job's figures held back, counted by why (CH-NUMERAL-CITED, decision CJ2), from
 * the two places the hold runs: the code agent's reply as `run_code` settles it, and the relay's
 * `finish_task`. The false-hold rate is read from these, beside the claims that stood. A reason is
 * a code from the hold's closed list (`judge.held`'s `kind`), never the claim, its number or its
 * figure.
 */
import type { FigureHoldReason } from "@core/compute/figures";
import { traceMetric } from "../messaging/trace";

export function noteFigureHolds(
  market: string | undefined,
  reasons: readonly FigureHoldReason[]
) {
  for (const kind of reasons) traceMetric("judge.held", 1, { market, kind });
}
