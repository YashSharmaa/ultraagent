import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { describe, expect, it } from "vitest";
import { assumedZone } from "../phone";

describe("a zone from a verified number", () => {
  it.each([
    ["+919876543210", "IN", "Asia/Kolkata"],
    ["+447700900123", "GB", "Europe/London"],
    ["+6591234567", "SG", "Asia/Singapore"],
    ["+819012345678", "JP", "Asia/Tokyo"],
    ["+34612345678", "ES", "Europe/Madrid"],
    ["+6421234567", "NZ", "Pacific/Auckland"],
    ["+4915112345678", "DE", "Europe/Berlin"],
  ])("%s is in one zone with its country", (phoneE164, country, zone) => {
    expect(assumedZone({ phoneE164, country })).toBe(zone);
  });

  it.each([
    ["+12125550123", "America/New_York"],
    ["+13125550123", "America/Chicago"],
    ["+13035550123", "America/Denver"],
    ["+16025550123", "America/Phoenix"],
    ["+14155550123", "America/Los_Angeles"],
    ["+19075550123", "America/Anchorage"],
    ["+18085550123", "Pacific/Honolulu"],
    ["+14165550123", "America/Toronto"],
    ["+16045550123", "America/Vancouver"],
    ["+14035550123", "America/Edmonton"],
    ["+13065550123", "America/Regina"],
    ["+17095550123", "America/St_Johns"],
    ["+19025550123", "America/Halifax"],
    ["+19155550123", "America/Denver"],
  ])("%s goes by its area code", (phoneE164, zone) => {
    expect(assumedZone({ phoneE164 })).toBe(zone);
  });

  it.each([
    ["+5511987654321", "America/Sao_Paulo"],
    ["+5592987654321", "America/Manaus"],
    ["+5568987654321", "America/Rio_Branco"],
  ])("%s goes by Brazil's area code", (phoneE164, zone) => {
    expect(assumedZone({ phoneE164 })).toBe(zone);
  });

  it.each([
    ["a toll free number", "+18005550123"],
    ["Canada's far north, which spans four zones", "+18675550123"],
    ["an Australian mobile, which is tied to nowhere", "+61412345678"],
    ["an Indonesian mobile", "+6281234567890"],
    ["a Mexican mobile", "+525512345678"],
  ])("does not guess at %s", (_label, phoneE164) => {
    expect(assumedZone({ phoneE164 })).toBeUndefined();
  });

  it("does not guess with nothing to go on", () => {
    expect(assumedZone({})).toBeUndefined();
    expect(assumedZone({ phoneE164: null, country: null })).toBeUndefined();
    expect(assumedZone({ phoneE164: "not a number" })).toBeUndefined();
  });

  it("goes by a country alone when that is enough, and not where it is not", () => {
    expect(assumedZone({ country: "IN" })).toBe("Asia/Kolkata");
    expect(assumedZone({ country: "US" })).toBeUndefined();
    expect(assumedZone({ country: "AU" })).toBeUndefined();
  });

  it("names only zones that exist", () => {
    const zones = new Set<string>();
    for (let area = 200; area < 1000; area += 1) {
      const zone = assumedZone({ phoneE164: `+1${String(area)}5550123` });
      if (zone) zones.add(zone);
    }
    expect(zones.size).toBeGreaterThan(10);
    for (const zone of zones) {
      expect(
        () => new Intl.DateTimeFormat("en", { timeZone: zone })
      ).not.toThrow();
    }
  });
});

describe("the area code table", () => {
  /** Not tied to a place, or spanning too much to say. Whatever else exists has to be listed. */
  const nowhere = new Set(
    "500 521 522 523 524 525 526 527 528 529 532 533 544 566 577 588 600 622 633 800 833 844 855 866 867 877 888 900".split(
      " "
    )
  );

  it("has every area code the numbering library knows", () => {
    const missing: string[] = [];
    for (let area = 200; area < 1000; area += 1) {
      const phone = `+1${String(area)}2345678`;
      const parsed = parsePhoneNumberFromString(phone);
      const north =
        parsed?.isValid() === true &&
        (parsed.country === "US" || parsed.country === "CA");
      if (
        north &&
        !nowhere.has(String(area)) &&
        !assumedZone({ phoneE164: phone })
      ) {
        missing.push(String(area));
      }
    }
    expect(missing).toEqual([]);
  });
});
