/**
 * ON-DUE-OWED's first proof, at $0: the day a loose end is due, read by code from their words on
 * their clock (`dueDayOf`, which is `datesIn` holding to one day), on 123 distinct made-up phrases
 * in English, Hinglish and Hindi, in three zones at 23:30 and 00:30 of their own night. Counted over
 * distinct phrases, since a parse is fixed per phrase (the ontology review's correction to I6).
 */
import { describe, expect, it } from "vitest";
import { datesIn, instantOf } from "@core/actions/values";
import { dueDayOf } from "@core/memory/open-loops";
import { duePhrases } from "../phrases";
import { meantDay, phraseVerdict, readPhrases } from "../run";

describe("the day a loose end is due, read by code from their words", () => {
  it("is 123 distinct phrases, 113 that mean one day and 10 that mean none", () => {
    expect(new Set(duePhrases.map(({ words }) => words)).size).toBe(123);
    expect(duePhrases.filter(({ means }) => "none" in means)).toHaveLength(10);
  });

  it("reads every phrase that means a day right, and keeps none for the rest", () => {
    const results = readPhrases(duePhrases);
    expect(phraseVerdict(results)).toMatchObject({
      phrases: 123,
      items: 738,
      parsed: 113,
      right: 113,
      wrong: 0,
      unread: 10,
      holds: true,
    });
    // What it reads nothing from is exactly what names no one day: failing closed.
    expect(
      results
        .filter(({ outcome }) => outcome === "unread")
        .map(({ words }) => words)
    ).toEqual(
      duePhrases
        .filter(({ means }) => "none" in means)
        .map(({ words }) => words)
    );
    expect(phraseVerdict(results).wilsonLow).toBeGreaterThan(0.96);
  });

  it("works out what a phrase means without the reader it checks", () => {
    const wednesday = { year: 2026, month: 11, day: 18 };
    expect(meantDay({ weekday: 3 }, wednesday)).toBe("2026-11-18");
    expect(meantDay({ weekday: 3, next: true }, wednesday)).toBe("2026-11-25");
    expect(meantDay({ dayOfMonth: 5 }, wednesday)).toBe("2026-12-05");
    expect(meantDay({ month: 1, day: 15 }, wednesday)).toBe("2027-01-15");
    expect(meantDay({ none: true }, wednesday)).toBeUndefined();
  });

  it("keeps no day where the words name more than one, or one only in another zone's night", () => {
    const now = instantOf(
      { year: 2026, month: 11, day: 18 },
      23 * 60 + 30,
      "Asia/Kolkata"
    );
    const read = (words: string) =>
      dueDayOf(words, { now, zone: "Asia/Kolkata", dayFirst: true });
    expect(read("somvar se guruvar tak")).toBeUndefined();
    expect(read("Monday or Tuesday")).toBeUndefined();
    expect(read("kal")).toBe("2026-11-19");
    // An hour later it is their Thursday, and "kal" is Friday.
    expect(
      dueDayOf("kal", {
        now: now + 60 * 60_000,
        zone: "Asia/Kolkata",
        dayFirst: true,
      })
    ).toBe("2026-11-20");
  });

  it("reads a day of the month a model copied on its own, as the words it came from (B4Y)", () => {
    // The live reader's run: "the GST filing is due the 20th" was kept as due "20th", which read no
    // day, so the loose end showed none (e05).
    const now = instantOf(
      { year: 2026, month: 11, day: 17 },
      9 * 60,
      "Asia/Kolkata"
    );
    const read = (words: string) =>
      dueDayOf(words, { now, zone: "Asia/Kolkata", dayFirst: true });
    expect(read("20th")).toBe(read("the 20th"));
    expect(read("20th")).toBe("2026-11-20");
    expect(read(" 25th ")).toBe("2026-11-25");
    expect(read("1st")).toBe("2026-12-01");
    expect(read("3rd")).toBe("2026-12-03");
    expect(read("22nd")).toBe("2026-11-22");
    // A number with no ordinal, and an ordinal that is not alone, are read as before.
    expect(read("20")).toBe(datesInDay("20", now));
    expect(read("20th birthday")).toBe(datesInDay("20th birthday", now));
  });
});

/** What `datesIn` alone makes of words, as one day or none, for the cases the change leaves be. */
function datesInDay(words: string, now: number) {
  const days = datesIn(words, now, "Asia/Kolkata", true);
  const [only] = days;
  return days.length === 1 && only !== undefined
    ? `${String(only.year)}-${String(only.month).padStart(2, "0")}-${String(only.day).padStart(2, "0")}`
    : undefined;
}
