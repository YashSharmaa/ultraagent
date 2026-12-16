/**
 * Requirement R6's properties, on seeded random data so a failure can be replayed: merging is
 * the same in any order, a coarser scale loses no count, and a quantile from the buckets is
 * within 4.5% of the exact `percentile_cont` over the same values.
 */
import { describe, expect, it } from "vitest";
import {
  bucketBounds,
  bucketOf,
  defaultScale,
  downscale,
  emptyHistogram,
  flooredQuantile,
  histogramOf,
  maxBuckets,
  merge,
  mergeAll,
  quantile,
  record,
  totalCount,
} from "../histogram";
import type { Histogram } from "../histogram";

/** mulberry32: small, seeded, and good enough to scatter test values. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Log-normal, by Box and Muller: the shape a latency has. */
function logNormal(random: () => number, mu: number, sigma: number) {
  const u = Math.max(random(), Number.MIN_VALUE);
  const v = random();
  const normal = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return Math.exp(mu + sigma * normal);
}

/** Postgres's `percentile_cont`: interpolated between the two values either side of the rank. */
function percentileCont(sorted: readonly number[], q: number) {
  const rank = q * (sorted.length - 1);
  const below = Math.floor(rank);
  const low = sorted[below] ?? 0;
  const high = sorted[Math.min(sorted.length - 1, below + 1)] ?? low;
  return low + (rank - below) * (high - low);
}

function randomHistogram(random: () => number, scale = defaultScale) {
  const size = 1 + Math.floor(random() * 200);
  const values = Array.from({ length: size }, () =>
    random() < 0.05 ? 0 : logNormal(random, random() * 8, 0.3 + random() * 2)
  );
  return histogramOf(values, scale);
}

describe("buckets", () => {
  it("puts every value inside its own bucket, the upper bound included", () => {
    const random = seeded(1);
    for (let i = 0; i < 5000; i += 1) {
      const value = 10 ** (random() * 20 - 8);
      const index = bucketOf(value);
      const { lower, upper } = bucketBounds(index);
      // A whisker of floating-point slack at a boundary, never a whole bucket.
      expect(value).toBeGreaterThan(lower * (1 - 1e-12));
      expect(value).toBeLessThanOrEqual(upper * (1 + 1e-12));
    }
  });

  it("is about 9% wide at the default scale", () => {
    const { lower, upper } = bucketBounds(bucketOf(1000));
    expect(upper / lower).toBeCloseTo(2 ** (1 / 8), 10);
    expect(upper / lower - 1).toBeLessThan(0.091);
  });

  it("counts zero and below in the zero bucket, and leaves out what is not a number", () => {
    const histogram = histogramOf([0, -3, 5, Number.NaN, Infinity]);
    expect(histogram.zero).toBe(2);
    expect(totalCount(histogram)).toBe(3);
  });

  it("never holds more than the bucket limit, whatever the range", () => {
    const histogram = histogramOf([1e-9, 1, 1e9, 1e15]);
    expect(histogram.counts.length).toBeLessThanOrEqual(maxBuckets);
    expect(totalCount(histogram)).toBe(4);
    expect(histogram.scale).toBeLessThan(defaultScale);
  });
});

describe("merging", () => {
  it("gives the same histogram in any order", () => {
    const random = seeded(2);
    for (let round = 0; round < 200; round += 1) {
      const a = randomHistogram(random, 3 - Math.floor(random() * 3));
      const b = randomHistogram(random, 3 - Math.floor(random() * 3));
      const c = randomHistogram(random);
      expect(merge(a, b)).toEqual(merge(b, a));
      expect(merge(merge(a, b), c)).toEqual(merge(a, merge(b, c)));
      expect(mergeAll([c, a, b])).toEqual(mergeAll([a, b, c]));
    }
  });

  it("adds up every count", () => {
    const random = seeded(3);
    for (let round = 0; round < 100; round += 1) {
      const a = randomHistogram(random);
      const b = randomHistogram(random);
      expect(totalCount(merge(a, b))).toBe(totalCount(a) + totalCount(b));
    }
  });

  it("splitting the values any way and merging the parts gives the whole", () => {
    const random = seeded(4);
    const values = Array.from({ length: 3000 }, () =>
      logNormal(random, 6, 1.2)
    );
    const whole = histogramOf(values);
    const parts: Histogram[] = [];
    for (let start = 0; start < values.length;) {
      const size = 1 + Math.floor(random() * 400);
      parts.push(histogramOf(values.slice(start, start + size)));
      start += size;
    }
    parts.reverse();
    expect(mergeAll(parts)).toEqual(whole);
  });

  it("an empty histogram changes nothing", () => {
    const random = seeded(5);
    const a = randomHistogram(random);
    expect(merge(a, emptyHistogram())).toEqual(a);
    expect(record(emptyHistogram(), 12).counts).toEqual([1]);
  });
});

describe("a coarser scale", () => {
  it("loses no count, and two steps are one step of both", () => {
    const random = seeded(6);
    for (let round = 0; round < 100; round += 1) {
      const histogram = randomHistogram(random);
      const once = downscale(histogram, 1);
      expect(totalCount(once)).toBe(totalCount(histogram));
      expect(downscale(once, 2)).toEqual(downscale(histogram, 3));
    }
  });

  it("commutes with merging, at whichever scale the wider of the two needs", () => {
    const random = seeded(7);
    for (let round = 0; round < 100; round += 1) {
      const a = randomHistogram(random);
      const b = randomHistogram(random);
      const coarseFirst = merge(downscale(a, 2), downscale(b, 2));
      const mergedFirst = merge(a, b);
      const scale = Math.min(coarseFirst.scale, mergedFirst.scale);
      expect(downscale(coarseFirst, coarseFirst.scale - scale)).toEqual(
        downscale(mergedFirst, mergedFirst.scale - scale)
      );
    }
  });

  it("keeps each value inside its coarser bucket", () => {
    const value = 1234.5;
    const histogram = downscale(histogramOf([value]), 3);
    const { lower, upper } = bucketBounds(histogram.offset, histogram.scale);
    expect(value).toBeGreaterThan(lower);
    expect(value).toBeLessThanOrEqual(upper);
  });
});

describe("quantiles", () => {
  it("are within 4.5% of percentile_cont on 10,000 log-normal samples", () => {
    for (const [seed, mu, sigma] of [
      [8, Math.log(800), 0.9],
      [9, Math.log(40), 1.6],
      [10, Math.log(5000), 0.4],
    ] as const) {
      const random = seeded(seed);
      const values = Array.from({ length: 10_000 }, () =>
        logNormal(random, mu, sigma)
      );
      const sorted = values.toSorted((a, b) => a - b);
      const histogram = histogramOf(values);
      const bounds = { min: sorted[0], max: sorted.at(-1) };
      for (const q of [0.5, 0.9, 0.95, 0.99]) {
        const exact = percentileCont(sorted, q);
        const estimate = quantile(histogram, q, bounds) ?? Number.NaN;
        expect(Math.abs(estimate - exact) / exact).toBeLessThan(0.045);
      }
    }
  });

  it("answers the ends exactly when it knows them", () => {
    const histogram = histogramOf([3, 7, 11]);
    expect(quantile(histogram, 0, { min: 3, max: 11 })).toBe(3);
    expect(quantile(histogram, 1, { min: 3, max: 11 })).toBe(11);
    const middle = quantile(histogram, 0.5, { min: 3, max: 11 }) ?? 0;
    expect(Math.abs(middle - 7) / 7).toBeLessThan(0.045);
  });

  it("has no answer for nothing, which is not zero", () => {
    expect(quantile(emptyHistogram(), 0.5)).toBeUndefined();
    expect(quantile(histogramOf([0, 0]), 0.5)).toBe(0);
  });

  it("says too few under 20 samples for a p90 and 100 for a p99", () => {
    const nineteen = histogramOf(Array.from({ length: 19 }, (_, i) => i + 1));
    expect(flooredQuantile(nineteen, 0.9)).toBeUndefined();
    expect(flooredQuantile(nineteen, 0.5)).toBeDefined();
    const ninetyNine = histogramOf(Array.from({ length: 99 }, (_, i) => i + 1));
    expect(flooredQuantile(ninetyNine, 0.9)).toBeDefined();
    expect(flooredQuantile(ninetyNine, 0.99)).toBeUndefined();
    expect(
      flooredQuantile(record(ninetyNine, 100), 0.99, { max: 100 })
    ).toBeDefined();
  });

  it("reads the same from a merged histogram as from all the values at once", () => {
    const random = seeded(11);
    const first = Array.from({ length: 4000 }, () => logNormal(random, 5, 1));
    const second = Array.from({ length: 6000 }, () => logNormal(random, 6, 1));
    const merged = merge(histogramOf(first), histogramOf(second));
    const whole = histogramOf([...first, ...second]);
    for (const q of [0.5, 0.9, 0.99]) {
      expect(quantile(merged, q)).toBe(quantile(whole, q));
    }
  });
});
