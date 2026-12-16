/**
 * A chaser is sent as asked for (`askedForThisTime`), so quiet hours do not hold it: its own night
 * does (cold audit 297). The night began at 22:00, but the US's and Canada's quiet hours begin at
 * 21:00, so a chaser due at 21:30 in New York went in their quiet hours. The night now begins at
 * 21:00, the earliest any market's quiet hours start.
 */
import { describe, expect, it } from "vitest";
import { chaseAt, laterAt, offNight } from "../chase";

const newYork = "America/New_York";
/** Monday 2026-11-09, 21:30 in New York (EST, UTC-5). */
const lateMonday = Date.parse("2026-11-10T02:30:00Z");
/** Three days on is Thursday 21:30, in their night: it waits for 09:00 on Friday 2026-11-13. */
const fridayMorning = "2026-11-13T14:00:00.000Z";

describe("a chaser's night (cold audit 297)", () => {
  it("moves 21:30 in New York to 09:00, for 'in 3 days' and for [Later]'s three days", () => {
    expect(
      new Date(
        chaseAt({ afterDays: 3, zone: newYork, now: lateMonday }) ?? 0
      ).toISOString()
    ).toBe(fridayMorning);
    expect(
      new Date(
        laterAt({ choice: "three_days", zone: newYork, now: lateMonday })
      ).toISOString()
    ).toBe(fridayMorning);
  });

  it("leaves 20:59 where it is", () => {
    const early = Date.parse("2026-11-10T01:59:00Z");
    expect(offNight(early, newYork)).toBe(early);
  });
});
