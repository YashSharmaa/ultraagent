/**
 * The intervals beside what people cost (telemetry-privacy I6's proof, decision SS5): a betting
 * confidence sequence for the mean cost, valid however often it is read, against three shapes of
 * use capped at a plan's ceiling, and never wider than Hoeffding's; and the daily reading of a
 * market's ceiling that N11 is decided from.
 */
import { describe, expect, it } from "vitest";
import {
  bettingMeanInterval,
  dailyAgainstCeiling,
  hoeffdingMeanInterval,
  livePlan,
  shareInterval,
} from "../economics";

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

function normal(random: () => number) {
  const u = Math.max(random(), Number.EPSILON);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** Marsaglia and Tsang's gamma draw, boosted for an order under 1. */
function gamma(random: () => number, order: number): number {
  if (order < 1) return gamma(random, order + 1) * random() ** (1 / order);
  const d = order - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal(random);
    const v = (1 + c * x) ** 3;
    if (
      v > 0 &&
      Math.log(Math.max(random(), Number.EPSILON)) <
        0.5 * x * x + d - d * v + d * Math.log(v)
    ) {
      return d * v;
    }
  }
}

// us-plus's month, in dollars: a $7 ceiling on what one person's use may cost, $0.44 of hosting,
// and a mean near the cost model's $3.58 (telemetry-privacy math 5.2).
const ceiling = 7;
const fixed = 0.44;
const bound = ceiling + fixed;
/** The gamma-Poisson's dispersion the review used, r = 0.434. */
const dispersion = 434 / 1000;
const monthsOfUse = {
  // The cost model's three kinds of month, light, typical and heavy.
  threePoint: (random: () => number) => {
    const u = random();
    return u < 0.3 ? 0.8 : u < 0.8 ? 3.2 : 8;
  },
  // A gamma-Poisson's rate, with the review's dispersion.
  gammaPoisson: (random: () => number) =>
    gamma(random, dispersion) * (3.58 / dispersion),
  // A log-normal with σ = 1.04 and the same mean.
  logNormal: (random: () => number) =>
    Math.exp(Math.log(3.58) - 1.04 ** 2 / 2 + 1.04 * normal(random)),
} as const;
const month = (draw: (random: () => number) => number, random: () => number) =>
  Math.min(draw(random), ceiling) + fixed;

/** The true mean of a capped shape, from a large seeded sample. */
function trueMean(draw: (random: () => number) => number) {
  const random = seeded(99);
  let sum = 0;
  const draws = 200_000;
  for (let index = 0; index < draws; index += 1) sum += month(draw, random);
  return sum / draws;
}

// Thousands of simulated months a case, which take about a second alone and went past the 5 s
// default once in four full parallel runs, so each case has the time its simulation needs
// (decision B2Y2).
describe(
  "a betting interval on what a person costs",
  { timeout: 30_000 },
  () => {
    it("covers the true mean at least 95% of the time on every shape, and is no wider than Hoeffding's", () => {
      const runs = 200;
      for (const [name, draw] of Object.entries(monthsOfUse)) {
        const truth = trueMean(draw);
        for (const n of [10, 25, 50, 100]) {
          const random = seeded(n * 7 + name.length);
          let covered = 0;
          let betting = 0;
          let hoeffding = 0;
          for (let run = 0; run < runs; run += 1) {
            const values = Array.from({ length: n }, () => month(draw, random));
            const interval = bettingMeanInterval(values, bound);
            const closed = hoeffdingMeanInterval(values, bound);
            if (!interval || !closed) throw new Error("No interval.");
            if (interval.lower <= truth && truth <= interval.upper)
              covered += 1;
            betting += interval.upper - interval.lower;
            hoeffding += closed.upper - closed.lower;
          }
          expect(
            `${name} n=${String(n)} ${String(covered / runs >= 0.95)}`
          ).toBe(`${name} n=${String(n)} true`);
          // On average no wider than the closed form, which is valid only for one look.
          expect(betting / runs).toBeLessThanOrEqual((hoeffding / runs) * 1.02);
        }
      }
    });

    it("stays right when read every day, where the normal approximation misses about 4 times in 10", () => {
      const runs = 200;
      const draw = monthsOfUse.logNormal;
      const truth = trueMean(draw);
      const random = seeded(5);
      let bettingMissed = 0;
      let normalMissed = 0;
      for (let run = 0; run < runs; run += 1) {
        const values = Array.from({ length: 50 }, () => month(draw, random));
        // The running intersection keeps what any earlier day ruled out, so the last day says it.
        const last = bettingMeanInterval(values, bound);
        if (!last || last.lower > truth || last.upper < truth)
          bettingMissed += 1;
        let missed = false;
        for (let n = 5; n <= 50; n += 1) {
          const seen = values.slice(0, n);
          const mean = seen.reduce((sum, value) => sum + value, 0) / n;
          const sd = Math.sqrt(
            seen.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1)
          );
          const half = (1.96 * sd) / Math.sqrt(n);
          if (truth < mean - half || truth > mean + half) missed = true;
        }
        if (missed) normalMissed += 1;
      }
      expect(bettingMissed / runs).toBeLessThanOrEqual(0.05);
      expect(normalMissed / runs).toBeGreaterThan(0.2);
    });

    it("refuses a value outside its bound, and says nothing about no one", () => {
      expect(() => bettingMeanInterval([1, 9], 8)).toThrow(RangeError);
      expect(bettingMeanInterval([], 8)).toBeUndefined();
      expect(hoeffdingMeanInterval([], 8)).toBeUndefined();
    });
  }
);

describe("the live margin", () => {
  it("carries the mean cost's interval and the margin it leaves at either end", () => {
    const random = seeded(3);
    const people = Array.from({ length: 25 }, () => ({
      variableMicros: Math.round(
        Math.min(monthsOfUse.logNormal(random), 9) * 1e6
      ),
      fixedMicros: fixed * 1e6,
    }));
    const plan = livePlan({
      netUsd: 18.97,
      monthlyCeilingMicros: ceiling * 1e6,
      people,
    });
    expect(plan.costInterval?.method).toBe("betting");
    const cost = plan.costInterval;
    const margin = plan.marginInterval;
    if (!cost || !margin || plan.meanCostMicros === undefined) {
      throw new Error("No interval.");
    }
    expect(cost.lower).toBeLessThanOrEqual(plan.meanCostMicros);
    expect(cost.upper).toBeGreaterThanOrEqual(plan.meanCostMicros);
    expect(margin.lower).toBeLessThanOrEqual(plan.margin ?? 0);
    expect(margin.upper).toBeGreaterThanOrEqual(plan.margin ?? 0);
    expect(plan.shareAboveNetInterval).toMatchObject({ hits: 0, total: 25 });
  });

  it("gives no interval where nothing bounds a month, rather than one that would be wrong", () => {
    const plan = livePlan({
      netUsd: 5,
      people: [{ variableMicros: 1_000_000, fixedMicros: 0 }],
    });
    expect(plan.costInterval).toBeUndefined();
    expect(plan.marginInterval).toBeUndefined();
    // Bounded by 30 days at a daily ceiling instead, as the beta's months are.
    const bounded = livePlan({
      netUsd: 5,
      monthlyBoundMicros: 30 * 250_000,
      people: [{ variableMicros: 1_000_000, fixedMicros: 0 }],
    });
    expect(bounded.costInterval?.method).toBe("betting");
  });
});

describe("a person-day against the ceiling (N11's evidence)", () => {
  it("reads the mean over people and counts the days that reached each line", () => {
    const reading = dailyAgainstCeiling({
      ceilingMicros: 250_000,
      degradeAt: 0.8,
      people: [[10_000, 50_000], [200_000, 250_000, 260_000], [0], []],
    });
    expect(reading.people).toBe(3);
    expect(reading.days).toBe(6);
    expect(reading.atDegrade).toMatchObject({ hits: 3, total: 6 });
    expect(reading.atCeiling).toMatchObject({ hits: 2, total: 6 });
    // Each person's mean per day, then the mean of those: a heavy user's many days count once.
    const means = [30_000, (200_000 + 250_000 + 250_000) / 3, 0];
    expect(reading.meanMicros?.point).toBeCloseTo(
      means.reduce((sum, mean) => sum + mean, 0) / 3,
      6
    );
    expect(shareInterval(0, 0)).toBeUndefined();
  });
});
