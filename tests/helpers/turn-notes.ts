/**
 * The turn's notes as the deployed seeds fill them (registry batch 5), as the words a model reads:
 * each builder of `core/turn` and its neighbours, bound to the seed view and read back as text, so a
 * test holds a note's words as it always did. The builders themselves take a registry view and give
 * registered text; these only read that text.
 */
import { tooMuchNote as tooMuchNoteOf } from "@core/abuse/repetition";
import {
  isSlotText,
  slotFromControlPlane,
  slotFromStore,
} from "@core/control-plane/registry/slot-text";
import type { SlotText } from "@core/control-plane/registry/slot-text";
import { errandsNote as errandsNoteOf } from "@core/errands/note";
import type { ErrandsNoteInput } from "@core/errands/note";
import { abilitiesNote as abilitiesNoteOf } from "@core/turn/abilities";
import type { Abilities } from "@core/turn/abilities";
import { billNotesFor as billNotesOf } from "@core/turn/bills";
import {
  buildTurnContext as turnContextOf,
  buildTurnNote as turnNoteOf,
  rankedLinesNote as rankedLinesNoteOf,
  routinesNote as routinesNoteOf,
  sentAtNote as sentAtNoteOf,
  sentFirstNote as sentFirstNoteOf,
  turnNoteWords,
} from "@core/turn/context";
import type {
  SentFirst,
  SentFirstLine,
  TurnContextInput,
  TurnNote,
} from "@core/turn/context";
import {
  eqNoteOf as eqNoteOfRead,
  modeNoteArtifacts,
  tiesNoteArtifact,
} from "@core/turn/eq/modes";
import type { EqRead } from "@core/turn/eq/modes";
import { languageNote as languageNoteOf } from "@core/turn/language";
import { lookupContext as lookupContextOf } from "@core/turn/lookup";
import { offerNote as offerNoteOf } from "@core/turn/offer";
import { toolNameOf } from "@core/turn/stored-forms";
import { burstNote as burstNoteOf } from "@core/turn/threads";
import { seedPrompts } from "./prompts";

/** A data field's words as a test writes them: a string, or slot text a source already made. */
type Words = SlotText | string;

/** What the store read, as the turn's sender hands it on (decision PRG162). */
const stored = (words: Words) =>
  isSlotText(words) ? words : slotFromStore(words);

/** The control plane's own copy, as the turn's sender hands it on. */
const copied = (words: Words) =>
  isSlotText(words) ? words : slotFromControlPlane(words);

const storedAll = (lines: readonly Words[] | undefined) =>
  lines?.map((line) => stored(line));

const storedOne = (words: Words | undefined) =>
  words === undefined ? undefined : stored(words);

const copiedOne = (words: Words | undefined) =>
  words === undefined ? undefined : copied(words);

/** One line we sent first as a test writes it: the store's shape, or the note's own. */
type TestSentFirst =
  | SentFirst
  | SentFirstLine
  | (Omit<SentFirst, "text"> & { readonly text: SlotText });

/** The data fields of a turn's input, which take slot text from a named source (PRG162). */
type DataField =
  | "lastReplyCutAt"
  | "earlierInThread"
  | "saidQuietly"
  | "answeredWithout"
  | "answersQuestion"
  | "crisisPause"
  | "sentFirst"
  | "callName"
  | "objectionLine"
  | "introToAsk"
  | "helloAsk"
  | "introAsked"
  | "runningRoutines"
  | "lastFileSent"
  | "waitingRun";

/**
 * A turn's input as a test writes it: each data field's words as a plain string, as tests always
 * wrote them, or as slot text. `turnInputOf` hands them on as the turn's sender does, from the
 * store or the control plane's copy, so the notes hold the same words they always held.
 */
export type TestTurnInput = Omit<TurnContextInput, DataField> & {
  readonly lastReplyCutAt?: Words | undefined;
  readonly earlierInThread?: readonly Words[] | undefined;
  readonly saidQuietly?: readonly Words[] | undefined;
  readonly answeredWithout?: readonly Words[] | undefined;
  readonly answersQuestion?: Words | undefined;
  readonly crisisPause?:
    | { readonly resource: Words | null; readonly referredNow: boolean }
    | undefined;
  readonly sentFirst?: readonly TestSentFirst[] | undefined;
  readonly callName?: Words | undefined;
  readonly objectionLine?: Words | undefined;
  readonly introToAsk?: Words | undefined;
  readonly helloAsk?: Words | undefined;
  readonly introAsked?: Words | undefined;
  readonly runningRoutines?:
    | readonly { readonly jobId: Words; readonly label: Words }[]
    | undefined;
  readonly lastFileSent?:
    | { readonly kind: string; readonly name?: Words | undefined }
    | undefined;
  readonly waitingRun?:
    | { readonly runId: Words; readonly question: Words }
    | undefined;
};

const sentFirstLineOf = (line: TestSentFirst): SentFirstLine => ({
  kind: line.kind,
  held: line.held,
  text: stored(line.text),
  from: storedOne(line.from),
});

const routineLineOf = (routine: {
  readonly jobId: Words;
  readonly label: Words;
}) => ({ jobId: stored(routine.jobId), label: stored(routine.label) });

/** The turn's input with each data field's words as slot text, as the turn's sender hands it. */
export function turnInputOf(input: TestTurnInput): TurnContextInput {
  const {
    lastReplyCutAt,
    earlierInThread,
    saidQuietly,
    answeredWithout,
    answersQuestion,
    crisisPause,
    sentFirst,
    callName,
    objectionLine,
    introToAsk,
    helloAsk,
    introAsked,
    runningRoutines,
    lastFileSent,
    waitingRun,
    ...rest
  } = input;
  return {
    ...rest,
    lastReplyCutAt: storedOne(lastReplyCutAt),
    earlierInThread: storedAll(earlierInThread),
    saidQuietly: storedAll(saidQuietly),
    answeredWithout: storedAll(answeredWithout),
    answersQuestion: storedOne(answersQuestion),
    crisisPause: crisisPause && {
      referredNow: crisisPause.referredNow,
      resource:
        crisisPause.resource === null ? null : copied(crisisPause.resource),
    },
    sentFirst: sentFirst?.map(sentFirstLineOf),
    callName: storedOne(callName),
    objectionLine: copiedOne(objectionLine),
    introToAsk: copiedOne(introToAsk),
    helloAsk: copiedOne(helloAsk),
    introAsked: storedOne(introAsked),
    runningRoutines: runningRoutines?.map(routineLineOf),
    lastFileSent: lastFileSent && {
      kind: lastFileSent.kind,
      name: storedOne(lastFileSent.name),
    },
    waitingRun: waitingRun && {
      runId: stored(waitingRun.runId),
      question: stored(waitingRun.question),
    },
  };
}

export function buildTurnContext(input: TestTurnInput): readonly string[] {
  return turnNoteWords(turnContextOf(seedPrompts, turnInputOf(input)));
}

export function buildTurnNote(input: TestTurnInput) {
  const { notes, sentinelNotes } = turnNoteOf(seedPrompts, turnInputOf(input));
  return { notes: turnNoteWords(notes), sentinelNotes };
}

/** What a sender was handed as a turn's context, as the framework is given it. */
export function contextWords(notes: readonly TurnNote[]): readonly string[] {
  return turnNoteWords(notes);
}

export const rankedLinesNote = (lines: readonly number[]) =>
  rankedLinesNoteOf(seedPrompts, lines).text;

export const routinesNote = (
  routines: readonly { readonly jobId: Words; readonly label: Words }[]
) => routinesNoteOf(seedPrompts, routines.map(routineLineOf)).text;

export const sentAtNote = (input: Parameters<typeof sentAtNoteOf>[1]) =>
  sentAtNoteOf(seedPrompts, input).text;

export const sentFirstNote = (all: readonly TestSentFirst[]) =>
  sentFirstNoteOf(seedPrompts, all.map(sentFirstLineOf)).text;

export const eqNoteOf = (
  read: EqRead,
  options: Parameters<typeof eqNoteOfRead>[2]
) => eqNoteOfRead(seedPrompts, read, options)?.text;

/** Each mode's line, as its seed words it. */
export const modeNotes = {
  care: seedPrompts.text(modeNoteArtifacts.care).text,
  heard: seedPrompts.text(modeNoteArtifacts.heard).text,
  steady: seedPrompts.text(modeNoteArtifacts.steady).text,
  celebrate: seedPrompts.text(modeNoteArtifacts.celebrate).text,
  play: seedPrompts.text(modeNoteArtifacts.play).text,
  repair: seedPrompts.text(modeNoteArtifacts.repair).text,
  farewell: seedPrompts.text(modeNoteArtifacts.farewell).text,
} as const satisfies Readonly<Record<keyof typeof modeNoteArtifacts, string>>;

export const tiesNote = seedPrompts.text(tiesNoteArtifact).text;

export const abilitiesNote = (abilities: Abilities) =>
  abilitiesNoteOf(seedPrompts, abilities).text;

export const languageNote = (words: string, recent?: readonly string[]) =>
  languageNoteOf(seedPrompts, words, recent)?.text;

export const burstNote = (messages: readonly string[]) =>
  burstNoteOf(seedPrompts, messages)?.text;

export const billNotesFor = (input: Parameters<typeof billNotesOf>[1]) =>
  billNotesOf(seedPrompts, input).map((note) => note.text);

export const billNote = seedPrompts.text("note/bill.check").text;

export const billCheckedNote = seedPrompts.text("note/bill.checked").text;

export const lookupContext = (
  ...given: Parameters<typeof lookupContextOf> extends [unknown, ...infer Rest]
    ? Rest
    : never
) => lookupContextOf(seedPrompts, ...given).text;

/**
 * An offer's note as the turn's sender words it: the offer's tool by its name, read as the store's
 * read gives it (`offeredToolOf`, in the one form `toolNameOf` checks) and made slot text there,
 * handed on whole (the registry release's fix, PRG214).
 */
export function offerNoteAsRead(
  prompts: Parameters<typeof offerNoteOf>[0],
  given: Parameters<typeof offerNoteOf>[1],
  reply: Parameters<typeof offerNoteOf>[2]
) {
  const tool = "action" in given ? toolNameOf(given) : undefined;
  return offerNoteOf(
    prompts,
    given,
    reply,
    tool === undefined ? undefined : slotFromStore(tool)
  );
}

export const offerNote = (
  given: Parameters<typeof offerNoteOf>[1],
  reply: Parameters<typeof offerNoteOf>[2]
) => offerNoteAsRead(seedPrompts, given, reply)?.text;

export const errandsNote = (input: ErrandsNoteInput) =>
  errandsNoteOf(seedPrompts, input)?.text;

export const tooMuchNote = tooMuchNoteOf(seedPrompts).text;
