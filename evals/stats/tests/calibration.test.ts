import { describe, expect, it } from "vitest";
import {
  auroc,
  brier,
  coxFit,
  decisionRegions,
  eceFloor,
  reliabilityTable,
  slopeInterval,
} from "../calibration";
import type { Forecast } from "../calibration";
import { quantileShown, sampleQuantile } from "../quantile";

/** Rows whose labels follow a chosen map from the stated chance, laid out deterministically. */
function rowsFollowing(truth: (chance: number) => number) {
  const rows: Forecast[] = [];
  for (let step = 1; step < 20; step += 1) {
    const chance = step / 20;
    const yes = Math.round(truth(chance) * 200);
    for (let index = 0; index < 200; index += 1) {
      rows.push({ chance, yes: index < yes });
    }
  }
  return rows;
}

const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

describe("the calibration block", () => {
  it("reads a slope of 1 for a reader that means what it says, and 2.5 for one too timid", () => {
    expect(coxFit(rowsFollowing((p) => p))?.slope).toBeCloseTo(1, 1);
    const timid = coxFit(rowsFollowing((p) => sigmoid(2.5 * logit(p))));
    expect(timid?.slope).toBeCloseTo(2.5, 1);
    expect(timid?.intercept).toBeCloseTo(0, 1);
  });

  it("settles where the chances bunch at 0 and 1, as Decisions gives them", () => {
    const bunched: Forecast[] = [
      ...Array.from({ length: 48 }, () => ({ chance: 0, yes: false })),
      ...Array.from({ length: 4 }, () => ({ chance: 0, yes: true })),
      ...Array.from({ length: 50 }, () => ({ chance: 1, yes: true })),
      ...Array.from({ length: 3 }, () => ({ chance: 1, yes: false })),
    ];
    const fit = coxFit(bunched);
    expect(fit?.slope).toBeGreaterThan(0);
    expect(fit?.slope).toBeLessThan(1);
    expect(coxFit([{ chance: 0.4, yes: true }])).toBeUndefined();
  });

  it("bootstraps the slope from a seed, so the same rows print the same interval", () => {
    const rows = rowsFollowing((p) => p).filter((_, index) => index % 7 === 0);
    const one = slopeInterval(rows, { draws: 200, seed: 11 });
    const two = slopeInterval(rows, { draws: 200, seed: 11 });
    expect(one).toEqual(two);
    expect(one.low).toBeLessThan(1);
    expect(one.high).toBeGreaterThan(1);
  });

  it("splits the Brier score into Murphy's three parts exactly", () => {
    const rows = rowsFollowing((p) => sigmoid(2 * logit(p)));
    const split = brier(rows);
    expect(
      (split?.reliability ?? 0) -
        (split?.resolution ?? 0) +
        (split?.uncertainty ?? 0)
    ).toBeCloseTo(split?.score ?? Number.NaN, 12);
  });

  it("ranks with ties counted half", () => {
    expect(
      auroc([
        { chance: 0.9, yes: true },
        { chance: 0.5, yes: true },
        { chance: 0.5, yes: false },
        { chance: 0.1, yes: false },
      ])
    ).toBeCloseTo(0.875, 6);
  });

  it("puts every row in a bin with its count, and shows the ECE a calibrated reader would", () => {
    const rows = rowsFollowing((p) => p);
    const table = reliabilityTable(rows);
    expect(table.table.reduce((sum, bin) => sum + bin.n, 0)).toBe(rows.length);
    expect(table.ece).toBeLessThan(0.01);
    const floor = eceFloor(rows, { draws: 200, seed: 7 });
    expect(floor.mean).toBeGreaterThan(0);
    expect(floor.p95).toBeGreaterThanOrEqual(floor.mean);
  });

  it("reads the share of yeses inside each region its bars cut, with what each bar means", () => {
    const rows = rowsFollowing((p) => p);
    const { regions, atLines } = decisionRegions(
      rows,
      [0.3, 0.7],
      coxFit(rows)
    );
    expect(regions.map((region) => region.n)).toEqual([1000, 1600, 1200]);
    expect(regions[0]?.yes).toBe(150);
    expect(atLines[0]?.means).toBeCloseTo(0.3, 1);
  });
});

// A known lognormal, drawn with a fixed seed: its true p95 is e^(1.6449 σ) at μ = 0.
function lognormalDraws(count: number, seed: number) {
  let state = seed >>> 0;
  const uniform = () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  return Array.from({ length: count }, () => {
    const radius = Math.sqrt(-2 * Math.log(1 - uniform()));
    return Math.exp(0.5 * radius * Math.cos(2 * Math.PI * uniform()));
  });
}
const trueP95 = Math.exp(0.5 * 1.644_853_627);
// The reading every eval used before: the value at index floor(n × q).
const floorIndex = (values: readonly number[], q: number) =>
  values.toSorted((left, right) => left - right)[
    Math.min(values.length - 1, Math.floor(values.length * q))
  ] ?? 0;

describe("percentiles by production's floors (evaluation-science ES8)", () => {
  it("shows the old p95 at n = 10 sat at or below the truth about 59.9% of the time", () => {
    const all = lognormalDraws(100_000, 1);
    let atOrBelow = 0;
    for (let draw = 0; draw < 10_000; draw += 1) {
      const sample = all.slice(draw * 10, draw * 10 + 10);
      if (floorIndex(sample, 0.95) <= trueP95) atOrBelow += 1;
    }
    expect(Math.abs(atOrBelow / 10_000 - 0.599)).toBeLessThan(0.01);
  });

  it("says too few below production's floor, and reads the figure from it", () => {
    const ten = lognormalDraws(10, 1);
    expect(sampleQuantile(ten, 0.95)).toBeUndefined();
    expect(quantileShown(sampleQuantile(ten, 0.95), ten.length)).toBe(
      "too few (n=10)"
    );
    expect(sampleQuantile(lognormalDraws(20, 1), 0.95)).toBeDefined();
    expect(sampleQuantile(lognormalDraws(99, 1), 0.99)).toBeUndefined();
    expect(sampleQuantile([3, 1, 2], 0.5)).toBe(2);
    expect(sampleQuantile([1, 2, 3, 4], 0.5)).toBe(2.5);
  });
});
