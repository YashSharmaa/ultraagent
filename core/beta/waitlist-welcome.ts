/**
 * The welcome note to someone who joined the landing site's list (WLM1 to WLM6), and the 'ready'
 * note that carries an operator's invite (WLM34): the deployment's words, `copy.welcomeLetter`, set in
 * the letter's layout. Neither names anybody, since the name typed on a public form may not be the
 * address holder's, and neither carries a feature or number; the 'ready' note's one date is a day
 * the link is good for in every time zone, or where it has less than two days left, the hour it
 * runs out in UTC (WLA6, WLA16, WLA36). Pure.
 */
import type { ControlPlane } from "../control-plane/types";
import { letterEmail } from "../mail/letter";
import type { LetterLink } from "../mail/letter";

type Words = ControlPlane["copy"]["welcomeLetter"];

/**
 * The words as the letter sets them: the product's name filled, and an apostrophe set as type sets
 * one (the design's own; the copy keeps the plain mark every other surface uses).
 */
function filler(name: string) {
  return (text: string) =>
    text.replaceAll("{{name}}", name).replaceAll("'", "\u2019");
}

/** The signature and the footer both notes share. */
function closing(
  words: Words,
  fill: (text: string) => string,
  leaveUrl: string
) {
  const leave: LetterLink = { label: fill(words.footerLeave), url: leaveUrl };
  return {
    highlight: fill(words.aim),
    signoff: fill(words.signoff),
    signature: fill(words.signature),
    role: fill(words.role),
    footer: [
      { text: fill(words.footerWhy) },
      { text: "", link: leave },
      { text: fill(words.footerNoReply) },
    ],
  };
}

export function waitlistWelcomeEmail(input: {
  readonly copy: Pick<ControlPlane["copy"], "welcomeLetter">;
  /** The product's name, for `{{name}}` and the wordmark. */
  readonly name: string;
  /** The app's own /waitlist page, where an email is taken off the list. */
  readonly leaveUrl: string;
}) {
  const words = input.copy.welcomeLetter;
  const fill = filler(input.name);
  const { html, text } = letterEmail({
    brand: input.name,
    preheader: fill(words.preheader),
    greeting: fill(words.greeting),
    paragraphs: [words.thanks, words.origin, words.opening].map(fill),
    ...closing(words, fill, input.leaveUrl),
  });
  return { subject: fill(words.subject), html, text };
}

const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const hourMs = 60 * 60 * 1000;

/** Left at the send, the least for which the note names a plain day rather than an hour (WLA36). */
const plainDayFromMs = 48 * hourMs;

/**
 * How far before its end the plain day is read (WLA36): a UTC day ends at most 24 hours after any
 * moment in it, and that day ends at most 12 hours later anywhere west of UTC (UTC-12), so the UTC
 * day of the end less 36 hours is whole before the link ends in every zone.
 */
const plainDayBeforeMs = 36 * hourMs;

const dayMonth = (day: Date) =>
  `${String(day.getUTCDate())} ${months[day.getUTCMonth()] ?? ""}`;

/**
 * Until when a link is good, as a letter from two founders reads (WLA36): where it has two days or
 * more left when the note is sent, a plain day that is whole before the link ends in every time
 * zone, "17 December" (the link works a day or more longer, so the line is true everywhere); with
 * less, the hour it ends in UTC and that hour's day, "03:00 UTC on 19 December" (WLA16), rounded down
 * so it never names a moment after the link ends. A day named alone of the end itself was read as
 * the whole of it, and west of UTC the link could be dead for all of it.
 */
function letterDay(until: number, sentAt: number) {
  if (until - sentAt >= plainDayFromMs) {
    return dayMonth(new Date(until - plainDayBeforeMs));
  }
  const end = new Date(until);
  const hour = String(end.getUTCHours()).padStart(2, "0");
  return `${hour}:00 UTC on ${dayMonth(end)}`;
}

/**
 * The 'ready' note (WLM34): the welcome note's thanks and origin, then that this is their invite in
 * place of the promise to write (never that a place is ready: none exists until their proof, and a
 * country we don't serve gives none, WLA15), and one button to their invite, the app's own
 * `/i/<code>`, with one muted line under it (WLA6): until when the invite is good, that they sign in with their mobile
 * number, and that the page says so where we are not in their country yet.
 */
export function waitlistReadyEmail(input: {
  readonly copy: Pick<ControlPlane["copy"], "welcomeLetter">;
  /** The product's name, for `{{name}}` and the wordmark. */
  readonly name: string;
  /** The invite's own page, the app's `/i/<code>`. */
  readonly link: string;
  /** The app's own /waitlist page, where an email is taken off the list. */
  readonly leaveUrl: string;
  /** When the link runs out (epoch ms). */
  readonly until: number;
  /** When the note is sent (epoch ms), which decides a plain day or the hour (WLA36). */
  readonly sentAt: number;
}) {
  const words = input.copy.welcomeLetter;
  const fill = filler(input.name);
  const { html, text } = letterEmail({
    brand: input.name,
    preheader: fill(words.readyPreheader),
    greeting: fill(words.greeting),
    paragraphs: [words.thanks, words.origin, words.readyLine].map(fill),
    action: { label: fill(words.readyButton), url: input.link },
    actionNote: fill(words.readyNote).replaceAll(
      "{{day}}",
      letterDay(input.until, input.sentAt)
    ),
    ...closing(words, fill, input.leaveUrl),
  });
  return { subject: fill(words.readySubject), html, text };
}
