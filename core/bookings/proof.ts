/**
 * Positive proof that a booking exists as asked, before anything is called booked, changed or
 * cancelled (decision BKR3). A proof needs the place's own confirmation code and, beside it, the
 * day, the time and the party that were asked; the same code beside another time or party is a
 * booking made wrongly (`mismatch`), and anything less is not proved (`unproved`), which is read
 * back and never pressed again. Fail closed: a missing reading is never taken as a match. Pure.
 */
import type { PartnerBooking } from "../ports/booking-partner";
import type { BookingAsk } from "./model";
import { datesIn, partiesIn, saysNotBooked, timesIn } from "./reading";

export type Mismatch = "day" | "time" | "party" | "venue";

/** What a booking shows instead of what was asked, where it shows it. */
export interface Shown {
  at?: string;
  partySize?: number;
}

export type Proof =
  | { readonly kind: "proved"; readonly code: string }
  | {
      readonly kind: "mismatch";
      readonly code: string;
      readonly differs: readonly Mismatch[];
      /** What it says it booked instead, where it says. */
      readonly shows: Readonly<Shown>;
    }
  | { readonly kind: "refuted"; readonly reason: string }
  | { readonly kind: "unproved"; readonly reason: string };

const dayOf = (local: string) => local.slice(0, 10);
const clockOf = (local: string) => local.slice(11, 16);

/** A code as a place prints one: letters, digits and dashes, 4 to 40 (a partner's UUID), one digit at least. */
export function plausibleCode(code: string | undefined): code is string {
  return (
    code !== undefined &&
    /^[A-Za-z0-9][A-Za-z0-9-]{2,38}[A-Za-z0-9]$/u.test(code) &&
    /\d/u.test(code)
  );
}

/** What a partner's own answer proves. Its fields are its record, so they are read directly. */
export function proofOfPartner(
  ask: Pick<BookingAsk, "at" | "partySize">,
  booking: PartnerBooking
): Proof {
  if (booking.status === "refused") {
    return { kind: "refuted", reason: "refused" };
  }
  if (booking.status === "cancelled") {
    return { kind: "refuted", reason: "cancelled" };
  }
  if (booking.status === "pending") {
    return { kind: "unproved", reason: "pending" };
  }
  if (!plausibleCode(booking.confirmationCode)) {
    return { kind: "unproved", reason: "no_code" };
  }
  const differs: Mismatch[] = [];
  if (dayOf(booking.at) !== dayOf(ask.at)) differs.push("day");
  if (clockOf(booking.at) !== clockOf(ask.at)) differs.push("time");
  if (booking.partySize !== ask.partySize) differs.push("party");
  return differs.length === 0
    ? { kind: "proved", code: booking.confirmationCode }
    : {
        kind: "mismatch",
        code: booking.confirmationCode,
        differs,
        shows: { at: booking.at, partySize: booking.partySize },
      };
}

export interface PageProofRules {
  /** The place's confirmation code on its page, its first group the code. */
  readonly code: RegExp;
  /** Words the page uses once it holds the booking: "confirmed", "you're booked". */
  readonly done: RegExp;
}

/**
 * What a page proves, read from its own lines. The code must be on it, with words that say it is
 * done, and the day, the time, the party and the place's name must all be there; a page that names
 * another time or party and not the asked one is a mismatch.
 */
export function proofOfPage(
  ask: Pick<BookingAsk, "at" | "partySize"> & { readonly venueName: string },
  text: string,
  rules: PageProofRules
): Proof {
  if (saysNotBooked(text) && !rules.done.test(text)) {
    return { kind: "refuted", reason: "page_says_not_booked" };
  }
  const code = rules.code.exec(text)?.[1];
  if (!plausibleCode(code)) return { kind: "unproved", reason: "no_code" };
  if (!rules.done.test(text)) return { kind: "unproved", reason: "not_done" };
  const year = Number(ask.at.slice(0, 4));
  const dates = datesIn(text, year);
  const times = timesIn(text);
  const parties = partiesIn(text);
  const differs: Mismatch[] = [];
  const shows: Shown = {};
  const day = dayOf(ask.at);
  if (!dates.has(day)) {
    if (dates.size === 0) return { kind: "unproved", reason: "no_day" };
    differs.push("day");
  }
  if (!times.has(clockOf(ask.at))) {
    if (times.size === 0) return { kind: "unproved", reason: "no_time" };
    differs.push("time");
    const [first] = times;
    const [firstDay] = dates;
    if (first !== undefined) shows.at = `${firstDay ?? day}T${first}`;
  }
  if (!parties.has(ask.partySize)) {
    if (parties.size === 0) return { kind: "unproved", reason: "no_party" };
    differs.push("party");
    const [first] = parties;
    if (first !== undefined) shows.partySize = first;
  }
  if (!text.toLowerCase().includes(ask.venueName.toLowerCase())) {
    differs.push("venue");
  }
  return differs.length === 0
    ? { kind: "proved", code }
    : { kind: "mismatch", code, differs, shows };
}

/**
 * What a page proves about a cancellation: words that say it is cancelled, beside the booking's
 * own code, and no words that say it could not be.
 */
export function proofOfCancelPage(code: string, text: string): Proof {
  if (
    /could(?:\s+not|n['’]t) (?:be )?cancel|unable to cancel|cancellation failed/iu.test(
      text
    )
  ) {
    return { kind: "refuted", reason: "page_says_not_cancelled" };
  }
  if (!/\bcancel(?:l)?ed\b|\bcancellation (?:is )?confirmed\b/iu.test(text)) {
    return { kind: "unproved", reason: "not_done" };
  }
  return text.includes(code)
    ? { kind: "proved", code }
    : { kind: "unproved", reason: "no_code" };
}

/**
 * What a call proves: only what the other side said, every line of it untrusted. The place must
 * say yes in words, and say the time and the party, and say nothing that takes it back. A code is
 * kept where they gave one; a call with no code is proved by the place's own words alone, which the
 * receipt says.
 */
export function proofOfCall(
  ask: Pick<BookingAsk, "at" | "partySize">,
  theirLines: readonly string[]
): Proof {
  const said = theirLines.join("\n");
  if (
    /\b(?:fully booked|no tables?|can(?:no|')t|cannot|not possible|no availability|we're closed|we are closed)\b/iu.test(
      said
    )
  ) {
    return { kind: "refuted", reason: "they_said_no" };
  }
  const yes =
    /\b(?:you(?:'re| are) (?:all )?(?:set|booked|confirmed)|(?:that's|it's|is) (?:booked|confirmed|reserved)|booked (?:you|it) in|see you (?:then|at)|confirm(?:ed)? (?:the|your) (?:table|booking|reservation))\b/iu;
  if (!yes.test(said)) return { kind: "unproved", reason: "no_yes" };
  const year = Number(ask.at.slice(0, 4));
  const times = timesIn(said);
  const parties = partiesIn(said);
  const differs: Mismatch[] = [];
  if (!times.has(clockOf(ask.at))) differs.push("time");
  if (!parties.has(ask.partySize)) differs.push("party");
  const dates = datesIn(said, year);
  if (dates.size > 0 && !dates.has(dayOf(ask.at))) differs.push("day");
  const code =
    /\b(?:confirmation|reference|booking)\s*(?:number|code|no\.?)?\s*(?:is\s*)?[:#]?\s*([A-Z0-9][A-Z0-9-]{2,22}[A-Z0-9])\b/iu.exec(
      said
    )?.[1];
  const kept = plausibleCode(code) ? code : "by-phone";
  if (differs.length > 0) {
    if (times.size === 0 || parties.size === 0) {
      return { kind: "unproved", reason: "not_repeated" };
    }
    return { kind: "mismatch", code: kept, differs, shows: {} };
  }
  return { kind: "proved", code: kept };
}
