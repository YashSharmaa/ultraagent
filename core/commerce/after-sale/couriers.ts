/**
 * The couriers a follow-up knows, and how a tracking number in an order mail is told apart
 * (round 2b, builder PU, decision PUX5). A number is taken only when it reads whole as the
 * courier's own shape. Where shapes overlap (a 12-digit FedEx number, a 10-digit DHL one), the mail
 * must also name the courier, and a number that two named couriers could both own is left out: we
 * never guess whose parcel it is. Their tracking pages live in the link adapter, not here. Pure.
 */
import type { CourierId } from "../../ports/parcels";
import type { AfterSaleCountry } from "./stores";

export interface CourierProfile {
  readonly id: CourierId;
  readonly name: string;
  readonly countries: readonly AfterSaleCountry[];
  /** How an order mail names it. Matched whole-word, case aside. */
  readonly mentions: RegExp;
  /** Its numbers, whole. */
  readonly number: RegExp;
  /** A format only this courier uses, so the number alone says whose it is. */
  readonly onlyTheirs?: RegExp | undefined;
}

export const couriers: readonly CourierProfile[] = [
  {
    id: "usps",
    name: "USPS",
    countries: ["US"],
    mentions:
      /\b(?:USPS|U\.S\. Postal Service|United States Postal Service)\b/iu,
    number: /^(?:9[1-5]\d{18,20}|[A-Z]{2}\d{9}US)$/u,
    onlyTheirs: /^(?:9[1-5]\d{20}|[A-Z]{2}\d{9}US)$/u,
  },
  {
    id: "ups",
    name: "UPS",
    countries: ["US", "AU", "IN"],
    mentions: /\bUPS\b/u,
    number: /^1Z[0-9A-Z]{16}$/u,
    onlyTheirs: /^1Z[0-9A-Z]{16}$/u,
  },
  {
    id: "fedex",
    name: "FedEx",
    countries: ["US", "AU", "IN"],
    mentions: /\bFed\s?Ex\b/iu,
    number: /^(?:\d{12}|\d{15}|\d{20})$/u,
  },
  {
    id: "dhl",
    name: "DHL",
    countries: ["US", "AU", "IN"],
    mentions: /\bDHL\b/u,
    number: /^(?:\d{10,11}|JD\d{18}|GM\d{16,22}|[A-Z]{3}\d{7,10})$/u,
  },
  {
    id: "auspost",
    name: "Australia Post",
    countries: ["AU"],
    mentions: /\b(?:Australia Post|AusPost|StarTrack)\b/iu,
    number: /^(?:[A-Z0-9]{10,23}|[A-Z]{2}\d{9}AU)$/u,
    onlyTheirs: /^[A-Z]{2}\d{9}AU$/u,
  },
  {
    id: "delhivery",
    name: "Delhivery",
    countries: ["IN"],
    mentions: /\bDelhivery\b/iu,
    number: /^\d{13,14}$/u,
  },
  {
    id: "bluedart",
    name: "Blue Dart",
    countries: ["IN"],
    mentions: /\bBlue\s?Dart\b/iu,
    number: /^\d{11}$/u,
  },
];

export function courierById(id: CourierId) {
  return couriers.find((courier) => courier.id === id);
}

/** A tracking number as a mail prints it, spaces and dashes taken out, upper case. */
export function cleanNumber(printed: string) {
  return printed.replace(/[\s-]+/gu, "").toUpperCase();
}

/**
 * Whose number this is, from the number and the couriers the mail names. A shape only one courier
 * uses settles it; otherwise exactly one named courier must own the shape. Anything else is none.
 */
export function courierOfNumber(
  printed: string,
  named: readonly CourierId[]
): CourierId | undefined {
  const number = cleanNumber(printed);
  const own = couriers.filter((courier) => courier.onlyTheirs?.test(number));
  if (own.length === 1) return own[0]?.id;
  const fits = couriers.filter(
    (courier) => named.includes(courier.id) && courier.number.test(number)
  );
  return fits.length === 1 ? fits[0]?.id : undefined;
}

/** The couriers a text names. */
export function couriersNamedIn(text: string): readonly CourierId[] {
  return couriers
    .filter((courier) => courier.mentions.test(text))
    .map((courier) => courier.id);
}
