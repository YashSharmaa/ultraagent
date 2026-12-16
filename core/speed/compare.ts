/**
 * Before and after, read with intervals (decision SPD8). Each arm's p50 and p90 with the
 * distribution-free order-statistic interval (`readQuantile`), and the difference of the two arms'
 * quantiles with a percentile bootstrap: each arm resampled on its own, 2,000 times, from a seeded
 * generator so a report reads the same each time it is made from the same samples.
 */
import { quantileOf, readQuantile } from "./latency";
import type { QuantileReading } from "./latency";

/** Mulberry32: small, seeded, and enough for resampling. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Plain interpolated quantile with no floor, for a bootstrap's inner loop. */
function rawQuantile(sorted: readonly number[], q: number) {
  const rank = q * (sorted.length - 1);
  const below = Math.floor(rank);
  const low = sorted[below] ?? 0;
  const high = sorted[Math.min(sorted.length - 1, below + 1)] ?? low;
  return low + (rank - below) * (high - low);
}

export interface QuantileDifference {
  readonly q: number;
  /** after − before, as point estimates; negative is faster. */
  readonly difference: number | undefined;
  readonly low: number | undefined;
  readonly high: number | undefined;
}

export function quantileDifference(
  before: readonly number[],
  after: readonly number[],
  q: number,
  input: { readonly rounds?: number; readonly seed?: number } = {}
): QuantileDifference {
  const a = quantileOf(before, q);
  const b = quantileOf(after, q);
  if (a === undefined || b === undefined) {
    return { q, difference: undefined, low: undefined, high: undefined };
  }
  const rounds = input.rounds ?? 2000;
  const random = seeded(input.seed ?? 20_261_114);
  const draws: number[] = [];
  const resample = (values: readonly number[]) =>
    Array.from(
      { length: values.length },
      () => values[Math.floor(random() * values.length)] ?? 0
    ).toSorted((x, y) => x - y);
  for (let round = 0; round < rounds; round += 1) {
    draws.push(
      rawQuantile(resample(after), q) - rawQuantile(resample(before), q)
    );
  }
  draws.sort((x, y) => x - y);
  return {
    q,
    difference: b - a,
    low: rawQuantile(draws, 0.025),
    high: rawQuantile(draws, 0.975),
  };
}

export interface ArmReading {
  readonly n: number;
  readonly p50: QuantileReading;
  readonly p90: QuantileReading;
}

export function readArm(values: readonly number[]): ArmReading {
  return {
    n: values.length,
    p50: readQuantile(values, 0.5),
    p90: readQuantile(values, 0.9),
  };
}

function rounded(value: number | undefined) {
  return value === undefined ? "?" : Math.round(value).toLocaleString("en-US");
}

/** One quantile as a report prints it: "1,234 [1,100–1,400] n=20", or why there is none. */
export function shownQuantile(reading: QuantileReading) {
  if (reading.value === undefined) return `too few (n=${String(reading.n)})`;
  return `${rounded(reading.value)} [${rounded(reading.low)}–${rounded(reading.high)}] n=${String(reading.n)}`;
}
