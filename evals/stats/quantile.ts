/**
 * A percentile of an eval's own sample, by production's definition and floors: the interpolation
 * `core/telemetry/histogram.ts` reads a histogram with, and nothing below the floor production
 * holds a figure to (`quantileFloor`: 20 samples for a p90 or a p95, 100 for a p99). Below it the
 * answer is undefined, and a report prints "too few". The old reading, `values[floor(n × q)]`, made
 * a "p95" the largest value for n ≤ 20, which sits at or below the true p95 only 0.95ⁿ of the time:
 * 59.9% at n = 10 (evaluation-science ES8).
 */
import { quantileFloor } from "@core/telemetry/histogram";

export function sampleQuantile(values: readonly number[], q: number) {
  if (values.length === 0 || values.length < quantileFloor(q)) return undefined;
  const sorted = values.toSorted((left, right) => left - right);
  const rank = Math.min(1, Math.max(0, q)) * (sorted.length - 1);
  const below = Math.floor(rank);
  const low = sorted[below] ?? 0;
  const high = sorted[Math.min(sorted.length - 1, below + 1)] ?? low;
  return low + (rank - below) * (high - low);
}

/** A percentile as a report prints it, or why there is none. */
export function quantileShown(value: number | undefined, n: number) {
  return value === undefined
    ? `too few (n=${String(n)})`
    : String(Math.round(value));
}

/** P(B <= k) for B ~ Binomial(n, p). */
function binomialCdf(k: number, n: number, p: number) {
  let term = (1 - p) ** n;
  let sum = 0;
  for (let at = 0; at <= k; at += 1) {
    sum += term;
    term *= ((n - at) / (at + 1)) * (p / (1 - p));
  }
  return Math.min(1, sum);
}

/**
 * A distribution-free interval for a percentile from the sample's own order statistics: each bound
 * holds one-sided at `level`, so the pair is a `2 × level − 1` interval (90% at the default). A
 * bound the sample is too small for is undefined: a p90's upper bound needs 29 runs, which is
 * where `minRunsFor` puts it (decision SS1).
 */
export function quantileInterval(
  values: readonly number[],
  q: number,
  level = 0.95
) {
  const sorted = values.toSorted((left, right) => left - right);
  const n = sorted.length;
  const tail = 1 - level;
  // Lower: the largest l with P(B < l) <= tail, B the count below the true percentile.
  let lower: number | undefined;
  for (let l = n; l >= 1; l -= 1) {
    if (binomialCdf(l - 1, n, q) <= tail) {
      lower = sorted[l - 1];
      break;
    }
  }
  // Upper: the smallest u with P(B >= u) <= tail.
  let upper: number | undefined;
  for (let u = 1; u <= n; u += 1) {
    if (1 - binomialCdf(u - 1, n, q) <= tail) {
      upper = sorted[u - 1];
      break;
    }
  }
  return { lower, upper, n };
}

/** One end of an interval as a report prints it: "?" where there is none. */
function bound(value: number | undefined) {
  return value === undefined ? "?" : String(Math.round(value));
}

/** A percentile with its interval, as a report prints it. */
export function quantileWithInterval(values: readonly number[], q: number) {
  const point = quantileShown(sampleQuantile(values, q), values.length);
  const { lower, upper, n } = quantileInterval(values, q);
  return `${point} [${bound(lower)}, ${bound(upper)}] n=${String(n)}`;
}
