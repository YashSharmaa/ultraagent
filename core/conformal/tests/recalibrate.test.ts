import { describe, expect, it } from "vitest";
import {
  applyMap,
  crossFit,
  ece,
  fitIsotonic,
  fitPlatt,
  recalibrated,
  seeded,
} from "../recalibrate";

/** An overconfident reader: the truth is σ(logit(p) / 2.5), as decision models drift. */
function overconfident(n: number, seed: number) {
  const random = seeded(seed);
  return Array.from({ length: n }, () => {
    const truth = random();
    const logit = Math.log(truth / (1 - truth));
    const stated = 1 / (1 + Math.exp(-2.5 * logit));
    return {
      chance: Math.min(0.999, Math.max(0.001, stated)),
      yes: random() < truth,
    };
  });
}

describe("Platt", () => {
  it("finds a slope under 1 for an overconfident reader and lowers its ECE out of fold", () => {
    const rows = overconfident(2000, 5);
    const map = fitPlatt(rows);
    expect(map.kind).toBe("platt");
    expect(map.kind === "platt" ? map.slope : Infinity).toBeLessThan(0.6);
    const fit = crossFit(rows);
    const before = fit.candidates[0]?.ece ?? 0;
    const after =
      fit.candidates.find(({ kind }) => kind === fit.chosen)?.ece ?? before;
    expect(fit.chosen).not.toBe("identity");
    expect(after).toBeLessThan(before / 2);
  });
});

describe("isotonic", () => {
  it("is rising, and stays inside [0, 1]", () => {
    const map = fitIsotonic(overconfident(500, 9));
    expect(map.kind).toBe("isotonic");
    let last = -1;
    for (let chance = 0; chance <= 1; chance += 0.01) {
      const mapped = applyMap(map, chance);
      expect(mapped).toBeGreaterThanOrEqual(last - 1e-12);
      expect(mapped).toBeGreaterThanOrEqual(0);
      expect(mapped).toBeLessThanOrEqual(1);
      last = mapped;
    }
  });
});

describe("crossFit", () => {
  it("keeps the identity on too few rows", () => {
    const fit = crossFit(overconfident(30, 2));
    expect(fit.chosen).toBe("identity");
    expect(fit.map).toEqual({ kind: "identity" });
  });

  it("keeps the identity for a reader already calibrated", () => {
    const random = seeded(4);
    const rows = Array.from({ length: 1500 }, () => {
      const chance = random();
      return { chance, yes: random() < chance };
    });
    expect(ece(rows)).toBeLessThan(0.05);
    expect(crossFit(rows).chosen).toBe("identity");
  });
});

describe("recalibrated", () => {
  it("takes the first key with a map, and never another's", () => {
    const maps = {
      "lang:en": {
        danger: { kind: "platt" as const, intercept: 0, slope: 0.5 },
      },
    };
    expect(recalibrated(maps, ["in", "lang:hinglish"], "danger", 0.9)).toBe(
      0.9
    );
    expect(recalibrated(maps, ["us", "lang:en"], "danger", 0.9)).toBeLessThan(
      0.9
    );
  });
});
