/**
 * Which recipients Meta lets a general-purpose agent answer, and what that costs. Meta
 * lists the markets by calling code and rates a message by the recipient's calling code,
 * so the lane belongs to the recipient, not to the market we stored for them.
 *
 * Source: Meta's AI Providers page, updated 2026-10-15. The prices there are "no charge"
 * for the EEA since 2026-05-13 and for Türkiye since 2026-10-15. Its rate card for Brazil
 * could not be read, so that one figure comes from press (see `definition.ts`).
 */
import type { ConversationPolicy } from "@core/ports/channel";

export type MarketLane = NonNullable<ConversationPolicy["marketLane"]>;

/** Who a send is for: the channel's key, plus what a number said when we last saw one. */
export interface LaneRecipient {
  readonly id: string;
  /** A listed calling code, or `unlistedCallingCode`. Holds no number. */
  readonly phoneSignal?: string | undefined;
}

interface PermittedMarket {
  readonly callingCode: string;
  /** Per delivered service message to an AI provider. */
  readonly usdPerMessage: number;
}

const permittedMarkets: ReadonlyMap<string, PermittedMarket> = new Map([
  ["AT", { callingCode: "43", usdPerMessage: 0 }],
  ["BE", { callingCode: "32", usdPerMessage: 0 }],
  ["BG", { callingCode: "359", usdPerMessage: 0 }],
  ["CY", { callingCode: "357", usdPerMessage: 0 }],
  ["CZ", { callingCode: "420", usdPerMessage: 0 }],
  ["DE", { callingCode: "49", usdPerMessage: 0 }],
  ["DK", { callingCode: "45", usdPerMessage: 0 }],
  ["EE", { callingCode: "372", usdPerMessage: 0 }],
  ["ES", { callingCode: "34", usdPerMessage: 0 }],
  ["FI", { callingCode: "358", usdPerMessage: 0 }],
  ["FR", { callingCode: "33", usdPerMessage: 0 }],
  ["GR", { callingCode: "30", usdPerMessage: 0 }],
  ["HR", { callingCode: "385", usdPerMessage: 0 }],
  ["HU", { callingCode: "36", usdPerMessage: 0 }],
  ["IE", { callingCode: "353", usdPerMessage: 0 }],
  ["IS", { callingCode: "354", usdPerMessage: 0 }],
  ["IT", { callingCode: "39", usdPerMessage: 0 }],
  ["LI", { callingCode: "423", usdPerMessage: 0 }],
  ["LT", { callingCode: "370", usdPerMessage: 0 }],
  ["LU", { callingCode: "352", usdPerMessage: 0 }],
  ["LV", { callingCode: "371", usdPerMessage: 0 }],
  ["MT", { callingCode: "356", usdPerMessage: 0 }],
  ["NL", { callingCode: "31", usdPerMessage: 0 }],
  ["NO", { callingCode: "47", usdPerMessage: 0 }],
  ["PL", { callingCode: "48", usdPerMessage: 0 }],
  ["PT", { callingCode: "351", usdPerMessage: 0 }],
  ["RO", { callingCode: "40", usdPerMessage: 0 }],
  ["SE", { callingCode: "46", usdPerMessage: 0 }],
  ["SI", { callingCode: "386", usdPerMessage: 0 }],
  ["SK", { callingCode: "421", usdPerMessage: 0 }],
  ["BR", { callingCode: "55", usdPerMessage: 0.0625 }],
  ["TR", { callingCode: "90", usdPerMessage: 0 }],
]);

export const permittedCountries: readonly string[] = Array.from(
  permittedMarkets.keys()
);

/** A number we saw, whose calling code is not on Meta's list. */
const unlistedCallingCode = "other";

/**
 * A business-scoped user id: an ISO country code, a period, up to 128 alphanumerics. A
 * parent id has `ENT` between the two. The format is stated on Meta's own page.
 */
const bsuidPattern = /^([A-Z]{2})\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/u;

/** E.164 digits with the plus left off, which is how a webhook writes a number. */
const phoneDigitsPattern = /^[1-9]\d{6,14}$/u;

export function isBsuid(id: string) {
  return bsuidPattern.test(id);
}

export function isPhoneDigits(id: string) {
  return phoneDigitsPattern.test(id);
}

/** The country a BSUID states. Meta has not said how it picks one, so this is a signal. */
export function countryOfBsuid(id: string) {
  return bsuidPattern.exec(id)?.[1];
}

/** What a phone number adds to the lane, in a form that keeps no number. */
export function phoneSignalOf(digits: string) {
  for (const { callingCode } of permittedMarkets.values()) {
    if (digits.startsWith(callingCode)) return callingCode;
  }
  return unlistedCallingCode;
}

function phoneSignalFor({ id, phoneSignal }: LaneRecipient) {
  return phoneSignal ?? (isPhoneDigits(id) ? phoneSignalOf(id) : undefined);
}

function countryOfCode(code: string | undefined) {
  for (const [country, market] of permittedMarkets) {
    if (market.callingCode === code) return country;
  }
  return undefined;
}

/**
 * General purpose only when something says so and nothing says otherwise. It fails
 * closed: no signal at all is support only, and so are two that disagree about the list.
 */
export function laneOf(recipient: LaneRecipient): MarketLane {
  const country = countryOfBsuid(recipient.id);
  const phone = phoneSignalFor(recipient);
  if (country === undefined && phone === undefined) return "support_only";
  const countryListed = country === undefined || permittedMarkets.has(country);
  const phoneListed = phone === undefined || countryOfCode(phone) !== undefined;
  return countryListed && phoneListed ? "general_purpose" : "support_only";
}

/** The listed country a recipient is rated in. Meta rates by calling code, so that wins. */
function ratedCountry(recipient: LaneRecipient) {
  const country = countryOfBsuid(recipient.id);
  return (
    countryOfCode(phoneSignalFor(recipient)) ??
    (country !== undefined && permittedMarkets.has(country)
      ? country
      : undefined)
  );
}

/**
 * Per delivered message. Undefined means no figure we can stand behind for this market,
 * which is not the same as free: outside the lane a service message is billed at a rate
 * on a card we could not read.
 */
export function usdPerMessage(recipient: LaneRecipient) {
  if (laneOf(recipient) !== "general_purpose") return undefined;
  const country = ratedCountry(recipient);
  return country === undefined
    ? undefined
    : permittedMarkets.get(country)?.usdPerMessage;
}

/** The country a cost is charged in, as far as we can tell. */
export function costCountryOf(recipient: LaneRecipient) {
  return ratedCountry(recipient) ?? countryOfBsuid(recipient.id);
}
