/**
 * The promise reader (ae-r1, AE5): a desk's "24-48 business hours" is its upper end, counted in the
 * sender's working week; a window with no promise verb is no promise; "24 hours a day" and a
 * "7-day return" are not windows. Since esc-windows (ESW9): each day is read in the zones the
 * calendar names, the latest end kept, and a public holiday its calendar holds is no working day.
 * The stated limit: a holiday no list holds (Diwali is no national holiday) reads as an ordinary day.
 * Since esc-windows' cold check (ESW15 to ESW17): every state's list the person could be in counts
 * on its own, the latest end kept; a day is a calendar day where they are, so a count ends at the
 * same time of day whatever the clocks did between; and a market's lists say the last day they hold.
 */
import { describe, expect, it } from "vitest";
import type { WorkingDaysBook } from "../../control-plane/working-days";
import {
  afterBusinessDays,
  afterCalendarDays,
  beforeHolidaysEnd,
  holidaysIn,
  holidaysKnownThrough,
  holidaysWhere,
  promisedInstant,
  readPromise,
  regionOfZone,
} from "../when-promised";

const hour = 60 * 60_000;
const day = 24 * hour;
// Tuesday 24 November 2026, 12:00 UTC.
const tuesday = Date.parse("2026-11-24T12:00:00Z");
// Friday 27 November 2026, 12:00 UTC.
const friday = Date.parse("2026-11-27T12:00:00Z");
const satSun = [0, 6];
const friSat = [5, 6];

describe("readPromise", () => {
  it.each([
    [
      "Our team will get back to you within 24-48 business hours.",
      { amount: 48, unit: "business_hours" },
    ],
    [
      "We aim to respond within 7 working days.",
      { amount: 7, unit: "business_days" },
    ],
    [
      "A member of our team will reply in 2-3 business days.",
      { amount: 3, unit: "business_days" },
    ],
    ["We will revert within 72 hours.", { amount: 72, unit: "hours" }],
    [
      "Your case will be reviewed within one week.",
      { amount: 1, unit: "weeks" },
    ],
    [
      "We usually respond within a business day.",
      { amount: 1, unit: "business_days" },
    ],
    [
      "Expect a response in 3 to 5 working days.",
      { amount: 5, unit: "business_days" },
    ],
    [
      "We aim to reply within 24 hours, but complex cases can take up to 10 working days to resolve.",
      { amount: 10, unit: "business_days" },
    ],
    [
      "Nous allons vous répondre. We'll get back to you within 24/48 hours.",
      { amount: 48, unit: "hours" },
    ],
  ])("reads %j", (text, window) => {
    expect(readPromise(text)).toEqual(window);
  });

  it.each([
    "Our helpline is open 24 hours a day, 7 days a week.",
    "You have a 7-day return window on this order.",
    "Your flight departs in 3 days.",
    "We received your message 2 days ago.",
    "Thank you for contacting us.",
    "",
  ])("reads no promise in %j", (text) => {
    expect(readPromise(text)).toBeUndefined();
  });
});

describe("promisedInstant", () => {
  it("counts business hours on working days only", () => {
    // Tuesday noon plus 48 working hours: Thursday noon.
    expect(
      promisedInstant({
        window: { amount: 48, unit: "business_hours" },
        from: tuesday,
        calendar: { weekend: satSun },
      })
    ).toBe(tuesday + 2 * day);
    // Friday noon plus 24 working hours: Monday noon, the weekend skipped.
    expect(
      promisedInstant({
        window: { amount: 24, unit: "business_hours" },
        from: friday,
        calendar: { weekend: satSun },
      })
    ).toBe(friday + 3 * day);
  });

  it("skips the sender's own weekend", () => {
    // Thursday noon plus 1 working day: Sunday where the weekend is Friday and Saturday.
    const thursday = tuesday + 2 * day;
    expect(afterBusinessDays(thursday, 1, { weekend: friSat })).toBe(
      thursday + 3 * day
    );
    expect(afterBusinessDays(thursday, 1, { weekend: satSun })).toBe(
      thursday + day
    );
  });

  it("reads plain hours, days and weeks as the clock does", () => {
    expect(
      promisedInstant({
        window: { amount: 72, unit: "hours" },
        from: friday,
        calendar: { weekend: satSun },
      })
    ).toBe(friday + 72 * hour);
    expect(
      promisedInstant({
        window: { amount: 1, unit: "weeks" },
        from: friday,
        calendar: { weekend: satSun },
      })
    ).toBe(friday + 7 * day);
  });

  it("states its limit: a holiday no list holds counts as an ordinary day", () => {
    // Diwali week 2026 (8 November is a Sunday): 3 working days from Friday 6 November is
    // Wednesday 11 November here, whatever a desk closed for the holiday would say.
    const diwaliFriday = Date.parse("2026-11-06T12:00:00Z");
    expect(
      new Date(
        afterBusinessDays(diwaliFriday, 3, { weekend: satSun })
      ).toISOString()
    ).toBe("2026-11-11T12:00:00.000Z");
  });
});

/** One made-up public holiday, Wednesday 2 December 2026, as a calendar's test of a date. */
function holiday(date: string) {
  return date === "2026-12-02";
}

/** Another list's made-up holiday, Thursday 3 December 2026 (ESW15). */
function second(date: string) {
  return date === "2026-12-03";
}

describe("working days as the person lives them (esc-windows, ESW9 to ESW11)", () => {
  // Monday 22:00 UTC is Tuesday 9 am in Sydney (daylight time, UTC+11).
  const mondayNight = Date.parse("2026-11-30T22:00:00Z");

  it("reads each day in the zone it is given, never UTC's weekday", () => {
    // Four working days from Tuesday 9 am in Sydney end on Monday 9 am there; on UTC's weekdays
    // they would end on Friday 22:00 UTC, Saturday morning in Sydney.
    expect(
      afterBusinessDays(mondayNight, 4, {
        weekend: satSun,
        zones: ["Australia/Sydney"],
      })
    ).toBe(mondayNight + 6 * day);
    expect(afterBusinessDays(mondayNight, 4, { weekend: satSun })).toBe(
      mondayNight + 4 * day
    );
  });

  it("keeps the latest end of every zone it names, so a count is never early anywhere the person could be", () => {
    expect(
      afterBusinessDays(mondayNight, 4, {
        weekend: satSun,
        zones: ["UTC", "Australia/Sydney"],
      })
    ).toBe(mondayNight + 6 * day);
  });

  it("skips a public holiday its calendar holds, as the date where the person is", () => {
    // Wednesday 2 December 2026 made a holiday: Tuesday 9 am plus 1 working day is Thursday.
    expect(
      afterBusinessDays(mondayNight, 1, {
        weekend: satSun,
        zones: ["Australia/Sydney"],
        holidays: [holiday],
      })
    ).toBe(mondayNight + 2 * day);
    // On UTC's dates the day after is still 1 December, a working day: the zone decides the date.
    expect(
      afterBusinessDays(mondayNight, 1, {
        weekend: satSun,
        holidays: [holiday],
      })
    ).toBe(mondayNight + day);
    // Working hours skip it too: 24 of them from Tuesday 11 am end on Thursday 11 am in Sydney.
    expect(
      promisedInstant({
        window: { amount: 24, unit: "business_hours" },
        from: mondayNight + 2 * hour,
        calendar: {
          weekend: satSun,
          zones: ["Australia/Sydney"],
          holidays: [holiday],
        },
      })
    ).toBe(mondayNight + 2 * hour + 2 * day);
  });

  const book: WorkingDaysBook = {
    holidays: [
      { market: "in", dates: [], yearly: ["01-26"], years: [], source: "x" },
      {
        market: "au",
        dates: ["2026-12-25"],
        years: [2026],
        source: "x",
      },
      {
        market: "au",
        region: "vic",
        dates: ["2026-11-03"],
        years: [2026],
        source: "x",
      },
    ],
    regions: [
      {
        market: "au",
        region: "vic",
        name: "Victoria",
        zones: ["Australia/Melbourne"],
      },
      {
        market: "au",
        region: "nsw",
        name: "New South Wales",
        zones: ["Australia/Sydney", "Australia/Broken_Hill"],
      },
      {
        market: "au",
        region: "act",
        name: "ACT",
        zones: ["Australia/Sydney"],
      },
    ],
  };

  it("holds a market's national holidays, its state's where one is named, and dates that fall every year", () => {
    const national = holidaysIn(book, "au");
    expect(national("2026-12-25")).toBe(true);
    expect(national("2026-11-03")).toBe(false);
    const victoria = holidaysIn(book, "au", "vic");
    expect(victoria("2026-11-03")).toBe(true);
    expect(victoria("2026-12-25")).toBe(true);
    expect(holidaysIn(book, "in")("2031-01-26")).toBe(true);
    expect(holidaysIn(book, "us")("2026-12-25")).toBe(false);
  });

  it("tells a state only from a zone that state alone keeps", () => {
    expect(regionOfZone(book, "au", "Australia/Melbourne")).toBe("vic");
    expect(regionOfZone(book, "au", "Australia/Broken_Hill")).toBe("nsw");
    // Sydney's zone is New South Wales's and the ACT's: it tells neither.
    expect(regionOfZone(book, "au", "Australia/Sydney")).toBeUndefined();
    expect(regionOfZone(book, "au", undefined)).toBeUndefined();
    expect(regionOfZone(book, "in", "Australia/Melbourne")).toBeUndefined();
  });

  // ESW15: where no zone tells one state, every state it could be counts, the latest end kept.
  it("gives every state's own list a zone could be in, and every state's where it tells none", () => {
    const dates = (zone: string | undefined) =>
      holidaysWhere(book, "au", zone).map((test) =>
        ["2026-11-03", "2026-12-25"].filter((date) => test(date))
      );
    // Melbourne's zone is Victoria's alone: its list and the national days.
    expect(dates("Australia/Melbourne")).toEqual([
      ["2026-11-03", "2026-12-25"],
    ]);
    // Sydney's is New South Wales's and the ACT's: each list on its own.
    expect(dates("Australia/Sydney")).toEqual([["2026-12-25"], ["2026-12-25"]]);
    // An unknown zone, or one no state keeps, could be any of the three.
    for (const zone of [undefined, "Asia/Bangkok"]) {
      expect(dates(zone)).toEqual([
        ["2026-11-03", "2026-12-25"],
        ["2026-12-25"],
        ["2026-12-25"],
      ]);
    }
    // A market with no states has its national list alone.
    expect(holidaysWhere(book, "in", undefined)).toHaveLength(1);
    expect(holidaysWhere(book, "in", undefined)[0]?.("2031-01-26")).toBe(true);
  });

  it("keeps the latest end of every holiday list it names, so a count is never early in any state the person could be in", () => {
    // Wednesday 2 December 2026 a holiday in one list, Thursday 3 December in another: from Tuesday
    // 9 am in Sydney, two working days end on Friday, not Thursday, wherever they could be.
    expect(
      afterBusinessDays(mondayNight, 2, {
        weekend: satSun,
        zones: ["Australia/Sydney"],
        holidays: [holiday, second],
      })
    ).toBe(mondayNight + 3 * day);
    // Never the union of the two: neither list alone keeps both days.
    expect(
      afterBusinessDays(mondayNight, 2, {
        weekend: satSun,
        zones: ["Australia/Sydney"],
        holidays: [(date) => holiday(date) || second(date)],
      })
    ).toBe(mondayNight + 6 * day);
  });

  // ESW17: a market's lists end where their last listed year does; yearly dates never run out.
  it("says the last day a market's lists hold in full, and whether a moment comes a day before it everywhere", () => {
    expect(holidaysKnownThrough(book, "au")).toBe("2026-12-31");
    expect(holidaysKnownThrough(book, "in")).toBeUndefined();
    expect(holidaysKnownThrough(book, "us")).toBeUndefined();
    // 31 December 2026 begins first at UTC+14, at 10:00 UTC on 30 December.
    expect(
      beforeHolidaysEnd(book, "au", Date.parse("2026-12-30T09:59:59Z"))
    ).toBe(true);
    expect(
      beforeHolidaysEnd(book, "au", Date.parse("2026-12-30T10:00:00Z"))
    ).toBe(false);
    expect(
      beforeHolidaysEnd(book, "in", Date.parse("2040-01-01T00:00:00Z"))
    ).toBe(true);
  });
});

// ESW16: a day is a calendar day where they are, so a count ends at the same time of day whatever
// the clocks did between. Melbourne's clocks go forward at 2 am on Sunday 4 October 2026 and back
// at 3 am on Sunday 4 April 2027.
describe("a day as the person's own calendar has it, across a change of the clocks (esc-windows, ESW16)", () => {
  const melbourne = { weekend: satSun, zones: ["Australia/Melbourne"] };

  it("ends working days at the same time of day there, so a later send never ends earlier", () => {
    // Saturday 3 October 2026 at 22:30 and at 23:30 there (UTC+10).
    const early = Date.parse("2026-10-03T12:30:00Z");
    const late = Date.parse("2026-10-03T13:30:00Z");
    // Ten working days on is Friday 16 October at 22:30 and at 23:30 (UTC+11), never at 00:30 that
    // morning, 23 hours early, nor an hour late.
    expect(afterBusinessDays(early, 10, melbourne)).toBe(
      Date.parse("2026-10-16T11:30:00Z")
    );
    expect(afterBusinessDays(late, 10, melbourne)).toBe(
      Date.parse("2026-10-16T12:30:00Z")
    );
    // When the clocks go back: Saturday 3 April 2027, 23:30 (UTC+11), ten working days on is
    // Friday 16 April, 23:30 (UTC+10), never 22:30.
    expect(
      afterBusinessDays(Date.parse("2027-04-03T12:30:00Z"), 10, melbourne)
    ).toBe(Date.parse("2027-04-16T13:30:00Z"));
  });

  it("counts a working day's hours as its own clock has them, on the day the clocks change", () => {
    // A desk whose weekend is Friday and Saturday works on Sunday 4 April 2027: 24 working hours
    // from Saturday 23:30 end at 23:30 on Sunday there, never an hour before.
    expect(
      promisedInstant({
        window: { amount: 24, unit: "business_hours" },
        from: Date.parse("2027-04-03T12:30:00Z"),
        calendar: { weekend: friSat, zones: ["Australia/Melbourne"] },
      })
    ).toBe(Date.parse("2027-04-04T13:30:00Z"));
  });

  it("reads days and weeks as the same time so many days on there", () => {
    // Saturday 3 April 2027, 23:30: seven days on is Saturday 10 April, 23:30 (UTC+10), an hour
    // more than seven times 24 hours.
    const from = Date.parse("2027-04-03T12:30:00Z");
    const week = Date.parse("2027-04-10T13:30:00Z");
    for (const window of [
      { amount: 7, unit: "days" },
      { amount: 1, unit: "weeks" },
    ] as const) {
      expect(promisedInstant({ window, from, calendar: melbourne })).toBe(week);
    }
    expect(afterCalendarDays(from, 7, ["Australia/Melbourne"])).toBe(week);
    // Every zone named counts on its own, the latest end kept: Brisbane keeps no daylight saving.
    expect(
      afterCalendarDays(from, 7, ["Australia/Brisbane", "Australia/Melbourne"])
    ).toBe(week);
    expect(afterCalendarDays(from, 7, ["Australia/Brisbane"])).toBe(
      from + 7 * day
    );
  });

  it("takes the moment after the gap for a time the clocks skip, and the later of two for a time they repeat", () => {
    // 2:30 on Sunday 4 October 2026 never happens in Melbourne: a day after 2:30 on Saturday is
    // 3:30 that Sunday, the moment after the gap.
    const saturday = Date.parse("2026-10-02T16:30:00Z");
    expect(afterCalendarDays(saturday, 1, ["Australia/Melbourne"])).toBe(
      Date.parse("2026-10-03T16:30:00Z")
    );
    // 2:30 on Sunday 4 April 2027 happens twice: a day after 2:30 on Saturday is the second.
    const april = Date.parse("2027-04-02T15:30:00Z");
    expect(afterCalendarDays(april, 1, ["Australia/Melbourne"])).toBe(
      Date.parse("2027-04-03T16:30:00Z")
    );
  });
});
