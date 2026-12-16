import { describe, expect, it } from "vitest";
import { bookingFields } from "@core/conformal/fields";
import { moreConfirmationCases } from "../commit-cases";
import { fieldCases } from "../field-cases";
import { measureGate } from "../run";
import type { Row } from "../run";

describe("the made-up labelled sets", () => {
  it("has rights and wrongs for every field, with unique ids", () => {
    const cases = fieldCases();
    expect(new Set(cases.map((one) => one.id)).size).toBe(cases.length);
    for (const field of bookingFields) {
      const mine = cases.filter((one) => one.field === field);
      expect(mine.filter((one) => one.right).length).toBeGreaterThanOrEqual(50);
      expect(mine.filter((one) => !one.right).length).toBeGreaterThanOrEqual(
        40
      );
    }
  });

  it("never proposes the right value as a wrong one", () => {
    const cases = fieldCases();
    const right = new Map(
      cases
        .filter((one) => one.right)
        .map((one) => [`${one.message}|${one.field}`, one.proposed])
    );
    for (const one of cases.filter((item) => !item.right)) {
      expect(right.get(`${one.message}|${one.field}`)).not.toBe(one.proposed);
    }
  });

  it("gives the commit gate enough successes to certify 2% at 90% (114 or more with the first set)", () => {
    const more = moreConfirmationCases();
    expect(new Set(more.map((one) => one.id)).size).toBe(more.length);
    expect(
      more.filter((one) => one.label === "success").length
    ).toBeGreaterThanOrEqual(114 - 42);
    expect(more.every((one) => !/\{ref\}|\{total\}/u.test(one.after))).toBe(
      true
    );
  });
});

describe("measureGate", () => {
  it("measures a calibrated act gate held out under its target", () => {
    const rows: Row[] = Array.from({ length: 1200 }, (_, index) => {
      const chance = (index % 100) / 100 + 0.005;
      return {
        id: String(index),
        chance,
        yes: (index * 7919) % 1000 < chance * 1000,
      };
    });
    const result = measureGate(
      {
        name: "test",
        kind: "act",
        question: "q",
        source: "made up",
        target: { alpha: 0.1, delta: 0.1 },
        rows,
        enforce: true,
      },
      { draws: 5 }
    );
    expect(result.shipped.certified).toBe(true);
    expect(result.heldOut.rate.rate).toBeLessThanOrEqual(0.12);
  });
});
