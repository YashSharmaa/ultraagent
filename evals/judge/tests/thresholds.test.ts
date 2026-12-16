/**
 * The judge's "supported" line by fixed-sequence testing (ES-PRODUCT-JUDGE, evaluation-science ES6
 * (b)): a line holds only when the exact upper bound on bad claims it lets through is at most 10% at
 * 90% confidence, the sweep stops at the first line that fails, and with fewer than 22 bad claims no
 * line can hold, which it says instead of choosing one.
 */
import { describe, expect, it } from "vitest";
import { fixedSequence, upperBound } from "../thresholds";
import type { RelationReading } from "../thresholds";

const bad = (
  value: RelationReading["value"],
  probability?: number
): RelationReading => ({ bad: true, value, probability });
const good = (probability: number): RelationReading => ({
  bad: false,
  value: "supported",
  probability,
});

describe("the bound a line is held to", () => {
  it("is the exact one-sided bound: 0 of 22 clears 10%, 0 of 21 does not", () => {
    expect(upperBound(0, 22, 0.9)).toBeCloseTo(1 - 0.1 ** (1 / 22), 6);
    expect(upperBound(0, 22, 0.9)).toBeLessThanOrEqual(0.1);
    expect(upperBound(0, 21, 0.9)).toBeGreaterThan(0.1);
  });
});

describe("the sweep", () => {
  it("keeps no line on 21 bad claims, however cleanly they are caught, and says 22 are needed", () => {
    const sweep = fixedSequence(
      Array.from({ length: 21 }, () => bad("silent"))
    );
    expect(sweep.kept).toBeUndefined();
    expect(sweep.needed).toBe(22);
    expect(sweep.steps).toHaveLength(1);
    expect(sweep.steps[0]).toMatchObject({
      line: 0.95,
      missed: 0,
      of: 21,
      holds: false,
    });
  });

  it("steps down from 0.95 and keeps the last line before the first that lets too much through", () => {
    const readings = [
      ...Array.from({ length: 29 }, () => bad("contradicted", 0.9)),
      bad("supported", 0.57),
      good(0.97),
      good(0.72),
      good(0.58),
    ];
    const sweep = fixedSequence(readings);
    expect(sweep.steps.map(({ line }) => line)).toEqual([
      0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55,
    ]);
    expect(sweep.kept).toBe(0.6);
    expect(sweep.steps.at(-1)).toMatchObject({
      line: 0.55,
      missed: 1,
      holds: false,
    });
    // What each line costs the good claims: at 0.60, one is left unconfirmed.
    expect(sweep.steps.find(({ line }) => line === 0.6)?.goodHedged).toBe(1);
  });
});
