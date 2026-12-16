import { describe, expect, it } from "vitest";
import { seeded } from "@core/conformal/recalibrate";
import {
  clusterBootstrap,
  floorFromPasses,
  floorFromSummary,
  pairedGap,
  readGap,
  rerunNoise,
} from "../floor";
import { fisherExact, languageBias } from "../judge-bias";

describe("the noise floor from a summary", () => {
  it("bounds the floor between the groups' own spread and the most a [0, 1] score can vary", () => {
    const floor = floorFromSummary({
      groups: [
        { n: 60, total: 0.93 },
        { n: 50, total: 0.9 },
        { n: 41, total: 0.86 },
      ],
      cases: 92,
    });
    expect(floor.turns).toBe(151);
    expect(floor.varianceLow).toBeLessThan(floor.varianceHigh);
    expect(floor.floorLow).toBeLessThan(floor.floorHigh);
    // 0.906 against 0.900 is inside it; 0.2 clears it.
    expect(readGap(0.006, floor)).toBe("noise");
    expect(readGap(0.2, floor)).toBe("real");
  });
});

function passOf(seed: number, shift = 0) {
  const random = seeded(seed);
  return Array.from({ length: 300 }, (_, index) => ({
    caseId: `c${String(Math.floor(index / 3))}`,
    score: Math.min(1, Math.max(0, 0.85 + shift + (random() - 0.5) * 0.3)),
  }));
}

describe("the noise floor from kept turns", () => {
  it("reads the case-level error and a run-to-run spread", () => {
    const one = clusterBootstrap(passOf(1), { draws: 300 });
    expect(one.cases).toBe(100);
    expect(one.se).toBeGreaterThan(0);
    const floor = floorFromPasses([passOf(1), passOf(2), passOf(3)]);
    expect(floor.runSd).toBeDefined();
    expect(floor.floor).toBeGreaterThan(0);
  });

  it("calls a paired gap real only when its interval leaves zero", () => {
    expect(pairedGap(passOf(1), passOf(2), { draws: 500 }).real).toBe(false);
    expect(pairedGap(passOf(1, 0.1), passOf(1), { draws: 500 }).real).toBe(
      true
    );
  });

  it("counts flips across a line on a rerun", () => {
    const noise = rerunNoise(
      [
        { one: 0.29, two: 0.31 },
        { one: 0.9, two: 0.91 },
        { one: 0.1, two: 0.1 },
      ],
      [0.3]
    );
    expect(noise.flips).toEqual([{ line: 0.3, flipped: 1 }]);
    expect(noise.meanAbsChange).toBeCloseTo(0.01, 6);
  });
});

describe("judge bias by language", () => {
  it("gives Fisher's exact p as the textbook does (the tea-tasting table)", () => {
    expect(fisherExact(3, 1, 1, 3)).toBeCloseTo(0.486, 3);
    expect(fisherExact(10, 0, 0, 10)).toBeLessThan(0.0001);
  });

  it("finds a language whose false yeses run well above English's, and not one inside chance", () => {
    const rows = [
      ...Array.from({ length: 200 }, (_, index) => ({
        language: "en",
        yes: index < 100,
        saidYes: index < 100 || index < 104,
      })),
      ...Array.from({ length: 40 }, (_, index) => ({
        language: "hinglish",
        yes: index < 20,
        saidYes: index < 30,
      })),
      ...Array.from({ length: 10 }, (_, index) => ({
        language: "tr",
        yes: index < 5,
        saidYes: index < 5,
      })),
    ];
    const bias = languageBias(rows);
    expect(
      bias.languages.find((one) => one.language === "hinglish")?.biased
    ).toBe(true);
    expect(bias.languages.find((one) => one.language === "tr")?.biased).toBe(
      false
    );
  });
});
