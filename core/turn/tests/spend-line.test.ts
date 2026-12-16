/** What someone at their spend ceiling hears, and that it says when it lifts. */
import { describe, expect, it } from "vitest";
import { testPlane } from "@tests/helpers/control-plane";
import { spendCeilingText, testingCapOn } from "../entry";

const afternoonInIndia = Date.parse("2026-11-05T13:00:00Z");

describe("the line at a ceiling", () => {
  const plane = testPlane();

  it("says when it lifts on their own clock, since a day's window ends in UTC", () => {
    expect(
      spendCeilingText(plane, {
        now: afternoonInIndia,
        window: "day",
        zone: "Asia/Kolkata",
        grave: false,
      })
    ).toBe(
      "I've hit my limit for you for now, so I can't do more until 5:30 am."
    );
  });

  it("gives a length of time with no zone, because a time in UTC is nobody's", () => {
    expect(
      spendCeilingText(plane, {
        now: afternoonInIndia,
        window: "day",
        grave: false,
      })
    ).toContain("until about 11 hours from now");
    expect(
      spendCeilingText(plane, {
        now: Date.parse("2026-11-05T23:40:00Z"),
        window: "day",
        grave: false,
      })
    ).toContain("until about 1 hour from now");
  });

  it("gives a date for a month's window", () => {
    expect(
      spendCeilingText(plane, {
        now: afternoonInIndia,
        window: "month",
        zone: "Asia/Kolkata",
        grave: false,
      })
    ).toContain("until 1 December");
  });

  it("is kind first to someone telling us about a death", () => {
    const line = spendCeilingText(plane, {
      now: afternoonInIndia,
      window: "day",
      zone: "Asia/Kolkata",
      grave: true,
    });
    expect(line.startsWith("So sorry.")).toBe(true);
    expect(line).toContain("5:30 am");
  });

  it("says it is the founders' testing cap, set to save spend, when asked (TC1)", () => {
    expect(
      spendCeilingText(plane, {
        now: afternoonInIndia,
        window: "day",
        zone: "Asia/Kolkata",
        grave: false,
        testing: true,
      })
    ).toBe(
      "Testing spend cap reached, so I've paused to save costs until 5:30 am."
    );
  });

  it("keeps the grave line for someone telling us about a death or a danger, even while testing", () => {
    expect(
      spendCeilingText(plane, {
        now: afternoonInIndia,
        window: "day",
        grave: true,
        testing: true,
      })
    ).toMatch(/^So sorry\./u);
  });
});

describe("the founders' testing cap is on only at internal, with its toggle on (TC1)", () => {
  it.each([
    [{ status: "internal", features: { testingSpendNotice: true } }, true],
    [{ status: "internal", features: { testingSpendNotice: false } }, false],
    [{ status: "internal", features: {} }, false],
    [{ status: "beta", features: { testingSpendNotice: true } }, false],
    [{ status: "live", features: { testingSpendNotice: true } }, false],
    [undefined, false],
  ])("%j gives %s", (entry, on) => {
    expect(testingCapOn(entry, true)).toBe(on);
  });

  it("is never a closed-beta tester's, at internal with the founders (CBT2)", () => {
    expect(
      testingCapOn(
        { status: "internal", features: { testingSpendNotice: true } },
        false
      )
    ).toBe(false);
  });
});
