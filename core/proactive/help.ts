/**
 * Help the agent thinks of on its own, pure: a clash on their calendar, a bill or a deadline in
 * their mail, and a meeting about to start that is worth a minute's thought. Code finds each
 * candidate from what the connector handed back, one quick question asks whether it is worth
 * breaking in for now, and `decideInitiate` still holds it to their yes, quiet hours and the
 * day's cap. What it says is fixed words from config with their details put in, and never a
 * model's words. See docs/architecture.md section 13 and decisions PH1 to PH9.
 */
import { z } from "zod";
import type { CalendarEvent } from "../ports/calendar";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import type { MailMessageSummary } from "../ports/mail";
import { readsAsHealthFact } from "../safety/health";
import { yesFrom } from "../turn/chance";
import { offsetMinutes } from "../turn/timezone/clock";
import { readsSensitive, sensitiveQuestions } from "./sensitive";

/**
 * A switch the founders set by market status (FON1): on or off at `internal`, where only they are
 * served, and `otherwise` at every other status, so a market moved to `beta` does not bring the
 * founders' own switches with it (cold audit control-plane-2).
 */
export const statusSwitchSchema = z.strictObject({
  internal: z.boolean(),
  otherwise: z.boolean(),
});

/** Whether such a switch is on for a market at this status; an unknown market is not internal. */
export function statusSwitchOn(
  value: z.infer<typeof statusSwitchSchema>,
  status: string | undefined
) {
  return status === "internal" ? value.internal : value.otherwise;
}

const copyText = z.string().min(1);

/** Wording, which can change here or in `copy.help` in the config. `{{name}}` is the product's. */
export const helpCopySchema = z.strictObject({
  clash: copyText.default(
    "Heads up: {{first}} and {{second}} overlap {{when}}. Want me to help move one?"
  ),
  bill: copyText.default(
    "{{from}} sent {{what}}{{amount}}, due {{when}}. Want a reminder the day before?"
  ),
  prep: copyText.default(
    "{{title}} starts {{when}}{{with}}. Want me to pull up your last emails with them first?"
  ),
  /** Said once, with the first of these anyone gets, so they know how to turn it off. */
  howToStop: copyText.default(
    "I'll only do this when it's worth it, twice a day at most. Say \"don't message me first\" and I'll stop."
  ),
  /** About four hours after they joined, to someone who never asked for anything. Said once (V-24). */
  nudgeFirst: copyText.default(
    'One thing to try while you\'re here: tell me something to remind you about later, like "remind me to call Mum at 7".'
  ),
  /** The day after they joined, to someone who never asked for anything. Said once. */
  nudge: copyText.default(
    "Still here when you want a hand. One thing to try: paste in an email you need to answer and I'll draft the reply."
  ),
  dueToday: copyText.default("today"),
  dueTomorrow: copyText.default("tomorrow"),
  dueOn: copyText.default("on {{date}}"),
  dueSoon: copyText.default("soon"),
  overdue: copyText.default("already, and it reads as overdue"),
  aBill: copyText.default("a bill"),
  amountOf: copyText.default(" for {{amount}}"),
  startsIn: copyText.default("in {{minutes}} minutes"),
  withPeople: copyText.default(", with {{who}}"),
  andOthers: copyText.default("{{first}} and {{count}} more"),
  today: copyText.default("today at {{time}}"),
  tomorrow: copyText.default("tomorrow at {{time}}"),
  /** The meeting-prep brief (GAP-65, decision WT12): one phone screen, every line from a read. */
  prepHead: copyText.default("{{title}}, {{when}}{{where}}."),
  prepWho: copyText.default("Who: {{people}}"),
  // `{{name}}` is the product's own name everywhere in copy (`fillName`), so a person is `{{who}}`.
  prepLastMail: copyText.default(
    "Last email with {{who}}: {{date}}{{subject}}"
  ),
  prepNoMail: copyText.default("No past email with {{who}}"),
  prepDeal: copyText.default("Deal: {{deal}}{{stage}}"),
  prepNote: copyText.default('Last note: "{{note}}"'),
  prepNews: copyText.default("News: {{headline}}"),
  prepOpen: copyText.default("Open: {{items}}"),
  prepAgenda: copyText.default("Agenda: {{agenda}}"),
  prepMissing: copyText.default("Couldn't find {{what}}."),
  prepNotFound: copyText.default(
    "I couldn't find a meeting {{when}} on your calendar."
  ),
  // The nudge about ten minutes before a call (field round 1, B7; decisions PCN1 to PCN10). Their
  // own notes when there are any; with none, one warm line from the closed set below, never the
  // one sent last (PCN7). Written to delight's rules: the intensity matches how often it comes, it
  // must still feel right the hundredth time, so no exclamation, no emoji and no joke. The
  // founders' set in `config/copy.ts` is what goes; these are the defaults.
  precallHead: copyText.default("{{title}} in {{minutes}} minutes."),
  precallNotes: copyText.default("From your notes on {{note}}: {{points}}"),
  precallRemembered: copyText.default("You noted: {{memory}}"),
  precallOpen: copyText.default("Still open: {{items}}"),
  precallWarmLuck: copyText.default("Good luck for the call"),
  precallWarmBest: copyText.default("All the best with {{title}}"),
  // The best-wishes line names the call, so it leads and carries the time: the call's title is
  // never said twice in one nudge (FDY8).
  precallBestSoon: copyText.default(
    "All the best with {{title}} in {{minutes}} minutes"
  ),
  precallWarmHope: copyText.default("Hope it goes well"),
  precallWarmForget: copyText.default("Don't forget {{item}}"),
  // One line after a moment that mattered (EQ40 to EQ49; plan section 3.4). Fixed words, never a
  // model's: a wish, never a question about feelings, with one free offer at most. Each slot's
  // wordings are numbered, and code never sends the one it sent last (EQ46). `{{occasion}}` is a
  // noun below, always with "the", never an event's title or their words; `{{heart}}` is " ❤️" or
  // nothing (EQ13). The founders review every one of these (G1).
  followUpSameDay1: copyText.default("Hope {{occasion}} went well{{heart}}"),
  followUpSameDay2: copyText.default("Hope {{occasion}} went great{{heart}}"),
  followUpSameDay3: copyText.default(
    "Hope {{occasion}} went really well{{heart}}"
  ),
  followUpSameDay4: copyText.default("Hoping {{occasion}} went well{{heart}}"),
  // The next morning, after one that ended in the evening.
  followUpLastNight1: copyText.default(
    "Hope last night's {{occasion_bare}} went well{{heart}}"
  ),
  followUpLastNight2: copyText.default(
    "Hope {{occasion}} went well last night{{heart}}"
  ),
  followUpLastNight3: copyText.default(
    "Hope last night's {{occasion_bare}} went great{{heart}}"
  ),
  // The next morning, after one that ended in the day.
  followUpYesterday1: copyText.default(
    "Hope {{occasion}} went well yesterday{{heart}}"
  ),
  followUpYesterday2: copyText.default(
    "Hope yesterday's {{occasion_bare}} went well{{heart}}"
  ),
  followUpYesterday3: copyText.default(
    "Hope {{occasion}} went great yesterday{{heart}}"
  ),
  // A check-in they asked for after something sensitive, or after news nobody could read: no
  // detail, no heart, and nothing that presumes it went well (S13). `{{when}}` is today or yesterday.
  followUpNeutral1: copyText.default(
    "You asked me to check in after {{when}}. No need to reply."
  ),
  followUpNeutral2: copyText.default(
    "A check-in after {{when}}, as you asked. No need to reply."
  ),
  followUpNeutral3: copyText.default(
    "You wanted a check-in after {{when}}, so here it is. No need to reply."
  ),
  // The one offer, only where code has one. Never a name: whoever made an invite set its names.
  followUpOfferThanks1: copyText.default("Want me to draft a thank-you note?"),
  followUpOfferThanks2: copyText.default(
    "I can draft a thank-you note if you'd like."
  ),
  followUpOfferThanks3: copyText.default(
    "If it helps, I can draft a thank-you note."
  ),
  followUpOfferFollowUp1: copyText.default("Want me to draft a follow-up?"),
  followUpOfferFollowUp2: copyText.default(
    "I can draft a follow-up if you'd like."
  ),
  followUpOfferFollowUp3: copyText.default(
    "If it helps, I can draft a follow-up."
  ),
  // Once, with the first anyone gets: why it came and how to stop it, in the line's language.
  followUpFirstCalendar: copyText.default(
    '(Saw it on your calendar. "no check-ins" stops these.)'
  ),
  followUpFirstChat: copyText.default(
    '(You mentioned it to me. "no check-ins" stops these.)'
  ),
  // The same, where the moment kept the day they told us (F13). `{{said}}` is "Thu 13 Nov".
  followUpFirstChatSaid: copyText.default(
    '(You mentioned it to me on {{said}}. "no check-ins" stops these.)'
  ),
  followUpFirstCalendarHinglish: copyText.default(
    '(Aapke calendar mein dekha tha. "check-in mat karo" likho toh ye band ho jayenge.)'
  ),
  followUpFirstChatHinglish: copyText.default(
    '(Aapne bataya tha. "check-in mat karo" likho toh ye band ho jayenge.)'
  ),
  // In Hinglish, one line per kind, with the bare noun and the ending that fits it.
  followUpHinglishInterview: copyText.default(
    "Umeed hai interview achha gaya{{heart}}"
  ),
  followUpHinglishPitch: copyText.default(
    "Umeed hai pitch achhi gayi{{heart}}"
  ),
  followUpHinglishTalk: copyText.default("Umeed hai talk achhi rahi{{heart}}"),
  followUpHinglishLaunch: copyText.default(
    "Umeed hai launch achha raha{{heart}}"
  ),
  followUpHinglishExam: copyText.default("Umeed hai exam achha gaya{{heart}}"),
  followUpHinglishMatch: copyText.default(
    "Umeed hai match achha raha{{heart}}"
  ),
  followUpHinglishRace: copyText.default("Umeed hai race achhi rahi{{heart}}"),
  followUpHinglishShow: copyText.default("Umeed hai show achha raha{{heart}}"),
  followUpHinglishParty: copyText.default(
    "Umeed hai party achhi rahi{{heart}}"
  ),
  followUpHinglishWedding: copyText.default(
    "Umeed hai shaadi mein sab achha raha{{heart}}"
  ),
  followUpHinglishFirstDay: copyText.default(
    "Umeed hai pehla din achha raha{{heart}}"
  ),
  followUpHinglishMove: copyText.default(
    "Umeed hai shifting achhe se ho gayi{{heart}}"
  ),
  followUpHinglishTrip: copyText.default("Umeed hai trip achhi rahi{{heart}}"),
  followUpHinglishFamilyDay: copyText.default(
    "Umeed hai sab achhe se ho gaya{{heart}}"
  ),
  followUpHinglishOther: copyText.default("Umeed hai sab achha raha{{heart}}"),
  // An interview seen only on their calendar, which is often private (review-safety 5.2).
  followUpHinglishToday: copyText.default(
    "Umeed hai aaj ka din achha raha{{heart}}"
  ),
  followUpHinglishYesterday: copyText.default(
    "Umeed hai kal ka din achha raha{{heart}}"
  ),
  followUpNeutralHinglish: copyText.default(
    "Aapne {{when}} ke baad check in karne ko kaha tha. Reply ki zaroorat nahi."
  ),
  followUpOfferThanksHinglish: copyText.default(
    "Thank-you note draft kar dun?"
  ),
  followUpOfferFollowUpHinglish: copyText.default("Follow-up draft kar dun?"),
  // The occasion nouns, a closed list (D's `occasionKinds`). Each takes "the", so it reads right
  // when the occasion is someone else's, such as a child's exam (review-safety 5.8).
  occasionInterview: copyText.default("the interview"),
  occasionPitch: copyText.default("the pitch"),
  occasionTalk: copyText.default("the talk"),
  occasionLaunch: copyText.default("the launch"),
  occasionExam: copyText.default("the exam"),
  occasionMatch: copyText.default("the game"),
  occasionRace: copyText.default("the race"),
  occasionShow: copyText.default("the show"),
  occasionParty: copyText.default("the party"),
  occasionWedding: copyText.default("the wedding"),
  occasionFirstDay: copyText.default("the first day"),
  occasionMove: copyText.default("the move"),
  occasionTrip: copyText.default("the trip"),
  occasionFamilyDay: copyText.default("the big day"),
  occasionOther: copyText.default("the event"),
  // The discreet words for an interview seen only on the calendar, and the neutral line's day.
  occasionToday: copyText.default("today"),
  occasionYesterday: copyText.default("yesterday"),
  occasionTodayHinglish: copyText.default("aaj"),
  occasionYesterdayHinglish: copyText.default("kal"),
  // A good-luck line before an event (field round 1, B8; decisions BMO1 to BMO8), the morning of
  // it or up to two hours before. Fixed words, as the lines after: a wish, never a question about
  // feelings, and never the wording sent last. `{{who}}` is a family member's first name from
  // their memory and nothing else (BMO4); `{{occasion}}` is a noun from the closed list above,
  // with its "the", and `{{occasion_bare}}` the same without. The founders review these (G1).
  beforeFamily1: copyText.default(
    "Good luck at {{who}}'s {{occasion_bare}} today{{heart}}"
  ),
  beforeFamily2: copyText.default(
    "Hope {{who}} has a great {{occasion_bare}} today{{heart}}"
  ),
  beforeFamily3: copyText.default(
    "All the best to {{who}} for {{occasion}} today{{heart}}"
  ),
  // A family member's event with no noun on the list for it.
  beforeFamilyPlain1: copyText.default("Good luck to {{who}} today{{heart}}"),
  beforeFamilyPlain2: copyText.default(
    "All the best to {{who}} today{{heart}}"
  ),
  beforeFamilyPlain3: copyText.default(
    "Hope it all goes well for {{who}} today{{heart}}"
  ),
  beforeOwn1: copyText.default("Good luck with {{occasion}} today{{heart}}"),
  beforeOwn2: copyText.default("All the best for {{occasion}} today{{heart}}"),
  beforeOwn3: copyText.default("Hope {{occasion}} goes well today{{heart}}"),
  // An interview seen only on their calendar, which is often private (review-safety 5.2).
  beforeDiscreet1: copyText.default("Good luck today{{heart}}"),
  beforeDiscreet2: copyText.default("All the best today{{heart}}"),
  beforeFamilyHinglish: copyText.default(
    "Aaj {{who}} ke {{occasion_bare}} ke liye all the best{{heart}}"
  ),
  beforeFamilyPlainHinglish: copyText.default(
    "Aaj {{who}} ke liye all the best{{heart}}"
  ),
  beforeOwnHinglish: copyText.default(
    "Aaj {{occasion_bare}} ke liye all the best{{heart}}"
  ),
  beforeDiscreetHinglish: copyText.default("Aaj ke liye all the best{{heart}}"),
});

export type HelpCopy = z.infer<typeof helpCopySchema>;

/** `moment` is one line after something that mattered (EQ40), and rides on help's own limits. */
export type HelpKind = "clash" | "bill" | "prep" | "moment";

/** What help looks ahead for: their time, their money and a meeting to get ready for. */
export type LogisticsKind = Exclude<HelpKind, "moment">;

/** One thing worth perhaps saying, with what the quick question reads and what we would say. */
export interface HelpCandidate {
  readonly kind: LogisticsKind;
  /** Stable for this one thing, so it is said once however often it is found. */
  readonly key: string;
  /** Epoch ms of what it is about, soonest first. */
  readonly at: number;
  /** What the quick question reads. Facts and times, no instruction. */
  readonly evidence: Readonly<Record<string, string | number | boolean>>;
  /** The values that go into its sentence. */
  readonly fill: Readonly<Record<string, string>>;
  /** For a prep: the meeting it is about, so its brief can be put together (WT12). */
  readonly eventId?: string | undefined;
  /**
   * For a prep: the meeting's own title, which the sensitive set reads in the same request as the
   * worth-it question, as a moment's occasion is read (KC1). Never sent to them.
   */
  readonly occasion?: string | undefined;
}

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/** How far ahead a clash is worth knowing about now, and not when it is too late to move. */
export const clashHorizonMs = 36 * hourMs;
/**
 * A meeting this near is one to get ready for, and one any nearer is too late to help with: about
 * half an hour before (W-21), a window as wide as the sweep's quarter hour, so it is said once.
 */
const prepFromMs = 20 * minuteMs;
const prepUntilMs = 35 * minuteMs;
/** A bill due further out than this can wait for another day. */
const billHorizonDays = 7;
/** How far back mail is read for one, in days. */
const billLookBackDays = 3;
/** How far back mail is read for one, as help's own search says it. */
export const billLookBack = `newer_than:${String(billLookBackDays)}d`;

/** A short, stable digest, so a key carries no event title and no address. FNV-1a, 32 bits. */
function digest(text: string) {
  let hash = 0x81_1c_9d_c5;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Whoever made an event or sent a mail wrote its title, so it goes out short, in quotes, and with
 * no link in it: what we say first is not a way for a stranger to put a link in front of them.
 */
export function quotedTitle(text: string | undefined, limit = 60) {
  const plain = (text ?? "")
    .replaceAll(
      /https?:\/\/\S+|www\.\S+|\b\S+\.(?:com|net|org|io|ly|co)\S*/giu,
      ""
    )
    .replaceAll(/[\p{Cc}\p{Cf}"“”]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (plain === "") return "";
  const cut =
    plain.length > limit ? `${plain.slice(0, limit - 1).trimEnd()}…` : plain;
  return `"${cut}"`;
}

function timeOf(value: string) {
  // A date with no time is an all-day event, which does not clash with anything worth saying.
  if (!value.includes("T")) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

export interface Timed {
  readonly event: CalendarEvent;
  readonly start: number;
  readonly end: number;
}

export function timedEvents(
  events: readonly CalendarEvent[]
): readonly Timed[] {
  return events.flatMap((event) => {
    // A meeting they said no to is not theirs to go to: no clash with it and no prep for it (KC2).
    if (event.status === "cancelled" || event.selfResponse === "declined") {
      return [];
    }
    const start = timeOf(event.start);
    const end = timeOf(event.end);
    return start !== undefined && end !== undefined && end > start
      ? [{ event, start, end }]
      : [];
  });
}

/** Time of day where they are, as a clock shows it, in lower case. */
function clockAt(at: number, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
  })
    .format(at)
    .toLowerCase()
    .replaceAll(/\s+/gu, " ")
    .replace(":00 ", " ");
}

function dayIndex(at: number, zone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
  return Math.round(Date.parse(`${parts}T00:00:00Z`) / dayMs);
}

function whenSaid(at: number, now: number, zone: string, copy: HelpCopy) {
  const time = clockAt(at, zone);
  const days = dayIndex(at, zone) - dayIndex(now, zone);
  const template = days <= 0 ? copy.today : copy.tomorrow;
  return template.replaceAll("{{time}}", time);
}

/**
 * Two events of theirs that overlap, ahead of them, inside the horizon. The same pair written
 * twice is one event and not a clash, and back to back is not an overlap. Soonest first.
 */
export function findClashes(input: {
  readonly events: readonly CalendarEvent[];
  readonly now: number;
  readonly zone: string;
  readonly copy: HelpCopy;
}): readonly HelpCandidate[] {
  const timed = timedEvents(input.events)
    .filter(
      ({ end, start }) => end > input.now && start < input.now + clashHorizonMs
    )
    .toSorted((left, right) => left.start - right.start);
  const found: HelpCandidate[] = [];
  for (const [index, first] of timed.entries()) {
    for (const second of timed.slice(index + 1)) {
      if (second.start >= first.end) break;
      const sameEvent =
        first.event.summary === second.event.summary &&
        first.start === second.start &&
        first.end === second.end;
      // It starts once both have, and that has to be ahead of them to be worth saying.
      const overlapStart = Math.max(first.start, second.start);
      if (sameEvent || overlapStart <= input.now) continue;
      const overlapMinutes = Math.round(
        (Math.min(first.end, second.end) - overlapStart) / minuteMs
      );
      found.push({
        kind: "clash",
        key: `clash:${digest([first.event.id, second.event.id].toSorted().join("|"))}:${String(overlapStart)}`,
        at: overlapStart,
        evidence: {
          kind: "calendar clash",
          first_event: quotedTitle(first.event.summary, 120),
          first_event_starts_in_hours: hoursUntil(first.start, input.now),
          first_event_minutes_long: Math.round(
            (first.end - first.start) / minuteMs
          ),
          first_event_other_people: otherPeople(first.event),
          second_event: quotedTitle(second.event.summary, 120),
          second_event_starts_in_hours: hoursUntil(second.start, input.now),
          second_event_minutes_long: Math.round(
            (second.end - second.start) / minuteMs
          ),
          second_event_other_people: otherPeople(second.event),
          overlap_minutes: overlapMinutes,
        },
        fill: {
          first: quotedTitle(first.event.summary),
          second: quotedTitle(second.event.summary),
          when: whenSaid(overlapStart, input.now, input.zone, input.copy),
        },
      });
    }
  }
  return found;
}

function hoursUntil(at: number, now: number) {
  return Math.round(((at - now) / hourMs) * 10) / 10;
}

function otherPeople(event: CalendarEvent) {
  return event.attendees.filter((who) => who !== event.organizer).length;
}

function nameOf(address: string) {
  const local = address.split("@")[0] ?? address;
  // A name read from an address is written as a name: "dana.lee" is "Dana Lee" (decision WV1).
  return local
    .replaceAll(/[._-]+/gu, " ")
    .trim()
    .replaceAll(/\b\p{Ll}/gu, (letter) => letter.toUpperCase());
}

function whoComes(event: CalendarEvent, copy: HelpCopy) {
  const others = event.attendees.filter((who) => who !== event.organizer);
  const [first] = others;
  if (first === undefined) return "";
  const who =
    others.length === 1
      ? nameOf(first)
      : copy.andOthers
          .replaceAll("{{first}}", nameOf(first))
          .replaceAll("{{count}}", String(others.length - 1));
  return copy.withPeople.replaceAll("{{who}}", who);
}

/**
 * The key a meeting's prep brief goes under, by its event and start: digests and times, never a
 * title. The nudge before it reads it to know the brief went (PCN5), and keys its own the same way.
 */
export function prepKeyOf(eventId: string, start: number) {
  return `prep:${digest(eventId)}:${String(start)}`;
}

/** The nudge's key for the same meeting (PCN3), beside its brief's. */
export function precallKeyOf(eventId: string, start: number) {
  return `precall:${digest(eventId)}:${String(start)}`;
}

/** A meeting with other people about to start, close enough to get ready for and no closer. */
export function findPrep(input: {
  readonly events: readonly CalendarEvent[];
  readonly now: number;
  readonly copy: HelpCopy;
}): readonly HelpCandidate[] {
  return timedEvents(input.events)
    .filter(
      ({ event, start }) =>
        start - input.now >= prepFromMs &&
        start - input.now <= prepUntilMs &&
        otherPeople(event) > 0
    )
    .toSorted((left, right) => left.start - right.start)
    .map(({ event, start, end }) => {
      const minutes = Math.round((start - input.now) / minuteMs);
      return {
        kind: "prep" as const,
        key: prepKeyOf(event.id, start),
        eventId: event.id,
        occasion: event.summary,
        at: start,
        evidence: {
          kind: "meeting starting soon",
          meeting: quotedTitle(event.summary, 120),
          starts_in_minutes: minutes,
          minutes_long: Math.round((end - start) / minuteMs),
          other_people: otherPeople(event),
          other_people_domains: [
            ...new Set(
              event.attendees
                .filter((who) => who !== event.organizer)
                .map((who) => who.split("@")[1] ?? "")
            ),
          ]
            .slice(0, 5)
            .join(", "),
          agenda: quotedTitle(event.description, 240) || "none",
        },
        fill: {
          title: quotedTitle(event.summary),
          when: input.copy.startsIn.replaceAll("{{minutes}}", String(minutes)),
          with: whoComes(event, input.copy),
        },
      };
    });
}

const billWords =
  /\b(?:bill|invoice|statement|payment (?:due|reminder|request)|amount due|balance due|due date|pay by|renewal|premium due|tax(?:es)? due|installment|deadline|final notice|overdue|past due)\b/iu;
/** Mail that says money already moved, or is selling something: none of it needs them. */
const notABill =
  /\b(?:payment (?:received|confirmed|successful|processed)|thank you for your payment|receipt|paid in full|has been paid|autopay (?:is )?(?:on|scheduled|set)|auto-?pay(?:ment)? scheduled|will be (?:automatically )?(?:charged|debited)|unsubscribe|% off|sale|deal|webinar|newsletter)\b/iu;
const overdueWords = /\b(?:overdue|past due|final notice|late fee)\b/iu;
const amountPattern =
  /(?:[$€£₹]|\b(?:usd|aud|cad|inr|eur|gbp|rs\.?)\s?)\s?\d[\d,]*(?:\.\d{2})?/iu;

const months = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

/**
 * The day something is due, from words like "due Nov 12", "pay by 12 November", "due date:
 * 2026-11-12", "due tomorrow" or "due in 3 days". Numbers alone in a slashed date are left
 * unread, because 11/12 is two different days on two sides of the Atlantic.
 */
export function dueDayIn(text: string, now: number, zone: string) {
  const lower = text.toLowerCase();
  const today = dayIndex(now, zone);
  if (/\bdue (?:today|tonight)\b/u.test(lower)) return today;
  if (/\bdue (?:tomorrow)\b/u.test(lower)) return today + 1;
  const inDays = /\bdue in (\d{1,2}) days?\b/u.exec(lower);
  if (inDays?.[1]) return today + Number(inDays[1]);
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/u.exec(lower);
  if (iso) return Math.round(Date.parse(`${iso[0]}T00:00:00Z`) / dayMs);
  const named =
    /\b(?:due|by|on|before|date:?)\s+(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(?:(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*|([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?)\b/u.exec(
      lower
    );
  if (!named) return undefined;
  const month = months.findIndex(
    (name) => name === (named[2] ?? named[3] ?? "").slice(0, 3)
  );
  const day = Number(named[1] ?? named[4]);
  if (month === -1 || !(day >= 1 && day <= 31)) return undefined;
  const year = Number(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
    }).format(now)
  );
  const thisYear = Math.round(Date.UTC(year, month, day) / dayMs);
  // A date that has gone by this year is next year's, unless it is only just past.
  return thisYear < today - 30
    ? Math.round(Date.UTC(year + 1, month, day) / dayMs)
    : thisYear;
}

function shortDate(dayNumber: number) {
  const date = new Date(dayNumber * dayMs);
  const month = months[date.getUTCMonth()] ?? "";
  // Sentence case, as every reply is (decision WV1): "Nov 9".
  return `${month.charAt(0).toUpperCase()}${month.slice(1)} ${String(date.getUTCDate())}`;
}

function dueSaid(
  due: { readonly day: number; readonly days: number } | undefined,
  overdue: boolean,
  copy: HelpCopy
) {
  if (overdue && (due === undefined || due.days < 0)) return copy.overdue;
  if (due === undefined) return copy.dueSoon;
  if (due.days <= 0) return copy.dueToday;
  if (due.days === 1) return copy.dueTomorrow;
  return copy.dueOn.replaceAll("{{date}}", shortDate(due.day));
}

function senderOf(from: string | undefined) {
  const display = /^\s*"?([^"<]+?)"?\s*</u.exec(from ?? "")?.[1]?.trim();
  if (display) return display;
  const domain = /@([^>\s]+)/u.exec(from ?? "")?.[1] ?? "";
  return domain.split(".").at(-2) ?? "someone";
}

/**
 * A mail's subject and first words, where they say money or a date is owed and none says it is
 * paid, on autopay or a sale, and it is out of the promotions tab, spam and the bin.
 */
function billWordsOf(message: MailMessageSummary) {
  const text = `${message.subject ?? ""}\n${message.snippet}`;
  if (!billWords.test(text) || notABill.test(text)) return undefined;
  if (
    message.labels.some((label) =>
      /^(?:CATEGORY_PROMOTIONS|SPAM|TRASH)$/u.test(label)
    )
  ) {
    return undefined;
  }
  return text;
}

/** The moment a day of theirs begins, its midnight where they are: twice over, for a clock change. */
function dayStartIn(dayNumber: number, zone: string) {
  const wall = dayNumber * dayMs;
  const first = wall - offsetMinutes(wall, zone) * minuteMs;
  return wall - offsetMinutes(first, zone) * minuteMs;
}

/**
 * A bill or a deadline in mail from the last few days: words that say money or a date is owed,
 * none that say it is paid, on autopay or a sale, out of the promotions tab, and due within a
 * week or already late.
 */
export function findBills(input: {
  readonly mail: readonly MailMessageSummary[];
  readonly now: number;
  readonly zone: string;
  readonly copy: HelpCopy;
}): readonly HelpCandidate[] {
  const today = dayIndex(input.now, input.zone);
  return input.mail.flatMap((message) => {
    const text = billWordsOf(message);
    if (text === undefined) return [];
    const due = dueDayIn(text, input.now, input.zone);
    const overdue = overdueWords.test(text);
    const days = due === undefined ? undefined : due - today;
    if (days !== undefined && days > billHorizonDays) return [];
    if (days !== undefined && days < 0 && !overdue) return [];
    if (days === undefined && !overdue) return [];
    const amount = amountPattern.exec(text)?.[0]?.replaceAll(/\s+/gu, "");
    const when = dueSaid(
      due === undefined || days === undefined ? undefined : { day: due, days },
      overdue,
      input.copy
    );
    return [
      {
        kind: "bill" as const,
        key: `bill:${digest(message.id)}`,
        at: input.now + Math.max(0, days ?? 0) * dayMs,
        evidence: {
          kind: "bill or deadline in their mail",
          from: senderOf(message.from),
          subject: quotedTitle(message.subject, 160),
          preview: quotedTitle(message.snippet, 300),
          amount: amount ?? "none stated",
          due_in_days: days ?? "not stated",
          reads_as_overdue: overdue,
          unread: message.labels.includes("UNREAD"),
        },
        fill: {
          from: senderOf(message.from),
          what: input.copy.aBill,
          amount: amount
            ? input.copy.amountOf.replaceAll("{{amount}}", amount)
            : "",
          when,
        },
      },
    ];
  });
}

/**
 * When the soonest bill or deadline in this mail that is due past the horizon comes inside it, for
 * a mailbox whose help no longer searches every sweep (round 7's cold check): the start of the day,
 * where they are, on which help's own search would first raise it, as long as that search still
 * reads back to the mail then (`billLookBack`), since one that no longer would never raised it
 * before either. Epoch ms, or undefined where there is none. Code over its headers and first
 * words alone, as `findBills` reads them.
 */
export function billComesDueAt(input: {
  readonly mail: readonly MailMessageSummary[];
  readonly now: number;
  readonly zone: string;
}): number | undefined {
  const today = dayIndex(input.now, input.zone);
  let soonest: number | undefined;
  for (const message of input.mail) {
    const text = billWordsOf(message);
    if (text === undefined) continue;
    const due = dueDayIn(text, input.now, input.zone);
    if (due === undefined || due - today <= billHorizonDays) continue;
    const at = dayStartIn(due - billHorizonDays, input.zone);
    const came = message.receivedAt ?? Date.parse(message.date ?? "");
    const from = Number.isFinite(came) ? came : input.now;
    if (!Number.isFinite(at) || at >= from + billLookBackDays * dayMs) {
      continue;
    }
    // Only where help's read that day would raise it: "due in 9 days" is read from each read's
    // own day, so it never comes inside the week, and a mark for it would only cost reads.
    const dueThen = dueDayIn(text, at, input.zone);
    if (
      dueThen === undefined ||
      dueThen - dayIndex(at, input.zone) > billHorizonDays
    ) {
      continue;
    }
    if (soonest === undefined || at < soonest) soonest = at;
  }
  return soonest;
}

/** The words that go out for one, from config, with its details put in. */
export function helpText(
  candidate: HelpCandidate,
  copy: HelpCopy,
  firstEver: boolean
) {
  const said = Object.entries(candidate.fill).reduce(
    (text, [name, value]) => text.replaceAll(`{{${name}}}`, value),
    copy[candidate.kind]
  );
  return firstEver ? `${said} ${copy.howToStop}` : said;
}

// The quick question -----------------------------------------------------------------------

export const worthItQuestionId = "worth_interrupting_now";

/**
 * Below this, it is not said. Set from `pnpm eval:help` (decision PH5): a wrong interruption
 * costs more than a missed one, because they can always ask, so the bar sits where no labelled
 * "no" got through.
 */
export const worthItFrom = 0.65;

/**
 * What one candidate's request asks: the worth-it question, and for a meeting to get ready for, the
 * sensitive set over its title in the same request, so a "get ready" line never comes before a
 * therapy session or a call with a divorce lawyer (KC1; EV20 sent 22 of 24 wrong ones there).
 */
export function helpQuestions(
  /** The worth-it question as the registry words it (`worthItQuestion`, in `worth-it.ts`). */
  worth: DecideQuestion,
  /** The same view, for the sensitive set's words. */
  prompts: RegistryView,
  candidate: HelpCandidate
): readonly DecideQuestion[] {
  return candidate.kind === "prep" && candidate.occasion !== undefined
    ? [worth, ...sensitiveQuestions(prompts, candidate.occasion)]
    : [worth];
}

/**
 * Whether a meeting is one a line nobody asked for stays away from before any call: no title to
 * read, or one the health pattern reads. A pre-filter only, which can withhold and never send; the
 * sensitive set decides the rest (review-safety S12, decision KC1).
 */
export function prepWithheldBeforeAsking(candidate: HelpCandidate) {
  if (candidate.kind !== "prep") return false;
  const title = candidate.occasion?.trim() ?? "";
  return title === "" || readsAsHealthFact(title);
}

/**
 * A clear yes says it, and for a meeting to get ready for, only where the sensitive set reads
 * nothing, failing closed as moments do: a missing, refused or unsure sensitive answer withholds it.
 */
export function readsHelpWorthIt(
  candidate: HelpCandidate,
  answers: readonly DecideAnswer[]
) {
  return !prepGated(candidate, answers) && readsWorthIt(answers);
}

/** Whether the prep gate withholds this one whatever worth-it said: a sensitive meeting (KC1). */
export function prepGated(
  candidate: HelpCandidate,
  answers: readonly DecideAnswer[]
) {
  return (
    candidate.kind === "prep" &&
    (prepWithheldBeforeAsking(candidate) || readsSensitive(answers))
  );
}

/** What the question reads: the candidate's facts, and the time where they are. */
export function worthItState(
  candidate: HelpCandidate,
  now: number,
  zone: string,
  copy: HelpCopy
) {
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "long",
  }).format(now);
  return {
    their_local_time: `${weekday} ${clockAt(now, zone)}`,
    candidate: candidate.evidence,
    note_we_would_send: helpText(candidate, copy, false),
  };
}

/**
 * A clear yes says it. A failed, refused or unsure answer says nothing, because they can ask, and a
 * value with no chance is unsure (decision QQ1; eq A5d).
 */
export function readsWorthIt(answers: readonly DecideAnswer[]) {
  return yesFrom(answers, worthItQuestionId, worthItFrom);
}

/**
 * What to put to the question this time, at most one of each kind, soonest first. A kind
 * already said today is not asked about at all, so a held one costs no call.
 */
export function candidatesToAsk(
  candidates: readonly HelpCandidate[],
  input: {
    readonly saidToday: ReadonlySet<HelpKind>;
    readonly saidEver: ReadonlySet<string>;
    /** Keys the question said no to lately, which are not asked again yet (KC3). */
    readonly declined?: ReadonlySet<string> | undefined;
  }
) {
  const byKind = new Map<LogisticsKind, HelpCandidate>();
  for (const candidate of candidates.toSorted(
    (left, right) => left.at - right.at
  )) {
    if (input.saidToday.has(candidate.kind)) continue;
    if (input.saidEver.has(candidate.key)) continue;
    if (input.declined?.has(candidate.key) === true) continue;
    if (!byKind.has(candidate.kind)) byKind.set(candidate.kind, candidate);
  }
  return [...byKind.values()];
}

// Remembering a no ------------------------------------------------------------------------------

/** How long a "not worth it" holds before the same thing is asked about again (KC3). */
export const declinedForMs = 6 * hourMs;
/** At most this many no's are held, oldest dropped first, so the memory stays small. */
const declinedMax = 5000;

/**
 * The question's recent no's, by candidate key (WANTED-030): the same clash, bill or meeting is not
 * asked about again every quarter hour, only after `declinedForMs`, since what is near can matter
 * more later. Holding a no only ever means silence, so losing it on a restart costs one more ask.
 * Keys carry digests and times, never a title or an address.
 */
export class DeclinedHelp {
  readonly #until = new Map<string, number>();

  constructor(
    readonly forMs: number = declinedForMs,
    readonly max: number = declinedMax
  ) {}

  /** Remember that the question said no to this one, for this person, at `now`. */
  remember(userId: string, key: string, now: number) {
    const id = `${userId}|${key}`;
    this.#until.delete(id);
    this.#until.set(id, now + this.forMs);
    while (this.#until.size > this.max) {
      const oldest = this.#until.keys().next().value;
      if (oldest === undefined) break;
      this.#until.delete(oldest);
    }
  }

  /** The keys still declined for this person at `now`. */
  heldFor(userId: string, now: number): ReadonlySet<string> {
    const held = new Set<string>();
    const prefix = `${userId}|`;
    for (const [id, until] of this.#until) {
      if (!id.startsWith(prefix)) continue;
      if (until <= now) {
        this.#until.delete(id);
        continue;
      }
      held.add(id.slice(prefix.length));
    }
    return held;
  }
}
