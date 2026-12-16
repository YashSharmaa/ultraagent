/**
 * The speed certificate (SPEED-CERT; routing-latency R3, telemetry-privacy I6, evaluation-science
 * ES8's quantile half; decision SS1): verdicts from exact counts, blocked by hour, that can say
 * "undecided" and "not_enough", and never read either as met.
 */
import { describe, expect, it } from "vitest";
import { binomialAtLeast, binomialCdf } from "../binomial";
import { histogramOf, quantile } from "../histogram";
import {
  certificateShown,
  certifyShare,
  certifyTarget,
  designEffectOf,
  goodForTarget,
  minRunsFor,
  sloTargets,
  sloVerdict,
  targetMissed,
} from "../slo";
import type { SloBlock, SloTarget } from "../slo";

function byId(id: string): SloTarget {
  const target = sloTargets.find((candidate) => candidate.id === id);
  if (!target) throw new Error(`No target ${id}.`);
  return target;
}

/** A seeded generator (mulberry32), so a simulation reads the same every run. */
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

/** A standard normal draw, by Box and Muller. */
function normal(random: () => number) {
  const u = Math.max(random(), Number.EPSILON);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** The normal distribution's CDF, by Abramowitz and Stegun 7.1.26 (error under 1.5e-7). */
function phi(z: number) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf =
    1 -
    t *
      (0.254829592 +
        t *
          (-0.284496736 +
            t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) *
      Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** One block holding n samples, good of them at or under the line. */
const oneBlock = (good: number, total: number): SloBlock[] => [{ good, total }];

/** The smallest good count a share's bar certifies at n, from the certificate itself. */
function certifiedFrom(n: number, share: number) {
  let good = n;
  while (
    good >= 0 &&
    certifyShare(oneBlock(good, n), share).verdict === "certified"
  ) {
    good -= 1;
  }
  return good + 1;
}

/** The largest good count a share's bar reads as missed at n. */
function missedUpTo(n: number, share: number) {
  let good = 0;
  while (
    good <= n &&
    certifyShare(oneBlock(good, n), share).verdict === "missed"
  ) {
    good += 1;
  }
  return good - 1;
}

describe("the bars a sample can carry", () => {
  it("needs 29 samples for a p90 and 59 for a p95, as order statistics say", () => {
    expect(minRunsFor(0.9)).toBe(29);
    expect(minRunsFor(0.95)).toBe(59);
    expect(minRunsFor(0.5)).toBe(5);
    // 0.9^28 is 0.052 and 0.9^29 is 0.047: the line is exactly there.
    expect(0.9 ** 28).toBeGreaterThan(0.05);
    expect(0.9 ** 29).toBeLessThanOrEqual(0.05);
  });

  it("certifies a p90 only as the exact table says", () => {
    // Measured: the most over 2 s at each n.
    const table: readonly (readonly [number, number])[] = [
      [30, 0],
      [50, 1],
      [100, 4],
      [200, 12],
      [300, 21],
    ];
    for (const [n, over] of table) {
      expect(certifiedFrom(n, 0.9)).toBe(n - over);
    }
    for (let n = 1; n <= 28; n += 1) {
      expect(certifyShare(oneBlock(n, n), 0.9).verdict).toBe("not_enough");
    }
  });
});

describe("the stored speed arms", () => {
  // Every arm measured so far, n = 5 to 20.
  const arms = [5, 7, 11, 12, 13, 17, 19, 20];

  it("read not_enough for the p90 whatever their counts, so the honest before is not certified", () => {
    for (const n of arms) {
      for (let over = 0; over <= n; over += 1) {
        expect(certifyShare(oneBlock(n - over, n), 0.9).verdict).toBe(
          "not_enough"
        );
      }
    }
  });

  it("are never read as met on the target that gates, at any count", () => {
    const target = byId("tool_free_first_bubble");
    for (const n of arms) {
      for (let good = 0; good <= n; good += 1) {
        const certificate = certifyTarget(target, oneBlock(good, n));
        expect(certificate.tail?.verdict).toBe("not_enough");
      }
    }
  });
});

describe("the median, by the sign test", () => {
  // Latency as log-normal with σ = 0.29, as telemetry-privacy I6 takes it.
  const sigma = 0.29;
  const goodShareAt = (medianOverTarget: number) =>
    phi(Math.log(1 / medianOverTarget) / sigma);

  it("says met by mistake at most 0.5% of the time at every n from 12, where today says it 7% to 9%", () => {
    const p = goodShareAt(1.15);
    let worst = 0;
    for (let n = 12; n <= 300; n += 1) {
      const from = certifiedFrom(n, 0.5);
      worst = Math.max(worst, binomialAtLeast(from, n, p));
    }
    // Exact, over every count a run of that size can give.
    expect(worst).toBeLessThanOrEqual(0.005);

    // Today's reading through its own code path: a p50 off a scale-3 histogram, against the line.
    const random = seeded(20_261_112);
    const target = byId("tool_free_reply");
    let todayMet = 0;
    const trials = 20_000;
    for (let trial = 0; trial < trials; trial += 1) {
      const values = Array.from(
        { length: 12 },
        () => target.targetP50 * 1.15 * Math.exp(sigma * normal(random))
      );
      const sorted = values.toSorted((a, b) => a - b);
      const p50 = quantile(histogramOf(values), 0.5, {
        min: sorted[0],
        max: sorted.at(-1),
      });
      if (sloVerdict(target, { count: 12, p50 }) === "met") todayMet += 1;
    }
    expect(todayMet / trials).toBeGreaterThan(0.05);
    expect(todayMet / trials).toBeLessThan(0.12);
  });

  it("says missed by mistake at most 0.5% of the time at 0.85 of the target, at every n from 12", () => {
    const p = goodShareAt(0.85);
    let worst = 0;
    for (let n = 12; n <= 300; n += 1) {
      const upTo = missedUpTo(n, 0.5);
      if (upTo >= 0) worst = Math.max(worst, binomialCdf(upTo, n, p));
    }
    expect(worst).toBeLessThanOrEqual(0.005);
  });

  it("matches the review's sign-test rows at n = 12", () => {
    // Measured: at 1.15T, met / missed / undecided 0.03% / 21.9% / 78.1%.
    const p = goodShareAt(1.15);
    const met = binomialAtLeast(certifiedFrom(12, 0.5), 12, p);
    const missed = binomialCdf(missedUpTo(12, 0.5), 12, p);
    expect(met * 100).toBeCloseTo(0.03, 1);
    expect(missed * 100).toBeCloseTo(21.9, 0);
    // At the target itself, 1.9% each way and 96.1% undecided.
    expect(binomialAtLeast(certifiedFrom(12, 0.5), 12, 0.5) * 100).toBeCloseTo(
      1.9,
      1
    );
  });

  it("has no bucket in it: a sample exactly at the line is good, one past it is not", () => {
    const target = byId("tool_free_reply");
    expect(goodForTarget(target, 2000)).toBe(true);
    expect(goodForTarget(target, 2000.5)).toBe(false);
    // Today's reading judges 2,000 ms at its bucket's edge: 2,040 ms reads as met.
    expect(
      sloVerdict(target, {
        count: 1,
        p50: quantile(histogramOf([2040]), 0.5),
      })
    ).toBe("met");
  });
});

describe("a fake vendor drawn from the fitted model stage", () => {
  // Measured: a floor of 993 ms, a variable part with median 241 ms and σ 0.81,
  // and about 435 ms of window, our code and a fake send around it, so P(T > 2 s) is about 14%.
  const overMs = (shiftMs: number) =>
    1 - phi(Math.log((2000 - 435 - 993 + shiftMs) / 241) / 0.81);

  it("reads missed as fitted and certified 400 ms faster, and never the wrong way, at n = 300", () => {
    const fitted = overMs(0);
    const shifted = overMs(400);
    expect(fitted).toBeCloseTo(0.143, 2);
    expect(shifted).toBeCloseTo(0.0425, 2);
    const n = 300;
    const certifiedAtGood = certifiedFrom(n, 0.9);
    const missedAtGood = missedUpTo(n, 0.9);
    // How often each verdict comes, exactly, over the counts a run can give.
    const power = {
      fittedMissed: binomialCdf(missedAtGood, n, 1 - fitted),
      fittedCertified: binomialAtLeast(certifiedAtGood, n, 1 - fitted),
      shiftedCertified: binomialAtLeast(certifiedAtGood, n, 1 - shifted),
      shiftedMissed: binomialCdf(missedAtGood, n, 1 - shifted),
    };
    // Certified from 279 of 300 at or under, missed up to 260: 21 and 40 over 2 s.
    expect(certifiedAtGood).toBe(279);
    expect(missedAtGood).toBe(260);
    // A run as fitted reads missed 70.7% of the time and undecided otherwise; 400 ms faster it is
    // certified 99.0% of the time. The plan's n = 300 is that powerful, and no more.
    expect(Math.round(power.fittedMissed * 1000)).toBe(707);
    expect(power.shiftedCertified).toBeCloseTo(0.99, 2);
    // A flip the wrong way is what would fail it: 1 run in 15,000 and 1 in 4 billion.
    expect(power.fittedCertified).toBeLessThan(1e-4);
    expect(power.shiftedMissed).toBeLessThan(1e-9);
  });
});

describe("blocked by hour", () => {
  it("counts a clustered sample as smaller, and an even one as it is", () => {
    // Ten hours of 20 replies, 5 of them slow hours: 200 turns, 190 at or under the line.
    const clustered: SloBlock[] = Array.from({ length: 10 }, (_, hour) =>
      hour % 2 === 0 ? { good: 20, total: 20 } : { good: 18, total: 20 }
    );
    const even: SloBlock[] = Array.from({ length: 10 }, () => ({
      good: 19,
      total: 20,
    }));
    expect(designEffectOf(even)).toBe(1);
    // Hours that differ by about what chance alone gives barely move it.
    expect(designEffectOf(clustered)).toBeLessThan(1.5);
    // One bad hour holding most of the misses is what a vendor slowdown looks like (F7).
    const slowdown: SloBlock[] = [
      ...Array.from({ length: 9 }, () => ({ good: 20, total: 20 })),
      { good: 10, total: 20 },
    ];
    const effect = designEffectOf(slowdown);
    expect(effect).toBeGreaterThan(4);
    const pooled = certifyShare(oneBlock(190, 200), 0.9);
    const blocked = certifyShare(slowdown, 0.9);
    expect(pooled.verdict).toBe("certified");
    expect(blocked.verdict).not.toBe("certified");
    expect(blocked.effectiveTotal).toBeLessThan(200 / 4);
  });

  it("never lets clustering help a verdict", () => {
    const random = seeded(7);
    const helped: string[] = [];
    let decided = 0;
    for (let trial = 0; trial < 200; trial += 1) {
      const blocks: SloBlock[] = Array.from({ length: 12 }, () => {
        const total = 1 + Math.floor(random() * 30);
        return { good: Math.floor(random() * (total + 1)), total };
      });
      const good = blocks.reduce((sum, block) => sum + block.good, 0);
      const total = blocks.reduce((sum, block) => sum + block.total, 0);
      const pooled = certifyShare(oneBlock(good, total), 0.9).verdict;
      const blocked = certifyShare(blocks, 0.9).verdict;
      if (blocked === "certified" || blocked === "missed") decided += 1;
      // A verdict by blocks that the same counts pooled would not reach.
      if (
        (blocked === "certified" || blocked === "missed") &&
        pooled !== blocked
      ) {
        helped.push(`${String(good)} of ${String(total)}: ${blocked}`);
      }
    }
    expect(decided).toBeGreaterThan(0);
    expect(helped).toEqual([]);
  });
});

describe("what a verdict means", () => {
  it("fails only on a miss, and undecided or not enough is never met", () => {
    const target = byId("tool_free_first_bubble");
    // 44 of 50 at or under: the median certified, the p90 undecided.
    const undecided = certifyTarget(target, oneBlock(44, 50));
    expect(undecided.median.verdict).toBe("certified");
    expect(undecided.tail?.verdict).toBe("undecided");
    expect(targetMissed(undecided)).toBe(false);
    expect(certificateShown(undecided.tail ?? undecided.median)).toBe(
      "undecided (44 of 50 at or under, 1 hour)"
    );
    // 30 of 50: the p90 bar missed, and on this target that fails the run.
    const missed = certifyTarget(target, oneBlock(30, 50));
    expect(missed.tail?.verdict).toBe("missed");
    expect(targetMissed(missed)).toBe(true);
    // The last bubble's p90 is said beside it, and a miss there alone does not fail it.
    const last = certifyTarget(byId("tool_free_reply"), oneBlock(30, 50));
    expect(last.tail?.verdict).toBe("missed");
    expect(targetMissed(last)).toBe(false);
    // No samples is not a pass either.
    expect(certifyTarget(target, []).median.verdict).toBe("no_data");
    expect(certificateShown(certifyShare(oneBlock(20, 20), 0.9))).toBe(
      "not enough (20 of 20 at or under, 1 hour, a bar here needs 29)"
    );
  });

  it("refuses counts that cannot be", () => {
    expect(() => certifyShare([{ good: 3, total: 2 }], 0.9)).toThrow(
      RangeError
    );
    expect(() => certifyShare([{ good: 1.5, total: 2 }], 0.9)).toThrow(
      RangeError
    );
    expect(() => minRunsFor(1)).toThrow(RangeError);
  });
});
