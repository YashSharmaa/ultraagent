import { emailOf } from "@core/portal/form";
import { subjectHash } from "@shared/identity/subject-hash";

/** What someone types, as the numbering library wants it. It decides whether it is a number. */
export function typedNumber(raw: string | null) {
  return raw === null ? "" : raw.replaceAll(/[\s().-]/gu, "");
}

/** The same keyed hash everywhere a number is looked up, and it is a list of its own. */
export function waitlistHash(number: string) {
  return subjectHash("waitlist", number);
}

export function resultPage(result: string) {
  return `/waitlist?result=${result}`;
}

/** Several tries, or a lot of them, from one place. A person never gets near these. */
export const waitlistLimit = {
  windowMs: 60 * 60 * 1000,
  perSource: 10,
  perEveryone: 300,
} as const;

/**
 * The landing site's list, joining and leaving together (JWL5, JWL8): a source's own limit as
 * above, with room for a launch day's visitors, so a burst from one network cannot fill the hour
 * for everyone else (cold check R4).
 */
export const leadLimit = { ...waitlistLimit, perEveryone: 3000 } as const;

/**
 * The optional email (CBT8): blank is none, and anything kept has an email's shape and length, or
 * the whole join is refused as invalid so nothing half-written is kept. Lower case, as mail is.
 */
export function typedEmail(raw: string | null) {
  if (raw === null || raw.trim() === "") {
    return { ok: true, email: undefined } as const;
  }
  // One reading of an address for this page and the sign-up page (`emailOf`, OBW1).
  const email = emailOf(raw);
  return email === undefined
    ? ({ ok: false } as const)
    : ({ ok: true, email } as const);
}

/** The most a name on the public waitlist may be, in characters (JWL5). */
const mostLeadName = 80;

/**
 * A name as typed on the landing site's form, trimmed (JWL5): 1 to 80 characters, with no control
 * character, no mark that turns text around (which would reorder a founder's listing), and nothing
 * that reads as an address or a link, which a name never needs. A capital after a dot is a name's
 * ("A.Smith", "St.John"), so only a lower-case run after one reads as a domain (cold check R6).
 * Joiners stay, since names in some scripts are written with them. Undefined: not a name we keep.
 */
export function typedLeadName(raw: string | null) {
  const name = raw?.trim() ?? "";
  // Characters as a person counts them, so an accent or an emoji is one.
  const length = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name)
  ).length;
  if (length === 0 || length > mostLeadName) return undefined;
  if (/[\p{Cc}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u.test(name))
    return undefined;
  if (/[@/<>\\]|:\/\/|\bwww\./iu.test(name)) return undefined;
  if (/[\p{L}\p{N}-]\.\p{Ll}{2,}/u.test(name)) return undefined;
  return name;
}
