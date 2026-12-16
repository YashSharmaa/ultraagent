import type { AllowableGeo, Geo } from "./types";

const euCountries = [
  "AT",
  "BE",
  "BG",
  "CY",
  "CZ",
  "DE",
  "DK",
  "EE",
  "ES",
  "FI",
  "FR",
  "GR",
  "HR",
  "HU",
  "IE",
  "IT",
  "LT",
  "LU",
  "LV",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SE",
  "SI",
  "SK",
] as const;

const eeaCountries = [...euCountries, "IS", "LI", "NO"] as const;

/** The EEA states, for market config and policy gates. */
export function eeaCountryCodes(): readonly string[] {
  return eeaCountries;
}

const blocMembers: Readonly<Partial<Record<AllowableGeo, readonly string[]>>> =
  {
    EU: euCountries,
    "EEA+CH": [...eeaCountries, "CH"],
    UK: ["GB", "UK", "GG", "IM", "JE"],
    AU: ["AU"],
    US: ["US"],
    APAC: [
      "AU",
      "BD",
      "BN",
      "BT",
      "CN",
      "FJ",
      "HK",
      "ID",
      "IN",
      "JP",
      "KH",
      "KR",
      "LA",
      "LK",
      "MM",
      "MN",
      "MO",
      "MV",
      "MY",
      "NP",
      "NZ",
      "PG",
      "PH",
      "PK",
      "SG",
      "TH",
      "TW",
      "VN",
    ],
  };

function countryOf(geo: Geo) {
  return geo.startsWith("country:") ? geo.slice("country:".length) : undefined;
}

/**
 * Does a claim fall inside an allowed location? A narrower claim passes a wider
 * allowance: `country:DE` is inside `EU`, and everything known is inside
 * `GLOBAL`. The reverse never holds, so `GLOBAL` does not satisfy `US`, and
 * `EEA+CH` does not satisfy `EU`. Every bloc lists its members, so a rule that
 * forbids one reaches the countries inside it.
 */
export function geoWithin(claim: Geo, allowed: AllowableGeo): boolean {
  if (claim === "UNKNOWN" || claim === "CELL" || claim === "NONE") return false;
  if (allowed === "GLOBAL" || claim === allowed) return true;

  const allowedCountry = countryOf(allowed);
  const allowedMembers = allowedCountry
    ? [allowedCountry]
    : blocMembers[allowed];
  if (!allowedMembers) return false;

  const claimCountry = countryOf(claim);
  if (claimCountry) return allowedMembers.includes(claimCountry);

  const claimMembers = blocMembers[claim];
  if (!claimMembers) return false;
  return claimMembers.every((member) => allowedMembers.includes(member));
}

export function geoAllowed(claim: Geo, allowed: readonly AllowableGeo[]) {
  return allowed.some((candidate) => geoWithin(claim, candidate));
}
