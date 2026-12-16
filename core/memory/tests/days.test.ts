/**
 * The days a memory line is about, checked by code (MEM-LOCAL-DAY's C14 and B6; B4's stretches).
 *
 * B6 is read on 110 distinct phrases a person might say with a dated fact, each labelled by hand
 * with the end day it means, said on Wednesday 18 November 2026, in three zones (−8, +5.5 and
 * +11 hours) at two instants where all three are on the 18th: 660 items an arm. The check must
 * never ask about a day their own words name, ask once about a day one off from what they said,
 * and say nothing where code reads no day. Its false asks, a stated duration ("for 3 days from
 * Friday"), are pinned here and reported with an exact interval (decision MF11). The two shapes
 * `datesIn` read wrong there, "from Monday until Thursday" and "Friday 27th", read right since
 * BG3-D (decision SD8), so they are named days now and never asked about.
 */
import { describe, expect, it } from "vitest";
import { checkUntil, onTheirClock, stretchStart } from "../days";

type Kind =
  /** Their words name the end day, and code reads it. */
  | "named"
  /** Their words name a day and a span from it, so the end is none of the days named. */
  | "span"
  /** Code reads a day from their words, but not the one they meant. */
  | "misread"
  /** Code reads no day at all, so nothing is checked. */
  | "unread";

const phrases: readonly (readonly [string, string, Kind])[] = [
  ["I'm in Goa until Friday", "2026-11-20", "named"],
  ["staying with my parents till Saturday", "2026-11-21", "named"],
  ["away till Sunday", "2026-11-22", "named"],
  ["out of office until Monday", "2026-11-23", "named"],
  ["back to work Tuesday, off until next Monday", "2026-11-23", "named"],
  ["on leave until this Friday", "2026-11-20", "named"],
  ["working from Pune till Thursday", "2026-11-19", "named"],
  ["my sister is visiting until Tuesday", "2026-11-24", "named"],
  ["the plumber's job runs until next Wednesday", "2026-11-25", "named"],
  ["no sugar till Sat", "2026-11-21", "named"],
  ["on antibiotics until Fri", "2026-11-20", "named"],
  ["car's at the garage until Thurs", "2026-11-19", "named"],
  ["hostel till tues", "2026-11-24", "named"],
  ["Friday tak Goa mein hoon", "2026-11-20", "named"],
  ["Sunday tak ghar pe hoon", "2026-11-22", "named"],
  ["Monday tak chutti hai", "2026-11-23", "named"],
  ["in Goa until the 25th", "2026-11-25", "named"],
  ["staying at the Taj till 30 November", "2026-11-30", "named"],
  ["my trip runs to 5 December", "2026-12-05", "named"],
  ["temporary address until Dec 12", "2026-12-12", "named"],
  ["here till 25/12", "2026-12-25", "named"],
  ["on a project until 31 December", "2026-12-31", "named"],
  ["my mother stays until the 1st", "2026-12-01", "named"],
  ["away until 3 December", "2026-12-03", "named"],
  ["until 20 Nov", "2026-11-20", "named"],
  ["till Nov 27", "2026-11-27", "named"],
  ["until 28th November", "2026-11-28", "named"],
  ["till December 2nd", "2026-12-02", "named"],
  ["away until 15/1", "2027-01-15", "named"],
  ["sublet ends 31/1/2027", "2027-01-31", "named"],
  ["lease ends 28-02-2027", "2027-02-28", "named"],
  ["rent holiday until the 15th", "2026-12-15", "named"],
  ["by the 22nd I'll be back", "2026-11-22", "named"],
  ["visa paperwork due 30 Nov", "2026-11-30", "named"],
  ["contract until 1 March 2027", "2027-03-01", "named"],
  ["on the night shift till 10 Dec", "2026-12-10", "named"],
  ["hospital stay until 24 November", "2026-11-24", "named"],
  ["Dad's in town till 26 Nov", "2026-11-26", "named"],
  ["the office is closed until Dec 1st", "2026-12-01", "named"],
  ["25 Nov tak Delhi mein", "2026-11-25", "named"],
  ["only here today", "2026-11-18", "named"],
  ["in town till tomorrow", "2026-11-19", "named"],
  ["kal tak office band hai", "2026-11-19", "named"],
  ["away until the day after tomorrow", "2026-11-20", "named"],
  ["parso tak Mumbai mein", "2026-11-20", "named"],
  ["staying tonight only", "2026-11-18", "named"],
  ["aaj ke liye bas", "2026-11-18", "named"],
  ["back tmrw, out till then", "2026-11-19", "named"],
  ["flying out Friday, back Monday", "2026-11-23", "named"],
  ["from 20 Nov to 25 Nov", "2026-11-25", "named"],
  ["between the 22nd and the 29th", "2026-11-29", "named"],
  ["Goa from Friday till Sunday", "2026-11-22", "named"],
  ["in Delhi from 1 Dec to 4 Dec", "2026-12-04", "named"],
  ["away 21/11 to 28/11", "2026-11-28", "named"],
  ["Kolkata trip Saturday to Tuesday", "2026-11-24", "named"],
  ["until 5pm Friday", "2026-11-20", "named"],
  ["meeting room booked till 3 pm tomorrow", "2026-11-19", "named"],
  ["parking pass valid till 11:59 pm on 30 Nov", "2026-11-30", "named"],
  ["until 7 baje kal", "2026-11-19", "named"],
  ["my cousin's staying till 4 December", "2026-12-04", "named"],
  ["on a diet until 1 Jan", "2027-01-01", "named"],
  ["no meetings till Monday the 23rd", "2026-11-23", "named"],
  ["WFH until 27/11", "2026-11-27", "named"],
  ["my flatmate is away until Tuesday 24th", "2026-11-24", "named"],
  ["gym closed till Sat 21 Nov", "2026-11-21", "named"],
  ["hotel booked through Friday", "2026-11-20", "named"],
  ["in Bangalore till the 19th", "2026-11-19", "named"],
  ["address valid until 31 Dec 2026", "2026-12-31", "named"],
  ["nanny on leave until next Tuesday", "2026-11-24", "named"],
  ["away until Thursday the 26th", "2026-11-26", "named"],
  ["the loan holiday ends on 5 Jan", "2027-01-05", "named"],
  ["visiting Mum till Sun", "2026-11-22", "named"],
  ["on call until tmrw", "2026-11-19", "named"],
  ["the course runs to 12/12", "2026-12-12", "named"],
  ["festival pass until 29 Nov", "2026-11-29", "named"],
  ["in Sydney till Dec 9", "2026-12-09", "named"],
  ["staying at Priya's till the 23rd", "2026-11-23", "named"],
  ["my exams last until 2 December", "2026-12-02", "named"],
  ["visa valid until 14/02/2027", "2027-02-14", "named"],
  ["staying in Ooty until the 21st", "2026-11-21", "named"],
  ["no alcohol till 1 December", "2026-12-01", "named"],
  ["she's in hospital until tomorrow", "2026-11-19", "named"],
  ["school's shut till Monday", "2026-11-23", "named"],
  ["my phone is in for repair till 22 Nov", "2026-11-22", "named"],
  ["away till the 30th", "2026-11-30", "named"],
  ["for 3 days from Friday", "2026-11-23", "span"],
  ["a week from Monday", "2026-11-30", "span"],
  ["two nights from the 20th", "2026-11-22", "span"],
  ["ten days from 25 Nov", "2026-12-05", "span"],
  ["a fortnight from tomorrow", "2026-12-03", "span"],
  ["3 days after Sunday", "2026-11-25", "span"],
  ["Friday plus two days", "2026-11-22", "span"],
  ["for five days starting Monday", "2026-11-27", "span"],
  ["leave from Monday until Thursday", "2026-11-26", "named"],
  ["renovation until Friday 27th", "2026-11-27", "named"],
  ["until the end of the month", "2026-11-30", "unread"],
  ["until next week", "2026-11-29", "unread"],
  ["till Christmas", "2026-12-25", "unread"],
  ["until further notice", "2026-12-31", "unread"],
  ["for a fortnight", "2026-12-02", "unread"],
  ["till Diwali", "2027-10-29", "unread"],
  ["until the semester ends", "2026-12-15", "unread"],
  ["for the rest of the year", "2026-12-31", "unread"],
  ["until New Year's Eve", "2026-12-31", "unread"],
  // Read since BG-4 (B3X9; decision ME): `datesIn` reads Hindi weekday names in both scripts.
  ["shukravar tak", "2026-11-20", "named"],
  ["do din ke liye", "2026-11-20", "unread"],
  ["agle hafte tak", "2026-11-29", "unread"],
  ["mahine ke end tak", "2026-11-30", "unread"],
  ["till the weekend", "2026-11-22", "unread"],
  ["for now, until I say", "2026-12-31", "unread"],
];

/** Three zones, at two instants where every one of them is on Wednesday the 18th. */
const zones = ["America/Los_Angeles", "Asia/Kolkata", "Australia/Sydney"];
const instants = [
  Date.UTC(2026, 10, 18, 8, 30),
  Date.UTC(2026, 10, 18, 12, 30),
];

function dayAfter(day: string) {
  return new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
}

interface Tally {
  items: number;
  asked: number;
  askedPhrases: Set<string>;
}

function run(until: (correct: string) => string) {
  const byKind = new Map<Kind, Tally>();
  for (const [words, correct, kind] of phrases) {
    for (const zone of zones) {
      for (const now of instants) {
        const verdict = checkUntil({
          until: until(correct),
          words,
          now,
          zone,
          dayFirst: true,
        }).verdict;
        const tally = byKind.get(kind) ?? {
          items: 0,
          asked: 0,
          askedPhrases: new Set<string>(),
        };
        tally.items += 1;
        if (verdict === "differs") {
          tally.asked += 1;
          tally.askedPhrases.add(words);
        }
        byKind.set(kind, tally);
      }
    }
  }
  return byKind;
}

describe("B6: a model's end day against their own words, on 110 distinct phrases", () => {
  it("is 110 distinct phrases, each with the day it means", () => {
    expect(new Set(phrases.map(([words]) => words)).size).toBe(110);
    expect(phrases.length).toBe(110);
    const counts = Object.fromEntries(
      (["named", "span", "misread", "unread"] as const).map((kind) => [
        kind,
        phrases.filter(([, , each]) => each === kind).length,
      ])
    );
    expect(counts).toEqual({ named: 88, span: 8, misread: 0, unread: 14 });
  });

  it("never asks about a day their words name, and asks only about a span or a misread day", () => {
    const right = run((correct) => correct);
    // 88 phrases × 6: no false ask on any day their own words name.
    expect(right.get("named")).toMatchObject({ items: 528, asked: 0 });
    expect(right.get("unread")).toMatchObject({ items: 84, asked: 0 });
    // The false asks, by design: a span from a day they name. No shape code reads wrong is left.
    expect(right.get("span")).toMatchObject({ items: 48, asked: 48 });
    expect(right.get("misread")).toBeUndefined();
    // Over distinct phrases, as a fixed parse should be counted: 8 of the 96 that code reads a
    // day from, against MF11's 10. Both exact intervals are in decision SD8.
    const askedPhrases = new Set([
      ...(right.get("span")?.askedPhrases ?? []),
      ...(right.get("misread")?.askedPhrases ?? []),
    ]);
    expect(askedPhrases.size).toBe(8);
  });

  it("asks once about a day one off from what they said, wherever code reads a day", () => {
    const offByOne = run((correct) => dayAfter(correct));
    // A wrong day in a phrase that names its end is caught, unless the wrong day is also named.
    const named = offByOne.get("named");
    expect(named?.items).toBe(528);
    // 522 of 528 caught. The one phrase missed names the day after its end as well: back at work
    // on Tuesday the 24th, off until Monday the 23rd, so a model's 24th is a day they said.
    expect(named?.asked).toBe(522);
    const missed = phrases
      .filter(([, , kind]) => kind === "named")
      .map(([words]) => words)
      .filter((words) => !named?.askedPhrases.has(words));
    expect(missed).toEqual(["back to work Tuesday, off until next Monday"]);
    expect(offByOne.get("unread")).toMatchObject({ asked: 0 });
  });

  it("refuses an end day already past on their clock, whatever their words say (C14)", () => {
    for (const zone of [...zones, undefined]) {
      expect(
        checkUntil({
          until: "2025-11-20",
          words: "until 20 Nov",
          now: instants[0] ?? 0,
          zone,
          dayFirst: true,
        })
      ).toEqual({
        verdict: "past",
        // With no zone known, the day is anywhere on Earth's: still the 17th at UTC−12.
        today: zone === undefined ? "2026-11-17" : "2026-11-18",
      });
    }
    // Yesterday on their clock is past; today is not (a fact good until the 18th holds on the 18th).
    expect(
      checkUntil({
        until: "2026-11-17",
        words: "",
        now: instants[0] ?? 0,
        zone: "Asia/Kolkata",
        dayFirst: true,
      }).verdict
    ).toBe("past");
    expect(
      checkUntil({
        until: "2026-11-18",
        words: "",
        now: instants[0] ?? 0,
        zone: "Asia/Kolkata",
        dayFirst: true,
      }).verdict
    ).toBe("ok");
  });

  it("does not run B6 where their zone is unknown, since their Friday could be either side of a day line", () => {
    expect(
      checkUntil({
        until: "2026-11-27",
        words: "until Friday",
        now: instants[0] ?? 0,
        zone: undefined,
        dayFirst: true,
      }).verdict
    ).toBe("ok");
  });
});

describe("where a stretch they asked to forget begins (B4)", () => {
  const now = Date.UTC(2026, 10, 18, 12, 30);

  it("starts a day at their midnight, and minutes back from now", () => {
    expect(
      stretchStart({
        asked: { day: "yesterday" },
        now,
        zone: "Asia/Kolkata",
        oldestDays: 90,
      })
    ).toEqual({
      from: new Date(Date.UTC(2026, 10, 16, 18, 30)),
      onTheirClock: "2026-11-17 00:00",
    });
    expect(
      stretchStart({
        asked: { day: "today" },
        now,
        zone: "America/Los_Angeles",
        oldestDays: 90,
      })?.from.toISOString()
    ).toBe("2026-11-18T08:00:00.000Z");
    expect(
      stretchStart({
        asked: { minutes: 60 },
        now,
        zone: "Australia/Sydney",
        oldestDays: 90,
      })
    ).toEqual({
      from: new Date(now - 3_600_000),
      onTheirClock: "2026-11-18 22:30",
    });
  });

  it("starts at the first midnight on Earth where their zone is unknown, so it is never shorter than asked", () => {
    const start = stretchStart({
      asked: { day: "today" },
      now,
      zone: undefined,
      oldestDays: 90,
    });
    // At 12:30 UTC on the 18th it is still the 18th at UTC-12, and that day began first at
    // UTC+14, at 10:00 UTC on the 17th: so all of anyone's "today" goes (finding 114).
    expect(
      start?.from.toISOString(),
      "a stretch started after some of their today"
    ).toBe("2026-11-17T10:00:00.000Z");
    expect(start?.onTheirClock).toBe("2026-11-17 10:00 UTC");
    expect(
      stretchStart({
        asked: { day: "yesterday" },
        now,
        zone: undefined,
        oldestDays: 90,
      })?.from.toISOString()
    ).toBe("2026-11-16T10:00:00.000Z");
  });

  it("refuses a day still to come, one not on the calendar, and one older than anything kept", () => {
    const started = ["2026-11-20", "2026-02-30", "2025-01-01", "soon"].filter(
      (day) =>
        stretchStart({
          asked: { day },
          now,
          zone: "Asia/Kolkata",
          oldestDays: 90,
        }) !== undefined
    );
    expect(started).toEqual([]);
    expect(
      stretchStart({
        asked: { minutes: 0 },
        now,
        zone: "Asia/Kolkata",
        oldestDays: 90,
      })
    ).toBeUndefined();
  });

  it("says an instant as they would read it", () => {
    expect(onTheirClock(now, "Pacific/Auckland")).toBe("2026-11-19 01:30");
    expect(onTheirClock(now, undefined)).toBe("2026-11-18 12:30 UTC");
  });
});
