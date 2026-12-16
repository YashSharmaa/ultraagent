/**
 * What the sign-up page asks before it shows any way into a chat: since the founder's word of
 * 2026-11-26 (SMS1, superseding OBW1's three required fields), the mobile number alone. A name and
 * an email are asked in the chat once they are in (SMS7); the email is still taken, optional, beside
 * the waitlist's box (OBW2). No chat link, QR code or deep link reaches the page until our server has
 * read the number here, as a mobile number in a country, and, where a code by text is on, proved it
 * with that code. The page's own script only mirrors this to say what is missing. Pure.
 */
import { readTypedNumber } from "./number";

/**
 * The fields a form can be short of. Only the number is required since SMS1; `name` and `email`
 * stay in the list so an answer from before still reads.
 */
const signUpFields = ["number", "name", "email"] as const;
export type SignUpField = (typeof signUpFields)[number];

/** Longer than any address a mailbox takes is no address (RFC 5321's 254). */
const mostEmail = 254;
// Its last label holds no dot, so an address that ends in one is none (WLA20): `x@corp.example.`
// would otherwise pass a block on `corp.example` and be a second lead for the same mailbox.
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@.]+$/u;

/**
 * An email as typed, read as an address or not at all: trimmed, lower case as mail is, an
 * address's shape and length. One reading for the sign-up page and the waitlist page (CBT8).
 */
export function emailOf(raw: string | null | undefined) {
  const email = raw?.trim().toLowerCase() ?? "";
  if (email === "" || email.length > mostEmail) return undefined;
  return emailPattern.test(email) ? email : undefined;
}

/**
 * An address as a founder or an operator may see it: its first letter and its domain (OBR6), as
 * `pnpm ctl beta` and the console's waitlist page both show one (WLM33).
 */
export function maskedEmail(email: string) {
  const at = email.lastIndexOf("@");
  return at <= 0 ? "•••" : `${email.slice(0, 1)}•••${email.slice(at)}`;
}

/**
 * An address's domain, lower case and with no trailing dot (one stored before WLA20 may end in one),
 * or nothing where it holds none.
 */
export function domainOfEmail(email: string) {
  const at = email.lastIndexOf("@");
  const domain =
    at < 0
      ? ""
      : email
          .slice(at + 1)
          .trim()
          .toLowerCase()
          .replace(/\.+$/u, "");
  return domain === "" ? undefined : domain;
}

/**
 * Whether a domain a founder may block reads as one (WLA9): a hostname with at least one dot, its
 * labels letters, digits and hyphens, at most 253 characters. Lower case, as stored.
 */
export function isBlockableDomain(domain: string) {
  return (
    domain.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(
      domain
    )
  );
}

/**
 * The labels under which a country's registry hands out names (`com.au`, `co.uk`, `ac.uk`), so a
 * two-label domain that starts with one is a public suffix many organisations share, never one
 * organisation's own (WLA30). No list of every suffix: these cover the shape across the registries.
 */
const registryLabels: ReadonlySet<string> = new Set([
  "ac",
  "co",
  "com",
  "edu",
  "go",
  "gov",
  "ltd",
  "mil",
  "ne",
  "net",
  "or",
  "org",
  "plc",
  "sch",
]);

/**
 * Whether a domain reads as a country's public suffix rather than an organisation's own (WLA30):
 * two labels, the first one a registry hands names out under, as `com.au` and `org.uk` are.
 */
export function isPublicSuffix(domain: string) {
  const labels = domain.toLowerCase().split(".");
  return labels.length === 2 && registryLabels.has(labels[0] ?? "");
}

/**
 * Whether `domain` is `blocked` or under it (WLA9): `mail.corp.example` is under `corp.example`,
 * and `notcorp.example` is not.
 */
export function isUnderDomain(domain: string, blocked: string) {
  const own = domain.toLowerCase();
  const base = blocked.toLowerCase();
  return own === base || own.endsWith(`.${base}`);
}

/**
 * What is missing or does not read: the number as a valid mobile number (in full, or in the country
 * the page shows). A name or an email given anyway is read where it is kept, and never required
 * (SMS1). Empty means the form is whole.
 */
export function signUpGaps(form: {
  readonly number?: string | undefined;
  readonly country?: string | undefined;
}): readonly SignUpField[] {
  return readTypedNumber(form.number, form.country)?.valid === true
    ? []
    : ["number"];
}
