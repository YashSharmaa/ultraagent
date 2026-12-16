import { describe, expect, it } from "vitest";
import {
  isZone,
  nextOnClock,
  nowLine,
  offsetMinutes,
  roughDate,
  timeAt,
} from "../clock";

/** 1:08 pm in India on the day of the first phone test, when it said 1:43 for 1:13. */
const firstPhoneTest = Date.parse("2026-11-05T07:38:00Z");

describe("a time worked out properly", () => {
  it("adds five minutes to 1:08 pm and gets 1:13 pm", () => {
    expect(
      timeAt({ now: firstPhoneTest, zone: "Asia/Kolkata", inMinutes: 5 })
    ).toMatchObject({
      time: "1:13 pm",
      zoneName: "India Standard Time",
      zone: "Asia/Kolkata",
      today: true,
    });
  });

  it("gives the time now with nothing else to go on", () => {
    expect(timeAt({ now: firstPhoneTest, zone: "Asia/Kolkata" })).toMatchObject(
      {
        time: "1:08 pm",
      }
    );
  });

  it("says when that is not today any more", () => {
    expect(
      timeAt({ now: firstPhoneTest, zone: "Asia/Kolkata", inMinutes: 12 * 60 })
    ).toMatchObject({ time: "1:08 am", today: false });
    expect(
      timeAt({ now: firstPhoneTest, zone: "Asia/Kolkata", inMinutes: 12 * 60 })
    ).toHaveProperty("day", expect.stringContaining("6 November"));
  });

  it("reads a clock in one place in another", () => {
    expect(
      timeAt({
        now: firstPhoneTest,
        zone: "Asia/Kolkata",
        at: "20:00",
        showIn: "Asia/Tokyo",
      })
    ).toMatchObject({ time: "11:30 pm", zone: "Asia/Tokyo" });
    expect(
      timeAt({
        now: firstPhoneTest,
        zone: "Asia/Kolkata",
        at: "20:00",
        atZone: "Asia/Tokyo",
      })
    ).toMatchObject({ time: "4:30 pm", zone: "Asia/Kolkata" });
  });

  it("gives the time now somewhere else, half hour zones included", () => {
    expect(
      timeAt({ now: firstPhoneTest, showIn: "Asia/Kathmandu" })
    ).toMatchObject({ time: "1:23 pm" });
    expect(
      timeAt({ now: firstPhoneTest, showIn: "America/St_Johns" })
    ).toMatchObject({ time: "4:08 am" });
  });

  it("goes by the date it is given, across a change of clocks", () => {
    // New York changes on 2026-11-01, so these are an hour apart in UTC's terms.
    expect(
      timeAt({
        now: firstPhoneTest,
        at: "2026-10-31T12:00",
        atZone: "America/New_York",
        showIn: "UTC",
      })
    ).toMatchObject({ time: "4:00 pm" });
    expect(
      timeAt({
        now: firstPhoneTest,
        at: "2026-11-02T12:00",
        atZone: "America/New_York",
        showIn: "UTC",
      })
    ).toMatchObject({ time: "5:00 pm" });
  });

  it("moves a time the clock skips an hour on, and takes the first of one it shows twice", () => {
    expect(
      timeAt({
        now: firstPhoneTest,
        at: "2027-03-14T02:30",
        atZone: "America/New_York",
        showIn: "America/New_York",
      })
    ).toMatchObject({ time: "3:30 am" });
    expect(
      timeAt({
        now: firstPhoneTest,
        at: "2026-11-01T01:30",
        atZone: "America/New_York",
        showIn: "UTC",
      })
    ).toMatchObject({ time: "5:30 am" });
  });

  it("has no clock time to give with no zone, because UTC is nobody's time", () => {
    expect(timeAt({ now: firstPhoneTest, at: "20:00" })).toEqual({
      problem: "no_zone",
    });
    expect(timeAt({ now: firstPhoneTest })).toEqual({ problem: "no_zone" });
  });

  it("still gives the moment for minutes from now, which needs no zone", () => {
    expect(timeAt({ now: firstPhoneTest, inMinutes: 5 })).toEqual({
      instant: new Date(firstPhoneTest + 5 * 60_000).toISOString(),
      inMinutes: 5,
    });
  });

  it("says the moment as well as the clock, so a reminder is never set early", () => {
    expect(
      timeAt({
        now: firstPhoneTest + 20_000,
        zone: "Asia/Kolkata",
        inMinutes: 5,
      })
    ).toMatchObject({
      instant: new Date(firstPhoneTest + 20_000 + 5 * 60_000).toISOString(),
    });
  });

  it.each(["25:00", "8pm", "tomorrow", "2026-13-45", "20:60"])(
    "will not read %s as a time",
    (at) => {
      expect(timeAt({ now: firstPhoneTest, zone: "Asia/Kolkata", at })).toEqual(
        {
          problem: "bad_time",
        }
      );
    }
  );

  it("will not read a zone that is not one", () => {
    expect(
      timeAt({
        now: firstPhoneTest,
        zone: "Asia/Kolkata",
        showIn: "Mars/Olympus",
      })
    ).toEqual({ problem: "bad_zone" });
  });
});

describe("what a zone is", () => {
  it("is a real name, and not letters a library happens to take", () => {
    expect(isZone("Asia/Kolkata")).toBe(true);
    expect(isZone("UTC")).toBe(true);
    // The runtime reads these as Asia/Calcutta and America/Panama, which is not what anyone means.
    expect(isZone("IST")).toBe(false);
    expect(isZone("EST")).toBe(false);
    expect(isZone("Mars/Olympus")).toBe(false);
  });

  it("knows how far ahead a place is, on the day", () => {
    expect(offsetMinutes(firstPhoneTest, "Asia/Kolkata")).toBe(330);
    expect(
      offsetMinutes(Date.parse("2026-07-01T00:00:00Z"), "America/New_York")
    ).toBe(-240);
    expect(
      offsetMinutes(Date.parse("2026-12-01T00:00:00Z"), "America/New_York")
    ).toBe(-300);
  });
});

describe("what a turn is told", () => {
  it("says the whole of it, in words a person would use", () => {
    expect(nowLine(firstPhoneTest, "Asia/Kolkata")).toBe(
      "Thursday 5 November 2026 at 1:08 pm India Standard Time (Asia/Kolkata)"
    );
  });

  it("gives a date with no clock in it", () => {
    expect(roughDate(firstPhoneTest)).toContain("5 November 2026");
    expect(roughDate(firstPhoneTest)).not.toMatch(/\d:\d/u);
  });
});

/**
 * The founders' reminder rule (decision DLN4, known issue I-19): a time named with no date is the
 * next one on their own clock, so one already past today is tomorrow's, said and never asked; and
 * a city named beside it in the same message does not move it unless the time is said to be that
 * place's. Run after 6 pm in India, a live model asked "tomorrow in India, or today in Sydney?".
 */
describe("a reminder's time, as the founders' rule reads it (DLN4)", () => {
  const india = "Asia/Kolkata";
  /** 5:30 pm and 7 pm in India on 17 November 2026. */
  const beforeSix = Date.parse("2026-11-17T12:00:00Z");
  const afterSix = Date.parse("2026-11-17T13:30:00Z");

  it("before the named time, it is today's", () => {
    expect(nextOnClock("18:00", india, beforeSix)).toEqual({
      at: Date.parse("2026-11-17T12:30:00Z"),
      nextDay: false,
    });
    expect(timeAt({ now: beforeSix, zone: india, at: "18:00" })).toMatchObject({
      time: "6:00 pm",
      today: true,
    });
    expect(
      timeAt({ now: beforeSix, zone: india, at: "18:00" })
    ).not.toHaveProperty("nextDay");
  });

  it("after it, the same time tomorrow, and it says so", () => {
    expect(nextOnClock("18:00", india, afterSix)).toEqual({
      at: Date.parse("2026-11-18T12:30:00Z"),
      nextDay: true,
    });
    expect(timeAt({ now: afterSix, zone: india, at: "18:00" })).toMatchObject({
      time: "6:00 pm",
      day: "Wednesday 18 November",
      today: false,
      nextDay: true,
      instant: "2026-11-18T12:30:00.000Z",
    });
  });

  it("at the very minute, the moment has gone, so it is tomorrow's", () => {
    expect(
      nextOnClock("18:00", india, Date.parse("2026-11-17T12:30:00Z"))
    ).toEqual({ at: Date.parse("2026-11-18T12:30:00Z"), nextDay: true });
  });

  it("across midnight: 12 am late in the evening is in minutes, and just after midnight a day on", () => {
    // 11:30 pm in India.
    const lateEvening = Date.parse("2026-11-17T18:00:00Z");
    expect(nextOnClock("00:00", india, lateEvening)).toEqual({
      at: Date.parse("2026-11-17T18:30:00Z"),
      nextDay: true,
    });
    expect(nextOnClock("23:45", india, lateEvening)).toEqual({
      at: Date.parse("2026-11-17T18:15:00Z"),
      nextDay: false,
    });
    // 12:10 am on 18 November in India.
    const pastMidnight = Date.parse("2026-11-17T18:40:00Z");
    expect(nextOnClock("00:00", india, pastMidnight)).toEqual({
      at: Date.parse("2026-11-18T18:30:00Z"),
      nextDay: true,
    });
    expect(nextOnClock("23:00", india, pastMidnight)).toEqual({
      at: Date.parse("2026-11-18T17:30:00Z"),
      nextDay: false,
    });
    expect(timeAt({ now: lateEvening, zone: india, at: "0:00" })).toMatchObject(
      { time: "12:00 am", day: "Wednesday 18 November", nextDay: true }
    );
  });

  it("a second city in the same message: their own clock, unless the time is that place's", () => {
    // "what time is it in Sydney, and set a reminder at 6pm", at 7 pm in India.
    const theirs = timeAt({
      now: afterSix,
      zone: india,
      at: "18:00",
      showIn: "Australia/Sydney",
    });
    expect(theirs).toMatchObject({
      instant: "2026-11-18T12:30:00.000Z",
      zone: "Australia/Sydney",
      time: "11:30 pm",
      nextDay: true,
    });
    // "remind me at 6pm Sydney time": that place's 6 pm, still to come there, so today's there.
    expect(
      timeAt({
        now: afterSix,
        zone: india,
        at: "18:00",
        atZone: "Australia/Sydney",
      })
    ).toMatchObject({ instant: "2026-11-18T07:00:00.000Z", time: "12:30 pm" });
    expect(
      timeAt({
        now: afterSix,
        zone: india,
        at: "18:00",
        atZone: "Australia/Sydney",
      })
    ).not.toHaveProperty("nextDay");
  });

  it("a time given with its date is that date's, past or not", () => {
    expect(nextOnClock("2026-11-17T18:00", india, afterSix)).toEqual({
      at: Date.parse("2026-11-17T12:30:00Z"),
      nextDay: false,
    });
  });

  it("tomorrow's time is read on tomorrow's clock, across a change of clocks", () => {
    // 11 pm in New York on 31 October 2026, the night before it goes back an hour.
    const night = Date.parse("2026-11-01T03:00:00Z");
    expect(nextOnClock("22:00", "America/New_York", night)).toEqual({
      at: Date.parse("2026-11-02T03:00:00Z"),
      nextDay: true,
    });
  });
});

// VCE3 (the voice round, 2026-11-23): a time in another city came back with no offset and no gap, so
// the reply never said which zone or how far behind. Code works out
// both, as it works out the time, and the reply quotes them.
describe("another city's time with its offset and the gap from theirs (VCE3)", () => {
  const mondayInLondon = Date.parse("2026-11-23T12:00:00Z");

  it("gives the shown zone's offset and how far it is from theirs", () => {
    expect(
      timeAt({
        now: mondayInLondon,
        zone: "Europe/London",
        at: "2026-11-23T16:00",
        showIn: "Australia/Sydney",
      })
    ).toMatchObject({
      time: "3:00 am",
      day: "Tuesday 24 November",
      utcOffset: "UTC+11",
      fromTheirs: "11 hours ahead of theirs",
    });
  });

  it("says a half hour, and behind, and reads a clock in another zone shown in theirs", () => {
    expect(
      timeAt({
        now: mondayInLondon,
        zone: "Asia/Kolkata",
        showIn: "America/New_York",
      })
    ).toMatchObject({
      utcOffset: "UTC-5",
      fromTheirs: "10 hours 30 minutes behind theirs",
    });
    expect(
      timeAt({
        now: mondayInLondon,
        zone: "Asia/Kolkata",
        at: "09:00",
        atZone: "Europe/London",
      })
    ).toMatchObject({
      time: "2:30 pm",
      utcOffset: "UTC+5:30",
      fromTheirs: "5 hours 30 minutes behind theirs",
    });
  });

  it("names no gap where only their own clock is in it, or theirs is not known", () => {
    const own = timeAt({ now: mondayInLondon, zone: "Asia/Kolkata" });
    expect(own).toMatchObject({ utcOffset: "UTC+5:30" });
    expect(own).not.toHaveProperty("fromTheirs");
    expect(
      timeAt({ now: mondayInLondon, showIn: "Asia/Tokyo" })
    ).not.toHaveProperty("fromTheirs");
  });
});

// BU-6 (EVA2): "remind me in 3 days" went at 5:11 am, the clock time it was asked at, three days
// on. Whole days land that day as their day starts, or at a time they gave; minutes stay exact.
describe("whole days from now (EVA2)", () => {
  /** 5:11 am in India on 6 December, as the live reminder went off. */
  const early = Date.parse("2026-12-05T23:41:00Z");

  it("lands that day as their day starts, never at the clock time it is now", () => {
    expect(
      timeAt({
        now: early,
        zone: "Asia/Kolkata",
        inDays: 3,
        dayStartsAt: "08:00",
      })
    ).toMatchObject({
      time: "8:00 am",
      instant: "2026-12-09T02:30:00.000Z",
    });
    // A week is seven of them, on any zone's own calendar.
    expect(
      timeAt({
        now: early,
        zone: "America/New_York",
        inDays: 7,
        dayStartsAt: "08:00",
      })
    ).toMatchObject({ time: "8:00 am", day: "Saturday 12 December" });
  });

  it("keeps a time they gave on that day, and a model's minutes beside it change nothing", () => {
    expect(
      timeAt({
        now: early,
        zone: "Asia/Kolkata",
        inDays: 3,
        inMinutes: 3 * 24 * 60,
        at: "18:00",
        dayStartsAt: "08:00",
      })
    ).toMatchObject({ time: "6:00 pm", instant: "2026-12-09T12:30:00.000Z" });
  });

  it("is whole days from now with no clock to read a day on, and unreadable with no start", () => {
    expect(timeAt({ now: early, inDays: 2 })).toEqual({
      instant: "2026-12-07T23:41:00.000Z",
      inMinutes: 2 * 24 * 60,
    });
    expect(timeAt({ now: early, zone: "Asia/Kolkata", inDays: 2 })).toEqual({
      problem: "bad_time",
    });
  });

  it("leaves minutes from now exact", () => {
    expect(
      timeAt({ now: early, zone: "Asia/Kolkata", inMinutes: 90 })
    ).toMatchObject({ time: "6:41 am" });
  });

  // The cold check (EVA9): a negative day gave a past day, and a huge one threw a RangeError.
  it.each([0, -1, 1.5, Number.NaN, 1e9, 1e20])(
    "says %s whole days is no time it can read, and throws nothing",
    (inDays) => {
      for (const zone of ["Asia/Kolkata", undefined]) {
        expect(
          timeAt({ now: early, zone, inDays, dayStartsAt: "08:00" })
        ).toEqual({ problem: "bad_time" });
      }
    }
  );
});
