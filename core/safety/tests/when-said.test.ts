import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  bareHourIsTheirs,
  clockShownIn,
  clockTimeIsTheirs,
  clockTimesSaidIn,
  clockTimesWrittenIn,
  dayTheyNamedShown,
  endFollowsLength,
  isCalendarWord,
  lengthsSaidIn,
  whenRangeShownIn,
  monthDaysIn,
  namesWhen,
  onTheirStretchOfDays,
  readWhen,
  rightClock,
  whenIsTheirs,
  whenOnTheirClock,
  whenShown,
  whenShownIn,
  whenTokens,
  writtenTimeSchema,
  zoneShown,
} from "../when-said";

/** A Friday morning in India. */
const now = Date.parse("2026-11-06T10:00:00+05:30");

function when(value: z.infer<typeof writtenTimeSchema>) {
  const read = readWhen(value);
  if (!read) throw new Error("That does not read as a time.");
  return read;
}

describe("what can only be a time", () => {
  it.each([
    ["departs 08:40", ["8:40"]],
    ["at 8:40 pm", ["20:40"]],
    ["8pm", ["20:00"]],
    ["8 pm", ["20:00"]],
    ["8.30pm", ["20:30"]],
    ["12 am", ["0:00"]],
    ["12 pm", ["12:00"]],
    ["kal 8 baje", ["8:00"]],
    ["at 8", ["8:00"]],
  ])("%j", (text, times) => {
    expect(clockTimesWrittenIn(text)).toEqual(times);
  });

  it.each(["room 8", "2026-11-07", "5km", "1,250", "version 3.2"])(
    "%j is not one",
    (text) => {
      expect(clockTimesWrittenIn(text)).toEqual([]);
    }
  );

  it("reads what someone said both ways, when they did not say which half of the day", () => {
    expect(clockTimesSaidIn("meet at 8:40")).toEqual(["8:40", "20:40"]);
    expect(clockTimesSaidIn("meet at 8:40am")).toEqual(["8:40"]);
    expect(clockTimesSaidIn("meet at 20:40")).toEqual(["20:40"]);
  });
});

describe("a day a text names", () => {
  it.each([
    ["12 Nov", ["11-12"]],
    ["Nov 12", ["11-12"]],
    ["12th of November 2026", ["11-12"]],
    ["2026-11-12", ["11-12"]],
    ["14 नवंबर", ["11-14"]],
    ["14 de noviembre", []],
    ["12 Kasım", ["11-12"]],
  ])("%j", (text, days) => {
    expect(monthDaysIn(text)).toEqual(days);
  });

  it("reads a slash both ways", () => {
    expect(monthDaysIn("03/12/1990").toSorted()).toEqual(["03-12", "12-03"]);
  });

  it("knows a month or a weekday is not somebody's name", () => {
    expect(isCalendarWord("Nov")).toBe(true);
    expect(isCalendarWord("friday")).toBe(true);
    expect(isCalendarWord("Viktor")).toBe(false);
  });
});

describe("a time they can be shown to have named", () => {
  it.each([
    ["remind me tomorrow at 8", "2026-11-07T08:00:00+05:30"],
    ["remind me tomorrow at 8", "2026-11-07T20:00:00+05:30"],
    ["kal subah 8 baje", "2026-11-07T08:00:00+05:30"],
    ["कल सुबह ८ बजे", "2026-11-07T08:00:00+05:30"],
    ["kal aath baje", "2026-11-07T08:00:00+05:30"],
    ["kal sade 8 baje", "2026-11-07T08:30:00+05:30"],
    ["at half past 7", "2026-11-06T19:30:00+05:30"],
    ["tomorrow morning", "2026-11-07T08:30:00+05:30"],
    ["tomorrow", "2026-11-07T09:00:00+05:30"],
    ["monday", "2026-11-09T09:00:00+05:30"],
    ["on friday at 6pm", "2026-11-13T18:00:00+05:30"],
    ["this saturday 5 pm", "2026-11-07T17:00:00+05:30"],
    ["next week", "2026-11-12T09:00:00+05:30"],
    ["on the 14th at 3", "2026-11-14T15:00:00+05:30"],
    ["14 nov ko", "2026-11-14T09:00:00+05:30"],
    ["nov 14 at 3pm", "2026-11-14T15:00:00+05:30"],
    ["parso shaam", "2026-11-08T18:00:00+05:30"],
    ["2 din baad", "2026-11-08T09:00:00+05:30"],
    ["mañana a las 8", "2026-11-07T08:00:00+05:30"],
    ["amanhã às 8", "2026-11-07T08:00:00+05:30"],
    ["yarın saat 8", "2026-11-07T08:00:00+05:30"],
    ["remind me at 8", "2026-11-06T20:00:00+05:30"],
    ["remind me 8", "2026-11-06T20:00:00+05:30"],
    ["in 20 minutes", "2026-11-06T10:20:00+05:30"],
    ["20 min baad", "2026-11-06T10:21:00+05:30"],
    ["aadhe ghante baad", "2026-11-06T10:30:00+05:30"],
    ["in an hour", "2026-11-06T11:00:00+05:30"],
  ])("%j leads to %s", (own, at) => {
    expect(whenIsTheirs(when(at), own, now)).toBe(true);
  });

  it.each([
    ["remind me tomorrow at 8", "2026-11-07T09:30:00+05:30"],
    ["remind me on friday", "2026-11-09T09:00:00+05:30"],
    ["remind me tomorrow", "2026-11-09T09:00:00+05:30"],
    ["on the 14th", "2026-11-15T09:00:00+05:30"],
    ["remind me at 8", "2026-11-20T08:00:00+05:30"],
    ["what does that say", "2026-11-07T09:00:00+05:30"],
    ["remind me about that", "2026-11-07T09:00:00+05:30"],
    ["in 20 minutes", "2026-11-06T13:00:00+05:30"],
    ["kal subah", "2026-11-07T21:00:00+05:30"],
  ])("%j does not lead to %s", (own, at) => {
    expect(whenIsTheirs(when(at), own, now)).toBe(false);
  });

  it("does not take a number in a sentence as naming a time, when a day was named", () => {
    expect(
      whenIsTheirs(
        when("2026-11-13T09:00:00+05:30"),
        "friday, about my 2 kids",
        now
      )
    ).toBe(true);
  });
});

describe("something that comes round", () => {
  const every = (frequency: string, localTime: string, weekday?: number) =>
    when({
      kind: "calendar",
      frequency,
      localTime,
      weekday,
      timezone: "Asia/Kolkata",
    });

  it.each([
    ["every day at 8", every("daily", "08:00")],
    ["roz subah 7 baje", every("daily", "07:00")],
    ["every morning", every("daily", "08:00")],
    ["every weekday at 9", every("weekdays", "09:00")],
    ["monday to friday at 9", every("weekdays", "09:00")],
    ["every monday at 10", every("weekly", "10:00", 1)],
    ["har somvar 10 baje", every("weekly", "10:00", 1)],
    ["mondays", every("weekly", "09:00", 1)],
    ["weekly", every("weekly", "09:00", 3)],
  ])("%j", (own, value) => {
    expect(whenIsTheirs(value, own, now)).toBe(true);
  });

  it.each([
    ["remind me tomorrow", every("daily", "08:00")],
    ["on monday at 10", every("weekly", "10:00", 1)],
    ["every monday at 10", every("weekly", "10:00", 2)],
    ["every day at 8", every("daily", "09:00")],
    ["every day", every("weekdays", "09:00")],
  ])("%j does not ask for that", (own, value) => {
    expect(whenIsTheirs(value, own, now)).toBe(false);
  });

  it("a stretch has to be the one they named", () => {
    const stretch = (minutes: number) =>
      when({
        kind: "interval",
        everyMinutes: minutes,
        anchoredAt: "2026-11-06T10:00:00+05:30",
      });
    expect(whenIsTheirs(stretch(120), "every 2 hours", now)).toBe(true);
    expect(whenIsTheirs(stretch(60), "har ghante", now)).toBe(true);
    expect(whenIsTheirs(stretch(60), "hourly", now)).toBe(true);
    expect(whenIsTheirs(stretch(30), "every 2 hours", now)).toBe(false);
    expect(whenIsTheirs(stretch(120), "tomorrow at 2", now)).toBe(false);
  });
});

describe("as they see it", () => {
  it("says the day and the time, and never the instant a model wrote", () => {
    expect(whenShown(when("2026-11-07T08:00:00+05:30"))).toBe(
      "Sat 7 Nov, 08:00"
    );
    expect(whenShown(when("2026-11-07"))).toBe("Sat 7 Nov");
    expect(
      whenShown(
        when({
          kind: "calendar",
          frequency: "weekly",
          weekday: 1,
          localTime: "10:00",
          timezone: "Asia/Kolkata",
        })
      )
    ).toBe("every Monday at 10:00");
    expect(
      whenShown(when({ kind: "interval", everyMinutes: 120, anchoredAt: "x" }))
    ).toBe("every 2 hours");
    expect(
      whenShown(when({ kind: "interval", everyMinutes: 45, anchoredAt: "x" }))
    ).toBe("every 45 minutes");
  });

  it("reads a time a model wrote in another offset as it reads on their clock", () => {
    const written = when("2026-11-07T02:30:00Z");
    const theirs = whenOnTheirClock(written, "Asia/Kolkata");
    expect(whenShown(theirs)).toBe("Sat 7 Nov, 08:00");
    expect(whenIsTheirs(theirs, "tomorrow at 8", now)).toBe(true);
    expect(whenIsTheirs(written, "tomorrow at 8", now)).toBe(false);
  });

  it("leaves it as written when it does not know their clock or cannot read it", () => {
    const written = when("2026-11-07T02:30:00Z");
    expect(whenOnTheirClock(written, undefined)).toBe(written);
    expect(whenOnTheirClock(written, "Nowhere/Real")).toBe(written);
  });

  it("does not read what is not a time", () => {
    expect(readWhen("next week")).toBeUndefined();
    expect(writtenTimeSchema.safeParse(7).success).toBe(false);
    expect(readWhen({ kind: "calendar" })).toBeUndefined();
  });

  it("holds what a digest would, had it been read", () => {
    expect(whenTokens(when("2026-11-07T08:40:00+05:30"))).toEqual([
      "on:11-07",
      "8:40",
    ]);
    expect(
      whenTokens(when({ kind: "interval", everyMinutes: 5, anchoredAt: "x" }))
    ).toEqual([]);
  });
});

describe("a calendar time on their own clock, with their zone named (decision RH7)", () => {
  it("shows the instant a model wrote in UTC as the time they named, in their zone", () => {
    const lunch = readWhen("2026-11-13T07:30:00Z");
    if (lunch?.kind !== "once") throw new Error("not read");
    expect(whenShownIn(lunch, "Asia/Kolkata")).toBe("Fri 13 Nov, 1:00 pm IST");
    expect(whenShownIn(lunch, "Australia/Sydney")).toBe(
      "Fri 13 Nov, 6:30 pm AEDT"
    );
    expect(whenShownIn(lunch, "America/Los_Angeles")).toBe(
      "Thu 12 Nov, 11:30 pm PST"
    );
    expect(whenShownIn(lunch, "Asia/Tokyo")).toBe(
      "Fri 13 Nov, 4:30 pm Tokyo time"
    );
    expect(whenShownIn(lunch, "UTC")).toBe("Fri 13 Nov, 7:30 am UTC");
  });

  it("names the offset as written where their zone is unknown, never a bare clock", () => {
    const written = readWhen("2026-11-13T13:00:00+05:30");
    if (written?.kind !== "once") throw new Error("not read");
    expect(whenShownIn(written, undefined)).toBe(
      "Fri 13 Nov, 1:00 pm UTC+05:30"
    );
    const utc = readWhen("2026-11-13T00:05:00Z");
    if (utc?.kind !== "once") throw new Error("not read");
    expect(whenShownIn(utc, undefined)).toBe("Fri 13 Nov, 12:05 am UTC");
    expect(whenShownIn(utc, "Not/AZone")).toBe("Fri 13 Nov, 12:05 am UTC");
  });

  it("leaves a whole day, a repeat and an interval as they read", () => {
    const day = readWhen("2026-11-13");
    if (day === undefined) throw new Error("not read");
    expect(whenShownIn(day, "Asia/Kolkata")).toBe("Fri 13 Nov");
    expect(zoneShown("Europe/London", Date.UTC(2026, 6, 1))).toBe("BST");
    expect(zoneShown("Not/AZone", 0)).toBeUndefined();
  });
});

// Scenario 17: "Okay to add "Prep for Series A call" on Fri 27 Nov, 3:00 pm IST?" left out the
// hour they asked for, and the move's end at 12:00 pm was asked about as if a page had chosen it.
describe("an event's stretch, its length and an end worked out from it (SXS2-C2-5, C2-6)", () => {
  const at = (written: string) => when(written);

  it("shows both ends on their clock, one half of the day said once", () => {
    expect(
      whenRangeShownIn(
        at("2026-11-27T09:30:00Z"),
        at("2026-11-27T10:30:00Z"),
        "Asia/Kolkata"
      )
    ).toBe("Fri 27 Nov, 3:00-4:00 pm IST");
    expect(
      whenRangeShownIn(
        at("2026-11-28T05:30:00.000Z"),
        at("2026-11-28T06:30:00.000Z"),
        "Asia/Kolkata"
      )
    ).toBe("Sat 28 Nov, 11:00 am-12:00 pm IST");
    // Past midnight, both ends in full; an end before the start, or none, leaves the start alone.
    expect(
      whenRangeShownIn(
        at("2026-11-27T17:30:00Z"),
        at("2026-11-27T19:30:00Z"),
        "Asia/Kolkata"
      )
    ).toBe("Fri 27 Nov, 11:00 pm IST to Sat 28 Nov, 1:00 am IST");
    expect(
      whenRangeShownIn(
        at("2026-11-27T10:30:00Z"),
        at("2026-11-27T09:30:00Z"),
        "Asia/Kolkata"
      )
    ).toBe("Fri 27 Nov, 4:00 pm IST");
    expect(
      whenRangeShownIn(at("2026-11-27T15:00:00+05:30"), undefined, undefined)
    ).toBe("Fri 27 Nov, 3:00 pm UTC+05:30");
  });

  it.each([
    ["Put a 1 hour hold on my calendar tomorrow at 3pm", 60],
    ["block an hour for the deck", 60],
    ["a 30 min call with Ravi", 30],
    ["90 minutes for the workshop", 90],
    ["make it 1.5 hours", 90],
    ["2h focus block", 120],
    ["half an hour is enough", 30],
    ["an hour and a half please", 90],
    ["kal 3 baje aadha ghanta rakh do", 30],
    ["do ghante ka slot", 120],
    ["डेढ़ घंटा", 90],
  ])("reads how long %j lasts", (said, minutes) => {
    expect(lengthsSaidIn(said)).toContain(minutes);
  });

  it("reads no length where none is said", () => {
    expect(lengthsSaidIn("make it Saturday 11am instead")).toEqual([]);
    expect(lengthsSaidIn("call me at 5pm")).toEqual([]);
  });

  it("takes an end as theirs only where its length is one they gave or the event's own", () => {
    const start = at("2026-11-28T05:30:00.000Z");
    const hourLater = at("2026-11-28T06:30:00.000Z");
    expect(endFollowsLength(start, hourLater, [60])).toBe(true);
    expect(endFollowsLength(start, hourLater, [], 60)).toBe(true);
    expect(endFollowsLength(start, hourLater, [30], 45)).toBe(false);
    expect(
      endFollowsLength(start, at("2026-11-28T07:30:00.000Z"), [60], 60)
    ).toBe(false);
    expect(endFollowsLength(start, start, [0], 0)).toBe(false);
    expect(endFollowsLength(start, undefined, [60])).toBe(false);
  });
});

describe("the short words for a time of day (W17)", () => {
  it.each([
    ["tmrw mrng", "2026-11-07T09:00:00+05:30"],
    ["tomorrow morn", "2026-11-07T08:00:00+05:30"],
    ["tmrw eve", "2026-11-07T18:00:00+05:30"],
    ["tmrw nite", "2026-11-07T21:00:00+05:30"],
  ])("%j leads to %s", (own, at) => {
    expect(whenIsTheirs(when(at), own, now)).toBe(true);
  });

  it.each([
    ["tmrw mrng", "2026-11-07T21:00:00+05:30"],
    ["tomorrow morn", "2026-11-07T19:00:00+05:30"],
    ["tmrw eve", "2026-11-07T09:00:00+05:30"],
    ["tmrw nite", "2026-11-07T09:00:00+05:30"],
  ])("%j does not lead to %s", (own, at) => {
    expect(whenIsTheirs(when(at), own, now)).toBe(false);
  });
});

/** An instant as a tool's arguments hold one, read. */
function once(at: string) {
  const read = readWhen(at);
  if (read?.kind !== "once") throw new Error("not read");
  return read;
}

describe("the time they said, where a model wrote another (W7, ruling R7)", () => {
  const zone = "Asia/Kolkata";
  const evening = Date.parse("2026-11-20T10:43:00+05:30");

  // Until KG10 "eve" alone was the evening, so the name read as one and "7" became 7 pm.
  it("reads Eve as a name, and tmrw eve as the evening (KG10)", () => {
    const early = Date.parse("2026-11-20T06:00:00+05:30");
    expect(
      rightClock(
        once("2026-11-20T12:30:00+05:30"),
        "remind me to call Eve at 7",
        zone,
        early
      )
    ).toEqual([
      { iso: "2026-11-20T07:00:00+05:30", shown: "7:00 am IST" },
      { iso: "2026-11-20T19:00:00+05:30", shown: "7:00 pm IST" },
    ]);
  });

  it("names 8 pm on their clock where a model wrote it as UTC (S30), and no day they never said", () => {
    expect(
      rightClock(
        once("2026-11-20T14:30:00+05:30"),
        "remind me at 8 pm to water the plants",
        zone,
        evening
      )
    ).toEqual([
      {
        iso: "2026-11-20T20:00:00+05:30",
        // They named no day: the day is the model's, so it is not said as theirs (KX15).
        shown: "8:00 pm IST",
      },
    ]);
  });

  it("stays out where the message holds two times, or a part of the day the written time is in (KX15)", () => {
    for (const [at, own] of [
      // S30's second turn: two reminders, two times.
      [
        "2026-11-21T14:30:00+05:30",
        "make that 8 pm. and remind me on Sunday at 10 am to call Nani",
      ],
      // A time and a part of the day that belong to two reminders.
      [
        "2026-11-21T09:00:00+05:30",
        "remind me tomorrow at 9 to send Meera the invoice, and again in the evening",
      ],
      [
        "2026-11-21T18:00:00+05:30",
        "remind me tomorrow at 9 to send Meera the invoice, and again in the evening",
      ],
      [
        "2026-11-21T18:00:00+05:30",
        "kal subah 9 baje Meera ko invoice bhejna yaad dilana, shaam ko phir se",
      ],
      [
        "2026-11-21T09:00:00+05:30",
        "kal subah 9 baje Meera ko invoice bhejna yaad dilana, shaam ko phir se",
      ],
    ] as const) {
      expect({
        own,
        at,
        right: rightClock(once(at), own, zone, evening),
      }).toEqual({
        own,
        at,
        right: undefined,
      });
    }
  });

  it("stays out where the time they said has already gone on the day the model wrote", () => {
    expect(
      rightClock(
        once("2026-11-20T14:30:00+05:30"),
        "remind me at 9 am to call the bank",
        zone,
        evening
      )
    ).toBeUndefined();
  });

  // The day is the one the model wrote, as it wrote it (KG9). Until KG9 it was that instant's day
  // on their clock, so a time written in UTC that crossed their midnight was set a day late.
  it("keeps the day the model wrote where its UTC crosses their midnight (KG9)", () => {
    // "9 pm" written as 21:00 UTC: past their midnight in India and in Sydney.
    for (const [where, from, at, iso, shown] of [
      [
        "Asia/Kolkata",
        "2026-11-22T10:00:00+05:30",
        "2026-11-22T21:00:00Z",
        "2026-11-22T21:00:00+05:30",
        "9:00 pm IST",
      ],
      [
        "Australia/Sydney",
        "2026-11-22T10:00:00+11:00",
        "2026-11-22T21:00:00Z",
        "2026-11-22T21:00:00+11:00",
        "9:00 pm AEDT",
      ],
    ] as const) {
      expect(
        rightClock(
          once(at),
          "remind me at 9 pm to call Asha",
          where,
          Date.parse(from)
        )
      ).toEqual([{ iso, shown }]);
    }
  });

  // The other way round (OG16): the model wrote the very instant they said, in UTC, whose date is
  // not the date on their clock. It is theirs; until OG16 it was sent back a day late, and the model
  // told "that is not the time they said" gave up (W7 live, New York, phase C's gate).
  it("lets the instant they said stand whatever date its UTC writes (OG16)", () => {
    for (const [where, from, own, at] of [
      [
        "America/New_York",
        "2026-11-20T23:29:00-05:00",
        "make that 9 pm",
        "2026-11-22T02:00:00Z",
      ],
      [
        "Australia/Sydney",
        "2026-11-22T20:00:00+11:00",
        "make that 9 am",
        "2026-11-22T22:00:00Z",
      ],
      [
        "America/Los_Angeles",
        "2026-11-20T10:00:00-08:00",
        "usko raat 8 baje kar do",
        "2026-11-21T04:00:00Z",
      ],
    ] as const) {
      expect({
        where,
        right: rightClock(once(at), own, where, Date.parse(from)),
      }).toEqual({ where, right: undefined });
    }
  });

  it("takes the one day they named", () => {
    expect(
      rightClock(
        once("2026-11-20T14:30:00Z"),
        "remind me tomorrow at 8 pm to water the plants",
        zone,
        evening
      )
    ).toEqual([
      {
        iso: "2026-11-21T20:00:00+05:30",
        shown: "8:00 pm on Sat 21 Nov IST",
      },
    ]);
  });

  it("has nothing to say where the time is one they said, or a little ahead of it", () => {
    for (const [at, own] of [
      ["2026-11-21T20:00:00+05:30", "remind me tomorrow at 8 pm"],
      ["2026-11-21T08:00:00+05:30", "remind me tomorrow at 8"],
      ["2026-11-21T20:00:00+05:30", "remind me tomorrow at 8"],
      ["2026-11-21T14:30:00+05:30", "my meeting is at 3pm tomorrow, remind me"],
    ] as const) {
      expect({ own, right: rightClock(once(at), own, zone, evening) }).toEqual({
        own,
        right: undefined,
      });
    }
  });

  it("stays out of anything it cannot tie to their clock", () => {
    for (const own of [
      "remind me 30 minutes before my 8 pm call",
      "remind me in 2 hours and at 8 pm",
      "every day at 8 pm",
      "remind me at 8 pm New York time",
      "remind me at 8 pm EST",
      "my call is at 3pm, remind me tomorrow morning",
      "remind me tomorrow",
      "what does this say",
    ]) {
      expect({
        own,
        right: rightClock(
          once("2026-11-21T14:30:00+05:30"),
          own,
          zone,
          evening
        ),
      }).toEqual({ own, right: undefined });
    }
    expect(
      rightClock(
        once("2026-11-21T14:30:00+05:30"),
        "remind me at 8 pm",
        undefined,
        evening
      )
    ).toBeUndefined();
  });
});

describe("whether words name a time at all", () => {
  it.each([
    ["make that 8 pm", true],
    ["tmrw mrng", true],
    ["in 20 minutes", true],
    ["every weekday", true],
    ["yes", false],
    ["remind me about that", false],
  ])("%j: %s", (own, named) => {
    expect(namesWhen(own)).toBe(named);
  });
});

// RTW3: the day a question puts back to them, from their own words, on their clock.
describe("the day they named, as a question says it", () => {
  // `now` is a Friday morning in India.
  it.each([
    ["park that one till Friday", "Friday"],
    ["hold it till next tuesday", "Tuesday"],
    ["push it off till tomorrow", "Sat 7 Nov"],
    ["kal tak rok do", "Sat 7 Nov"],
    ["skip it this week", "Fri 6 Nov to Fri 13 Nov"],
    ["hold it until the 20th", "Fri 20 Nov"],
    ["hold off on that until 6", undefined],
    ["pause it", undefined],
  ])("%j: %s", (own, shown) => {
    expect(dayTheyNamedShown(own, now, "Asia/Kolkata")).toBe(shown);
  });

  it("names none where no zone is known", () => {
    expect(dayTheyNamedShown("park it till Friday", now, undefined)).toBe(
      undefined
    );
  });
});

// BU-6 (EVA1): a time they named goes through their quiet hours, and "in 3 days" named none.
describe("whether their words carry the clock time, not just the day (EVA1)", () => {
  const minutesOn = (minutes: number) =>
    when(new Date(now + minutes * 60_000).toISOString());
  const threeDaysOn = minutesOn(3 * 24 * 60);
  const atSixThen = when("2026-11-09T18:00:00+05:30");

  it.each([
    ["in 2 hours", minutesOn(120)],
    ["in 90 minutes", minutesOn(90)],
    ["2 ghante baad yaad dilana", minutesOn(120)],
    ["in 3 days at 6 pm", atSixThen],
    ["3 din baad shaam 6 baje yaad dilana", atSixThen],
    ["make that 6 pm", atSixThen],
    // EVA9: a stretch said in hours is a clock time, however many days it makes.
    ["in 24 hours", minutesOn(24 * 60)],
    ["remind me in 48 hours", minutesOn(48 * 60)],
    ["24 ghante baad yaad dilana", minutesOn(24 * 60)],
    // EVA9: a clock time in four figures, beside a word that makes it one.
    ["alarm at 0530 tomorrow", when("2026-11-07T05:30:00+05:30")],
    ["kal 0530 baje uthana", when("2026-11-07T05:30:00+05:30")],
    ["wake me 0530 hrs", when("2026-11-07T05:30:00+05:30")],
    // EVA12: by its unit, however its count is written, in the words `lengthCounts` reads.
    ["ek ghante baad yaad dilana", minutesOn(60)],
    ["do ghante baad", minutesOn(120)],
    ["in a couple of hours", minutesOn(120)],
    ["in half an hour", minutesOn(30)],
    ["aadhe ghante mein", minutesOn(30)],
    ["dedh ghante baad", minutesOn(90)],
    ["in an hour", minutesOn(60)],
    ["an hour later", minutesOn(60)],
    ["teen minute baad", minutesOn(3)],
    // EVA15: by its unit, whatever words give its count, a count read or not.
    ["paune do ghante baad", minutesOn(105)],
    ["sava ghante baad yaad dilana", minutesOn(75)],
    ["saadhe teen ghante mein", minutesOn(210)],
    ["in an hour and a half", minutesOn(90)],
    ["an hour and a half from now", minutesOn(90)],
    ["in a few hours", minutesOn(180)],
    ["kuch ghante baad", minutesOn(240)],
    ["in a few minutes", minutesOn(10)],
    ["do ghante baad", minutesOn(180)],
  ])("%j does", (own, at) => {
    expect(
      clockTimeIsTheirs(whenOnTheirClock(at, "Asia/Kolkata"), own, now)
    ).toBe(true);
  });

  it.each([
    ["remind me in 3 days to call the bank", threeDaysOn],
    ["3 din baad yaad dilana", threeDaysOn],
    ["in 3 days", atSixThen],
    ["remind me in 2 weeks", minutesOn(14 * 24 * 60)],
    ["remind me tomorrow to pay rent", minutesOn(24 * 60)],
    ["in 3 days at 7 pm", atSixThen],
    ["in 1 day", minutesOn(24 * 60)],
    // EVA12: a day in words is a day, still.
    ["ek din baad", minutesOn(24 * 60)],
    ["do din baad yaad dilana", minutesOn(2 * 24 * 60)],
    // EVA15: a stretch in hours or minutes reaches a day, or three hours of minutes, and no further.
    ["do ghante baad", minutesOn(26 * 60)],
    ["in a few hours", minutesOn(30 * 60)],
    ["kuch minute baad", minutesOn(4 * 60)],
    // Words with no unit name no stretch.
    ["thodi der mein yaad dilana", minutesOn(30)],
    ["remind me in a bit", minutesOn(30)],
    // Four figures with no word making them a time are none.
    ["pay the 1730 rupees tomorrow", when("2026-11-07T17:30:00+05:30")],
    ["tomorrow, ref 0530", when("2026-11-07T05:30:00+05:30")],
  ])("%j does not", (own, at) => {
    expect(
      clockTimeIsTheirs(whenOnTheirClock(at, "Asia/Kolkata"), own, now)
    ).toBe(false);
  });

  it("reads a repeat's clock time, and never a rhythm's", () => {
    expect(
      clockTimeIsTheirs(
        when({ frequency: "daily", localTime: "07:00" }),
        "every day at 7 am",
        now
      )
    ).toBe(true);
    expect(
      clockTimeIsTheirs(
        when({ frequency: "daily", localTime: "07:00" }),
        "every day",
        now
      )
    ).toBe(false);
    expect(
      clockTimeIsTheirs(when({ everyMinutes: 60 }), "every hour", now)
    ).toBe(false);
  });
});

// BHC1: a bare hour typed for a change of time, read by code that fails closed.
describe("a bare hour they typed for a change (BHC1)", () => {
  const sunday = (time: string) => when({ at: `2026-11-08T${time}:00+05:30` });

  it.each([
    ["make that 9", "09:00"],
    ["make that 9", "21:00"],
    ["move it to 7", "19:00"],
    ["change it to 10.30", "10:30"],
    ["set it for 12", "12:00"],
    ["make that ٩", "09:00"],
    ["make that ９", "21:00"],
    ["make that ९ please 🙏", "09:00"],
    ["ok, 9 pe kar do", "09:00"],
    ["isko 9 par rakh do", "21:00"],
    ["make that 9 on sunday", "09:00"],
    ["make that 9 and thanks", "09:00"],
  ])("reads %j as an hour at %s", (own, time) => {
    expect(bareHourIsTheirs(sunday(time), own)).toBe(true);
  });

  it.each([
    ["make that 9", "10:00"],
    ["make that 9", "09:30"],
    ["make that nine", "09:00"],
    ["make that 9 days later", "09:00"],
    ["make that 9 more", "09:00"],
    ["change item to 9", "09:00"],
    ["make that #9", "09:00"],
    ["make that 9th", "09:00"],
    ["make that 9 people", "09:00"],
    ["make that ₹9", "09:00"],
    ["make that 9.99", "09:00"],
    ["make that 2009", "09:00"],
    ["make that 0", "00:00"],
    ["make that 13", "13:00"],
    ["make that 9-10", "09:00"],
    ["make that 9 or 10", "09:00"],
    ["make that 9\nand the other one 10", "09:00"],
    ["don't make that 9", "09:00"],
    ["do not move it to 9", "09:00"],
    ["item 9 pe kar do", "09:00"],
    ["9 pe mat karo", "09:00"],
    ["9", "09:00"],
    ["9 instead", "09:00"],
  ])("reads %j as no hour at %s", (own, time) => {
    expect(bareHourIsTheirs(sunday(time), own)).toBe(false);
  });

  it("proves nothing for a repeat or an interval", () => {
    expect(
      bareHourIsTheirs(
        when({ frequency: "daily", localTime: "09:00" }),
        "make that 9"
      )
    ).toBe(false);
    expect(bareHourIsTheirs(when({ everyMinutes: 540 }), "make that 9")).toBe(
      false
    );
  });

  it("says a once-time's clock on their clock, and nothing for a rhythm", () => {
    expect(clockShownIn(sunday("21:00"), "Asia/Kolkata")).toBe("9:00 pm");
    expect(clockShownIn(sunday("09:00"), "Asia/Kolkata")).toBe("9:00 am");
    expect(clockShownIn(when({ everyMinutes: 60 }), "Asia/Kolkata")).toBe(
      undefined
    );
  });
});

// BHC5: a once-time on the day whole days or weeks of theirs name, with no clock time of theirs.
describe("a time on the day their whole days name (BHC5)", () => {
  const zone = "Asia/Kolkata";
  /** 10:00 am on Friday 6 November in India, `days` on, at this clock time. */
  const on = (days: number, clock: string) =>
    whenOnTheirClock(
      when(
        new Date(
          Date.parse(`2026-11-06T${clock}:00+05:30`) + days * 86_400_000
        ).toISOString()
      ),
      zone
    );

  it.each([
    ["remind me in 3 days to call the bank", 3],
    ["3 din baad yaad dilana", 3],
    ["ek din baad yaad dilana", 1],
    ["in 2 weeks remind me to renew it", 14],
    ["remind me 3 days later", 3],
  ])("reads %j as that day, at any clock time", (own, days) => {
    for (const clock of ["10:00", "05:11", "23:30", "14:00"]) {
      expect(onTheirStretchOfDays(on(days, clock), own, now)).toBe(true);
    }
  });

  it.each([
    ["remind me in 3 days at 5 pm to call the bank", 3],
    ["remind me in 3 days at 5 to call the bank", 3],
    ["3 din baad shaam ko yaad dilana", 3],
    ["remind me in 3 days to pay the 2 bills", 3],
    ["remind me in 24 hours", 1],
    ["remind me in 72 hours", 3],
    ["remind me in 3 days", 4],
    ["remind me in 3 days", 2],
    ["remind me tomorrow", 1],
    ["dedh din baad yaad dilana", 1],
  ])(
    "does not read %j as %s days on with no clock time of theirs",
    (own, days) => {
      expect(onTheirStretchOfDays(on(days, "10:00"), own, now)).toBe(false);
    }
  );

  it("reads no repeat or interval", () => {
    const own = "remind me in 3 days";
    expect(
      onTheirStretchOfDays(when({ everyMinutes: 3 * 1440 }), own, now)
    ).toBe(false);
  });
});
