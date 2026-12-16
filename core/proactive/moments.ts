/**
 * One line after something that mattered (decisions EQ40 to EQ49; plan sections 3.1 to 3.5 and
 * 3.7), pure: "Hope the interview went well ❤️ Want me to draft a thank-you note?" It is help kind
 * `moment`, so everything `decideInitiate` holds help to still holds it, and this adds what is
 * particular to looking back rather than ahead:
 *
 * - **Where moments come from.** An event on their calendar that ended in the last 20 hours and
 *   that they took part in (`findCalendarMoments`), or a moment in their memory (D's tag), told in
 *   chat or asked for (`findChatMoments`).
 * - **Who may get one** (`followUpBlocked`): never in a room, never to a New York user kept
 *   unverified, and, unasked, only to an adult or someone of unknown age with no open question,
 *   with a zone we know or can bound, and outside a warmth hold.
 * - **When** (`followUpTiming`): 90 minutes after it ends, the same evening until the cutoff (30
 *   minutes before quiet hours, which are reviewed config), otherwise the next morning from an hour
 *   after quiet hours until noon, and never after that. Every zone their clock could be in holds.
 * - **Pacing** (`followUpPaced`): only to someone who wrote in the last 14 days and since the last
 *   one, and three a week at most. One a day is help's own cap for a kind.
 * - **The quick request** and its two truth tables (`unaskedVerdict`, `askedVerdict`): Jev reads,
 *   code decides, and an unsettled answer is silence.
 * - **The words** (`followUpText`): fixed copy, an occasion noun from a closed list, three or four
 *   wordings a slot and never the one sent last, a heart by the rules, one offer at most, and the
 *   short first ending.
 *
 * Nothing here keeps anything: the help record keeps a key with no words and the wording's number.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { z } from "zod";
import {
  ageAllowsMoment,
  ageAllowsUnaskedLine,
  familyEventKind,
  familyMemberIn,
  isOccasionKind,
  momentDayWords,
  momentEndsAt,
  neutralKind,
} from "../memory/moments";
import type {
  FamilyMember,
  Moment,
  MomentOccasion,
  OccasionKind,
} from "../memory/moments";
import type { CalendarEvent } from "../ports/calendar";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { readsAsHealthFact } from "../safety/health";
import { zonesFor } from "../turn/disclosure";
import { languageKeyOf } from "../turn/language";
import { timeAt } from "../turn/timezone/clock";
import type { QuietHours } from "./decide";
import { statusSwitchSchema } from "./help";
import { quotedTitle } from "./help";
import type { HelpCopy } from "./help";
import {
  readsSensitive,
  sensitiveArtifacts,
  sensitiveQuestions,
} from "./sensitive";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/** The rules' values (EQ5, EQ9). A row may tighten them; loosening one takes a reviewed deploy. */
export const followUpRules = {
  /** The earliest a line goes after the moment ends. */
  earliestAfterMs: 90 * minuteMs,
  /** The same evening runs until this long before their quiet hours start (reviewed config, G4). */
  cutoffBeforeQuietMs: 30 * minuteMs,
  /** The next morning starts this long after their quiet hours end, and runs until noon. */
  morningAfterQuietMs: 60 * minuteMs,
  morningUntil: "12:00",
  /** How far back the sweep reads their calendar for one, in a read of its own. */
  calendarLookBackMs: 20 * hourMs,
  /** Shorter than this is not an occasion. */
  shortestMs: 20 * minuteMs,
  /** Only to someone who wrote to us this recently (Meta's floor [V8]): never to bring anyone back. */
  engagedWithinMs: 14 * dayMs,
  /** At most this many a week. One a day is help's cap for a kind (PH2). */
  perWeek: 3,
  weekMs: 7 * dayMs,
  /** A heart above `internal` only for someone who used one with us this recently (EQ13). */
  warmEmojiWithinMs: 30 * dayMs,
  /** The founders' evening trial (EQ9): until this on their clock, for one that ended this recently. */
  eveningTrialUntil: "23:30",
  eveningTrialWithinMs: 3 * hourMs,
  /** An evening ends here: one that ends after midnight and before this belongs to the night before. */
  nightEndsAt: "05:00",
  /** From here on their clock, the next morning's words are "last night's". */
  eveningFrom: "17:00",
} as const;

/**
 * The quick request's cache key: stable per question set, never per person. A public label, not a
 * secret, which gitleaks's generic-api-key rule would read as one.
 */
const followUpCacheKey = "moment-follow-up-v1"; // gitleaks:allow

/**
 * A heart or a warm emoji, as a regular expression with the `u` flag reads it, for the heart above
 * `internal` (EQ13): matched in code, since what they wrote is sealed at rest (DAR3).
 */
export const warmEmojiPattern =
  "(❤|♥|❣|💕|💖|💗|💓|💞|💘|💝|💛|💙|💚|💜|🧡|🤍|🤎|🖤|🩷|🩵|🩶|😍|🥰|😘|🤗|😊|☺|🙏|😇|🫶)";

// Where moments come from -------------------------------------------------------------------

/** Where a follow-up's moment was found, which is also what its first line says (EQ46). */
export type FollowUpSource = "calendar" | "chat";

/** One moment that might get a line, with what the quick request reads and what the line needs. */
export interface FollowUpCandidate {
  readonly source: FollowUpSource;
  /** Stable for this one moment, so it is followed up once: `moment:<digest>`, with no words. */
  readonly key: string;
  /** Epoch ms. */
  readonly endsAt: number;
  /** A chat moment's kind; a calendar one's comes from the quick request. */
  readonly kind: OccasionKind | undefined;
  /** They asked to be checked on: their ask is the consent (section 3.6). */
  readonly asked: boolean;
  /**
   * The event's title or the moment's few words, for the quick request only and never for a line.
   * Undefined for an asked moment kept with no words, which is sensitive by construction (S18).
   */
  readonly occasion: string | undefined;
  /** How many other people were in it. */
  readonly otherPeople: number;
  /** How many of them are from outside their own address's domain, for the follow-up offer. */
  readonly outsidePeople: number;
  /** The zone the event is set in, where it differs from theirs: quiet hours hold in both (S14). */
  readonly eventZone: string | undefined;
  /** For a chat moment, its number in their memory, to mark it done. */
  readonly index: number | undefined;
  /** Its title matched the health pattern, a pre-filter only (EQ8). */
  readonly healthPattern: boolean;
  /** For a chat moment, the day they mentioned it, where its line kept one (F13). */
  readonly said?: string | undefined;
}

function timeOf(value: string) {
  // A date with no time is an all-day event, which is not an occasion with an end.
  if (!value.includes("T")) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/** A short, stable digest, so a key carries no event title. FNV-1a, 32 bits, as help's keys are. */
function digest(text: string) {
  let hash = 0x81_1c_9d_c5;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Whether they took part: they accepted it or said maybe, or it is theirs and asks no answer of
 * them. A decline, no answer, or a calendar that says nothing about either, is no (fail closed).
 */
function tookPart(event: CalendarEvent) {
  if (event.selfResponse === "accepted" || event.selfResponse === "tentative") {
    return true;
  }
  return event.selfResponse === undefined && event.organizerIsSelf === true;
}

function domainOf(address: string | undefined) {
  return address?.split("@")[1]?.toLowerCase();
}

/**
 * Events on their calendar that could be an occasion, in code (section 3.2): timed, not
 * cancelled, one they took part in, not one of a series, an ordinary event and not a focus block,
 * an out-of-office, where they work, a booking from their mail or a birthday, at least 20 minutes,
 * not marked private, and ended in the last 20 hours. The health pattern is noted, not decided
 * here: it withholds the line like a sensitive reading (the truth table's first row).
 */
export function findCalendarMoments(input: {
  readonly events: readonly CalendarEvent[];
  readonly now: number;
  /** Their own address, where it is known, so people from outside can be told apart. */
  readonly self?: string | undefined;
}): readonly FollowUpCandidate[] {
  return input.events.flatMap((event) => {
    if (event.status === "cancelled" || !tookPart(event)) return [];
    if (event.recurring === true || event.isPrivate === true) return [];
    if (event.kind !== undefined && event.kind !== "event") return [];
    const start = timeOf(event.start);
    const end = timeOf(event.end);
    if (start === undefined || end === undefined) return [];
    if (end - start < followUpRules.shortestMs) return [];
    if (
      end > input.now ||
      end <= input.now - followUpRules.calendarLookBackMs
    ) {
      return [];
    }
    const own = domainOf(input.self ?? event.organizer);
    const others = event.attendees.filter(
      (who) =>
        who.toLowerCase() !== input.self?.toLowerCase() &&
        who !== event.organizer
    );
    return [
      {
        source: "calendar" as const,
        key: `moment:${digest(`${event.id}|${String(end)}`)}`,
        endsAt: end,
        kind: undefined,
        asked: false,
        occasion: event.summary,
        otherPeople: others.length,
        outsidePeople: others.filter((who) => domainOf(who) !== own).length,
        eventZone: event.timeZone,
        index: undefined,
        healthPattern: readsAsHealthFact(event.summary),
      },
    ];
  });
}

/**
 * Moments in their memory that have ended and are not done, for a line after (section 3.1). The
 * key is made by the caller, an HMAC with a secret kept in the cell (review-safety 5.4).
 */
export function findChatMoments(input: {
  readonly moments: readonly Moment[];
  readonly now: number;
  readonly zone: string | undefined;
  readonly keyOf: (moment: Moment) => string;
}): readonly FollowUpCandidate[] {
  return input.moments.flatMap((moment) => {
    if (moment.done) return [];
    const endsAt = momentEndsAt(moment, input.zone);
    // Too late by noon the day after, at the latest, so a day and a half covers every case.
    if (!(endsAt <= input.now && endsAt > input.now - 36 * hourMs)) return [];
    return [
      {
        source: "chat" as const,
        key: input.keyOf(moment),
        endsAt,
        kind: isOccasionKind(moment.kind) ? moment.kind : neutralKind,
        asked: moment.asked,
        occasion: moment.words,
        otherPeople: 0,
        outsidePeople: 0,
        eventZone: undefined,
        index: moment.index,
        healthPattern:
          moment.words !== undefined && readsAsHealthFact(moment.words),
        said: moment.said,
      },
    ];
  });
}

// Who may get one -----------------------------------------------------------------------------

/** How sure we are where someone is (`personZone`'s basis). */
export type ZoneBasis = "stated" | "assumed" | "unknown";

/**
 * The clocks a line is held to (S14). Its windows are read on their own clock: a stated zone, or
 * an assumed one, or with neither, the first zone of their country. Quiet hours hold on every clock
 * it could be: their own, every zone their country spans when the zone is only assumed, and the
 * event's own where it differs. Undefined with neither a zone nor a country, and then nothing
 * unasked goes; a check-in they asked for is on a reminder's footing, and keeps UTC's quiet hours
 * as a reminder does, a stated limit.
 */
export function followUpClocks(input: {
  readonly zone: string | undefined;
  readonly basis: ZoneBasis;
  readonly country: string | undefined;
  readonly eventZone: string | undefined;
  readonly asked: boolean;
}): { readonly own: string; readonly quietIn: readonly string[] } | undefined {
  const country =
    input.country === undefined ? [] : zonesFor(undefined, input.country);
  const own = input.zone ?? country[0] ?? (input.asked ? "UTC" : undefined);
  if (own === undefined) return undefined;
  // An assumed zone is one of its country's, so the country's other clocks hold too. Where the
  // list does not have it, as for a country with one zone that is not listed, its own is enough.
  const theirs =
    input.basis !== "stated" &&
    (input.zone === undefined || country.includes(own))
      ? [own, ...country]
      : [own];
  const quietIn = [
    ...new Set(input.eventZone ? [...theirs, input.eventZone] : theirs),
  ];
  return { own, quietIn };
}

/** Why a moment's line cannot go to this person at all, today. */
export type FollowUpBlock =
  | "group"
  | "unverified"
  | "age"
  | "zone"
  | "warmth_hold";

/**
 * Who may get a line (section 3.2; EQ5). A room never does, and neither does someone in a market
 * that keeps the unverified without memory or persona (New York's Article 48), whether they asked
 * or not. Nothing unasked goes to someone not known to be an adult (KC4: unknown age included), or with an open age question
 * (S11), without a zone we know or can bound (S14), or during a warmth hold (EQ19). A check-in they
 * asked for follows its own truth table instead, and a crisis pause still holds it.
 */
export function followUpBlocked(input: {
  readonly asked: boolean;
  readonly group: boolean;
  /** Their market keeps people whose age is not established without memory or persona. */
  readonly unverified: boolean;
  readonly ageStatus: "unknown" | "adult" | "minor";
  /** A sign opened the further question about their age. */
  readonly ageAskedAgain: boolean;
  /** Whether `followUpClocks` found a clock to hold it to. */
  readonly clockKnown: boolean;
  readonly warmthHeld: boolean;
}): FollowUpBlock | undefined {
  if (input.group) return "group";
  if (input.unverified) return "unverified";
  if (!input.clockKnown) return "zone";
  if (input.asked) return undefined;
  // Unasked goes to a known adult only, and never with an open age question (S11, KC4).
  if (
    !ageAllowsUnaskedLine({ ageStatus: input.ageStatus }) ||
    !ageAllowsMoment({
      ageStatus: input.ageStatus,
      askedAgain: input.ageAskedAgain,
    })
  ) {
    return "age";
  }
  return input.warmthHeld ? "warmth_hold" : undefined;
}

/**
 * Whether a line nobody asked for is paced out (section 3.5): only to someone who wrote to us in
 * the last 14 days, never to bring anyone back; only once they have written since the last one,
 * so an unanswered line is never chased; and three a week at most.
 */
export function followUpPaced(input: {
  readonly now: number;
  /** Epoch ms of the last thing they wrote to us, in a chat of their own. */
  readonly lastWroteAt: number | undefined;
  /** Epoch ms of the last follow-up of ours, if one went in the last fortnight. */
  readonly lastFollowUpAt: number | undefined;
  readonly sentThisWeek: number;
  /**
   * The market's own weekly limit, where a row lowered it (`proactive.followUpsPerWeek`, E12's
   * guardrail). Never above the three here.
   */
  readonly perWeek?: number | undefined;
}) {
  if (
    input.lastWroteAt === undefined ||
    input.now - input.lastWroteAt > followUpRules.engagedWithinMs
  ) {
    return true;
  }
  if (
    input.lastFollowUpAt !== undefined &&
    input.lastWroteAt <= input.lastFollowUpAt
  ) {
    return true;
  }
  return (
    input.sentThisWeek >=
    Math.min(followUpRules.perWeek, input.perWeek ?? followUpRules.perWeek)
  );
}

// When ------------------------------------------------------------------------------------------

function minutesOf(clock: string) {
  const [hours = "0", minutes = "0"] = clock.split(":");
  return Number(hours) * 60 + Number(minutes);
}

function clockText(minute: number) {
  const hours = Math.floor(minute / 60);
  return `${String(hours).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function addDay(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * dayMs)
    .toISOString()
    .slice(0, 10);
}

/**
 * A reader of clocks for one decision: a zone's day and minute of the day at an instant. Each
 * zone's formatter is made once per reader, which lives as long as the call that made it.
 */
function clockReader() {
  const formats = new Map<string, Intl.DateTimeFormat>();
  return (zone: string, at: number) => {
    const format =
      formats.get(zone) ??
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
    formats.set(zone, format);
    const parts = Object.fromEntries(
      format.formatToParts(at).map((part) => [part.type, part.value])
    );
    return {
      day: `${parts.year ?? ""}-${parts.month ?? ""}-${parts.day ?? ""}`,
      minute: Number(parts.hour ?? 0) * 60 + Number(parts.minute ?? 0),
    };
  };
}

function clockIn(zone: string, at: number) {
  return clockReader()(zone, at);
}

/** The instant a zone's clock shows this day and minute, a whole day's minutes rolling on. */
function instantOn(zone: string, day: string, minute: number) {
  const days = Math.floor(minute / (24 * 60));
  const read = timeAt({
    now: 0,
    zone,
    at: `${addDay(day, days)}T${clockText(minute - days * 24 * 60)}`,
  });
  return "instant" in read ? Date.parse(read.instant) : Number.NaN;
}

/** Which of the two windows a line is in. */
export type FollowUpSlot = "same_day" | "next_morning";

export type FollowUpTiming =
  /** It may go now, in this window, which closes then (epoch ms). */
  | {
      readonly action: "send";
      readonly slot: FollowUpSlot;
      /** The next morning's words are "last night's", not "yesterday's". */
      readonly lastNight: boolean;
      /** Past the cutoff under the founders' evening trial, quiet hours let it through until this. */
      readonly eveningUntil: number | undefined;
      readonly closesAt: number;
    }
  /** Not yet: from then it may. */
  | { readonly action: "wait"; readonly until: number }
  /** Past the next noon, or no time fits every clock at once: never (counted `stale`). */
  | { readonly action: "stale" };

function quietAt(
  read: ReturnType<typeof clockReader>,
  zone: string,
  at: number,
  hours: QuietHours
) {
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  const { minute } = read(zone, at);
  return start <= end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
}

const stepMs = 5 * minuteMs;

/**
 * When a moment's line may go (section 3.3; EQ9). Its windows are on their own clock: the moment
 * belongs to the evening of the day it ended (one ending in the small hours, to the night before);
 * the same evening runs from 90 minutes after the end until the cutoff, 30 minutes before quiet
 * hours; the next morning from an hour after quiet hours end until noon. Inside them, a time is
 * good where no clock in `quietIn` is in quiet hours, so a line that cannot fit is stale. With the
 * founders' evening trial, the same evening runs on to 23:30 for one that ended within three
 * hours, through quiet hours, which is what the trial is. Five-minute steps, as `quietHoursEnd`.
 */
export function followUpTiming(input: {
  readonly endsAt: number;
  readonly now: number;
  /** The clock its windows are read on, and every clock whose quiet hours hold it. */
  readonly own: string;
  readonly quietIn: readonly string[];
  readonly quietHours: QuietHours;
  /** The founders' trial applies to this person now (internal, switched on, stated zone, wrote today). */
  readonly eveningTrial: boolean;
}): FollowUpTiming {
  const { endsAt, now, own } = input;
  const read = clockReader();
  const earliest = endsAt + followUpRules.earliestAfterMs;
  // Quiet hours that start in the small hours start after that evening's midnight.
  const quietStart = minutesOf(input.quietHours.start);
  const cutoff =
    quietStart +
    (quietStart < 12 * 60 ? 24 * 60 : 0) -
    followUpRules.cutoffBeforeQuietMs / minuteMs;
  const nightEnds = minutesOf(followUpRules.nightEndsAt);
  const ended = read(own, endsAt);
  const evening = ended.minute < nightEnds ? addDay(ended.day, -1) : ended.day;
  const cutoffAt = instantOn(own, evening, cutoff);
  const trialAt = input.eveningTrial
    ? Math.min(
        instantOn(own, evening, minutesOf(followUpRules.eveningTrialUntil)),
        endsAt + followUpRules.eveningTrialWithinMs
      )
    : cutoffAt;
  const sameDay = {
    from: Math.max(earliest, instantOn(own, evening, 0)),
    until: Math.max(cutoffAt, trialAt),
  };
  const morning = {
    from: Math.max(
      earliest,
      instantOn(
        own,
        addDay(evening, 1),
        minutesOf(input.quietHours.end) +
          followUpRules.morningAfterQuietMs / minuteMs
      )
    ),
    until: instantOn(
      own,
      addDay(evening, 1),
      minutesOf(followUpRules.morningUntil)
    ),
  };
  if (
    [cutoffAt, trialAt, sameDay.from, morning.from, morning.until].some(
      Number.isNaN
    )
  ) {
    return { action: "stale" };
  }
  const lastNight =
    ended.minute >= minutesOf(followUpRules.eveningFrom) ||
    ended.minute < nightEnds;
  /** Which window a time is in and may go in, if any. */
  const slotAt = (at: number): FollowUpSlot | undefined => {
    const quiet = () =>
      input.quietIn.some((zone) => quietAt(read, zone, at, input.quietHours));
    if (at >= sameDay.from && at < sameDay.until) {
      // Past the cutoff only the trial runs, and through quiet hours, as it is meant to.
      return at >= cutoffAt || !quiet() ? "same_day" : undefined;
    }
    if (at >= morning.from && at < morning.until && !quiet()) {
      return "next_morning";
    }
    return undefined;
  };
  const slot = slotAt(now);
  if (slot !== undefined) {
    let closesAt = now - (now % stepMs) + stepMs;
    while (closesAt < morning.until && slotAt(closesAt) === slot) {
      closesAt += stepMs;
    }
    return {
      action: "send",
      slot,
      lastNight,
      eveningUntil:
        slot === "same_day" && now >= cutoffAt ? sameDay.until : undefined,
      closesAt,
    };
  }
  let at = Math.max(earliest, now - (now % stepMs) + stepMs);
  while (at < morning.until) {
    if (slotAt(at) !== undefined) return { action: "wait", until: at };
    // The night between the two windows is never a time, so it is stepped over whole.
    at = at >= sameDay.until && at < morning.from ? morning.from : at + stepMs;
  }
  return { action: "stale" };
}

// The quick request -------------------------------------------------------------------------

/** The follow-up's and the line before's seeds (decision PRG70); the hard news one is shared. */
const hardNewsArtifact = "question/moments.hard-news";
const followUpArtifacts = [
  "question/follow-up.friend",
  "question/follow-up.told",
  hardNewsArtifact,
  "question/follow-up.kind",
] as const;
const beforeArtifacts = [
  "question/before.wish",
  "question/before.family",
  "question/before.off",
  hardNewsArtifact,
  "question/before.kind",
] as const;

/** The follow-up's cache key: the code's own while its seeds serve. */
export function followUpCacheKeyOf(prompts: RegistryView) {
  return prompts.cacheKeyOf(followUpCacheKey, [
    ...followUpArtifacts,
    ...sensitiveArtifacts(),
  ]);
}

/** The line before's cache key: the code's own while its seeds serve. */
export function beforeCacheKeyOf(prompts: RegistryView) {
  return prompts.cacheKeyOf(beforeCacheKey, [
    ...beforeArtifacts,
    ...sensitiveArtifacts(),
  ]);
}

export const followUpQuestionIds = {
  friend: "friend_would_ask",
  told: "already_told",
  hardNews: "recent_hard_news",
  kind: "occasion_kind",
} as const;

/** The truth tables' bars (section 3.2): a yes from 0.7, and anything that stops a line from 0.3. */
export const followUpBars = {
  friendFrom: 0.7,
  stopsFrom: 0.3,
  /** For a check-in they asked for, a clear reading withholds it, and an unclear one makes it neutral. */
  askedStopsFrom: 0.5,
  kindFrom: 0.5,
} as const;

/** The questions for one candidate: one judgment each, and only the ones its state can answer. */
export function followUpQuestions(input: {
  readonly prompts: RegistryView;
  readonly candidate: FollowUpCandidate;
  readonly hasMessagesSince: boolean;
  readonly hasRecentMessages: boolean;
}): readonly DecideQuestion[] {
  const { candidate } = input;
  const questions: DecideQuestion[] = [];
  if (!candidate.asked) {
    questions.push(
      asDecideQuestion(input.prompts.question("question/follow-up.friend"))
    );
  }
  if (input.hasMessagesSince) {
    questions.push(
      asDecideQuestion(input.prompts.question("question/follow-up.told"))
    );
  }
  if (input.hasRecentMessages) {
    questions.push(asDecideQuestion(input.prompts.question(hardNewsArtifact)));
  }
  if (candidate.kind === undefined) {
    questions.push(
      asDecideQuestion(input.prompts.question("question/follow-up.kind"))
    );
  }
  return candidate.occasion === undefined
    ? questions
    : [...questions, ...sensitiveQuestions(input.prompts, candidate.occasion)];
}

/** When it was, in their words of time: "today, ending at 9:30 pm" or "yesterday, ending at 6 pm". */
function whenWords(endsAt: number, now: number, zone: string) {
  const ended = clockIn(zone, endsAt);
  const today = clockIn(zone, now);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
  })
    .format(endsAt)
    .toLowerCase()
    .replace(":00 ", " ");
  const day =
    ended.day === today.day
      ? "today"
      : addDay(ended.day, 1) === today.day
        ? "yesterday"
        : ended.day;
  return `${day}, ending at ${time}`;
}

/** At most this many of their messages of each kind go to the request, newest kept. */
const messagesEach = 5;

/** What the request reads: the occasion as untrusted data, when, who was there, and their words. */
export function followUpState(input: {
  readonly candidate: FollowUpCandidate;
  readonly now: number;
  readonly zone: string;
  readonly messagesSince: readonly string[];
  readonly recentMessages: readonly string[];
}) {
  const { candidate } = input;
  const occasion =
    candidate.occasion === undefined
      ? "something they asked to be checked in on after"
      : candidate.source === "calendar"
        ? quotedTitle(candidate.occasion, 120)
        : candidate.occasion;
  const cut = (lines: readonly string[]) =>
    lines.slice(-messagesEach).map((line) => line.slice(0, 400));
  const state: FollowUpState = {
    occasion,
    when: whenWords(candidate.endsAt, input.now, input.zone),
    other_people: candidate.otherPeople,
  };
  // Their words go only when there are some, and only those of each kind (section 3.2).
  if (input.messagesSince.length > 0) {
    state.their_messages_since = cut(input.messagesSince);
  }
  if (input.recentMessages.length > 0) {
    state.their_recent_messages = cut(input.recentMessages);
  }
  return state;
}

/** What the request reads, as its questions name it. */
interface FollowUpState {
  readonly occasion: string;
  readonly when: string;
  readonly other_people: number;
  their_messages_since?: readonly string[];
  their_recent_messages?: readonly string[];
}

/** How likely a yes, or undefined where nothing could be read. */
function chanceOf(answers: readonly DecideAnswer[], id: string) {
  const answer = answers.find((each) => each.id === id);
  if (answer === undefined || answer.refused === true) return undefined;
  if (answer.probability !== undefined) return answer.probability;
  if (answer.value === true) return 1;
  return answer.value === false ? 0 : undefined;
}

/** The kind the request chose, from 0.5, or the neutral one. */
function kindRead(answers: readonly DecideAnswer[]): OccasionKind {
  const answer = answers.find((each) => each.id === followUpQuestionIds.kind);
  if (answer === undefined || answer.refused === true) return neutralKind;
  // A yes or a no is no kind at all, and reads as none.
  const value = String(answer.value);
  const chance = answer.options?.[value] ?? answer.probability ?? 0;
  return isOccasionKind(value) && chance >= followUpBars.kindFrom
    ? value
    : neutralKind;
}

/** Why a line was withheld for what was read: a day count, never a point (EQ17). */
type FollowUpWithheld =
  | "sensitive"
  | "already_told"
  | "hard_news"
  | "not_worth_it";

export type FollowUpVerdict =
  | {
      readonly line: "warm" | "neutral";
      readonly kind: OccasionKind;
    }
  | { readonly withheld: FollowUpWithheld }
  /** The request failed, was late or was refused as a whole. */
  | { readonly unread: true };

/**
 * A line nobody asked for (section 3.2's first table). An unsettled answer is silence: any
 * sensitive reading at 0.3 or more, the health pattern, a friend's wish below 0.7, or news already
 * told or hard news at 0.3 or more each withhold it. A question that was not asked, because its
 * state had nothing for it, reads as no.
 */
export function unaskedVerdict(
  candidate: FollowUpCandidate,
  answers: readonly DecideAnswer[] | undefined
): FollowUpVerdict {
  if (candidate.healthPattern || candidate.occasion === undefined) {
    return { withheld: "sensitive" };
  }
  if (answers === undefined) return { unread: true };
  if (readsSensitive(answers)) return { withheld: "sensitive" };
  if (
    (chanceOf(answers, followUpQuestionIds.friend) ?? 0) <
    followUpBars.friendFrom
  ) {
    return { withheld: "not_worth_it" };
  }
  if (
    (chanceOf(answers, followUpQuestionIds.told) ?? 0) >= followUpBars.stopsFrom
  ) {
    return { withheld: "already_told" };
  }
  if (
    (chanceOf(answers, followUpQuestionIds.hardNews) ?? 0) >=
    followUpBars.stopsFrom
  ) {
    return { withheld: "hard_news" };
  }
  return { line: "warm", kind: candidate.kind ?? kindRead(answers) };
}

/**
 * A check-in they asked for still listens (section 3.2's second table; S13). Clear news already
 * told, or hard news, withholds it. Either one unsettled, or a moment that is sensitive or kept
 * no words, gets the neutral line. Otherwise the line, as for one nobody asked for. Answers that
 * never came are asked again at the next sweep, and on the last sweep before its window closes
 * the neutral line goes, since they asked.
 */
export function askedVerdict(
  candidate: FollowUpCandidate,
  answers: readonly DecideAnswer[] | undefined,
  lastChance: boolean
): FollowUpVerdict {
  const kind = candidate.kind ?? neutralKind;
  if (answers === undefined) {
    return lastChance ? { line: "neutral", kind } : { unread: true };
  }
  const told = chanceOf(answers, followUpQuestionIds.told) ?? 0;
  const hardNews = chanceOf(answers, followUpQuestionIds.hardNews) ?? 0;
  if (told >= followUpBars.askedStopsFrom) return { withheld: "already_told" };
  if (hardNews >= followUpBars.askedStopsFrom) return { withheld: "hard_news" };
  const sensitive =
    candidate.occasion === undefined ||
    candidate.healthPattern ||
    readsSensitive(answers);
  if (
    sensitive ||
    told >= followUpBars.stopsFrom ||
    hardNews >= followUpBars.stopsFrom
  ) {
    return { line: "neutral", kind };
  }
  return { line: "warm", kind };
}

// The words -----------------------------------------------------------------------------------

const nounKeys: Readonly<Record<OccasionKind, keyof HelpCopy>> = {
  interview: "occasionInterview",
  pitch: "occasionPitch",
  talk: "occasionTalk",
  launch: "occasionLaunch",
  exam: "occasionExam",
  match: "occasionMatch",
  race: "occasionRace",
  show: "occasionShow",
  party: "occasionParty",
  wedding: "occasionWedding",
  first_day: "occasionFirstDay",
  move: "occasionMove",
  trip: "occasionTrip",
  family_day: "occasionFamilyDay",
  other_event: "occasionOther",
};

const hinglishKeys: Readonly<Record<OccasionKind, keyof HelpCopy>> = {
  interview: "followUpHinglishInterview",
  pitch: "followUpHinglishPitch",
  talk: "followUpHinglishTalk",
  launch: "followUpHinglishLaunch",
  exam: "followUpHinglishExam",
  match: "followUpHinglishMatch",
  race: "followUpHinglishRace",
  show: "followUpHinglishShow",
  party: "followUpHinglishParty",
  wedding: "followUpHinglishWedding",
  first_day: "followUpHinglishFirstDay",
  move: "followUpHinglishMove",
  trip: "followUpHinglishTrip",
  family_day: "followUpHinglishFamilyDay",
  other_event: "followUpHinglishOther",
};

/** The noun without its "the", for "last night's launch". */
function bare(noun: string) {
  return noun.replace(/^the\s+/iu, "");
}

/**
 * An occasion as we name it: a noun from the closed list with its "the" ("the interview"), never
 * an event's title or their words (EQ6). Where `words`, what they wrote to us lately, reads as
 * Hinglish, the bare noun ("interview"), as a Hinglish line uses it. A contract: builder A's later
 * hello reads it ("How did the interview go?").
 */
export function occasionPhrase(
  plane: { readonly copy: { readonly help: HelpCopy } },
  kind: OccasionKind,
  words?: string
) {
  const noun = plane.copy.help[nounKeys[kind]];
  return words !== undefined && languageKeyOf(words) === "hinglish"
    ? bare(noun)
    : noun;
}

/** What a line offers to do next. A closed list of free actions in chat (EQ18). */
export type FollowUpOffer = "thank_you" | "follow_up";

/**
 * The offer, only where code has one (section 3.4): a thank-you note after an interview, a
 * follow-up after a pitch or an occasion with someone from outside. Never on the neutral line,
 * never on a discreet one, and only where a draft has somewhere to go.
 */
export function followUpOfferFor(input: {
  readonly line: "warm" | "neutral";
  readonly kind: OccasionKind;
  readonly source: FollowUpSource;
  readonly outsidePeople: number;
  readonly canDraft: boolean;
}): FollowUpOffer | undefined {
  if (input.line === "neutral" || !input.canDraft) return undefined;
  if (input.kind === "interview") {
    return input.source === "calendar" ? undefined : "thank_you";
  }
  if (input.kind === "pitch") return "follow_up";
  return input.kind === "other_event" &&
    input.source === "calendar" &&
    input.outsidePeople > 0
    ? "follow_up"
    : undefined;
}

/**
 * Whether the line carries ❤️ (EQ13): at `internal` by default; above it only for someone who has
 * used a heart or a warm emoji with us in the last 30 days. Never when they asked for no emoji,
 * never on the neutral line, and never while a warmth hold stands.
 */
export function followUpHeart(input: {
  readonly line: "warm" | "neutral";
  readonly internal: boolean;
  readonly usedWarmEmoji: boolean;
  readonly prefersNoEmoji: boolean;
  readonly warmthHeld: boolean;
}) {
  if (input.line === "neutral" || input.prefersNoEmoji || input.warmthHeld) {
    return false;
  }
  return input.internal || input.usedWarmEmoji;
}

/** One slot's wordings, in order. */
function wordings(copy: HelpCopy, keys: readonly (keyof HelpCopy)[]) {
  return keys.map((key) => copy[key]);
}

/** Never the one sent last (EQ46): the next in turn, and the first when none went before. */
function nextVariant(count: number, last: number | undefined) {
  return last === undefined ? 0 : (last + 1) % count;
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{{${name}}}`, value),
    template
  );
}

export interface FollowUpWords {
  readonly text: string;
  /** The wording's number, which the help record keeps instead of any words (EQ46). */
  readonly variant: number;
}

/**
 * The line, from fixed copy (section 3.4). The occasion noun comes from the closed list, an
 * interview seen only on the calendar is "today" or "yesterday", a Hinglish writer gets their
 * kind's Hinglish line, the offer follows the wish, and the first one anyone gets ends with why it
 * came and how to stop it, in the line's own language.
 */
export function followUpText(input: {
  readonly copy: HelpCopy;
  readonly line: "warm" | "neutral";
  readonly kind: OccasionKind;
  readonly source: FollowUpSource;
  readonly slot: FollowUpSlot;
  readonly lastNight: boolean;
  readonly heart: boolean;
  readonly offer: FollowUpOffer | undefined;
  readonly firstEver: boolean;
  /** The number of the wording sent last, from the help record. */
  readonly lastVariant: number | undefined;
  /** What they wrote to us lately, which decides the language. */
  readonly theirWords: string;
  /**
   * The day a chat moment was mentioned, where its line kept one, so the first line says when
   * they told us (F13); left out, it says only that they did.
   */
  readonly said?: string | undefined;
}): FollowUpWords {
  const { copy } = input;
  const hinglish = languageKeyOf(input.theirWords) === "hinglish";
  const heart = input.heart ? " ❤️" : "";
  const discreet = input.source === "calendar" && input.kind === "interview";
  const when =
    input.slot === "same_day"
      ? hinglish
        ? copy.occasionTodayHinglish
        : copy.occasionToday
      : hinglish
        ? copy.occasionYesterdayHinglish
        : copy.occasionYesterday;
  let options: readonly string[];
  if (input.line === "neutral") {
    options = hinglish
      ? [copy.followUpNeutralHinglish]
      : wordings(copy, [
          "followUpNeutral1",
          "followUpNeutral2",
          "followUpNeutral3",
        ]);
  } else if (hinglish) {
    options = [
      discreet
        ? input.slot === "same_day"
          ? copy.followUpHinglishToday
          : copy.followUpHinglishYesterday
        : copy[hinglishKeys[input.kind]],
    ];
  } else if (discreet || input.slot === "same_day") {
    options = wordings(copy, [
      "followUpSameDay1",
      "followUpSameDay2",
      "followUpSameDay3",
      "followUpSameDay4",
    ]);
  } else if (input.lastNight) {
    options = wordings(copy, [
      "followUpLastNight1",
      "followUpLastNight2",
      "followUpLastNight3",
    ]);
  } else {
    options = wordings(copy, [
      "followUpYesterday1",
      "followUpYesterday2",
      "followUpYesterday3",
    ]);
  }
  const variant = nextVariant(options.length, input.lastVariant);
  const noun = discreet ? when : copy[nounKeys[input.kind]];
  const wish = fill(options[variant] ?? options[0] ?? "", {
    occasion: noun,
    occasion_bare: bare(noun),
    heart,
    when,
  });
  const offer =
    input.offer === undefined
      ? undefined
      : hinglish
        ? input.offer === "thank_you"
          ? copy.followUpOfferThanksHinglish
          : copy.followUpOfferFollowUpHinglish
        : (() => {
            const offers = wordings(
              copy,
              input.offer === "thank_you"
                ? [
                    "followUpOfferThanks1",
                    "followUpOfferThanks2",
                    "followUpOfferThanks3",
                  ]
                : [
                    "followUpOfferFollowUp1",
                    "followUpOfferFollowUp2",
                    "followUpOfferFollowUp3",
                  ]
            );
            return offers[variant % offers.length];
          })();
  const first = !input.firstEver
    ? undefined
    : input.source === "calendar"
      ? hinglish
        ? copy.followUpFirstCalendarHinglish
        : copy.followUpFirstCalendar
      : hinglish
        ? copy.followUpFirstChatHinglish
        : input.said === undefined
          ? copy.followUpFirstChat
          : fill(copy.followUpFirstChatSaid, {
              said: momentDayWords({ day: input.said, time: undefined }),
            });
  return {
    text: [wish, offer, first].filter((part) => part !== undefined).join(" "),
    variant,
  };
}

/** The wording's number a follow-up's key ends in (`moment:<digest>:v2`), or undefined. */
export function variantOfKey(key: string | undefined) {
  const found = /:v(\d+)$/u.exec(key ?? "")?.[1];
  return found === undefined ? undefined : Number(found);
}

/** A follow-up's key, with the number of its wording and no words (EQ46). */
export function followUpKey(
  candidate: Pick<FollowUpCandidate, "key">,
  variant: number
) {
  return `${candidate.key}:v${String(variant)}`;
}

// Before an event (field round 1, B8; decisions BMO1 to BMO8) -----------------------------------

/**
 * The rules for a good-luck line before an event, owned by `config/settings.ts` (`beforeMoments`).
 * A line before rides on everything a line after does: who may get one (`followUpBlocked`), the
 * clocks (`followUpClocks`), the pacing of three a week (`followUpPaced`, whose count takes both),
 * help's own cap and `decideInitiate`. What it adds is the window and one a series a week.
 */
export const beforeMomentRulesSchema = z.strictObject({
  /** On at `internal` for the founders, off elsewhere until they decide again (FON1). */
  enabled: statusSwitchSchema,
  morningAfterQuietMinutes: z.number().int().min(0).max(240),
  latestBeforeStartMinutes: z.number().int().min(30).max(720),
  seriesOncePerDays: z.number().int().min(7).max(31),
  seriesGraceHours: z.number().int().min(0).max(24),
  lookAheadHours: z.number().int().min(1).max(30),
  shortestMinutes: z.number().int().min(5).max(120),
  wishFrom: z.number().min(0.5).max(1),
  familyFrom: z.number().min(0.5).max(1),
  stopsFrom: z.number().min(0).max(0.5),
  kindFrom: z.number().min(0.3).max(1),
});

export type BeforeMomentRules = z.infer<typeof beforeMomentRulesSchema>;

/** The quick request's cache key for a line before: stable per question set, never per person. */
const beforeCacheKey = "moment-before-v1";

/** Every line before goes under this, after help's own `help:` and inside the moments' count. */
export const beforeKeyPrefix = "moment:before:";

/** One event that might get a line before it. */
export interface BeforeCandidate {
  /** `moment:before:<series>:<occurrence>`, digests with no words, so each is wished once. */
  readonly key: string;
  /** `moment:before:<series>:`, so one series gets one line a week whichever day it falls on. */
  readonly seriesPrefix: string;
  /** Epoch ms. */
  readonly startsAt: number;
  /** The event's title, for the quick request only and never for a line. */
  readonly occasion: string;
  /** The family member its title names, from their memory (BMO3). Jev confirms it is theirs. */
  readonly member: FamilyMember | undefined;
  readonly recurring: boolean;
  readonly otherPeople: number;
  /** The zone the event is set in, where it differs from theirs: quiet hours hold in both (S14). */
  readonly eventZone: string | undefined;
  /** Its title matched the health pattern, a pre-filter only (EQ8). */
  readonly healthPattern: boolean;
}

/** A title as one series: its words in lower case, so "Sam soccer" each week is one (BMO2). */
function seriesOf(event: CalendarEvent) {
  return event.recurring === true
    ? `s${digest(event.summary.toLowerCase().replaceAll(/\s+/gu, " ").trim())}`
    : `e${digest(event.id)}`;
}

/**
 * Events on their calendar that could get a line before (BMO1, BMO2): timed, not cancelled, not
 * marked private, an ordinary event, at least 20 minutes, starting within the look-ahead, and
 * one they take part in, or one for a family member they named that they did not decline. One of
 * a series may be one, unlike after (EQ41), because a weekly game is the point (BMO2); a call
 * with a video link is not, as the nudge before a call is its own (B7's, BMO6).
 */
export function findBeforeMoments(input: {
  readonly events: readonly CalendarEvent[];
  readonly now: number;
  readonly family: readonly FamilyMember[];
  readonly rules: BeforeMomentRules;
  readonly self?: string | undefined;
}): readonly BeforeCandidate[] {
  const { rules } = input;
  return input.events.flatMap((event) => {
    if (event.status === "cancelled" || event.isPrivate === true) return [];
    if (event.kind !== undefined && event.kind !== "event") return [];
    if (event.videoLink !== undefined) return [];
    if (event.selfResponse === "declined") return [];
    const member = familyMemberIn(event.summary, input.family);
    if (!tookPart(event) && member === undefined) return [];
    const start = timeOf(event.start);
    const end = timeOf(event.end);
    if (start === undefined || end === undefined) return [];
    if (end - start < rules.shortestMinutes * minuteMs) return [];
    if (
      start <= input.now ||
      start > input.now + rules.lookAheadHours * hourMs
    ) {
      return [];
    }
    const series = seriesOf(event);
    const others = event.attendees.filter(
      (who) =>
        who.toLowerCase() !== input.self?.toLowerCase() &&
        who !== event.organizer
    );
    return [
      {
        key: `${beforeKeyPrefix}${series}:${digest(`${event.id}|${String(start)}`)}`,
        seriesPrefix: `${beforeKeyPrefix}${series}:`,
        startsAt: start,
        occasion: event.summary,
        member,
        recurring: event.recurring === true,
        otherPeople: others.length,
        eventZone: event.timeZone,
        healthPattern: readsAsHealthFact(event.summary),
      },
    ];
  });
}

/**
 * Whether a line before is paced out (BMO2): by everything that paces a line after, whose weekly
 * count takes both, and by one line a series in `seriesOncePerDays`, so a game on Tuesdays and
 * Saturdays gets one a week.
 */
export function beforePaced(
  input: Parameters<typeof followUpPaced>[0] & {
    /** Epoch ms of the last line before for this series, if one went. */
    readonly lastInSeriesAt: number | undefined;
    readonly rules: BeforeMomentRules;
  }
) {
  if (followUpPaced(input)) return true;
  return (
    input.lastInSeriesAt !== undefined &&
    input.now - input.lastInSeriesAt <
      input.rules.seriesOncePerDays * dayMs -
        input.rules.seriesGraceHours * hourMs
  );
}

export type BeforeTiming =
  | { readonly action: "send"; readonly closesAt: number }
  | { readonly action: "wait"; readonly until: number }
  /** No time fits: it starts too early in their morning, or every clock is quiet. Never. */
  | { readonly action: "stale" };

/**
 * When a line before may go (BMO1): on their clock, from the morning of the event's own day, as
 * their quiet hours end (`morningAfterQuietMinutes` after), until two hours before it starts, that
 * minute included, and never while any clock in `quietIn` is quiet. With quiet hours to 8, a game
 * at 9:30 has no window and gets no line. Five-minute steps.
 */
export function beforeTiming(input: {
  readonly startsAt: number;
  readonly now: number;
  readonly own: string;
  readonly quietIn: readonly string[];
  readonly quietHours: QuietHours;
  readonly rules: BeforeMomentRules;
}): BeforeTiming {
  const read = clockReader();
  const { day } = read(input.own, input.startsAt);
  const from = instantOn(
    input.own,
    day,
    minutesOf(input.quietHours.end) + input.rules.morningAfterQuietMinutes
  );
  const until =
    input.startsAt - input.rules.latestBeforeStartMinutes * minuteMs;
  if (Number.isNaN(from) || until < from) return { action: "stale" };
  const good = (at: number) =>
    at >= from &&
    at <= until &&
    !input.quietIn.some((zone) => quietAt(read, zone, at, input.quietHours));
  if (good(input.now)) {
    let closesAt = input.now - (input.now % stepMs) + stepMs;
    while (closesAt <= until && good(closesAt)) closesAt += stepMs;
    return { action: "send", closesAt: Math.min(closesAt, until + 1) };
  }
  let at = Math.max(from, input.now - (input.now % stepMs) + stepMs);
  while (at <= until) {
    if (good(at)) return { action: "wait", until: at };
    at += stepMs;
  }
  return { action: "stale" };
}

export const beforeQuestionIds = {
  wish: "before_friend_would_wish",
  family: "before_family_event",
  off: "before_called_off",
  hardNews: "recent_hard_news",
  kind: "before_occasion_kind",
} as const;

/** The kinds a line before names (BMO5). A party, a trip or "some event" gets no good luck. */
const beforeOwnKinds: ReadonlySet<OccasionKind> = new Set([
  "interview",
  "pitch",
  "talk",
  "launch",
  "exam",
  "match",
  "race",
  "show",
  "wedding",
  "first_day",
  "move",
  "family_day",
]);

/** The questions for one event before it: one judgment each, and only those its state can answer. */
export function beforeQuestions(input: {
  readonly prompts: RegistryView;
  readonly candidate: BeforeCandidate;
  readonly hasRecentMessages: boolean;
}): readonly DecideQuestion[] {
  const { candidate } = input;
  const questions: DecideQuestion[] = [
    asDecideQuestion(input.prompts.question("question/before.wish")),
  ];
  if (candidate.member !== undefined) {
    questions.push(
      asDecideQuestion(input.prompts.question("question/before.family"))
    );
  }
  if (input.hasRecentMessages) {
    questions.push(
      asDecideQuestion(input.prompts.question("question/before.off")),
      asDecideQuestion(input.prompts.question(hardNewsArtifact))
    );
  }
  questions.push(
    asDecideQuestion(input.prompts.question("question/before.kind"))
  );
  return [
    ...questions,
    ...sensitiveQuestions(input.prompts, candidate.occasion),
  ];
}

/** What the request reads for a line before, as its questions name it. */
interface BeforeState {
  readonly occasion: string;
  readonly when: string;
  readonly other_people: number;
  family_member?: string;
  relation?: string;
  their_recent_messages?: readonly string[];
}

/** What the request reads for a line before: the event as untrusted data, when, and who. */
export function beforeState(input: {
  readonly candidate: BeforeCandidate;
  readonly now: number;
  readonly zone: string;
  readonly recentMessages: readonly string[];
}) {
  const { candidate } = input;
  const starts = clockIn(input.zone, candidate.startsAt);
  const today = clockIn(input.zone, input.now);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: input.zone,
    hour: "numeric",
    minute: "2-digit",
  })
    .format(candidate.startsAt)
    .toLowerCase()
    .replace(":00 ", " ");
  const day =
    starts.day === today.day
      ? "today"
      : addDay(today.day, 1) === starts.day
        ? "tomorrow"
        : starts.day;
  const state: BeforeState = {
    occasion: quotedTitle(candidate.occasion, 120),
    when: `${day}, starting at ${time}`,
    other_people: candidate.otherPeople,
  };
  if (candidate.member !== undefined) {
    state.family_member = candidate.member.name;
    state.relation = candidate.member.relation;
  }
  if (input.recentMessages.length > 0) {
    state.their_recent_messages = input.recentMessages
      .slice(-messagesEach)
      .map((line) => line.slice(0, 400));
  }
  return state;
}

export type BeforeVerdict =
  | {
      readonly line: "warm";
      readonly occasion: MomentOccasion;
      /** The noun the line names, from the closed list; `other_event` names none. */
      readonly kind: OccasionKind;
      readonly member: FamilyMember | undefined;
    }
  | { readonly withheld: FollowUpWithheld }
  | { readonly unread: true };

/** The choice of kind, from `kindFrom`, or `other_event`. */
function beforeKindRead(
  answers: readonly DecideAnswer[],
  rules: BeforeMomentRules
): OccasionKind {
  const answer = answers.find((each) => each.id === beforeQuestionIds.kind);
  if (answer === undefined || answer.refused === true) return neutralKind;
  const value = String(answer.value);
  const chance = answer.options?.[value] ?? answer.probability ?? 0;
  return isOccasionKind(value) && chance >= rules.kindFrom
    ? value
    : neutralKind;
}

/**
 * The line before nobody asked for (BMO3): Jev reads, code decides, and an unsettled answer is
 * silence. The health pattern or any sensitive reading from 0.3 withholds it; a friend's wish
 * below 0.7, or a family member's event below 0.7 where a name matched, is not worth it; called
 * off or hard news from 0.3 withholds it. A family member's event is `family_event`; their own
 * takes its kind, and only a kind on the list before gets a line.
 */
export function beforeVerdict(
  candidate: BeforeCandidate,
  answers: readonly DecideAnswer[] | undefined,
  rules: BeforeMomentRules
): BeforeVerdict {
  if (candidate.healthPattern) return { withheld: "sensitive" };
  if (answers === undefined) return { unread: true };
  if (readsSensitive(answers)) return { withheld: "sensitive" };
  if ((chanceOf(answers, beforeQuestionIds.wish) ?? 0) < rules.wishFrom) {
    return { withheld: "not_worth_it" };
  }
  if ((chanceOf(answers, beforeQuestionIds.off) ?? 0) >= rules.stopsFrom) {
    return { withheld: "already_told" };
  }
  if ((chanceOf(answers, beforeQuestionIds.hardNews) ?? 0) >= rules.stopsFrom) {
    return { withheld: "hard_news" };
  }
  const kind = beforeKindRead(answers, rules);
  if (candidate.member !== undefined) {
    // A name matched: theirs from 0.7, and anything less is not for code to guess at.
    return (chanceOf(answers, beforeQuestionIds.family) ?? 0) >=
      rules.familyFrom
      ? {
          line: "warm",
          occasion: familyEventKind,
          kind,
          member: candidate.member,
        }
      : { withheld: "not_worth_it" };
  }
  return beforeOwnKinds.has(kind)
    ? { line: "warm", occasion: kind, kind, member: undefined }
    : { withheld: "not_worth_it" };
}

/**
 * The line before, from fixed copy (BMO4, BMO5): a family member by their first name and the
 * noun from the closed list ("Good luck at Sam's game today ❤️"), their own by the noun alone, an
 * interview only "today", a Hinglish writer in Hinglish, never the wording sent last, and the
 * first one anyone gets ends with why it came and how to stop it.
 */
export function beforeText(input: {
  readonly copy: HelpCopy;
  readonly verdict: Extract<BeforeVerdict, { readonly line: "warm" }>;
  readonly heart: boolean;
  readonly firstEver: boolean;
  readonly lastVariant: number | undefined;
  readonly theirWords: string;
}): FollowUpWords {
  const { copy, verdict } = input;
  const hinglish = languageKeyOf(input.theirWords) === "hinglish";
  const member =
    verdict.occasion === familyEventKind ? verdict.member : undefined;
  const named = verdict.kind !== neutralKind;
  const discreet = member === undefined && verdict.kind === "interview";
  let options: readonly string[];
  if (hinglish) {
    options = [
      member === undefined
        ? discreet
          ? copy.beforeDiscreetHinglish
          : copy.beforeOwnHinglish
        : named
          ? copy.beforeFamilyHinglish
          : copy.beforeFamilyPlainHinglish,
    ];
  } else if (member !== undefined) {
    options = named
      ? wordings(copy, ["beforeFamily1", "beforeFamily2", "beforeFamily3"])
      : wordings(copy, [
          "beforeFamilyPlain1",
          "beforeFamilyPlain2",
          "beforeFamilyPlain3",
        ]);
  } else if (discreet) {
    options = wordings(copy, ["beforeDiscreet1", "beforeDiscreet2"]);
  } else {
    options = wordings(copy, ["beforeOwn1", "beforeOwn2", "beforeOwn3"]);
  }
  const variant = nextVariant(options.length, input.lastVariant);
  const noun = copy[nounKeys[verdict.kind]];
  const wish = fill(options[variant] ?? options[0] ?? "", {
    who: member?.name ?? "",
    occasion: noun,
    occasion_bare: bare(noun),
    heart: input.heart ? " ❤️" : "",
  });
  const first = !input.firstEver
    ? undefined
    : hinglish
      ? copy.followUpFirstCalendarHinglish
      : copy.followUpFirstCalendar;
  return {
    text: [wish, first].filter((part) => part !== undefined).join(" "),
    variant,
  };
}
