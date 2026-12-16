/**
 * The exact binomial arithmetic the evals' printers use (EVAL-PRINTERS). It lives in
 * `core/telemetry/binomial.ts`, where the speed certificate reads the same tails (SPEED-CERT,
 * decision SS1), so one statistic has one owner and the two can never disagree.
 */
export {
  binomialAtLeast,
  binomialCdf,
  binomialPmf,
  cleanRunBound,
  exactInterval,
  wilsonInterval,
} from "@core/telemetry/binomial";
