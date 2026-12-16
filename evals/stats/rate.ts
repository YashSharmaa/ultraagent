/**
 * Every printed rate with its count and exact interval (EVAL-PRINTERS, decision GA3), shared by the
 * guard, crisis, decide, judge and route evals (moved here from `evals/guard/run.ts`, decision BY6).
 */
import { cleanRunBound, exactInterval } from "./binomial";

/**
 * A rate with its sample, and how far off it could be at 95%, because small samples lie. The
 * interval is exact (Clopper and Pearson), which never claims more than the sample holds; Wilson's
 * covers only about 83% at 2 of 3 (evaluation-science ES8). Where every row went one way it is the
 * exact one-sided bound instead: "3 of 3" is at least 36.8%, and "0 of 59" at most 5.0%.
 */
export function rate(hits: number, total: number) {
  const share = total === 0 ? 0 : hits / total;
  if (total === 0) {
    return { hits, total, share, low: 0, high: 1, bound: "none" as const };
  }
  if (hits === total) {
    const low = cleanRunBound(total);
    return { hits, total, share, low, high: 1, bound: "at_least" as const };
  }
  if (hits === 0) {
    const high = 1 - cleanRunBound(total);
    return { hits, total, share, low: 0, high, bound: "at_most" as const };
  }
  const { low, high } = exactInterval(hits, total);
  return { hits, total, share, low, high, bound: "between" as const };
}

function percent(value: number) {
  return `${(value * 100).toFixed(1)}%`;
}

export function shown(result: ReturnType<typeof rate>) {
  const counted = `${String(result.hits)} of ${String(result.total)}`;
  if (result.bound === "none") return `${counted} (nothing to count)`;
  if (result.bound === "at_least") {
    return `${counted} (${percent(result.share)}, at least ${percent(result.low)}: the exact one-sided 95% interval)`;
  }
  if (result.bound === "at_most") {
    return `${counted} (${percent(result.share)}, at most ${percent(result.high)}: the exact one-sided 95% interval)`;
  }
  return `${counted} (${percent(result.share)}, exact 95% interval ${percent(result.low)} to ${percent(result.high)})`;
}
