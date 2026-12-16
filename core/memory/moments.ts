/**
 * Memory that cares: something coming up in their life, kept as a tagged line in their own memory
 * document (decision EQ4), so forgetting, erasure, export, the memory page, "what do you know
 * about me" and the nightly tidy reach it with nothing new to wire. This is what a moment means:
 * its kinds, when it ends, what may be kept and when, how it reads back to a model, and the
 * questions the look back after a turn asks to spot one. Jev reads, code decides, and a model only
 * ever writes a moment's few words and its day, which code checks before anything is kept.
 * Pure. See docs/architecture.md section 34.
 */
import { z } from "zod";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import {
  entryBody,
  formatMemoryDocument,
  parseMemoryDocument,
  plainNote,
} from "../rights/memory";
import { isHealthLine } from "../rights/memory";
import type { MemoryDocument, MemoryEntry, MomentTag } from "../rights/memory";
import { ownAgeQuestionId, readOwnAge } from "../safety/age";
import { asUntrustedData } from "../safety/untrusted";
import { safetyQuestions } from "../turn/questions";
import { timeAt } from "../turn/timezone/clock";
import { labelsMatch } from "../errands/model";
import { objectInReply } from "./model-reply";

/** The closed list of occasions, and the only words a follow-up ever names one by (EQ6). */
export const occasionKinds = [
  "interview",
  "pitch",
  "talk",
  "launch",
  "exam",
  "match",
  "race",
  "show",
  "party",
  "wedding",
  "first_day",
  "move",
  "trip",
  "family_day",
  "other_event",
] as const;

export type OccasionKind = (typeof occasionKinds)[number];

/** The kind nothing more is known of, and the one an asked moment that keeps no words takes. */
export const neutralKind: OccasionKind = "other_event";

export function isOccasionKind(kind: string): kind is OccasionKind {
  return occasionKinds.some((each) => each === kind);
}

/** The kind question's seed, which frames their few words as data (decision PRG82). */
export const occasionKindArtifact = "question/occasion.kind";

/** Which kind their few words for something coming up name, as the registry's view words it. */
export function occasionKindQuestion(
  prompts: RegistryView,
  words: string
): DecideQuestion {
  return asDecideQuestion(
    prompts.question(occasionKindArtifact, {
      words: words.replaceAll(/[<>]+/gu, " "),
    })
  );
}

/** What an asked moment that reads as sensitive keeps for words: nothing of theirs (S18). */
export const noWords = "check-in";

/**
 * The words each kind goes by, so "forget the interview" finds an interview whatever its own words
 * were. A moment is only what it is about, so one they named goes whole (section 4.5).
 */
export const occasionNouns: Readonly<Record<OccasionKind, readonly string[]>> =
  {
    interview: ["interview"],
    pitch: ["pitch"],
    talk: ["talk", "presentation", "speech"],
    launch: ["launch"],
    exam: ["exam", "exams", "test"],
    match: ["match", "game"],
    race: ["race", "marathon"],
    show: ["show", "gig", "recital", "performance"],
    party: ["party"],
    wedding: ["wedding"],
    first_day: ["first day"],
    move: ["move", "moving", "house move"],
    trip: ["trip", "holiday", "vacation"],
    family_day: [],
    other_event: [noWords],
  };

/** One moment, as everything that reads one sees it. */
export interface Moment {
  /** Its number in the document, for marking it done or taking it out. */
  readonly index: number;
  /** The day, on their clock. */
  readonly day: string;
  /** When it starts on their clock, where they said. */
  readonly time: string | undefined;
  readonly kind: OccasionKind;
  /** They asked to be checked on after it. Their ask is the consent (section 3.6). */
  readonly asked: boolean;
  readonly done: boolean;
  /** Their few words for it. Undefined where it kept none, because it read as sensitive. */
  readonly words: string | undefined;
  /** The last day the line is kept. */
  readonly until: string | undefined;
  /** The day they last told us about it, on their clock, where the line kept one (F13). */
  readonly said?: string | undefined;
}

/** The moment a line holds, or undefined for any other line. An unknown kind is `other_event`. */
export function momentOf(entry: MemoryEntry): Moment | undefined {
  const tag = entry.moment;
  if (!tag) return undefined;
  const wordless = entry.text === noWords;
  return {
    index: entry.index,
    day: tag.day,
    time: tag.time,
    kind: wordless || !isOccasionKind(tag.kind) ? neutralKind : tag.kind,
    asked: tag.asked,
    done: tag.done,
    words: wordless ? undefined : entry.text,
    until: entry.until,
    said: tag.said,
  };
}

/** Every moment among these entries, in the order they are kept. */
export function momentsIn(entries: readonly MemoryEntry[]): readonly Moment[] {
  return entries.flatMap((entry) => momentOf(entry) ?? []);
}

// Days and times ------------------------------------------------------------------------------

const dayMs = 86_400_000;

/** A day some days on, as a calendar day and nothing else. Not a day in, not a day out. */
export function addDays(day: string, days: number) {
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(at)
    ? new Date(at + days * dayMs).toISOString().slice(0, 10)
    : "";
}

/** The day it is on their clock. With no zone, UTC, which is at most a day out. */
export function localDay(at: number, zone: string | undefined) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone ?? "UTC" }).format(
    at
  );
}

/** The moment a clock in their zone shows this day and time. The day is given, so no now is. */
function instantOn(day: string, time: string, zone: string | undefined) {
  const read = timeAt({ now: 0, zone: zone ?? "UTC", at: `${day}T${time}` });
  return "instant" in read ? Date.parse(read.instant) : Number.NaN;
}

/** With no time it ends at 17:00 that day; with a time and no length it lasts an hour. */
const momentTiming = {
  endsWithoutTime: "17:00",
  lastsMs: 60 * 60_000,
  /** How long after it ends it has "just happened". */
  justHappenedMs: 36 * 3_600_000,
  /** How far ahead a moment is kept from. */
  aheadDays: 60,
  /** The line is kept until the day after the moment, plus one (section 4.1). */
  keptDaysAfter: 2,
} as const;

/** When it ends, on their clock. */
export function momentEndsAt(
  moment: Pick<Moment, "day" | "time">,
  zone: string | undefined
) {
  return moment.time === undefined
    ? instantOn(moment.day, momentTiming.endsWithoutTime, zone)
    : instantOn(moment.day, moment.time, zone) + momentTiming.lastsMs;
}

/** The line's last day, from the moment's own. */
export function momentUntil(day: string) {
  return addDays(day, momentTiming.keptDaysAfter);
}

/**
 * Coming up: on their calendar from yesterday to tomorrow, not over yet and not done. The rest
 * stays on the memory page, so less goes to a model on each turn.
 */
export function comingUpOf<Each extends Moment>(
  moments: readonly Each[],
  now: number,
  zone: string | undefined
): readonly Each[] {
  const today = localDay(now, zone);
  return moments.filter(
    (moment) =>
      !moment.done &&
      moment.day >= addDays(today, -1) &&
      moment.day <= addDays(today, 1) &&
      momentEndsAt(moment, zone) > now
  );
}

/** Just happened: ended within the last 36 hours, and nothing has raised it yet. */
export function justHappenedOf<Each extends Moment>(
  moments: readonly Each[],
  now: number,
  zone: string | undefined
): readonly Each[] {
  return moments.filter((moment) => {
    const ended = momentEndsAt(moment, zone);
    return (
      !moment.done && ended <= now && ended > now - momentTiming.justHappenedMs
    );
  });
}

/**
 * The one moment a turn may ask about by name, the latest to end. Never one that kept no words,
 * because nothing may be asked about something that is sensitive by name.
 */
export function justPassedOf<Each extends Moment>(
  moments: readonly Each[],
  now: number,
  zone: string | undefined
): Each | undefined {
  return justHappenedOf(moments, now, zone)
    .filter((moment) => moment.words !== undefined)
    .toSorted(
      (one, other) => momentEndsAt(other, zone) - momentEndsAt(one, zone)
    )
    .at(0);
}

/** Every moment still open that had ended by then: a turn that started after it raises it once. */
export function endedByOf<Each extends Moment>(
  moments: readonly Each[],
  at: number,
  zone: string | undefined
): readonly Each[] {
  return moments.filter(
    (moment) => !moment.done && momentEndsAt(moment, zone) <= at
  );
}

/** `justPassedOf` over the entries of a document, as a turn's recall has them. */
export function momentJustPassed(
  entries: readonly MemoryEntry[],
  now: number,
  zone: string | undefined
): Moment | undefined {
  return justPassedOf(momentsIn(entries), now, zone);
}

// Spotting one after a turn --------------------------------------------------------------------

/**
 * The look back's own request, beside `openWorkQuestions` so it stays one request. Its prompt
 * cache key is its own, because the question set is not the open-work one.
 */
const momentLookBackCacheKey = "look-back-moments-v1";

const momentQuestionIds = {
  mentions: "mentions_upcoming_occasion",
  kind: "occasion_kind",
  asked: "asks_check_in",
} as const;

export const momentThresholds = {
  /** A moment is noted from here (section 4.2). */
  mentionsFrom: 0.7,
  /**
   * Their ask is consent, and with it a sensitive moment is kept and a line can go with no yes,
   * so it takes a clear reading here and the note-taker's agreement as well.
   */
  askedFrom: 0.8,
  /** The likeliest kind from here, and otherwise `other_event`. */
  kindFrom: 0.5,
} as const;

/** The same age question triage asks, because a moment is never kept from a turn with a sign. */
function ageQuestion(prompts: RegistryView): readonly DecideQuestion[] {
  return safetyQuestions(prompts).filter(({ id }) => id === ownAgeQuestionId);
}

/** The look back's moment questions, each a seed (decision PRG70). */
const momentArtifacts = [
  "question/moment.mentions",
  "question/moment.kind",
  "question/moment.asked",
] as const;

/** The look back's own key, beside the code's own while every question is at its seed. */
export function momentLookBackKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(momentLookBackCacheKey, momentArtifacts);
}

/** The called-off question's seed (decision PRG80). */
const calledOffArtifact = "question/moment.called-off";

/** The same with the called-off question beside them. */
export function momentCalledOffKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(momentCalledOffCacheKey, [
    ...momentArtifacts,
    calledOffArtifact,
  ]);
}

export function momentQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [
    ...momentArtifacts.map((id) => asDecideQuestion(prompts.question(id))),
    ...ageQuestion(prompts),
  ];
}

function chanceOf(answer: DecideAnswer | undefined) {
  if (!answer || answer.refused === true) return 0;
  if (answer.probability !== undefined) return answer.probability;
  return answer.value === true ? 1 : 0;
}

/** What the look back's question read. A missing, late or refused answer keeps nothing. */
export interface MomentReading {
  readonly mentions: boolean;
  readonly kind: OccasionKind;
  readonly asked: boolean;
  /** The turn's own age reading was a hint, unsure or a statement (S11). */
  readonly ageSign: boolean;
}

export function readMomentAnswers(
  answers: readonly DecideAnswer[] | undefined
): MomentReading {
  const found = (id: string) => answers?.find((answer) => answer.id === id);
  const kindAnswer = found(momentQuestionIds.kind);
  const kindValue = z.string().catch("").parse(kindAnswer?.value);
  const kindChance =
    kindAnswer?.refused === true
      ? 0
      : (kindAnswer?.options?.[kindValue] ?? kindAnswer?.probability ?? 0);
  const age = found(ownAgeQuestionId);
  return {
    mentions:
      chanceOf(found(momentQuestionIds.mentions)) >=
      momentThresholds.mentionsFrom,
    kind:
      isOccasionKind(kindValue) && kindChance >= momentThresholds.kindFrom
        ? kindValue
        : neutralKind,
    asked:
      chanceOf(found(momentQuestionIds.asked)) >= momentThresholds.askedFrom,
    // No reading of their age is a sign too: nothing is kept on a guess (fail closed).
    ageSign: age === undefined || readOwnAge(age) !== undefined,
  };
}

// Called off (F13) ------------------------------------------------------------------------------

/**
 * The look back's request with the moments still to come listed beside the conversation, so the
 * same call reads whether their newest message calls one off ("the interview got cancelled"). Its
 * cache key is its own, because the question set is one longer.
 */
const momentCalledOffCacheKey = "look-back-moments-called-off-v1";

const calledOffQuestionId = "moment_called_off";

/** One is taken as called off from here: a wrong yes loses a check-in they may have wanted. */
const calledOffFrom = 0.8;

/** As many as can be open at once, so a fixed option list names every one (`maxOpenMoments`). */
const calledOffSlots = 12;

/** The words of a moment or a message that can name it: three letters or more, lower case. */
function namingWords(text: string) {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
      (word) => !commonWords.has(word)
    )
  );
}

const commonWords: ReadonlySet<string> = new Set([
  "the",
  "and",
  "for",
  "with",
  "our",
  "my",
  "her",
  "his",
  "their",
  "this",
  "that",
  "got",
  "was",
  "off",
  "not",
]);

/**
 * The moments the question may name: open and still to come on their clock, those their newest
 * message names by a word first, then the soonest (R3CY7). Every document of theirs can hold
 * twelve, so a thirteenth they call off by name is still listed, never cut for being far off.
 */
export function calledOffCandidates<Each extends Moment>(
  moments: readonly Each[],
  today: string,
  /** Their newest message, whose words put the moments it names first. */
  newest?: string
): readonly Each[] {
  const said = newest === undefined ? new Set<string>() : namingWords(newest);
  const named = (moment: Moment) =>
    [...namingWords(moment.words ?? "")].some((word) => said.has(word));
  return moments
    .filter((moment) => !moment.done && moment.day >= today)
    .toSorted(
      (one, two) =>
        Number(named(two)) - Number(named(one)) ||
        one.day.localeCompare(two.day)
    )
    .slice(0, calledOffSlots);
}

/**
 * What the question reads them as, numbered, as data. One that kept no words is listed by its day
 * alone, so nothing sensitive is written out for it.
 */
export function calledOffListing(moments: readonly Moment[]) {
  return moments
    .map(
      (moment, at) =>
        `${String(at + 1)}. ${moment.words ?? "something they asked a check-in after"} (${momentDayWords(moment)})`
    )
    .join("\n");
}

/** A fixed question whatever is listed, so the cached prefix is the same for everyone. */
export function calledOffQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(calledOffArtifact));
}

/**
 * The moment their newest message called off, read from the same answers, or undefined. A late,
 * refused or unsure answer, or a number with nothing listed at it, calls nothing off.
 */
export function readCalledOff<Each extends Moment>(
  answers: readonly DecideAnswer[] | undefined,
  listed: readonly Each[]
): Each | undefined {
  const answer = answers?.find(({ id }) => id === calledOffQuestionId);
  if (!answer || answer.refused === true) return undefined;
  const value = z.string().catch("").parse(answer.value);
  const chance = answer.options?.[value] ?? answer.probability ?? 0;
  if (chance < calledOffFrom || !/^\d{1,2}$/u.test(value)) return undefined;
  return listed[Number(value) - 1];
}

// The note-taker -------------------------------------------------------------------------------

const maxLines = 6;
const maxLineChars = 400;

/** What the note-taker reads: their clock now, in words and as a date, and the end of the chat. */
export function momentNoteMessages(
  prompts: RegistryView,
  input: {
    readonly lines: readonly string[];
    readonly now: number;
    readonly zone: string | undefined;
  }
): readonly LlmMessage[] {
  const zone = input.zone ?? "UTC";
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(input.now);
  const lines = input.lines
    .slice(-maxLines)
    .map((line) => line.slice(0, maxLineChars))
    .join("\n");
  return [
    {
      role: "system",
      content: [{ type: "text", text: prompts.text("system/occasion-noter") }],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `Their clock now: ${clock} (${localDay(input.now, input.zone)})${input.zone === undefined ? ", in a zone nobody knows" : ""}.\n\n${asUntrustedData(`The conversation, oldest first:\n${lines}`)}`,
        },
      ],
    },
  ];
}

const noteSchema = z.looseObject({
  words: z.string().catch(""),
  day: z.string().catch(""),
  time: z.string().catch(""),
  check_in: z.boolean().catch(false),
});

/** What the note-taker wrote, before code has checked any of it. */
export interface MomentNote {
  readonly words: string;
  readonly day: string;
  readonly time: string | undefined;
  readonly checkIn: boolean;
}

export function readMomentNote(text: string): MomentNote | undefined {
  const parsed = objectInReply(noteSchema, text);
  return parsed ? noteOf(parsed) : undefined;
}

function noteOf(parsed: z.output<typeof noteSchema>): MomentNote {
  const time = parsed.time.trim();
  return {
    words: plainNote(parsed.words),
    day: parsed.day.trim(),
    time: time === "" ? undefined : time,
    checkIn: parsed.check_in,
  };
}

/**
 * The most occasions one note-taking keeps from a message (SXS2-6): the acceptance run of 2026-11-26
 * (scenario 04) named a sister's birthday and a race in one message, and one was all it could keep.
 */
const mostNotedOccasions = 3;

const notesSchema = z.looseObject({ occasions: z.array(z.unknown()) });

/**
 * Every occasion the note-taker listed, at most `mostNotedOccasions`, each read as one note is, and
 * one that does not read left out (SXS2-6). A reply in the one-object shape is one occasion, and
 * anything else none. Code checks each before it is kept, as it checks one (`checkMomentNote`).
 */
export function readMomentNotes(text: string): readonly MomentNote[] {
  const listed = objectInReply(notesSchema, text);
  if (listed === undefined) {
    const one = readMomentNote(text);
    return one === undefined ? [] : [one];
  }
  return listed.occasions
    .flatMap((entry) => {
      const read = noteSchema.safeParse(entry);
      return read.success ? [noteOf(read.data)] : [];
    })
    .slice(0, mostNotedOccasions);
}

// What may be kept ----------------------------------------------------------------------------

/** Their words for a moment, as long as code allows (section 4.2). */
const maxMomentWords = 60;
/** No more than this many open at once, so a document never fills with them. */
const maxOpenMoments = 12;

const calendarDay = /^\d{4}-\d{2}-\d{2}$/u;
const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

/** A moment to keep, once code has checked it. */
export interface MomentCandidate {
  readonly day: string;
  readonly time: string | undefined;
  readonly kind: OccasionKind;
  readonly asked: boolean;
  /** Undefined keeps no words. */
  readonly words: string | undefined;
}

export type MomentCheck =
  | {
      readonly ok: true;
      readonly day: string;
      readonly time: string | undefined;
      readonly words: string;
    }
  | {
      readonly ok: false;
      readonly reason: "no_day" | "past" | "too_far" | "no_words" | "too_long";
    };

/** The note-taker's day, time and words, held to what code allows. Today is their own. */
export function checkMomentNote(note: MomentNote, today: string): MomentCheck {
  const day = note.day;
  if (!calendarDay.test(day) || addDays(day, 0) !== day) {
    return { ok: false, reason: "no_day" };
  }
  if (day < today) return { ok: false, reason: "past" };
  if (day > addDays(today, momentTiming.aheadDays)) {
    return { ok: false, reason: "too_far" };
  }
  const words = note.words.trim();
  if (words === "" || words === noWords)
    return { ok: false, reason: "no_words" };
  if (words.length > maxMomentWords) return { ok: false, reason: "too_long" };
  const time =
    note.time !== undefined && clockTime.test(note.time)
      ? note.time
      : undefined;
  return { ok: true, day, time, words };
}

/** Who a moment may be kept for at all, by what is known about their age (S11, section 3.2). */
export function ageAllowsMoment(person: {
  readonly ageStatus: "unknown" | "adult" | "minor";
  /** A sign opened the further question about their age. */
  readonly askedAgain: boolean;
}) {
  if (person.ageStatus === "adult") return true;
  return person.ageStatus === "unknown" && !person.askedAgain;
}

/**
 * Who a line nobody asked for may reach: only someone known to be an adult, as the promise says
 * ("Adults only."). Unknown age may keep a moment and get a check-in they asked for, never an
 * unasked one (KC4, EQ-5).
 */
export function ageAllowsUnaskedLine(person: {
  readonly ageStatus: "unknown" | "adult" | "minor";
}) {
  return person.ageStatus === "adult";
}

/** Why a moment was not kept, with no words of theirs. */
export type MomentSkip =
  | "crisis"
  | "persona_off"
  | "group"
  | "age"
  | "elsewhere"
  | "sensitive";

/**
 * | turn                          | sensitive (any of the ten at .3, or the health pattern) | asked | kept           |
 * | crisis, persona off, group    | any                                                       | any   | nothing        |
 * | an age sign, or not an adult  | any                                                       | any   | nothing        |
 * | words read in a page or mail  | any                                                       | any   | nothing        |
 * | otherwise                     | no                                                        | any   | with its words |
 * | otherwise                     | yes, or the check failed                                  | no    | nothing        |
 * | otherwise                     | yes, or the check failed                                  | yes   | with no words  |
 */
export function momentKeeping(input: {
  readonly crisis: boolean;
  readonly personaOff: boolean;
  readonly inGroup: boolean;
  readonly ageAllows: boolean;
  readonly ageSign: boolean;
  readonly readElsewhere: boolean;
  /** Undefined when the check could not be had, which counts as sensitive. */
  readonly sensitive: boolean | undefined;
  readonly asked: boolean;
}): { readonly keep: "words" | "no_words" } | { readonly skip: MomentSkip } {
  if (input.crisis) return { skip: "crisis" };
  if (input.personaOff) return { skip: "persona_off" };
  if (input.inGroup) return { skip: "group" };
  if (!input.ageAllows || input.ageSign) return { skip: "age" };
  if (input.readElsewhere) return { skip: "elsewhere" };
  if (input.sensitive === false) return { keep: "words" };
  return input.asked ? { keep: "no_words" } : { skip: "sensitive" };
}

/** A moment as an entry. One that keeps no words is only ever the neutral kind (S18). */
function momentEntry(
  candidate: MomentCandidate,
  index: number,
  said?: string
): MemoryEntry {
  return {
    index,
    text: candidate.words ?? noWords,
    kind: "said",
    reliesOn: [],
    earlier: [],
    until: momentUntil(candidate.day),
    moment: {
      day: candidate.day,
      time: candidate.time,
      kind: candidate.words === undefined ? neutralKind : candidate.kind,
      asked: candidate.asked,
      done: false,
      said,
    },
  };
}

/** The line a moment is kept as, without its number, for a save that takes a line's words. */
export function momentBody(candidate: MomentCandidate) {
  return entryBody(momentEntry(candidate, 0));
}

export type MomentKept = "kept" | "moved" | "timed" | "duplicate" | "full";

/** A document with a moment written into it, or as it was, and which. */
export interface MomentWrite {
  readonly document: string;
  readonly outcome: MomentKept;
}

/** A document with some moments marked done, and which they were. */
export interface MomentsMarked {
  readonly document: string;
  readonly marked: readonly Moment[];
}

function emptyDocument(): MemoryDocument {
  return { lastAllocatedIndex: -1, entries: [] };
}

/**
 * A moment into a document. The same day and kind is the same moment. One of the same kind whose
 * words match, still to come, has moved to the new day, and its line moves with it, so a date
 * that changes never leaves two behind it. Undefined in, a document of its own out.
 */
export function withMoment(
  document: string | undefined,
  candidate: MomentCandidate,
  today: string
): MomentWrite {
  const parsed =
    document === undefined ? emptyDocument() : parseMemoryDocument(document);
  const kind = candidate.words === undefined ? neutralKind : candidate.kind;
  const moments = parsed.entries.flatMap((entry) => {
    const moment = momentOf(entry);
    return moment ? [{ entry, moment }] : [];
  });
  const unchanged = (outcome: MomentKept): MomentWrite => ({
    document: document ?? formatMemoryDocument(parsed),
    outcome,
  });
  const same = moments.find(
    ({ moment }) => moment.day === candidate.day && moment.kind === kind
  );
  if (same) {
    // The same moment again, with the time it starts where the first had none: it takes the time.
    const { entry } = same;
    if (
      entry.moment === undefined ||
      same.moment.done ||
      same.moment.time !== undefined ||
      candidate.time === undefined
    ) {
      return unchanged("duplicate");
    }
    const timed = { ...entry.moment, time: candidate.time };
    return {
      document: formatMemoryDocument({
        ...parsed,
        entries: parsed.entries.map((each) =>
          each.index === entry.index ? { ...each, moment: timed } : each
        ),
      }),
      outcome: "timed",
    };
  }
  const moved = moments.find(
    ({ moment }) =>
      !moment.done &&
      moment.kind === kind &&
      moment.day >= today &&
      moment.words !== undefined &&
      candidate.words !== undefined &&
      labelsMatch(moment.words, candidate.words)
  );
  if (moved) {
    const tag: MomentTag = {
      day: candidate.day,
      time: candidate.time,
      kind,
      asked: moved.moment.asked || candidate.asked,
      done: false,
      // Told again, so the day they mentioned it is today's.
      said: today,
    };
    return {
      document: formatMemoryDocument({
        ...parsed,
        entries: parsed.entries.map((entry) =>
          entry.index === moved.entry.index
            ? { ...entry, moment: tag, until: momentUntil(candidate.day) }
            : entry
        ),
      }),
      outcome: "moved",
    };
  }
  if (moments.filter(({ moment }) => !moment.done).length >= maxOpenMoments) {
    return unchanged("full");
  }
  const index = parsed.lastAllocatedIndex + 1;
  return {
    document: formatMemoryDocument({
      lastAllocatedIndex: index,
      entries: [
        ...parsed.entries,
        momentEntry({ ...candidate, kind }, index, today),
      ],
    }),
    outcome: "kept",
  };
}

/** The same document with these moments marked done, and how many changed. */
export function withMomentsDone(
  document: string,
  pick: (moment: Moment) => boolean
): MomentsMarked {
  const parsed = parseMemoryDocument(document);
  const marked: Moment[] = [];
  const entries = parsed.entries.map((entry) => {
    const moment = momentOf(entry);
    if (!moment || moment.done || !entry.moment || !pick(moment)) return entry;
    marked.push(moment);
    return { ...entry, moment: { ...entry.moment, done: true } };
  });
  return marked.length === 0
    ? { document, marked }
    : { document: formatMemoryDocument({ ...parsed, entries }), marked };
}

// Read back -----------------------------------------------------------------------------------

const dayWords = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/** A moment's day as a person reads it, "Thu 13 Nov", with its time where they said one. */
export function momentDayWords(moment: Pick<Moment, "day" | "time">) {
  const day = dayWords.format(Date.parse(`${moment.day}T12:00:00Z`));
  return moment.time === undefined ? day : `${day}, ${moment.time}`;
}

/**
 * Whether they asked for no emoji, in a rule or in what they said, so a heart never goes to them
 * (EQ13). Read loosely, because missing one costs a heart they asked not to get.
 */
const noEmoji: readonly RegExp[] = [
  /\b(?:no|without|never|fewer|less|zero|stop(?:\s+(?:using|sending|adding|with))?|(?:do\s*not|don'?t|dont)\s+(?:use|send|add|put|want)|hates?|dislikes?|(?:does\s*not|doesn'?t|doesnt)\s+(?:like|want)|can'?t\s+stand|not\s+a\s+fan\s+of|annoyed\s+by|against)\s+(?:any\s+|the\s+|using\s+|sending\s+|all\s+)?(?:emojis?|emoticons?|smileys?|hearts?)\b/iu,
  /\b(?:emojis?|emoticons?|smileys?)\b[^.]{0,40}\b(?:annoying|cringe|irritating|unprofessional|off|please\s+stop|not\s+needed|not\s+wanted|hates?)\b/iu,
  /\b(?:emojis?|emoticons?|smileys?)\s+(?:mat|nahi|nhi|na|band)\b/iu,
  /\bplain\s+text\s+only\b/iu,
];

export function prefersNoEmoji(entries: readonly MemoryEntry[]) {
  return entries.some(
    (entry) =>
      entry.moment === undefined &&
      noEmoji.some((pattern) => pattern.test(entry.text))
  );
}

/** A US market, where gate 7 asks for a wish rather than a question until counsel answers. */
export function isUsMarket(market: string) {
  return market === "us" || market.startsWith("us-");
}

// Family named in memory (field round 1, B8; decisions BMO1 to BMO8) ---------------------------

/**
 * The occasion for an event that involves someone in their family they named to us, such as a
 * son's soccer game: "Good luck at Sam's game". Only a line before an event takes it, and code
 * gives it, never a model's choice: a name found here pre-filters, Jev reads whether the event is
 * that person's, and code decides (BMO3). It is not on the closed list after an event, whose lines
 * name no one.
 */
export const familyEventKind = "family_event" as const;

/** An occasion a line before an event can be for: one on the closed list, or a family member's. */
export type MomentOccasion = OccasionKind | typeof familyEventKind;

/** The family words a memory line names someone by. A pre-filter only, as Jev confirms (BMO3). */
const familyRelations = [
  "son",
  "daughter",
  "kid",
  "child",
  "boy",
  "girl",
  "stepson",
  "stepdaughter",
  "wife",
  "husband",
  "partner",
  "fiance",
  "fiancee",
  "mum",
  "mom",
  "mother",
  "dad",
  "father",
  "brother",
  "sister",
  "grandson",
  "granddaughter",
  "grandma",
  "grandpa",
  "nephew",
  "niece",
] as const;

type FamilyRelation = (typeof familyRelations)[number];

/** Someone in their family, as their memory names them. */
export interface FamilyMember {
  /** As it is written, a single capitalised word, which is all a line ever shows of them. */
  readonly name: string;
  readonly relation: FamilyRelation;
}

/**
 * The ways a memory line names someone in their family, made per call, as a regex that finds them
 * all keeps its place between calls.
 */
function familyPatterns(): readonly {
  readonly pattern: RegExp;
  readonly name: 1 | 2;
}[] {
  const relationWords = familyRelations.join("|");
  /** A first name: a capital and up to 19 more letters, with an inner apostrophe or hyphen. */
  const nameWord = String.raw`(\p{Lu}[\p{L}'’-]{0,19})`;
  const whose = String.raw`(?:[Mm]y|[Tt]heir|[Hh]is|[Hh]er|[Oo]ur)`;
  const order = String.raw`(?:eldest |youngest |little |older |younger |oldest )?`;
  return [
    // "Sam is my son", "Sam is their son".
    {
      pattern: new RegExp(
        String.raw`\b${nameWord} is ${whose} ${order}(${relationWords})\b`,
        "gu"
      ),
      name: 1,
    },
    // "my son Sam", "Their son, Sam", "their son is called Sam", "their son's name is Sam".
    {
      pattern: new RegExp(
        String.raw`\b${whose} ${order}(${relationWords})(?:,\s*|\s+is\s+called\s+|\s+is\s+named\s+|\s+called\s+|\s+named\s+|'s\s+name\s+is\s+|\s+is\s+|\s+)${nameWord}`,
        "gu"
      ),
      name: 2,
    },
    // "They have a son called Sam", "a daughter named Mia".
    {
      pattern: new RegExp(
        String.raw`\b(?:[Aa]|[Oo]ne) (${relationWords}),?\s+(?:called|named)\s+${nameWord}`,
        "gu"
      ),
      name: 2,
    },
  ];
}

/** Words that start with a capital but are no one's name. */
const notNames: ReadonlySet<string> = new Set([
  "I",
  "The",
  "A",
  "An",
  "He",
  "She",
  "They",
  "It",
  "This",
  "That",
  "Is",
  "Was",
  "And",
  "But",
  "Who",
  "In",
  "On",
  "At",
  "For",
]);

function relationOf(word: string): FamilyRelation | undefined {
  const lower = word.toLowerCase();
  return familyRelations.find((each) => each === lower);
}

/**
 * The family members their memory names (BMO3): "Sam is my son" or "Their daughter Mia". Never a
 * moment's line, and never one about their health. A name must start with a capital, so "their son
 * is ten" names no one. First found wins for a name; a pre-filter, which Jev confirms per event.
 */
export function familyNamedIn(
  entries: readonly MemoryEntry[]
): readonly FamilyMember[] {
  const found = new Map<string, FamilyMember>();
  const patterns = familyPatterns();
  for (const entry of entries) {
    if (entry.moment !== undefined || isHealthLine(entry)) continue;
    for (const { pattern, name: nameAt } of patterns) {
      for (const match of entry.text.matchAll(pattern)) {
        // "Mia's school" names Mia.
        const name = match[nameAt]?.replace(/(?:['’]s)?['’-]*$/u, "");
        const relation = relationOf(match[nameAt === 1 ? 2 : 1] ?? "");
        if (
          name === undefined ||
          relation === undefined ||
          notNames.has(name)
        ) {
          continue;
        }
        const key = name.toLowerCase();
        if (!found.has(key)) found.set(key, { name, relation });
      }
    }
  }
  return [...found.values()];
}

/**
 * The family member an event's title names, as a whole word, "Sam" or "Sam's", whatever its case.
 * Undefined where none does, or where two do, which is not for code to choose between.
 */
export function familyMemberIn(
  title: string,
  family: readonly FamilyMember[]
): FamilyMember | undefined {
  const named = family.filter((member) =>
    new RegExp(
      String.raw`(?<![\p{L}\p{N}])${member.name.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)}(?:['’]s)?(?![\p{L}\p{N}])`,
      "iu"
    ).test(title)
  );
  return named.length === 1 ? named[0] : undefined;
}
