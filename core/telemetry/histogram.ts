/**
 * Percentiles that survive being added up (observability plan 3.5, OV2). A percentile can't be
 * averaged: the p95 of two hours is not the mean of their p95s. So every rollup keeps a
 * histogram as well as its count, sum, smallest and largest, and a percentile over any window
 * is read from the histograms merged across it.
 *
 * This is OpenTelemetry's base-2 exponential histogram (the metrics data model's
 * ExponentialHistogram, OTEP 149), written fresh from the specification. At scale `s` the
 * buckets grow by `2^(2^-s)`, and bucket `i` holds the values in `(base^i, base^(i+1)]`. At
 * the default scale of 3 a bucket is about 9% wide, so the middle of a bucket is within about
 * 4.5% of anything in it. Values at or below zero are counted in a zero bucket of their own.
 *
 * Pure: no clock, no state, and every function returns a new histogram.
 */
import { z } from "zod";

/** About 9% per bucket. */
export const defaultScale = 3;

/** The widest a histogram may get before it halves its resolution, as OpenTelemetry's SDKs do. */
export const maxBuckets = 160;

/** Below this, a scale would put every value a duration can take in one bucket. */
const minScale = -10;

export const histogramSchema = z.object({
  scale: z.number().int().min(minScale).max(20),
  /** How many values were at or below zero. */
  zero: z.number().int().nonnegative(),
  /** The index of `counts[0]`. */
  offset: z.number().int(),
  counts: z.array(z.number().int().nonnegative()),
});
export type Histogram = z.infer<typeof histogramSchema>;

export function emptyHistogram(scale = defaultScale): Histogram {
  return { scale, zero: 0, offset: 0, counts: [] };
}

/**
 * The bucket a value above zero falls in at this scale. A value exactly on a boundary belongs
 * to the bucket below it, since a bucket's upper bound is inclusive.
 */
export function bucketOf(value: number, scale = defaultScale) {
  return Math.ceil(Math.log2(value) * 2 ** scale) - 1;
}

/** What bucket `index` holds at this scale: everything above `lower`, up to and with `upper`. */
export function bucketBounds(index: number, scale = defaultScale) {
  const width = 2 ** -scale;
  return {
    lower: 2 ** (index * width),
    upper: 2 ** ((index + 1) * width),
  };
}

/** The bucket's middle on a log scale, which is the closest one value can be to all of it. */
function middleOf(index: number, scale: number) {
  return 2 ** ((index + 0.5) * 2 ** -scale);
}

export function totalCount(histogram: Histogram) {
  return histogram.counts.reduce((sum, count) => sum + count, histogram.zero);
}

/** Drop every empty bucket at either end, so two histograms of the same values are equal. */
function trimmed(histogram: Histogram): Histogram {
  const { counts } = histogram;
  let start = 0;
  while (start < counts.length && counts[start] === 0) start += 1;
  let end = counts.length;
  while (end > start && counts[end - 1] === 0) end -= 1;
  if (start === end) return { ...histogram, offset: 0, counts: [] };
  return {
    ...histogram,
    offset: histogram.offset + start,
    counts: counts.slice(start, end),
  };
}

/**
 * The same values at a coarser scale: each bucket's count joins its parent's, so nothing is
 * lost but resolution. An arithmetic shift floors, which is right for negative indexes too.
 */
export function downscale(histogram: Histogram, by: number): Histogram {
  if (by <= 0 || histogram.counts.length === 0) {
    return { ...histogram, scale: histogram.scale - Math.max(0, by) };
  }
  const offset = histogram.offset >> by;
  const last = (histogram.offset + histogram.counts.length - 1) >> by;
  const counts = Array.from({ length: last - offset + 1 }, () => 0);
  for (const [position, count] of histogram.counts.entries()) {
    const parent = ((histogram.offset + position) >> by) - offset;
    counts[parent] = (counts[parent] ?? 0) + count;
  }
  return trimmed({ ...histogram, scale: histogram.scale - by, offset, counts });
}

/** How far a range of indexes must be halved to fit in `maxBuckets`. */
function shiftToFit(low: number, high: number) {
  let shift = 0;
  while ((high >> shift) - (low >> shift) + 1 > maxBuckets) shift += 1;
  return shift;
}

/** The indexes, at its own scale, that a histogram uses. Undefined when it has none. */
function rangeOf(histogram: Histogram) {
  if (histogram.counts.length === 0) return undefined;
  return {
    low: histogram.offset,
    high: histogram.offset + histogram.counts.length - 1,
  };
}

/**
 * Both, at the finest scale that holds both within `maxBuckets`. The same in any order: the
 * scale chosen is the finest at which the whole union fits, whichever pair came first.
 */
export function merge(a: Histogram, b: Histogram): Histogram {
  let scale = Math.min(a.scale, b.scale);
  let left = downscale(a, a.scale - scale);
  let right = downscale(b, b.scale - scale);
  const leftRange = rangeOf(left);
  const rightRange = rangeOf(right);
  if (leftRange && rightRange) {
    const shift = shiftToFit(
      Math.min(leftRange.low, rightRange.low),
      Math.max(leftRange.high, rightRange.high)
    );
    if (shift > 0) {
      scale -= shift;
      left = downscale(left, shift);
      right = downscale(right, shift);
    }
  }
  const ranges = [rangeOf(left), rangeOf(right)].flatMap((range) =>
    range ? [range] : []
  );
  if (ranges.length === 0) {
    return { scale, zero: left.zero + right.zero, offset: 0, counts: [] };
  }
  const low = Math.min(...ranges.map((range) => range.low));
  const high = Math.max(...ranges.map((range) => range.high));
  const counts = Array.from({ length: high - low + 1 }, () => 0);
  for (const side of [left, right]) {
    for (const [position, count] of side.counts.entries()) {
      const at = side.offset + position - low;
      counts[at] = (counts[at] ?? 0) + count;
    }
  }
  return trimmed({ scale, zero: left.zero + right.zero, offset: low, counts });
}

export function mergeAll(histograms: Iterable<Histogram>): Histogram {
  let merged: Histogram | undefined;
  for (const histogram of histograms) {
    merged = merged ? merge(merged, histogram) : histogram;
  }
  return merged ?? emptyHistogram();
}

/**
 * Values in, one histogram out. A value that is not a finite number says nothing about speed
 * or size, so it is left out, and the caller counts it if it matters.
 */
export function histogramOf(
  values: Iterable<number>,
  scale = defaultScale
): Histogram {
  const byIndex = new Map<number, number>();
  let zero = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value <= 0) {
      zero += 1;
      continue;
    }
    const index = bucketOf(value, scale);
    byIndex.set(index, (byIndex.get(index) ?? 0) + 1);
  }
  if (byIndex.size === 0) return { scale, zero, offset: 0, counts: [] };
  const indexes = [...byIndex.keys()];
  const low = Math.min(...indexes);
  const high = Math.max(...indexes);
  const counts = Array.from({ length: high - low + 1 }, () => 0);
  for (const [index, count] of byIndex) counts[index - low] = count;
  const shift = shiftToFit(low, high);
  return downscale({ scale, zero, offset: low, counts }, shift);
}

/** One value, added. */
export function record(histogram: Histogram, value: number): Histogram {
  return merge(histogram, histogramOf([value], histogram.scale));
}

/** The bucket, by order, that holds the value of this rank (0 is the smallest). */
function valueAtRank(histogram: Histogram, rank: number) {
  if (rank < histogram.zero) return 0;
  let seen = histogram.zero;
  for (const [position, count] of histogram.counts.entries()) {
    seen += count;
    if (rank < seen)
      return middleOf(histogram.offset + position, histogram.scale);
  }
  const last = histogram.counts.length - 1;
  return last < 0 ? 0 : middleOf(histogram.offset + last, histogram.scale);
}

/**
 * The value at quantile `q` (0 to 1), placed as `percentile_cont` places it: between the two
 * values either side of rank `q × (n − 1)`, each read as its bucket's middle. Given the exact
 * smallest and largest, the answer stays between them, and the ends are exact. Undefined for
 * an empty histogram, which is not the same as zero.
 */
export function quantile(
  histogram: Histogram,
  q: number,
  bounds: {
    readonly min?: number | undefined;
    readonly max?: number | undefined;
  } = {}
) {
  const n = totalCount(histogram);
  if (n === 0) return undefined;
  const clamped = Math.min(1, Math.max(0, q));
  if (clamped === 0 && bounds.min !== undefined) return bounds.min;
  if (clamped === 1 && bounds.max !== undefined) return bounds.max;
  const rank = clamped * (n - 1);
  const below = Math.floor(rank);
  const fraction = rank - below;
  const low = valueAtRank(histogram, below);
  const high =
    fraction === 0 ? low : valueAtRank(histogram, Math.min(n - 1, below + 1));
  let value = low + fraction * (high - low);
  if (bounds.min !== undefined) value = Math.max(value, bounds.min);
  if (bounds.max !== undefined) value = Math.min(value, bounds.max);
  return value;
}

/**
 * How many samples a percentile needs before it is shown (OV2, amended). Under these it is
 * one or two unlucky turns, and the reader says "too few" instead. A p95 is held to the p90's
 * floor, which is the stricter reading of a figure the plan does not name.
 */
export const quantileFloors = { p90: 20, p99: 100 } as const;

export function quantileFloor(q: number) {
  if (q >= 0.99) return quantileFloors.p99;
  if (q >= 0.9) return quantileFloors.p90;
  return 1;
}

/** The quantile, or undefined when there are too few samples to say it honestly. */
export function flooredQuantile(
  histogram: Histogram,
  q: number,
  bounds: Parameters<typeof quantile>[2] = {}
) {
  return totalCount(histogram) < quantileFloor(q)
    ? undefined
    : quantile(histogram, q, bounds);
}
