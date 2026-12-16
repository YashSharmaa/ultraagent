/**
 * A percentile's interval from its own sample (F14): a p90's upper bound needs 29 runs, as
 * `minRunsFor` says (decision SS1), and each bound is an order statistic of the sample.
 */
import { describe, expect, it } from "vitest";
import { quantileInterval, quantileWithInterval } from "../quantile";

const runs = (n: number) => Array.from({ length: n }, (_, at) => (at + 1) * 10);

describe("a percentile's interval", () => {
  it("has no upper bound for a p90 below 29 runs, and the largest run at 29", () => {
    expect(quantileInterval(runs(28), 0.9).upper).toBeUndefined();
    expect(quantileInterval(runs(29), 0.9).upper).toBe(290);
  });

  it("holds the point inside it, each bound a run of the sample", () => {
    const sample = runs(60);
    const { lower, upper } = quantileInterval(sample, 0.5);
    expect(lower).toBeLessThan(305);
    expect(upper).toBeGreaterThan(305);
    expect(sample).toContain(lower);
    expect(sample).toContain(upper);
  });

  it("prints the point, the bounds and n", () => {
    expect(quantileWithInterval(runs(29), 0.9)).toMatch(
      /^\d+ \[\d+, 290\] n=29$/u
    );
  });
});
