/**
 * The judge's drift, read against each market's own baseline (ES-PRODUCT-JUDGE): a market whose case
 * mix differs from another's is not an alarm, a doubling of a state's share is, a new model starts
 * its own baseline, and a market with too few claims says so rather than guessing.
 */
import { describe, expect, it } from "vitest";
import { judgeDrift } from "../drift";
import type { JudgeWeek } from "../drift";

/** A seeded generator (mulberry32), so each run draws the same weeks. */
function seeded(seed: number) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function weeks(input: {
  readonly market: string;
  readonly model?: string;
  readonly claims: number;
  readonly shares: readonly {
    readonly unchecked: number;
    readonly silent: number;
    readonly contradicted: number;
  }[];
  readonly seed: number;
}): JudgeWeek[] {
  const random = seeded(input.seed);
  return input.shares.map((share, index) => {
    const draw = (p: number) =>
      Array.from({ length: input.claims }, () => random() < p).filter(Boolean)
        .length;
    return {
      market: input.market,
      model: input.model ?? "jev-2",
      week: `2026-${String(1 + Math.floor(index / 4)).padStart(2, "0")}-${String(1 + (index % 4) * 7).padStart(2, "0")}`,
      claims: input.claims,
      unchecked: draw(share.unchecked),
      silent: draw(share.silent),
      contradicted: draw(share.contradicted),
    };
  });
}

const steady = (
  share: { unchecked: number; silent: number; contradicted: number },
  n: number
) => Array.from({ length: n }, () => share);

describe("the judge's drift", () => {
  it("reads each market against its own baseline, so a different case mix is no alarm", () => {
    const usual = { unchecked: 0.02, silent: 0.1, contradicted: 0.03 };
    // India's results are hedged three times as often, every week alike: its own normal.
    const india = { unchecked: 0.02, silent: 0.3, contradicted: 0.05 };
    const readings = judgeDrift([
      ...weeks({
        market: "us",
        claims: 400,
        shares: steady(usual, 20),
        seed: 1,
      }),
      ...weeks({
        market: "in",
        claims: 400,
        shares: steady(india, 20),
        seed: 2,
      }),
    ]);
    expect(readings.map(({ market, status }) => [market, status])).toEqual([
      ["us", "steady"],
      ["in", "steady"],
    ]);
  });

  it("alarms within weeks when a state's share doubles, and names the state", () => {
    const usual = { unchecked: 0.02, silent: 0.1, contradicted: 0.03 };
    const swapped = { unchecked: 0.02, silent: 0.2, contradicted: 0.03 };
    const [reading] = judgeDrift(
      weeks({
        market: "us",
        claims: 400,
        shares: [...steady(usual, 4), ...steady(swapped, 4)],
        seed: 3,
      })
    );
    expect(reading?.status).toBe("drifted");
    expect(reading?.alarms.map(({ state }) => state)).toEqual(["silent"]);
    // The swap came after week 4; the alarm comes at or after it, never before.
    expect(
      reading?.alarms[0]?.week.localeCompare("2026-02-01")
    ).toBeGreaterThanOrEqual(0);
  });

  it("raises no false alarm over a year of in-control weeks, in 20 seeded markets", () => {
    const usual = { unchecked: 0.02, silent: 0.1, contradicted: 0.03 };
    let alarms = 0;
    for (let seed = 10; seed < 30; seed += 1) {
      const [reading] = judgeDrift(
        weeks({ market: "us", claims: 300, shares: steady(usual, 52), seed })
      );
      if (reading?.status === "drifted") alarms += 1;
    }
    expect(alarms).toBe(0);
  });

  it("starts a new baseline for a new model, and says when there is too little to read", () => {
    const usual = { unchecked: 0.02, silent: 0.1, contradicted: 0.03 };
    const readings = judgeDrift([
      ...weeks({
        market: "us",
        claims: 400,
        shares: steady(usual, 6),
        seed: 4,
      }),
      ...weeks({
        market: "us",
        model: "jev-3",
        claims: 400,
        shares: steady(usual, 1),
        seed: 5,
      }),
      ...weeks({ market: "au", claims: 20, shares: steady(usual, 3), seed: 6 }),
    ]);
    expect(
      readings.map(({ market, model, status }) => [market, model, status])
    ).toEqual([
      ["us", "jev-2", "steady"],
      ["us", "jev-3", "not_enough"],
      ["au", "jev-2", "not_enough"],
    ]);
  });
});
