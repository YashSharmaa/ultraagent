/**
 * A number typed on the sign-up page, read on our server (P5; decision TV1). The page carries no
 * numbering library of its own, which alone was a fifth of its old weight, so it sends what was
 * typed and the country it shows, and hears back whether that is a mobile number and whose. Nothing
 * here is kept or logged: only the tap's own form keeps anything, and only a keyed hash (FI1). Pure.
 */
import {
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
} from "libphonenumber-js/min";
import type { CountryCode } from "libphonenumber-js/min";

/** A country the numbering library knows, as its own code, or nothing. */
function countryCodeOf(code: string | undefined): CountryCode | undefined {
  return getCountries().find((country) => country === code);
}

/** A country's calling code as the page's list shows it, `+91`, or nothing for one it can't place. */
export function dialCodeOf(country: string) {
  const known = countryCodeOf(country);
  return known === undefined ? undefined : `+${getCountryCallingCode(known)}`;
}

export type TypedNumber =
  | { readonly valid: false }
  | {
      readonly valid: true;
      /** The number in full, as the tap's form sends it and the gate reads it. */
      readonly e164: string;
      readonly country: string;
    };

/** Longer than any number is no number, and is never parsed. */
const mostTyped = 24;

/**
 * The typed number, read as the numbering library reads it: in full where it starts with `+`, else
 * in the country the page shows. Undefined when nothing was typed; not valid when it is not a number,
 * or not one the library can place in a country, which is what the page asked before (FI1).
 */
export function readTypedNumber(
  raw: string | undefined,
  country: string | undefined
): TypedNumber | undefined {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return undefined;
  if (trimmed.length > mostTyped) return { valid: false };
  const known = countryCodeOf(country);
  const parsed = trimmed.startsWith("+")
    ? parsePhoneNumberFromString(trimmed)
    : known === undefined
      ? undefined
      : parsePhoneNumberFromString(trimmed, known);
  if (!parsed?.isValid() || parsed.country === undefined) {
    return { valid: false };
  }
  return {
    valid: true,
    e164: parsed.number,
    country: parsed.country,
  };
}

/** "+61 4•• ••• 678": enough for them to know it, too little for anyone else (design 1.3). */
export function maskedNumber(e164: string) {
  const digits = e164.replaceAll(/\D/gu, "");
  if (digits.length < 6) return "•••";
  const country = e164.startsWith("+91")
    ? "+91"
    : e164.startsWith("+61")
      ? "+61"
      : e164.startsWith("+1")
        ? "+1"
        : `+${digits.slice(0, 2)}`;
  const rest = digits.slice(country.length - 1);
  return `${country} ${rest.slice(0, 1)}•• ••• ${rest.slice(-3)}`;
}
