/**
 * The day a reminder is offered for, before a date someone told us of (SXS2-5). Acceptance
 * scenario 04 of 2026-11-26: "my sister Meera's birthday is 14 December" got "Saved all three." and
 * diet advice, and no offer of a reminder a few days before. Made-up days.
 */
import { describe, expect, it } from "vitest";
import { remindBefore } from "../remind-before";

const rule = {
  daysBefore: 3,
  leastDaysAhead: 2,
  mostDaysAhead: 366,
  at: "09:00",
};

describe("a reminder before a date they told us of (SXS2-5)", () => {
  it("goes a few days before, at nine on their clock", () => {
    expect(
      remindBefore({
        date: "2026-12-14",
        today: "2026-11-26",
        zone: "Asia/Kolkata",
        rule,
      })
    ).toEqual({ day: "2026-12-11", instant: "2026-12-11T03:30:00.000Z" });
    // Another zone, the same wall clock.
    expect(
      remindBefore({
        date: "2026-12-14",
        today: "2026-11-26",
        zone: "Australia/Sydney",
        rule,
      })?.instant
    ).toBe("2026-12-10T22:00:00.000Z");
  });

  it("goes the day before a date only two or three days off, and never today", () => {
    expect(
      remindBefore({
        date: "2026-11-29",
        today: "2026-11-26",
        zone: "Asia/Kolkata",
        rule,
      })?.day
    ).toBe("2026-11-27");
    expect(
      remindBefore({
        date: "2026-11-28",
        today: "2026-11-26",
        zone: "Asia/Kolkata",
        rule,
      })?.day
    ).toBe("2026-11-27");
  });

  it("offers none for tomorrow, a day gone, a year off, a day that is not one, or no clock", () => {
    for (const date of [
      "2026-11-27",
      "2026-11-26",
      "2026-11-01",
      "2027-12-01",
      "2026-02-30",
      "14 December",
    ]) {
      expect(
        remindBefore({ date, today: "2026-11-26", zone: "Asia/Kolkata", rule })
      ).toBeUndefined();
    }
    expect(
      remindBefore({
        date: "2026-12-14",
        today: "2026-11-26",
        zone: undefined,
        rule,
      })
    ).toBeUndefined();
  });
});
