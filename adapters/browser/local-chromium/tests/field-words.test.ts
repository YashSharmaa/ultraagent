/**
 * The field ladder's pure parts (BW28, BW29): when a suggestion is the asked text by code, and how
 * a date is written in a page's format and read back off what a field shows. No browser.
 */
import { describe, expect, it } from "vitest";
import { dayOfIso, formatDay, holdsDay } from "../fields/dates";
import {
  sameValue,
  suggestionMatches,
  suggestionNames,
} from "../fields/ladder";

describe("a suggestion that is the asked text (BW28)", () => {
  it("matches the same name, the name before its detail, or a code asked in capitals", () => {
    expect(
      suggestionMatches("Delhi (DEL) Indira Gandhi International", "DEL")
    ).toBe(true);
    expect(
      suggestionMatches("Delhi (DEL) Indira Gandhi International", "Delhi")
    ).toBe(true);
    expect(suggestionMatches("Sydney, Australia", "sydney")).toBe(true);
    expect(
      suggestionMatches("Delhi Cantt (DSB) Railway Airfield", "Delhi")
    ).toBe(false);
    // The start of a name is not a code, and a code is never a part of a word.
    expect(suggestionMatches("Sydney (SYD) Kingsford Smith", "Syd")).toBe(
      false
    );
    expect(suggestionMatches("Indelible Inn", "DEL")).toBe(false);
    expect(suggestionMatches("anything", "")).toBe(false);
  });

  it("reads a field's value as the asked text through the marks a field adds", () => {
    expect(sameValue("  Asha  ", "asha")).toBe(true);
    expect(sameValue("(04) 0012-3456", "0400123456")).toBe(true);
    expect(sameValue("Perth", "Perth WA")).toBe(false);
  });
});

describe("dates as a page writes them (BW29)", () => {
  it("knows only days that exist", () => {
    expect(dayOfIso("2027-01-15")).toEqual({ year: 2027, month: 1, day: 15 });
    expect(dayOfIso("2027-02-30")).toBeUndefined();
    expect(dayOfIso("15/01/2027")).toBeUndefined();
  });

  it("writes a day in the format the field names", () => {
    expect(formatDay("2027-03-05", "DD/MM/YYYY")).toBe("05/03/2027");
    expect(formatDay("2027-03-05", "mm-dd-yy")).toBe("03-05-27");
    expect(formatDay("2027-03-05", "D.M.YYYY")).toBe("5.3.2027");
    expect(formatDay("2027-03-05", "DD MMM YYYY")).toBe("05 Mar 2027");
    expect(formatDay("2027-03-05", "DD/MM")).toBeUndefined();
  });

  it("reads a day back off what a field shows, and nothing else as it", () => {
    expect(holdsDay("15 Jan 2027", "2027-01-15")).toBe(true);
    expect(holdsDay("Fri, January 15, 2027", "2027-01-15")).toBe(true);
    expect(holdsDay("05/03/2027", "2027-03-05", "DD/MM/YYYY")).toBe(true);
    expect(holdsDay("2027-01-15", "2027-01-15")).toBe(true);
    expect(holdsDay("16 Jan 2027", "2027-01-15")).toBe(false);
    expect(holdsDay("15 Jan 2028", "2027-01-15")).toBe(false);
    expect(holdsDay("15 Feb 2027", "2027-01-15")).toBe(false);
    expect(holdsDay("", "2027-01-15")).toBe(false);
  });
});

describe("a suggestion is chosen by code only where it alone names the text (cold check of BW28)", () => {
  it("names the text by a code standing alone, or by the words anywhere", () => {
    expect(suggestionNames("New Delhi, India (DEL)", "Delhi")).toBe(true);
    expect(suggestionNames("Delhi – hotels from 999 (Ad)", "Delhi")).toBe(true);
    expect(suggestionNames("Delmar (DMR)", "DEL")).toBe(false);
    expect(suggestionNames("Delhi (DEL)", "DEL")).toBe(true);
    expect(suggestionNames("anything", "")).toBe(false);
  });
});
