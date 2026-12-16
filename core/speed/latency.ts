/**
 * Live latency per provider, counters only (decision SPD6). Each sample is a time and three
 * durations: to the response's headers, to its first token, and to its end. Nothing a call said is
 * ever recorded here, so the book can be fed by content-free probes and by real calls alike.
 *
 * A quantile is read as production reads one (`sampleQuantile`'s interpolation and `quantileFloor`'s
 * floors, 20 samples for a p90), with a distribution-free 95% interval from the order statistics: the ranks
 * whose binomial coverage of the quantile is at least 95%, which needs no assumption about the
 * shape of the latency distribution.
 */
import { binomialCdf, wilsonInterval } from "@core/telemetry/binomial";
import { quantileFloor } from "@core/telemetry/histogram";

export type LatencyMetric = "headersMs" | "firstTokenMs" | "totalMs";

export interface LatencySample {
  readonly at: number;
  readonly ok: boolean;
  readonly headersMs?: number | undefined;
  readonly firstTokenMs?: number | undefined;
  readonly totalMs?: number | undefined;
}

export interface QuantileReading {
  readonly n: number;
  readonly value: number | undefined;
  /** 95% distribution-free interval; an end is undefined when n is too small to reach it. */
  readonly low: number | undefined;
  readonly high: number | undefined;
}

/** A quantile of a sample, interpolated as production reads one; undefined below the floor. */
export function quantileOf(values: readonly number[], q: number) {
  if (values.length === 0 || values.length < quantileFloor(q)) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  const rank = Math.min(1, Math.max(0, q)) * (sorted.length - 1);
  const below = Math.floor(rank);
  const low = sorted[below] ?? 0;
  const high = sorted[Math.min(sorted.length - 1, below + 1)] ?? low;
  return low + (rank - below) * (high - low);
}

/**
 * The order-statistic interval for a quantile: the widest-inside ranks l and u (1-based) with
 * P(B < l) ≤ α/2 and P(B ≥ u) ≤ α/2 for B ~ Bin(n, q), so [x(l), x(u)] covers it at 1 − α.
 */
export function quantileInterval(
  values: readonly number[],
  q: number,
  alpha = 0.05
) {
  const n = values.length;
  if (n === 0) return { low: undefined, high: undefined } as const;
  const sorted = values.toSorted((a, b) => a - b);
  let lowRank: number | undefined;
  for (let rank = n; rank >= 1; rank -= 1) {
    if (binomialCdf(rank - 1, n, q) <= alpha / 2) {
      lowRank = rank;
      break;
    }
  }
  let highRank: number | undefined;
  for (let rank = 1; rank <= n; rank += 1) {
    if (1 - binomialCdf(rank - 1, n, q) <= alpha / 2) {
      highRank = rank;
      break;
    }
  }
  return {
    low: lowRank === undefined ? undefined : sorted[lowRank - 1],
    high: highRank === undefined ? undefined : sorted[highRank - 1],
  };
}

export function readQuantile(
  values: readonly number[],
  q: number
): QuantileReading {
  const interval = quantileInterval(values, q);
  return { n: values.length, value: quantileOf(values, q), ...interval };
}

/** A provider's recent latency, kept on an instance the composition root owns. */
export class LatencyBook {
  readonly #samples = new Map<string, LatencySample[]>();
  readonly #windowMs: number;
  readonly #max: number;

  constructor(input: { readonly windowMinutes: number; readonly max: number }) {
    this.#windowMs = input.windowMinutes * 60_000;
    this.#max = input.max;
  }

  record(target: string, sample: LatencySample) {
    const list = this.#samples.get(target) ?? [];
    list.push(sample);
    if (list.length > this.#max) list.splice(0, list.length - this.#max);
    this.#samples.set(target, list);
  }

  /** Samples inside the window, newest last. */
  recent(target: string, now: number) {
    return (this.#samples.get(target) ?? []).filter(
      ({ at }) => now - at <= this.#windowMs
    );
  }

  targets() {
    return [...this.#samples.keys()];
  }

  quantile(
    target: string,
    metric: LatencyMetric,
    q: number,
    now: number
  ): QuantileReading {
    const values = this.recent(target, now).flatMap((sample) => {
      const value = sample[metric];
      return sample.ok && value !== undefined ? [value] : [];
    });
    return readQuantile(values, q);
  }

  /**
   * The share of calls whose metric came within `ms`, a failed call counting as a miss, with its
   * Wilson 95% interval. This is what the router weighs: the chance of answering inside the target.
   */
  within(target: string, metric: LatencyMetric, ms: number, now: number) {
    const recent = this.recent(target, now);
    const good = recent.filter((sample) => {
      const value = sample[metric];
      return sample.ok && value !== undefined && value <= ms;
    }).length;
    const interval = wilsonInterval(good, recent.length);
    return { n: recent.length, good, ...interval };
  }
}
