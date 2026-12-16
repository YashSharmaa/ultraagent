/**
 * The guardrail's one-sided test (ES-SEQUENTIAL (f); evaluation-science ES2 and its review). Its
 * exact table reproduces the review's: at a healthy 3% it has fired 0.005, 0.018, 0.027, 0.032 and
 * 0.034 of the time by 20, 50, 100, 200 and 500 items, read after every one; at the plan's own 5%
 * line 0.178 by 100 and 0.355 by 500; at a harmful 10%, 0.160, 0.521, 0.811, 0.966 and 1.000. The
 * fakes are the plan's proof: 10,000 simulated streams at 3% and at 10%, within one point of 0.027
 * and 0.811 by 100. The rule as built, "over 5% of 20 or more", read every time, fires 41.8% of the
 * time by 100 at 3%.
 */
import { describe, expect, it } from "vitest";
import {
  guardrailFiredBy,
  guardrailPlan,
  guardrailRead,
  guardrailStream,
} from "../sprt";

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

const at = (rate: number, by: readonly number[], plan = guardrailPlan) =>
  by.map((items) =>
    Number((guardrailFiredBy(plan, rate, by).get(items) ?? 0).toFixed(3))
  );

describe("the guardrail's exact table", () => {
  it("reproduces the review: 3% healthy against 10% harmful at α 5%", () => {
    const by = [20, 50, 100, 200, 500];
    expect(at(0.03, by)).toEqual([0.005, 0.018, 0.027, 0.032, 0.034]);
    expect(at(0.05, [20, 50, 100, 500])).toEqual([0.025, 0.095, 0.178, 0.355]);
    expect(at(0.1, by)).toEqual([0.16, 0.521, 0.811, 0.966, 1]);
  });

  it("shows the other row the founders may choose: 5% healthy against 12%", () => {
    const fivePercent = { p0: 0.05, p1: 0.12, alpha: 0.05 };
    expect(at(0.05, [100], fivePercent)).toEqual([0.026]);
    expect(at(0.1, [100, 500], fivePercent)).toEqual([0.465, 0.934]);
  });

  it("never fires more than α at p0, however long it is read", () => {
    const fired = guardrailFiredBy(guardrailPlan, guardrailPlan.p0, [2000]);
    expect(fired.get(2000)).toBeLessThanOrEqual(guardrailPlan.alpha);
  });
});

describe("the guardrail's fakes: 10,000 streams read after every item", () => {
  it("fires by 100 within one point of 0.027 at 3% and 0.811 at 10%", () => {
    for (const [rate, expected, seed] of [
      [0.03, 0.027, 3],
      [0.1, 0.811, 10],
    ] as const) {
      const random = seeded(seed);
      let fired = 0;
      for (let stream = 0; stream < 10_000; stream += 1) {
        const outcomes = Array.from({ length: 100 }, () => random() < rate);
        if (guardrailStream(guardrailPlan, outcomes).fired) fired += 1;
      }
      expect(Math.abs(fired / 10_000 - expected)).toBeLessThanOrEqual(0.01);
    }
  });

  it("against the rule as built, over 5% of 20 or more read every time, which fires 41.8% by 100 at 3%", () => {
    const random = seeded(42);
    let rule = 0;
    let sequential = 0;
    for (let stream = 0; stream < 10_000; stream += 1) {
      const outcomes = Array.from({ length: 100 }, () => random() < 0.03);
      let events = 0;
      let ruleFired = false;
      for (const [index, event] of outcomes.entries()) {
        if (event) events += 1;
        if (index + 1 >= 20 && events / (index + 1) > 0.05) ruleFired = true;
      }
      if (ruleFired) rule += 1;
      if (guardrailStream(guardrailPlan, outcomes).fired) sequential += 1;
    }
    expect(Math.abs(rule / 10_000 - 0.418)).toBeLessThanOrEqual(0.015);
    expect(sequential / 10_000).toBeLessThan(0.04);
  });
});

describe("a guardrail read on running counts", () => {
  it("fires once its ratio reaches ln(1/α), and says how far it has come", () => {
    // 4 bad of 20: 4 ln(10/3) + 16 ln(0.9/0.97) = 4.816 - 1.199 = 3.617, past ln 20 = 2.996.
    expect(
      guardrailRead(guardrailPlan, { events: 4, items: 20 })
    ).toMatchObject({ fired: true });
    expect(guardrailRead(guardrailPlan, { events: 2, items: 20 }).fired).toBe(
      false
    );
    expect(guardrailRead(guardrailPlan, { events: 0, items: 0 }).ratio).toBe(0);
  });

  it("refuses counts that cannot be, and a plan whose healthy share is not below its harmful one", () => {
    expect(() => guardrailRead(guardrailPlan, { events: 3, items: 2 })).toThrow(
      RangeError
    );
    expect(() =>
      guardrailRead({ p0: 0.1, p1: 0.05, alpha: 0.05 }, { events: 0, items: 1 })
    ).toThrow(RangeError);
  });

  it("stays fired once it has fired, so later good items do not undo the action", () => {
    const stream = guardrailStream(guardrailPlan, [
      true,
      true,
      true,
      ...Array.from({ length: 200 }, () => false),
    ]);
    // Two bad in a row reach 2.408, short of ln 20; the third reaches 3.612.
    expect(stream).toMatchObject({ fired: true, at: 3 });
  });
});
