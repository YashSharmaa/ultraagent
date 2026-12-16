/**
 * The browser bench's summary (BA-COUNTS; decision IN18), on records that carry the recorded
 * benches' own per-flow counts and failure reasons (made-up flows): it must reproduce the review's figures, and the
 * sequential site verdict must match its exact operating characteristic, not Wald's approximations.
 */
import { describe, expect, it } from "vitest";
import {
  byFlow,
  clustering,
  jeffreys,
  passHatK,
  sprtExact,
  sprtSimulated,
  sprtVerdict,
  summaryLines,
  terminalStops,
  wilson,
  workerReport,
} from "../browser-bench-stats";
import type { BenchRecord } from "../browser-bench-stats";

const stop = "finished without booking: not booked";

/** One flow's runs: successes, then failures with these reasons and reports. */
function flow(
  name: string,
  successes: number,
  failures: readonly { readonly why: string; readonly reported: string }[] = [],
  reportedOnSuccess = "success"
): BenchRecord[] {
  return [
    ...Array.from({ length: successes }, () => ({
      model: "luna-fast",
      flow: name,
      success: true,
      why: "did what was asked, once",
      reported: reportedOnSuccess,
    })),
    ...failures.map(({ why, reported }) => ({
      model: "luna-fast",
      flow: name,
      success: false,
      why,
      reported,
    })),
  ];
}

const failed = { why: stop, reported: "failure" };

/** The integrator bench: 20 flows of 10, 190 of 200, nine terminal stops and one loop stop. */
const integrator: BenchRecord[] = [
  ...Array.from({ length: 11 }, (_, index) =>
    flow(`ten-${String(index)}`, 10)
  ).flat(),
  ...Array.from({ length: 7 }, (_, index) =>
    flow(`nine-${String(index)}`, 9, [failed])
  ).flat(),
  // One terminal stop reported as a success: the report's one false positive.
  ...flow("nine-reported", 9, [{ why: stop, reported: "success" }]),
  ...flow("eight", 8, [
    failed,
    { why: "stopped: 3 presses in a row did nothing", reported: "none" },
  ]),
];

/** The R bench: 21 flows of 10, 197 of 210, its per-flow counts as recorded. */
const rCounts = [
  10, 10, 9, 10, 9, 10, 10, 9, 10, 10, 9, 10, 10, 10, 9, 9, 10, 10, 8, 5, 10,
];

describe("the bench summary", () => {
  it("reproduces the integrator bench: 91.0% to 97.3%, pass^5 0.761, q_T 9 of 199, a human verdict worth 9.55", () => {
    expect(integrator).toHaveLength(200);
    const interval = wilson(190, 200);
    expect(interval.low).toBeCloseTo(0.91, 3);
    expect(interval.high).toBeCloseTo(0.973, 3);
    const groups = [...byFlow(integrator).values()];
    expect(passHatK(groups, 1)).toBeCloseTo(0.95, 3);
    expect(passHatK(groups, 5)).toBeCloseTo(0.761, 3);
    expect(passHatK(groups, 10)).toBeCloseTo(0.55, 3);
    expect(terminalStops(integrator)).toEqual({ stops: 9, of: 199 });
    const report = workerReport(integrator);
    expect(report).toMatchObject({ tp: 190, fn: 0, fp: 1, tn: 9 });
    expect(report.ppiWorth).toBeCloseTo(9.55, 2);
  });

  it("reproduces the R bench's clustering: ICC 0.144, design effect 2.30, worth 91.5 runs", () => {
    const groups = rCounts.map((wins) =>
      Array.from({ length: 10 }, (_, run) => (run < wins ? 1 : 0))
    );
    const clustered = clustering(groups);
    expect(clustered.icc).toBeCloseTo(0.144, 3);
    expect(clustered.designEffect).toBeCloseTo(2.3, 2);
    expect(clustered.effectiveRuns).toBeCloseTo(91.5, 1);
    // A bench whose flows agree no more than chance is worth its runs, never more.
    expect(
      clustering([
        [1, 1, 0],
        [1, 0, 1],
        [0, 1, 1],
      ]).designEffect
    ).toBe(1);
  });

  it("scores a refused booking right only when the run said it failed", () => {
    const gone = flow("refuses with a 200", 10, [], "failure");
    expect(workerReport(gone, new Set(["refuses with a 200"]))).toMatchObject({
      tp: 10,
      fn: 0,
    });
    // Scored the other way, every right run reads as a disagreement (review 1.2).
    expect(workerReport(gone)).toMatchObject({ tp: 0, fn: 10 });
  });

  it("gives Jeffreys intervals that hold their ends at 0 and 1", () => {
    expect(jeffreys(10, 10).high).toBe(1);
    expect(jeffreys(0, 10).low).toBe(0);
    const interval = jeffreys(190, 200);
    expect(interval.low).toBeCloseTo(0.913, 3);
    expect(interval.high).toBeCloseTo(0.974, 3);
  });

  it("prints every figure it computes", () => {
    const lines = summaryLines("integrator", integrator).join("\n");
    expect(lines).toContain("190 of 200 (95.0%), Wilson 91.0% to 97.3%");
    expect(lines).toContain("k=5 0.761");
    expect(lines).toContain("q_T 9 of 199");
  });
});

describe("the sequential site verdict", () => {
  it("has the exact operating characteristic: not ready 0.958 and 0.033, 17.0 and 19.6 runs", () => {
    const low = sprtExact(0.6);
    const high = sprtExact(0.85);
    expect(low.notReady).toBeCloseTo(0.958, 3);
    expect(high.notReady).toBeCloseTo(0.033, 3);
    expect(low.meanRuns).toBeCloseTo(17.0, 1);
    expect(high.meanRuns).toBeCloseTo(19.6, 1);
    // Wald's approximations, which the first draft held it to, are not what it does.
    expect(Math.abs(low.meanRuns - 14.5)).toBeGreaterThan(2);
    expect(Math.abs(high.notReady - 0.05)).toBeGreaterThan(0.01);
  });

  it("matches it over 10,000 simulated runs within about three standard errors", () => {
    const low = sprtSimulated(0.6, 10_000, 601);
    const high = sprtSimulated(0.85, 10_000, 851);
    expect(Math.abs(low.notReady - 0.958)).toBeLessThanOrEqual(0.006);
    expect(Math.abs(high.notReady - 0.033)).toBeLessThanOrEqual(0.006);
    expect(Math.abs(low.meanRuns - 17.0)).toBeLessThanOrEqual(0.4);
    expect(Math.abs(high.meanRuns - 19.6)).toBeLessThanOrEqual(0.4);
  });

  it("says ready, not ready, or not yet, from runs in order", () => {
    expect(sprtVerdict(Array.from({ length: 9 }, () => true))).toEqual({
      verdict: "ready",
      runs: 9,
    });
    // Three failures sit just above the line (−2.942 against −2.944); a fourth crosses it.
    expect(sprtVerdict([false, false, false])).toEqual({
      verdict: "undecided",
      runs: 3,
    });
    expect(sprtVerdict([false, false, false, false])).toEqual({
      verdict: "not_ready",
      runs: 4,
    });
    expect(sprtVerdict([true, false, true])).toEqual({
      verdict: "undecided",
      runs: 3,
    });
  });
});
