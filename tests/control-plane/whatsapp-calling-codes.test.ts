/**
 * WhatsApp's general-purpose lane against Meta's list as the research read it on 2026-11-18
 * (decision RBC8): Italy, the 29
 * other EEA markets, Brazil and Türkiye, 32 in all, each by its calling code, since Meta rates and
 * permits by the recipient's calling code. The adapter's own list must be exactly that, and the
 * markets the control plane lets WhatsApp serve (`eu`, `br` and `tr`, rule `wa-general-purpose`)
 * must hold no country whose calling code Meta does not list: a French overseas territory sits in
 * the `eu` market by its ISO row, while its +262, +590, +594 or +596 is on nobody's list. Each
 * mismatch is named in the failure, for the verifier.
 */
import { getCountryCallingCode } from "libphonenumber-js/min";
import type { CountryCode } from "libphonenumber-js/min";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import {
  laneOf,
  permittedCountries,
} from "@adapters/channel/whatsapp-cloud/lanes";

/** Meta's AI Providers page, updated 2026-10-15, as recorded then. */
const metaList = {
  // Italy, then the 29 other EEA markets.
  IT: "39",
  AT: "43",
  BE: "32",
  BG: "359",
  HR: "385",
  CY: "357",
  CZ: "420",
  DK: "45",
  EE: "372",
  FI: "358",
  FR: "33",
  DE: "49",
  GR: "30",
  HU: "36",
  IS: "354",
  IE: "353",
  LV: "371",
  LI: "423",
  LT: "370",
  LU: "352",
  MT: "356",
  NL: "31",
  NO: "47",
  PL: "48",
  PT: "351",
  RO: "40",
  SK: "421",
  SI: "386",
  ES: "34",
  SE: "46",
  // And the two outside Europe.
  BR: "55",
  TR: "90",
} as const satisfies Readonly<Record<string, string>>;

const listedCodes = new Set<string>(Object.values(metaList));

/** The markets rule `wa-general-purpose` leaves WhatsApp on in. */
const laneMarkets = ["eu", "br", "tr"] as const;

const codeOf = (country: string) =>
  getCountryCallingCode(
    // SAFETY: every row of the seed table is an ISO 3166 alpha-2 code the parser knows.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ISO codes from our own table.
    country as CountryCode
  );

describe("Meta's list, as the research recorded it", () => {
  it("holds 32 markets: Italy, the 29 other EEA markets, Brazil and Türkiye", () => {
    expect(Object.keys(metaList)).toHaveLength(32);
    // Each code is the country's own, as the numbering plan says.
    for (const [country, code] of Object.entries(metaList)) {
      expect({ country, code: codeOf(country) }).toEqual({ country, code });
    }
  });

  it("is the adapter's own list, country for country", () => {
    expect([...permittedCountries].toSorted()).toEqual(
      Object.keys(metaList).toSorted()
    );
  });

  it("puts every listed calling code in the general-purpose lane, and no other", () => {
    for (const code of listedCodes) {
      expect({ code, lane: laneOf({ id: `${code}0000000` }) }).toEqual({
        code,
        lane: "general_purpose",
      });
    }
    // What the research flagged: France's overseas codes, and the neighbours with codes of their own.
    for (const code of [
      "262",
      "590",
      "594",
      "596",
      "508",
      "687",
      "689",
      "681",
      "298",
      "299",
      "350",
      "376",
      "377",
      "378",
      "41",
      "44",
    ]) {
      expect({ code, lane: laneOf({ id: `${code}0000000` }) }).toEqual({
        code,
        lane: "support_only",
      });
    }
  });
});

describe("the markets WhatsApp may serve as a general-purpose agent", () => {
  it("are the three the rule leaves on", () => {
    const rule = controlPlane.rules.find(
      ({ id }) => id === "wa-general-purpose"
    );
    expect(rule?.when).toEqual({
      channel: "whatsapp",
      notMarket: [...laneMarkets],
    });
  });

  it("hold no country whose calling code is off Meta's list", () => {
    const offTheList = laneMarkets.flatMap((market) =>
      (controlPlane.markets[market]?.countries ?? []).flatMap((country) => {
        const code = codeOf(country);
        return listedCodes.has(code)
          ? []
          : [`${market}: ${country} (+${code})`];
      })
    );
    expect(offTheList).toEqual([]);
  });

  it("leave out none of Meta's calling codes", () => {
    const served = new Set(
      laneMarkets.flatMap((market) =>
        (controlPlane.markets[market]?.countries ?? []).map(codeOf)
      )
    );
    const missing = [...listedCodes].filter((code) => !served.has(code));
    expect(missing).toEqual([]);
  });
});
