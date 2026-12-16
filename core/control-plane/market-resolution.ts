import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import type { ControlPlane, MarketId, MarketStatus } from "./types";

/** Where a country nobody listed goes. It serves nobody, and it is still an answer. */
const defaultMarketId = "__default__";

export type MarketResolution =
  | {
      readonly outcome: "market";
      readonly market: MarketId;
      readonly status: MarketStatus;
      readonly country: string;
      readonly callingCode: string;
      /** The number in canonical form. This is what gets stored. */
      readonly e164: string;
      /** True when its status serves anyone. The ladder can still hold it below that. */
      readonly serviceable: boolean;
    }
  | {
      readonly outcome: "unknown";
      readonly reason: "invalid_number" | "no_market_for_country";
      readonly country?: string;
      readonly callingCode?: string;
    };

const e164Pattern = /^\+[1-9]\d{6,14}$/u;

/**
 * A number in the canonical form joining the waitlist stores, or nothing when it is not a
 * valid one. "+81 090 1234 5678" and "+81 90 1234 5678" are the same number, so leaving with
 * either finds what joining with either kept (finding 6).
 */
export function e164Of(phoneNumber: string): string | undefined {
  if (!e164Pattern.test(phoneNumber)) return undefined;
  const parsed = parsePhoneNumberFromString(phoneNumber);
  return parsed?.isValid() ? parsed.number : undefined;
}

/**
 * Resolve a verified phone number to a market. The number must be full E.164:
 * nothing guesses a default country, because a wrong guess crosses a region lock.
 * The parser alone is forgiving about extensions, spacing and invisible characters,
 * so the shape is checked first.
 */
export function resolveMarketForPhone(
  plane: ControlPlane,
  phoneNumber: string
): MarketResolution {
  if (!e164Pattern.test(phoneNumber)) {
    return { outcome: "unknown", reason: "invalid_number" };
  }
  const parsed = parsePhoneNumberFromString(phoneNumber);
  if (!parsed?.country || !parsed.isValid()) {
    return {
      outcome: "unknown",
      reason: "invalid_number",
      callingCode: parsed?.countryCallingCode,
    };
  }

  const { country, countryCallingCode: callingCode, number: e164 } = parsed;
  const market = marketForCountry(plane, country, parsed.nationalNumber);
  const config = market ? plane.markets[market] : undefined;
  if (market && config) {
    return {
      outcome: "market",
      market,
      status: config.status,
      country,
      callingCode,
      e164,
      serviceable:
        config.status === "live" ||
        config.status === "beta" ||
        config.status === "internal",
    };
  }
  return {
    outcome: "unknown",
    reason: "no_market_for_country",
    country,
    callingCode,
  };
}

/**
 * The market for a country, and for a number inside it where a sub-national key claims its
 * area code. A country nobody listed (Ascension, Tristan da Cunha) goes to the default table,
 * which no source can raise to serve anyone (OBR2). A prefix cannot do this: `+7` is denied Russia and Kazakhstan alike, and
 * `+1` is two dozen places, so the country always comes from the numbering library.
 */
export function marketForCountry(
  plane: Pick<ControlPlane, "markets">,
  country: string,
  nationalNumber?: string
): MarketId | undefined {
  const areaCode = nationalNumber?.slice(0, 3);
  let owner: MarketId | undefined;
  for (const [id, config] of Object.entries(plane.markets)) {
    if (config.countries.includes(country)) {
      if (!config.subdivision) owner = id;
      else if (areaCode && config.subdivision.areaCodes.includes(areaCode)) {
        return id;
      }
    }
  }
  if (owner) return owner;
  return Object.hasOwn(plane.markets, defaultMarketId)
    ? defaultMarketId
    : undefined;
}
