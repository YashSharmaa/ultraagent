/**
 * The door to eve's sinks and brands (registry batch 7b, design 3.2; decisions PRG231 to PRG235,
 * and since the fix round's cold check PRG265). eve's declarations are patched, type only
 * (`patches/eve@1.0.0-rc.8.patch`): every place a handle of eve's hands a model words (a session's
 * `send` and `respond`, a route's, a cross-channel target's `send`, a hook's `continue`, a workflow
 * agent's `send`) is a member that cannot be called (`EveSink`), so no view of a handle, however its
 * types are spelt, takes one: TypeScript compares a method's parameters in both directions by the
 * view's own declaration, whatever eve's says, so a sink that stayed callable could always be taken
 * by a view one type wider. This module alone calls them, through their `Eve*Sinks` signatures, and
 * only with what it made itself: a turn (`DoorTurn`) or an answer (`DoorAnswer`), each a frozen
 * class whose words sit in ECMAScript private fields. Each maker checks by class at run time what it
 * is handed (registered text, a person's turn, a turn's notes, an answer's words), and each sender
 * checks by class that it was handed one of this door's turns or answers, so a value that came round
 * a type (a string passed as `never`, a type predicate, a function put in a wider holder) is refused
 * before eve is handed anything.
 *
 * - Turns: `workerTurn(text, session)` registered text for a session no person writes in, a worker's
 *   or a scheduled run's, its digest on the ledger first; `theirTurn(text, session)` the same for a
 *   person's own session (a reply's rerun, a routine's report); `personTurn(turn, notes, session)` a
 *   person's own message, made only where their turn's record is read (`personTurnOf`,
 *   `brandOwners.personTurnOf`), with the turn's notes, handed on as their words and never as an
 *   answer to an approval (LPA1); and `leftoverTurn(row, words, session)` a listed leftover's words
 *   for a worker (a take-over's summary, PRG196), which only the files `brandOwners` lists may call.
 * - Answers: `workerAnswer(answer)` a worker's question answered with words only this door made, and
 *   `personAnswer(answer)` a person's own answer to a scheduled run's question, read where it is read.
 * - Senders: `sendThrough(to, channel, target, turn, options)` a cross-channel send, its turn carried
 *   in the target, which eve hands the channel's `receive` in the same call as the very object
 *   (`invokeChannelReceive`), so a receive hands on only a turn this door made (`carriedTurn`);
 *   `sendFrom`, `sendSession`, `respondFrom`, `respondSession` and `continueTurn`.
 * - Brands for definitions and data alone: `sessionWords(text)` registered text (an instruction's),
 *   `personWords(text, session)` a recalled memory's words, `definitionWords(id, values)` a
 *   definition's, and `listedLeftover` (`./eve-brands.ts`) a listed leftover's.
 */
import type {
  ChannelSource,
  EveContinueSinks,
  EveModelFile,
  EveModelMessage,
  EveModelWords,
  EveSessionSinks,
  EveSourceSinks,
  EveTargetSinks,
} from "eve/channels";
import type { HookContext } from "eve/hooks";
import type { ScheduleToFn } from "eve/schedules";
import type {
  Delivery,
  Session,
  SessionRespondOptions,
  SessionSendOptions,
} from "eve/sessions";
import { z } from "zod";
import type { ArtifactId } from "@config/prompts/manifest";
import { promptSeeds } from "@config/prompts/seeds";
import { fillTemplate } from "@core/control-plane/registry/fill";
import type { SlotValues } from "@core/control-plane/registry/fill";
import { isPendingNote } from "@core/control-plane/registry/pending";
import { isRegistered, registeredWords } from "@core/ports/registered-text";
import type { RegisteredText } from "@core/ports/registered-text";
import type { TurnNote } from "@core/turn/context";
import { asWordsOnly } from "@agent/lib/messaging/answer-words";
import type { TurnMessage } from "@agent/lib/messaging/inbound";
import { listedLeftover } from "./eve-brands";
import type { LeftoverRow } from "./eve-brands";
import {
  recordSessionWords,
  sessionParagraphDigests,
} from "./session-ledger-port";

/**
 * The reviewed casts of this module, one per brand: a brand is, at run time, the very value it
 * brands (eve's runtime takes a message only as a string or an array, and checks words as strings).
 */
function brandedWords(words: string): EveModelWords {
  // SAFETY: the patch declares the brand over the string eve already takes, and every caller has
  // checked by class what it was handed first.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The brand is the same string; only the door makes one.
  return words as unknown as EveModelWords;
}

function brandedFile(data: URL): EveModelFile {
  // SAFETY: the patch declares the brand over the file address eve already takes, read off a
  // person's turn that only its record made.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The brand is the same address; only the door makes one.
  return data as unknown as EveModelFile;
}

/** A hook's handle on the turn it settles: the one `continue` reaches. */
type HookTurn = Pick<HookContext<"turn.settled">, "continue">;

/** A cross-channel target's handle, as eve's `to(channel, target)` hands one back. */
type TargetHandle = ReturnType<ScheduleToFn>;

/**
 * The reviewed casts of this module that reach eve's sinks: each handle is, at run time, the very
 * object whose sink eve runs, and the patch hides that sink from every other module, so these alone
 * call one, and each only after checking what it hands it by class.
 */
function sessionSinks(session: Session): EveSessionSinks {
  // SAFETY: eve's own session handle, whose `send` and `respond` the patch hides behind `EveSink`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- eve's own handle; only the door calls its sinks.
  return session as unknown as EveSessionSinks;
}

function sourceSinks(source: ChannelSource): EveSourceSinks {
  // SAFETY: eve's own route handle, whose `send` and `respond` the patch hides behind `EveSink`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- eve's own handle; only the door calls its sinks.
  return source as unknown as EveSourceSinks;
}

function targetSinks(target: TargetHandle): EveTargetSinks {
  // SAFETY: eve's own cross-channel handle, whose `send` the patch hides behind `EveSink`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- eve's own handle; only the door calls its sinks.
  return target as unknown as EveTargetSinks;
}

function continueSinks(hook: HookTurn): EveContinueSinks {
  // SAFETY: eve's own hook context, whose `continue` the patch hides behind `EveSink`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- eve's own handle; only the door calls its sinks.
  return hook as unknown as EveContinueSinks;
}

/** Registered text as eve takes it in a definition or a note: its words, and only if the registry minted it. */
export function sessionWords(text: RegisteredText): EveModelWords {
  return brandedWords(registeredWords(text));
}

/**
 * The session a turn is for: the conversation its record goes under, a worker's task's, a routine's
 * own chat or none, or a person's own. The gate reads a session's call against this record alone
 * (the cold check on batch 7b, PRG261).
 */
interface LedgerSession {
  readonly conversationId: string | null;
}

/**
 * Puts each paragraph of these texts on the ledger, for the conversation its session works for:
 * the ledger's keyed digest of its words as eve is handed them, never the words. The digests are
 * the ledger port's, the ones the route model works out where the model reads the words, so the
 * door and the gate cannot part (registry batch 7b's integration, PRG250); by paragraph, since eve
 * joins two string messages one turn takes at once with a blank line, which a whole text's digest
 * would miss (PRG257).
 */
async function onTheLedger(texts: readonly string[], session: LedgerSession) {
  return recordSessionWords({
    conversationId: session.conversationId,
    digests: [
      ...new Set(texts.flatMap((words) => sessionParagraphDigests(words))),
    ],
  });
}

/**
 * The same for a person's own session, where a ledger that cannot write never keeps their words
 * from them: it is logged, and the gate, which then finds those words unknown, counts them, and
 * turns the call away only once its switch says so after a soak (PRG257). The log is imported
 * only here, when a write has failed: its module reaches the composition root, whose module graph
 * is the whole stack's, which every definition that takes the door's words would otherwise load.
 */
async function onTheirLedger(texts: readonly string[], session: LedgerSession) {
  await onTheLedger(texts, session).catch(async (cause: unknown) => {
    const { logFailure } = await import("@agent/lib/messaging/trace");
    logFailure("session ledger", cause);
  });
}

/**
 * Registered text for a person's own session as a recalled memory's words (the memory's recall),
 * with its paragraphs on the ledger for their conversation first, so the gate reads the turn it
 * joins (PRG257). Data eve hands the model, never a sink's message.
 */
export async function personWords(
  text: RegisteredText,
  session: LedgerSession
): Promise<EveModelWords> {
  const words = registeredWords(text);
  await onTheirLedger([words], session);
  return brandedWords(words);
}

// Turns -------------------------------------------------------------------------------------------

/** The key this module hands a turn's constructor. Never exported. */
const turnHere: unique symbol = Symbol("eve-words.door-turn");

/**
 * A turn this door made for a session: the message eve is handed, and the turn's notes, each a
 * brand made here after a check by class. Its parts sit in ECMAScript private fields, so no plain
 * object, no string and no forged type passes for one; the class, its prototype and every turn are
 * frozen, and the class is not exported, so nothing but this module reads a turn's parts.
 */
class DoorTurn {
  readonly #message: EveModelMessage;
  readonly #context: readonly EveModelWords[] | undefined;

  private constructor(
    token: typeof turnHere,
    message: EveModelMessage,
    context: readonly EveModelWords[] | undefined
  ) {
    // Checked before any field is set, so a refused call hands no object out.
    if (token !== turnHere || new.target !== DoorTurn) {
      throw new TypeError("Only the registry's door makes a session's turn.");
    }
    this.#message = message;
    this.#context = context;
  }

  static made(
    token: typeof turnHere,
    message: EveModelMessage,
    context: readonly EveModelWords[] | undefined
  ): DoorTurn {
    const turn = new DoorTurn(token, message, context);
    Object.freeze(turn);
    return turn;
  }

  /** Whether the door made this value, by its private field, never its shape or prototype. */
  static holds(value: unknown): value is DoorTurn {
    return value instanceof Object && #message in value;
  }

  /**
   * A turn's parts, as eve takes them: refused for anything this class did not make, whatever its
   * type says (a forged value passes for a turn's type, never its private field).
   */
  static partsOf(value: DoorTurn | undefined) {
    if (!(value instanceof DoorTurn && #message in value)) {
      throw new TypeError(
        "A session's turn is one the registry's door made, never words that came round its type."
      );
    }
    return { message: value.#message, context: value.#context };
  }
}

const SealedDoorTurn = Object.freeze(
  (Object.freeze(DoorTurn.prototype), DoorTurn)
);

export type { DoorTurn };

/** Whether a value is a turn this door made. */
function isDoorTurn(value: unknown): value is DoorTurn {
  return SealedDoorTurn.holds(value);
}

/**
 * A cross-channel send's turn as its target carries it, for a channel's `receive` (`sendThrough`):
 * one this door made, or none.
 */
export const carriedTurn = z.custom<DoorTurn>(isDoorTurn).optional();

/**
 * Registered text for a session no person writes in, a worker's or a scheduled run's, with its
 * digest on the ledger before the send, so the gate at the model's door knows the words came
 * through here (design 3.6). A ledger that cannot write fails the send.
 */
export async function workerTurn(
  text: RegisteredText,
  session: LedgerSession
): Promise<DoorTurn> {
  const words = registeredWords(text);
  await onTheLedger([words], session);
  return SealedDoorTurn.made(turnHere, brandedWords(words), undefined);
}

/**
 * Registered text for a person's own session (a reply's rerun, a routine's report to their chat),
 * with its paragraphs on the ledger for their conversation before the send, so the gate reads the
 * person's turn it starts (PRG257).
 */
export async function theirTurn(
  text: RegisteredText,
  session: LedgerSession
): Promise<DoorTurn> {
  const words = registeredWords(text);
  await onTheirLedger([words], session);
  return SealedDoorTurn.made(turnHere, brandedWords(words), undefined);
}

/**
 * A listed leftover's words for a session no person writes in (a take-over's summary, the tool's
 * own result, handed to its worker: PRG196), with their digest on the ledger before the send, as
 * `workerTurn` puts registered text's. Only the files `brandOwners` lists may call it, and a row no
 * list names is refused, as `listedLeftover` refuses one.
 */
export async function leftoverTurn(
  row: LeftoverRow,
  words: string,
  session: LedgerSession
): Promise<DoorTurn> {
  const branded = listedLeftover(row, words);
  await onTheLedger([words], session);
  return SealedDoorTurn.made(turnHere, branded, undefined);
}

/** A person's message, as their turn's record holds it: their words, and the files they sent. */
const personMessageSchema = z.union([
  z.string(),
  z.array(
    z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("text"), text: z.string() }),
      z.strictObject({
        type: z.literal("file"),
        data: z.instanceof(URL),
        mediaType: z.string(),
        filename: z.string(),
      }),
    ])
  ),
]);

/** The key this module hands a person's turn's constructor. Never exported. */
const madeHere: unique symbol = Symbol("eve-words.person-turn");

/**
 * A person's own message, made only where their turn's record is read (`personTurnOf`, which only
 * the files `brandOwners.personTurnOf` lists may import). Its message is an ECMAScript private field, so no
 * plain object passes for one; the class, its prototype and every turn are frozen.
 */
export class PersonTurn {
  readonly #message: TurnMessage;

  private constructor(token: typeof madeHere, message: TurnMessage) {
    // Checked before any field is set, so a refused call hands no object out.
    if (token !== madeHere || new.target !== PersonTurn) {
      throw new TypeError("Only a turn's record makes a person's turn.");
    }
    this.#message = message;
  }

  static made(token: typeof madeHere, message: TurnMessage): PersonTurn {
    const turn = new PersonTurn(token, message);
    Object.freeze(turn);
    return turn;
  }

  /** The message, for the door alone to hand on: refused for anything this class did not make. */
  static messageOf(turn: PersonTurn): TurnMessage {
    if (!(turn instanceof Object && #message in turn)) {
      throw new TypeError(
        "A person's message comes from their turn's record, never from words written in code."
      );
    }
    return turn.#message;
  }
}

const SealedPersonTurn = Object.freeze(
  (Object.freeze(PersonTurn.prototype), PersonTurn)
);

/**
 * A person's turn, from what their turn's record holds: their words, and each file as the media
 * pipeline staged it. Only where that record is read (`brandOwners.personTurnOf`).
 */
export function personTurnOf(message: TurnMessage): PersonTurn {
  const read = personMessageSchema.safeParse(message);
  if (!read.success) {
    throw new TypeError(
      "A person's turn is their words, and the files they sent, as their turn's record holds them."
    );
  }
  const held: TurnMessage = Array.isArray(read.data)
    ? Object.freeze(read.data.map((part) => Object.freeze(part)))
    : read.data;
  return SealedPersonTurn.made(madeHere, held);
}

/** One part of a person's message, as its record holds it. */
type PersonPart = Exclude<z.infer<typeof personMessageSchema>, string>[number];

/**
 * One part of a person's message, as eve takes it: a file's name and type are words the model reads
 * beside the file, read off the person's turn as its record holds them (the fix round's cold check).
 */
function partOf(part: PersonPart) {
  return part.type === "text"
    ? { type: "text" as const, text: brandedWords(part.text) }
    : {
        type: "file" as const,
        mediaType: brandedWords(part.mediaType),
        filename: brandedWords(part.filename),
        data: brandedFile(part.data),
      };
}

/** Plain text as eve takes it from a person: their words, as a text part where it reads as an answer. */
function asTheirWords(text: string): EveModelMessage {
  return asWordsOnly(text) === text
    ? brandedWords(text)
    : [{ type: "text", text: brandedWords(text) }];
}

/**
 * A turn's notes, for eve's `context`: each registered text as the registry filled it, a pending
 * note as the media pipeline made it, and anything else refused, so a plain string that came round
 * the type never reaches a model as a note (fail closed; it replaces `turnNoteWords`).
 */
function noteWordsOf(notes: readonly TurnNote[]) {
  return notes.map((note) => {
    if (isRegistered(note)) return note.text;
    if (isPendingNote(note)) return note.words;
    throw new TypeError(
      "A turn's note is registered text or a pending note, never a plain string."
    );
  });
}

/**
 * A person's turn as eve takes it, with the turn's notes: their words go as words, and plain text
 * that reads as an answer to an approval goes as a text part, which the framework reads as words
 * (LPA1). Their words and every note go on the ledger for their conversation first, so the gate
 * knows their own turn's words as the door's and counts any text a forged type carried in beside
 * them (the cold check on batch 7b, PRG257); the notes eve is handed are frozen.
 */
export async function personTurn(
  turn: PersonTurn,
  notes: readonly TurnNote[],
  session: LedgerSession
): Promise<DoorTurn> {
  const message = personMessageSchema.parse(SealedPersonTurn.messageOf(turn));
  const noteWords = noteWordsOf(notes);
  await onTheirLedger(
    [
      ...(Array.isArray(message)
        ? message.flatMap((part) => (part.type === "text" ? [part.text] : []))
        : [message]),
      ...noteWords,
    ],
    session
  );
  return SealedDoorTurn.made(
    turnHere,
    Array.isArray(message) ? message.map(partOf) : asTheirWords(message),
    Object.freeze(noteWords.map((words) => brandedWords(words)))
  );
}

// Answers -----------------------------------------------------------------------------------------

/** The longest words an answer carries to a worker, as its channel's target always held them. */
const mostAnswerWords = 400;

/** The rows whose lists name the words an answer may carry that are not a seed's. */
const answerRows = [
  // A take-over's summary, the take-over tool's own result (PRG196).
  "PRG196",
  // The coordinator's own words, answering a worker's question in what the person said (PRG235).
  "PRG235",
] as const;

export type AnswerRow = (typeof answerRows)[number];

const answerRowsListed: ReadonlySet<string> = new Set(answerRows);

/** The key this module hands an answer's words' constructor. Never exported. */
const answeredHere: unique symbol = Symbol("eve-words.answer-words");

/**
 * The words a worker's question is answered with (the reason a no carries, or what the person said),
 * made only here: a seed's, or a listed leftover's. They go to the worker's channel in its target, in
 * the same call, and its `receive` takes them only by this private field.
 */
export class AnswerWords {
  readonly #words: string;

  private constructor(token: typeof answeredHere, words: string) {
    if (token !== answeredHere || new.target !== AnswerWords) {
      throw new TypeError("Only the registry's door makes an answer's words.");
    }
    this.#words = words;
  }

  static made(token: typeof answeredHere, words: string): AnswerWords {
    const made = new AnswerWords(token, words);
    Object.freeze(made);
    return made;
  }

  /** Whether the door made this value, by its private field, never its shape or prototype. */
  static holds(value: unknown): value is AnswerWords {
    return value instanceof Object && #words in value;
  }

  /** The words, as the worker's model reads them. */
  get text() {
    return this.#words;
  }
}

const SealedAnswerWords = Object.freeze(
  (Object.freeze(AnswerWords.prototype), AnswerWords)
);

/** Whether a value is an answer's words this door made. */
export function isAnswerWords(value: unknown): value is AnswerWords {
  return SealedAnswerWords.holds(value);
}

/** An answer's words from a seed: registered text, and only that. */
export function answerWords(text: RegisteredText): AnswerWords {
  const words = registeredWords(text);
  if (words.length > mostAnswerWords) {
    throw new TypeError(
      `An answer's words run to ${String(mostAnswerWords)} characters at most.`
    );
  }
  return SealedAnswerWords.made(answeredHere, words);
}

/**
 * An answer's words that a list names by its row and no seed holds yet: a take-over's summary, or
 * the coordinator's words for what the person said. Only the files `brandOwners` lists may call it.
 */
export function leftoverAnswer(row: AnswerRow, words: string): AnswerWords {
  const read = z.string().max(mostAnswerWords).safeParse(words);
  if (!answerRowsListed.has(row) || !read.success) {
    throw new TypeError(
      `A listed answer is words of at most ${String(mostAnswerWords)} characters under a listed row.`
    );
  }
  return SealedAnswerWords.made(answeredHere, read.data);
}

/** What a worker's question is answered with, as its channel's target carries it. */
export interface WorkerAnswer {
  readonly interactionId: string;
  readonly optionId: string;
  readonly words?: AnswerWords | undefined;
}

const answerSchema = z.strictObject({
  interactionId: z.string(),
  optionId: z.string(),
  words: z.custom<AnswerWords>(isAnswerWords).optional(),
});

/**
 * One answer as eve's `respond` takes it: an option, with or without words, or words alone. Each
 * shape differs from eve's widened `Answer`, so `respond` takes it as one answer (`StrictAnswers`).
 */
type OneAnswer =
  | {
      readonly interactionId: string;
      readonly optionId: string;
      readonly text?: EveModelWords;
    }
  | { readonly interactionId: string; readonly text: EveModelWords };

/** The key this module hands an answer's constructor. Never exported. */
const answerHere: unique symbol = Symbol("eve-words.door-answer");

/**
 * An answer this door made for a session's `respond`, in an ECMAScript private field, frozen as a
 * turn is; the class is not exported, so nothing but this module reads one.
 */
class DoorAnswer {
  readonly #answers: readonly [OneAnswer];

  private constructor(token: typeof answerHere, answers: readonly [OneAnswer]) {
    if (token !== answerHere || new.target !== DoorAnswer) {
      throw new TypeError("Only the registry's door makes a session's answer.");
    }
    this.#answers = answers;
  }

  static made(token: typeof answerHere, answers: readonly [OneAnswer]) {
    const made = new DoorAnswer(token, answers);
    Object.freeze(made);
    return made;
  }

  /** The answers, as eve takes them: refused for anything this class did not make, whatever its type. */
  static answersOf(value: DoorAnswer): readonly [OneAnswer] {
    if (!(value instanceof DoorAnswer && #answers in value)) {
      throw new TypeError(
        "A session's answer is one the registry's door made, never words that came round its type."
      );
    }
    return value.#answers;
  }
}

const SealedDoorAnswer = Object.freeze(
  (Object.freeze(DoorAnswer.prototype), DoorAnswer)
);

export type { DoorAnswer };

/**
 * A worker's answer as eve's `respond` takes it: its option, and the words this door made, if any.
 * Anything else, words that came round the type above all, is refused.
 */
export function workerAnswer(answer: WorkerAnswer): DoorAnswer {
  const read = answerSchema.safeParse(answer);
  if (!read.success) {
    throw new TypeError(
      "A worker's answer is its option, and words only the registry's door made."
    );
  }
  const { interactionId, optionId, words } = read.data;
  return SealedDoorAnswer.made(
    answerHere,
    words === undefined
      ? [{ interactionId, optionId }]
      : [{ interactionId, optionId, text: brandedWords(words.text) }]
  );
}

/** A person's own answer to what a scheduled run asked them: an option they named, or their words. */
const personAnswerSchema = z.union([
  z.strictObject({ interactionId: z.string(), optionId: z.string() }),
  z.strictObject({ interactionId: z.string(), text: z.string() }),
]);

/**
 * A person's own answer to a scheduled run's question, read where their answer is read (the run's
 * respond route, `brandOwners.personAnswer`): the option their words named, or their words as they wrote
 * them, which a question that takes words is answered with.
 */
export function personAnswer(
  answer: z.infer<typeof personAnswerSchema>
): DoorAnswer {
  const read = personAnswerSchema.safeParse(answer);
  if (!read.success) {
    throw new TypeError(
      "A person's answer is an option they named, or their own words."
    );
  }
  return SealedDoorAnswer.made(
    answerHere,
    "text" in read.data
      ? [
          {
            interactionId: read.data.interactionId,
            text: brandedWords(read.data.text),
          },
        ]
      : [
          {
            interactionId: read.data.interactionId,
            optionId: read.data.optionId,
          },
        ]
  );
}

// Senders -----------------------------------------------------------------------------------------

/**
 * What a send carries besides its turn: who the session runs as, its delivery's key, a new run's
 * title and how it treats a running turn. Its words, its notes and a structured answer's schema come
 * with the turn alone; prior turns (`history`) and a respond's notes are never handed on, since no
 * door makes them.
 */
export type DoorSendOptions = Pick<
  SessionSendOptions,
  "auth" | "idempotencyKey" | "title" | "turnPolicy"
>;

/** What a respond carries besides its answer. */
export type DoorRespondOptions = Pick<
  SessionRespondOptions,
  "auth" | "idempotencyKey"
>;

/** eve's options for a send of this turn: only the door's own fields, and the turn's notes. */
function sendOptionsOf(
  options: DoorSendOptions,
  context: readonly EveModelWords[] | undefined
): SessionSendOptions {
  const sent: SessionSendOptions = {
    auth: options.auth,
    idempotencyKey: options.idempotencyKey,
    title: options.title,
    turnPolicy: options.turnPolicy,
  };
  return context === undefined ? sent : { ...sent, context };
}

/** What a channel's target holds: ids, flags, a try's number, and an answer the door made. */
type TargetValue = string | number | boolean | WorkerAnswer | undefined;

/**
 * A send to another channel's target through eve's `to`: the turn this door made rides in the
 * target as `carried`, which eve hands that channel's `receive` in this same call as the very object
 * it was handed (`invokeChannelReceive`), and eve's own message is empty, so the receiving end hands
 * a session nothing but a turn of this door's (`carriedTurn`). With no turn, an empty send that
 * wakes the target for what its target says (an answer, an end, a restart).
 */
export async function sendThrough(
  to: ScheduleToFn,
  channel: Parameters<ScheduleToFn>[0],
  target: Readonly<Record<string, TargetValue>>,
  turn: DoorTurn | undefined,
  options: DoorSendOptions
): Promise<Delivery> {
  if (turn !== undefined) SealedDoorTurn.partsOf(turn);
  const handle = to(
    channel,
    turn === undefined ? { ...target } : { ...target, carried: turn }
  );
  return targetSinks(handle).send(
    brandedWords(""),
    sendOptionsOf(options, undefined)
  );
}

/** A turn this door made, to the session a route or a receive holds the address of. */
export async function sendFrom(
  source: ChannelSource,
  turn: DoorTurn | undefined,
  options: DoorSendOptions
): Promise<Delivery> {
  const { message, context } = SealedDoorTurn.partsOf(turn);
  return sourceSinks(source).send(message, sendOptionsOf(options, context));
}

/** A turn this door made, to a session it holds by its id. */
export async function sendSession(
  session: Session,
  turn: DoorTurn,
  options: DoorSendOptions
): Promise<Delivery> {
  const { message, context } = SealedDoorTurn.partsOf(turn);
  return sessionSinks(session).send(message, sendOptionsOf(options, context));
}

/** An answer this door made, to what the session at a route's address is waiting on. */
export async function respondFrom(
  source: ChannelSource,
  answer: DoorAnswer,
  options: DoorRespondOptions
): Promise<Delivery> {
  return sourceSinks(source).respond(SealedDoorAnswer.answersOf(answer), {
    auth: options.auth,
    idempotencyKey: options.idempotencyKey,
  });
}

/** An answer this door made, to what a session it holds by its id is waiting on. */
export async function respondSession(
  session: Session,
  answer: DoorAnswer,
  options: DoorRespondOptions
): Promise<Delivery> {
  return sessionSinks(session).respond(SealedDoorAnswer.answersOf(answer), {
    auth: options.auth,
    idempotencyKey: options.idempotencyKey,
  });
}

/**
 * A turn this door made, as the next turn of the session a hook settles: eve records it now and
 * admits it once the session is idle, marked as no person's. What eve says it did comes back.
 */
export function continueTurn(
  hook: HookTurn,
  turn: DoorTurn,
  options?: { readonly auth?: SessionSendOptions["auth"] | undefined }
) {
  const { message, context } = SealedDoorTurn.partsOf(turn);
  const auth = options?.auth;
  const continued = auth === undefined ? {} : { auth };
  return continueSinks(hook).continue(
    message,
    context === undefined ? continued : { ...continued, context }
  );
}

// Definitions -------------------------------------------------------------------------------------

/** The kinds whose seed words eve fixes in a definition as its module loads. */
const definitionKinds: ReadonlySet<string> = new Set([
  "agent",
  "instruction",
  "memory",
  "skill",
  "tool",
]);

/** A seed a definition's words come from: an agent's, an instruction's, a memory's, a skill's or a tool's. */
export type DefinitionId = Extract<
  ArtifactId,
  `${"agent" | "instruction" | "memory" | "skill" | "tool"}/${string}`
>;

/** The seeds as deployed, by id: what a definition is made from, with no database and no turn. */
const deployed = new Map(promptSeeds.map((seed) => [seed.id, seed]));

/**
 * A definition's words as eve takes them, from its deployed seed with its slots filled: only a seed
 * of a definition's kind, named by its kind, and a tool's only with its parameters' texts beside it.
 * Anything else throws as the module loads (fail closed). Each id's own values are held where it is
 * written, by `registeredTool`, `toolWords` and the definitions' own types (`SlotValuesFor`), and a
 * trusted slot takes slot text alone at run time here too, by `fill`.
 */
export function definitionWords(
  id: DefinitionId,
  values?: SlotValues
): EveModelWords {
  const seed = deployed.get(id);
  if (seed === undefined) {
    throw new Error(`The registry has no artifact "${id}".`);
  }
  const kind = id.slice(0, id.indexOf("/"));
  if (
    !definitionKinds.has(seed.kind) ||
    seed.kind !== kind ||
    (seed.kind === "tool" && seed.tool === undefined)
  ) {
    throw new TypeError(`The registry's ${id} is not a definition's words.`);
  }
  return brandedWords(fillTemplate(seed.body, seed.slots, values, id));
}
