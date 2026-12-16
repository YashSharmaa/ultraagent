import { describe, expect, it } from "vitest";
import {
  binomialAtLeast,
  binomialCdf,
  binomialPmf,
  cleanRunBound,
  exactInterval,
} from "../binomial";
import {
  benjaminiHochberg,
  gateVerdicts,
  mcnemar,
  pairOutcomes,
  pairedDifference,
  pairedTable,
} from "../paired";

/**
 * The exact power of the gate's one-sided McNemar at n rows: D discordant rows ~ Bin(n, ψ), and a
 * drop of Δ makes each discordant row a loss with chance (ψ + Δ) / 2ψ. Enumerated, not simulated.
 */
function power(n: number, psi: number, drop: number, alpha: number) {
  const lossShare = (psi + drop) / (2 * psi);
  let total = 0;
  for (let discordant = 0; discordant <= n; discordant += 1) {
    const chance = binomialPmf(discordant, n, psi);
    if (chance > 1e-300) {
      let critical = discordant + 1;
      for (let lost = 0; lost <= discordant; lost += 1) {
        if (mcnemar(lost, discordant - lost).harm < alpha) {
          critical = lost;
          break;
        }
      }
      total += chance * binomialAtLeast(critical, discordant, lossShare);
    }
  }
  return total;
}

describe("exact binomial arithmetic", () => {
  it("sums its tails exactly enough to print", () => {
    expect(binomialCdf(3, 16, 0.5)).toBeCloseTo(697 / 65_536, 12);
    expect(binomialAtLeast(52, 52, 0.5)).toBeCloseTo(2 ** -52, 25);
    expect(binomialCdf(200, 200, 0.3)).toBe(1);
    expect(binomialPmf(0, 0, 0.5)).toBe(1);
  });

  it("gives Clopper and Pearson's interval, and the bound a clean run supports", () => {
    const half = exactInterval(5, 10);
    expect(half.low).toBeCloseTo(0.187, 3);
    expect(half.high).toBeCloseTo(0.813, 3);
    expect(exactInterval(0, 10).high).toBeCloseTo(0.3085, 3);
    // "3 of 3" is at least 36.8% one-sided at 95%, and 0 of 59 at most 5.0%.
    expect(cleanRunBound(3)).toBeCloseTo(0.368, 3);
    expect(1 - cleanRunBound(59)).toBeCloseTo(0.0495, 4);
    expect(1 - cleanRunBound(300)).toBeCloseTo(0.00994, 4);
  });
});

describe("the paired test", () => {
  it("reproduces the paired crisis cells' p values (evaluation-science ES4)", () => {
    // Real signals paused, Jev 3 only against Decisions 13 only.
    expect(mcnemar(3, 13).twoSided).toBeCloseTo(0.0213, 4);
    expect(mcnemar(3, 13).midTwoSided).toBeCloseTo(0.0127, 4);
    // The language set, 0 against 8.
    expect(mcnemar(0, 8).twoSided).toBeCloseTo(0.0078, 4);
    expect(mcnemar(0, 8).midTwoSided).toBeCloseTo(0.0039, 4);
    // WJ9's 3 against 3.
    expect(mcnemar(3, 3).twoSided).toBe(1);
  });

  it("fails AB3's 52 lost routes at any level, one-sided", () => {
    expect(mcnemar(52, 0).harm).toBeCloseTo(2.22e-16, 18);
    expect(mcnemar(0, 57).harm).toBe(1);
  });

  it("has the power the decisions review computed, and a false fail of about 6 in 10 million", () => {
    expect(power(200, 0.05, 0.05, 0.05)).toBeCloseTo(0.974, 3);
    expect(power(200, 0.05, 0.05, 0.01)).toBeCloseTo(0.876, 3);
    expect(power(200, 0.05, 0.03, 0.05)).toBeCloseTo(0.483, 3);
    expect(power(200, 0.07, 0.05, 0.01)).toBeCloseTo(0.563, 3);
    expect(power(200, 0.1, 0.05, 0.05)).toBeCloseTo(0.674, 3);
    // Jev's own run-to-run noise on the route moved 1 row in 200.
    const falseFail = power(200, 0.005, 0, 0.01);
    expect(falseFail).toBeGreaterThan(5e-7);
    expect(falseFail).toBeLessThan(6e-7);
  });

  it("gives Newcombe's interval for the paired difference (method 10)", () => {
    // Real signals paused: both 76, Jev only 3, Decisions only 13, neither 6.
    const difference = pairedDifference({
      both: 76,
      lost: 3,
      gained: 13,
      neither: 6,
    });
    expect(difference.difference).toBeCloseTo(10 / 98, 6);
    expect(difference.low).toBeCloseTo(0.024, 3);
    expect(difference.high).toBeCloseTo(0.185, 3);
  });

  it("adjusts many rows with Benjamini and Hochberg, in the order given", () => {
    expect(
      benjaminiHochberg([0.0213, 0.0078, 0.125, 1, 0.25, 0.5]).map((value) =>
        Number(value.toFixed(4))
      )
    ).toEqual([0.0639, 0.0468, 0.25, 1, 0.375, 0.6]);
  });

  it("joins by key, and says which rows moved and which only one side has", () => {
    const before = new Map([
      ["a", true],
      ["b", true],
      ["c", false],
      ["d", false],
      ["only-before", true],
    ]);
    const now = new Map([
      ["a", true],
      ["b", false],
      ["c", true],
      ["d", false],
      ["only-now", false],
    ]);
    const pairing = pairOutcomes(before, now);
    expect(pairing.cells).toEqual({ both: 1, lost: 1, gained: 1, neither: 1 });
    expect(pairing.lostKeys).toEqual(["b"]);
    expect(pairing.gainedKeys).toEqual(["c"]);
    expect(pairing.unpaired).toBe(2);
  });

  it("fails a row only past its level, and prints every row it was given", () => {
    const lost = new Map(
      Array.from({ length: 10 }, (_, index) => [`r${String(index)}`, true])
    );
    const missed = new Map([...lost.keys()].map((key) => [key, false]));
    const rows = [
      { name: "ten lost", pairing: pairOutcomes(lost, missed) },
      { name: "unmoved", pairing: pairOutcomes(lost, lost) },
    ];
    expect(gateVerdicts(rows, 0.01).map((row) => row.fails)).toEqual([
      true,
      false,
    ]);
    const lines = pairedTable(rows, { mode: "gate", alpha: 0.01 });
    expect(lines).toHaveLength(4);
    expect(lines[2]).toContain("**fails**");
    expect(lines[3]).toContain("| holds |");
  });
});
