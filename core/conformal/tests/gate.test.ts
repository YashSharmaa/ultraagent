import { describe, expect, it } from "vitest";
import {
  actLine,
  catchLine,
  certifies,
  fewestActs,
  neverAct,
  perGroup,
  predictionSet,
  readAct,
  readCatch,
  setThreshold,
  upperBound,
} from "../gate";
import type { LabelledChance } from "../gate";
import { seeded } from "../recalibrate";

/** A reader that is calibrated by construction: each row's yes is drawn at its own chance. */
function calibratedRows(
  n: number,
  seed: number,
  group?: string
): LabelledChance[] {
  const random = seeded(seed);
  return Array.from({ length: n }, () => {
    const chance = Math.round(random() * 100) / 100;
    return { chance, yes: random() < chance, group };
  });
}

describe("exact bounds", () => {
  it("gives 1 − δ^(1/n) for no hits, and needs fewestActs rows to reach α", () => {
    expect(upperBound(0, 22, 0.9)).toBeCloseTo(1 - 0.1 ** (1 / 22), 6);
    const fewest = fewestActs({ alpha: 0.1, delta: 0.1 });
    expect(fewest).toBe(22);
    expect(upperBound(0, fewest, 0.9)).toBeLessThanOrEqual(0.1);
    expect(upperBound(0, fewest - 1, 0.9)).toBeGreaterThan(0.1);
  });
});

describe("catchLine", () => {
  it("keeps the miss rate at or under α on rows it was not fitted on", () => {
    const target = { alpha: 0.05, delta: 0.1 };
    let over = 0;
    const draws = 60;
    for (let draw = 0; draw < draws; draw += 1) {
      const fit = calibratedRows(600, 1000 + draw);
      const test = calibratedRows(4000, 9000 + draw);
      const { line, certified } = catchLine(fit, target);
      expect(certified).toBe(true);
      const real = test.filter((row) => row.yes);
      const missed =
        real.filter((row) => row.chance < line).length / real.length;
      if (missed > target.alpha) over += 1;
    }
    // Learn then Test holds at 1 − δ; on 60 draws, well under a quarter go over.
    expect(over / draws).toBeLessThanOrEqual(0.25);
  });

  it("fails closed to 0 with no real case to read", () => {
    const rows = [
      { chance: 0.2, yes: false },
      { chance: 0.9, yes: false },
    ];
    const line = catchLine(rows, { alpha: 0.05, delta: 0.1 });
    expect(line.line).toBe(0);
    expect(line.certified).toBe(false);
  });
});

describe("actLine", () => {
  it("bounds wrong acts among acts, and acts on fewer as α tightens", () => {
    const rows = calibratedRows(3000, 7);
    const loose = actLine(rows, { alpha: 0.1, delta: 0.1 });
    const tight = actLine(rows, { alpha: 0.03, delta: 0.1 });
    expect(loose.certified).toBe(true);
    expect(tight.line).toBeGreaterThanOrEqual(loose.line);
    expect(tight.coverage).toBeLessThanOrEqual(loose.coverage);
    expect(loose.wrongAmongActs.rate).toBeLessThanOrEqual(0.1);
  });

  it("never acts where too few rows could certify anything", () => {
    const rows = calibratedRows(30, 3);
    const line = actLine(rows, { alpha: 0.01, delta: 0.1 });
    expect(line.line).toBe(neverAct);
    expect(line.certified).toBe(false);
    expect(readAct(line.line, 1)).toBe("ask");
  });

  it("certifies a line production already reads only on the same exact bound", () => {
    const rows = Array.from({ length: 200 }, (_, index) => ({
      chance: index < 150 ? 0.95 : 0.2,
      yes: index < 150,
    }));
    expect(certifies(rows, "act", 0.9, { alpha: 0.02, delta: 0.1 })).toBe(true);
    expect(certifies(rows, "act", 0.1, { alpha: 0.02, delta: 0.1 })).toBe(
      false
    );
  });
});

describe("perGroup", () => {
  it("keeps a group's own line only where it is at least as safe as the pooled one", () => {
    const rows = [
      ...calibratedRows(800, 11, "en"),
      ...calibratedRows(10, 12, "tr"),
    ];
    const grouped = perGroup(
      rows,
      (part) => catchLine(part, { alpha: 0.05, delta: 0.1 }),
      60
    );
    expect(grouped.byGroup.tr?.own).toBe(false);
    expect(grouped.byGroup.tr?.line).toBe(grouped.pooled.line);
    const en = grouped.byGroup.en;
    const safeEnough = en?.own === true ? en.line <= grouped.pooled.line : true;
    expect(safeEnough).toBe(true);
  });
});

describe("prediction sets", () => {
  it("covers the true option at 1 − α, asks between options when unsure", () => {
    const trueChances = Array.from(
      { length: 99 },
      (_, index) => (index + 1) / 100
    );
    const threshold = setThreshold(trueChances, 0.1);
    expect(threshold).toBeGreaterThan(0);
    const covered =
      trueChances.filter((chance) => chance >= threshold).length / 99;
    expect(covered).toBeGreaterThanOrEqual(0.9);
    expect(
      predictionSet({ "19:00": 0.48, "21:00": 0.47, "20:00": 0.05 }, 0.3)
    ).toEqual(["19:00", "21:00"]);
    expect(predictionSet({ "21:00": 0.97, "19:00": 0.03 }, 0.3)).toEqual([
      "21:00",
    ]);
  });

  it("holds every option when too few rows say anything", () => {
    expect(setThreshold([0.9, 0.8], 0.1)).toBe(0);
  });
});

describe("reading a line", () => {
  it("fires a catch gate at or above its line", () => {
    expect(readCatch(0.3, 0.3)).toBe("fire");
    expect(readCatch(0.3, 0.29)).toBe("pass");
  });
});
