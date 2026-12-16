/**
 * The sequential charts' arithmetic (BG4-A; decisions SQ1, SQ5 and SQ6): the smoothed pace reads a
 * steady rate as itself and halves an hour's weight every half-life, the mixture radius is the
 * decisions review's to the printed digit, the fast exact interval is `exactInterval`'s, and the
 * CUSUM and the two-sample bound fire where they should and not before.
 */
import { describe, expect, it } from "vitest";
import { exactInterval, exactIntervalAt } from "../binomial";
import {
  bernoulliCusum,
  cusumStep,
  driftBound,
  ewmaPace,
  mixtureRadius,
  paceHours,
  shareDrift,
} from "../cusum";

describe("the smoothed pace (TP-AL1-EWMA)", () => {
  it("reads a steady rate as itself, and nothing as nothing", () => {
    expect(
      ewmaPace(
        Array.from({ length: paceHours }, () => 200_000),
        6
      )
    ).toBeCloseTo(200_000, 6);
    expect(ewmaPace([], 6)).toBe(0);
    expect(
      ewmaPace(
        Array.from({ length: paceHours }, () => 0),
        6
      )
    ).toBe(0);
  });

  it("weighs an hour six hours back half as much as the hour just past", () => {
    const now = Array.from({ length: paceHours }, (_, hour) =>
      hour === 0 ? 1 : 0
    );
    const sixBack = Array.from({ length: paceHours }, (_, hour) =>
      hour === 6 ? 1 : 0
    );
    expect(ewmaPace(sixBack, 6) / ewmaPace(now, 6)).toBeCloseTo(0.5, 12);
  });

  it("does not read one busy hour as the month's pace", () => {
    // Two $0.15 jobs in one hour on a $0.20-an-hour day: the last hour alone reads $0.50 an
    // hour, past India's line of $0.42; the pace reads a fraction of it.
    const hours = Array.from({ length: paceHours }, (_, hour) =>
      hour === 0 ? 500_000 : 200_000
    );
    expect(ewmaPace(hours, 6)).toBeLessThan(250_000);
  });
});

/** The radius at 95% to three places, as the review printed it. */
function radiusAt(t: number, rho = 12.5) {
  return Math.round(mixtureRadius(t, 0.05, rho) * 1000) / 1000;
}

describe("the normal-mixture radius (DC-DRIFT-ALARM)", () => {
  it("is the decisions review's to the printed digit", () => {
    expect([25, 50, 100, 200, 1000, 5000].map((t) => radiusAt(t))).toEqual([
      0.438, 0.259, 0.163, 0.109, 0.049, 0.023,
    ]);
    expect(Math.round(mixtureRadius(10_000, 0.05, 250) * 10_000) / 10_000).toBe(
      0.0152
    );
    expect(Math.round(mixtureRadius(20_000, 0.05, 250) * 10_000) / 10_000).toBe(
      0.0109
    );
  });
});

describe("the exact interval from the beta quantiles", () => {
  it("is exactInterval's, at small and large counts", () => {
    for (const [k, n, alpha] of [
      [0, 10, 0.05],
      [10, 10, 0.05],
      [3, 20, 0.05],
      [120, 200, 0.0075],
      [62, 200, 0.01],
      [2100, 3500, 0.0075],
    ] as const) {
      const slow = exactInterval(k, n, 1 - alpha);
      const fast = exactIntervalAt(k, n, alpha);
      expect(fast.low).toBeCloseTo(slow.low, 9);
      expect(fast.high).toBeCloseTo(slow.high, 9);
    }
  });

  it("reads a week of 350 turns at 60% as about ±0.05 of its own (the review's point)", () => {
    const { low, high } = exactIntervalAt(210, 350, 0.05);
    expect(high - 0.6).toBeGreaterThan(0.05);
    expect(high - 0.6).toBeLessThan(0.055);
    expect(0.6 - low).toBeGreaterThan(0.05);
  });
});

describe("the Bernoulli CUSUM (EQ-STOP-CUSUM)", () => {
  const chart = { p0: 0.02, p1: 0.06, h: 4.25 };

  it("adds ln 3 for a stop and ln(0.94/0.98) for a line without one, floored at zero", () => {
    expect(cusumStep(0, { trials: 1, events: 1 }, chart)).toBeCloseTo(
      Math.log(3),
      12
    );
    expect(cusumStep(1, { trials: 1, events: 0 }, chart)).toBeCloseTo(
      1 + Math.log(0.94 / 0.98),
      12
    );
    expect(cusumStep(0, { trials: 50, events: 0 }, chart)).toBe(0);
    // A batch never reads as more stops than lines.
    expect(cusumStep(0, { trials: 2, events: 9 }, chart)).toBeCloseTo(
      2 * Math.log(3),
      12
    );
  });

  it("crosses its line on a run of stops, says where first, and comes back down at rest", () => {
    const days = [
      { trials: 30, events: 0 },
      { trials: 30, events: 4 },
      { trials: 30, events: 4 },
      ...Array.from({ length: 10 }, () => ({ trials: 30, events: 0 })),
    ];
    const upTo = (end: number) => bernoulliCusum(days.slice(0, end), chart);
    expect(upTo(2).alarmed).toBe(false);
    expect(upTo(3)).toMatchObject({ alarmed: true, firstAlarm: 2 });
    expect(upTo(days.length)).toMatchObject({ alarmed: false, firstAlarm: 2 });
  });
});

describe("the two-sample bound", () => {
  it("is past the bound for AB3's move at 100 turns, and inside it for a steady share", () => {
    const reference = { n: 350, k: 210 };
    const read = driftBound({
      reference,
      alpha: 0.025,
      watchShare: 0.7,
      rho: 2,
    });
    expect(read({ n: 100, k: 31 }).drifted).toBe(true);
    expect(read({ n: 100, k: 31 }).gap).toBeCloseTo(-0.29, 12);
    expect(read({ n: 100, k: 58 }).drifted).toBe(false);
    expect(read({ n: 0, k: 0 }).drifted).toBe(false);
    expect(
      shareDrift({
        reference,
        watch: { n: 100, k: 31 },
        alpha: 0.025,
        watchShare: 0.7,
        rho: 2,
      })
    ).toEqual(read({ n: 100, k: 31 }));
  });
});
