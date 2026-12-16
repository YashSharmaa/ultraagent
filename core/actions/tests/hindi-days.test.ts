/**
 * Days and times as Hindi says them, read by code (B3X9's finding, BG-4's; ON-DUE-OWED's reader):
 * weekday names in both scripts, a day by तारीख or a month's Devanagari name, in digits or in words,
 * and an hour by बजे in words. Before, each of these read as nothing.
 */
import { describe, expect, it } from "vitest";
import { clockIn, datesIn } from "../values";

/** 23:30 on Wednesday 18 November 2026 in Kolkata. */
const now = Date.UTC(2026, 10, 18, 18, 0);
const zone = "Asia/Kolkata";
const days = (text: string) =>
  datesIn(text, now, zone).map(
    ({ year, month, day }) =>
      `${String(year)}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
  );

describe("days as Hindi says them", () => {
  it.each([
    ["सोमवार", "2026-11-23"],
    ["somvaar tak", "2026-11-23"],
    ["somwar ko", "2026-11-23"],
    ["शुक्रवार तक", "2026-11-20"],
    ["वीरवार", "2026-11-19"],
    ["इतवार", "2026-11-22"],
    ["agle budhvar", "2026-11-25"],
    ["अगले सोमवार", "2026-11-23"],
  ])("reads the weekday in %j", (text, day) => {
    expect(days(text)).toEqual([day]);
  });

  it.each([
    ["पंद्रह तारीख", "2026-12-15"],
    ["25 तारीख तक", "2026-11-25"],
    ["pachees tarikh", "2026-11-25"],
    ["छब्बीस जनवरी", "2027-01-26"],
    ["5 दिसंबर तक", "2026-12-05"],
    ["दिसंबर 5", "2026-12-05"],
    ["पंद्रह तारीख दिसंबर", "2026-12-15"],
  ])("reads the day of the month in %j", (text, day) => {
    expect(days(text)).toEqual([day]);
  });

  it("joins a stretch said in Hindi as one said in English", () => {
    expect(days("somvar se guruvar tak")).toEqual(["2026-11-23", "2026-11-26"]);
  });

  it("reads no planet and no name as a day", () => {
    expect(days("mangal grah")).toEqual([]);
    expect(days("Shani is coming over")).toEqual([]);
  });
});

describe("an hour by बजे in words", () => {
  it.each([
    ["रात नौ बजे", 21 * 60],
    ["saade chaar baje", 16 * 60 + 30],
    ["sava das baje", 10 * 60 + 15],
    ["पौने तीन बजे", 14 * 60 + 45],
    ["nau baje", 9 * 60],
  ])("reads %j", (text, minutes) => {
    expect(clockIn(text)).toBe(minutes);
  });

  it("reads a morning said as one, where a bare 7 is the evening", () => {
    expect(clockIn("subah 7 baje")).toBe(7 * 60);
    expect(clockIn("subah saat baje")).toBe(7 * 60);
    expect(clockIn("7 baje")).toBe(19 * 60);
    expect(clockIn("shaam 7 baje")).toBe(19 * 60);
  });

  it("puts the hour on the day it names", () => {
    expect(datesIn("kal raat nau baje", now - 12 * 60 * 60_000, zone)).toEqual([
      expect.objectContaining({ day: 19, minutes: 21 * 60 }),
    ]);
  });
});
