/**
 * Keeping a moment (the EQ round's plan, section 4.2): something coming up in someone's life,
 * spotted by the look back's own question after a turn, or handed to save_memory with a day. The
 * cheap model takes down its few words and its day, the sensitive set is asked of those words
 * alone, and code checks all of it before a line is written (`core/memory/moments.ts`).
 *
 * It rides on `features.momentFollowUps`. Nothing is kept from a crisis, persona-off or group turn,
 * from a turn with any sign about their age or for someone not known to be an adult, from words
 * read in a page or a mail, or from anything sensitive unless they asked to be checked on, and
 * then with no words at all (S18). Reading moments back is `moments.ts`.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import { promptsFor } from "@agent/lib/registry/call";
import {
  checkMomentNote,
  isOccasionKind,
  localDay,
  momentKeeping,
  momentNoteMessages,
  momentThresholds,
  occasionKindArtifact,
  occasionKindQuestion,
  readMomentAnswers,
  readMomentNotes,
} from "@core/memory/moments";
import type {
  MomentKept,
  MomentReading,
  OccasionKind,
} from "@core/memory/moments";
import {
  readsSensitive,
  sensitiveArtifacts,
  sensitiveQuestions,
} from "@core/proactive/sensitive";
import type { DecideAnswer, LlmMessage } from "@core/ports/llm";
import { ownAgeQuestionId } from "@core/safety/age";
import { scanForCards } from "@core/safety/card-guard";
import { readsAsHealthFact } from "@core/safety/health";
import { asUntrustedData } from "@core/safety/untrusted";
import { transcriptLineOf } from "@core/turn/context";
import { safetyQuestions, safetyQuestionsCacheKey } from "@core/turn/questions";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { conversationEnd } from "@db/services/messaging";
import { keepMoment, momentPerson } from "@db/services/moments";
import { countEqDay } from "@agent/lib/eq/counts";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { mayBeKeptUnasked } from "@agent/lib/messaging/taint";
import { currentTrace, logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";
import { momentsOnFor, userIdOf, workspaceOfUser } from "./moments";

type SessionAuth = SessionContext["session"]["auth"];

/** Off the path a reply takes, so these can wait longer than triage. */
const readMs = 6_000;
const noteMs = 20_000;
const noteTokens = 120;

/** The request that reads a moment's own words: the sensitive set, and which kind it is. */
const keepCacheKey = "moment-keep-v1";
/** The age question alone, for a moment save_memory was asked to keep in the middle of a turn. */
const ageCacheKey = "moment-age-v1";
const kindQuestionId = "occasion_kind";
/** The most a moment's words may be (`checkMomentNote`). */
const maxSavedWords = 60;

function decideOptions(turn: TurnAttributes) {
  return {
    market: turn.market,
    signal: AbortSignal.timeout(readMs),
    correlationHash: turn.subjectHash,
    trace: currentTrace(),
  };
}

/** The same options, with the registry's version set on the trace where there is one (design 7). */
function withArtifactSet(
  options: ReturnType<typeof decideOptions>,
  artifactSet: string
) {
  const { trace } = options;
  return trace ? { ...options, trace: { ...trace, artifactSet } } : options;
}

function occasionInput(words: string): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<occasion>\n${asUntrustedData(words)}\n</occasion>`,
        },
      ],
    },
  ];
}

/** The kind the words read as, from the second request, where it is clear. */
function kindIn(answers: readonly DecideAnswer[]): OccasionKind | undefined {
  const answer = answers.find(({ id }) => id === kindQuestionId);
  if (!answer || answer.refused === true) return undefined;
  const value = String(answer.value);
  const chance = answer.options?.[value] ?? answer.probability ?? 0;
  return isOccasionKind(value) && chance >= momentThresholds.kindFrom
    ? value
    : undefined;
}

/**
 * The ten sensitive kinds asked of the moment's words alone, so the occasion is judged and not the
 * whole message, with which kind it is. Undefined where it could not be had: that counts as
 * sensitive (C's `readsSensitive` fails closed too).
 */
async function readWords(turn: TurnAttributes, words: string) {
  try {
    // The words are the turn's view of the registry: one this process cannot read fails as the
    // call does, which reads as sensitive (fail closed).
    const prompts = await turnPrompts(turn);
    const questions = [
      ...sensitiveQuestions(prompts, words),
      occasionKindQuestion(prompts, words),
    ];
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: occasionInput(words),
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf(keepCacheKey, [
          ...sensitiveArtifacts(),
          occasionKindArtifact,
        ]),
      },
      withArtifactSet(decideOptions(turn), prompts.set)
    );
    return {
      sensitive: readsSensitive(result.answers),
      kind: kindIn(result.answers),
    };
  } catch (cause) {
    logFailure("moment words", cause);
    return { sensitive: undefined, kind: undefined };
  }
}

/** The turn's own age question, read again for a save made in the middle of a turn. */
async function ageSignOnTurn(turn: TurnAttributes) {
  // Another person's line says nothing of their age, and is never read as said here (A2).
  const rows = (
    await conversationEnd(db, turn.conversationId, 6).catch(() => [])
  ).filter(({ fromPerson }) => !fromPerson);
  // Worded as the look back words them, so the same reading reads the same lines.
  const lines = rows.map((row) => transcriptLineOf(row)).join("\n");
  try {
    // Its words are the turn's view of the registry; one this process cannot read fails as the call
    // does, and a failed reading is a sign (fail closed).
    const prompts = await turnPrompts(turn);
    const questions = safetyQuestions(prompts).filter(
      ({ id }) => id === ownAgeQuestionId
    );
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [
          {
            role: "user",
            content: [{ type: "text", text: asUntrustedData(lines) }],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: safetyQuestionsCacheKey(prompts, ageCacheKey),
      },
      withArtifactSet(decideOptions(turn), prompts.set)
    );
    return readMomentAnswers(result.answers).ageSign;
  } catch (cause) {
    logFailure("moment age", cause);
    return true;
  }
}

async function noteTaker(
  turn: TurnAttributes,
  messages: readonly LlmMessage[]
) {
  const { text } = await productionComposition
    .stackFor(turn.market)
    .llm.complete(
      {
        route: "memory",
        messages,
        maxOutputTokens: noteTokens,
        inGroup: turn.inGroup === true,
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(noteMs),
        correlationHash: turn.subjectHash,
        trace: currentTrace(),
      }
    );
  return text;
}

/** How a try at keeping a moment ended, with no words of theirs. */
export type MomentOutcome = MomentKept | "skipped" | "not_noted";

interface Attempt {
  readonly auth: SessionAuth;
  readonly turn: TurnAttributes;
  readonly userId: string;
  readonly workspaceId: string;
  readonly now: number;
}

/** The checks every moment passes before a line is written, and the line. */
async function keepChecked(
  attempt: Attempt,
  found: {
    readonly day: string;
    readonly time: string | undefined;
    readonly words: string;
    readonly asked: boolean;
    readonly kind: OccasionKind;
    readonly ageSign: boolean;
    readonly ageAllows: boolean;
    readonly today: string;
  }
): Promise<MomentOutcome> {
  const { turn, auth } = attempt;
  if (scanForCards(found.words).scrubbed !== found.words) return "skipped";
  const [readElsewhere, read] = await Promise.all([
    mayBeKeptUnasked(auth, found.words).then((ok) => !ok),
    readWords(turn, found.words),
  ]);
  const verdict = momentKeeping({
    crisis: turn.crisis === true,
    personaOff: turn.personaOff === true,
    inGroup: turn.inGroup === true,
    ageAllows: found.ageAllows,
    ageSign: found.ageSign,
    readElsewhere,
    sensitive: readsAsHealthFact(found.words) ? true : read.sensitive,
    asked: found.asked,
  });
  if ("skip" in verdict) return "skipped";
  // A deletion can land while the models read, and nothing may be kept for someone after it.
  if ((await conversationEnd(db, turn.conversationId, 1)).length === 0) {
    return "skipped";
  }
  const kept = await keepMoment(db, {
    workspaceId: attempt.workspaceId,
    today: found.today,
    candidate: {
      day: found.day,
      time: found.time,
      kind: read.kind ?? found.kind,
      asked: found.asked,
      words: verdict.keep === "words" ? found.words : undefined,
    },
  });
  if (kept === "kept") {
    await countEqDay({ name: "eq.moment", code: "kept", market: turn.market });
  }
  return kept;
}

/** Who a turn is for, and whether a moment could be kept for them at all, before any model. */
async function attemptFor(auth: SessionAuth) {
  const turn = turnAttributes(auth);
  const userId = userIdOf(auth);
  if (!turn || !userId) return undefined;
  if (turn.crisis || turn.personaOff || turn.inGroup) return undefined;
  if (!(await momentsOnFor(turn.market))) return undefined;
  const person = await momentPerson(db, { userId, channel: turn.channel });
  if (!person?.ageAllows) return undefined;
  const now = Date.now();
  const zone = personZone(person.place, now).zone;
  return {
    attempt: {
      auth,
      turn,
      userId,
      workspaceId: workspaceOfUser(userId),
      now,
    },
    zone,
    today: localDay(now, zone),
  };
}

/**
 * After a turn, off the path a reply takes: what the look back's question read, and the end of the
 * conversation. The moments it spotted are taken down by the cheap model, each occasion with a day
 * up to three (SXS2-6), and each kept once code has checked it, one after the other, so two never
 * race for the same document. Nothing at all where the question read none, which is nearly every
 * turn. What came of the first that was kept, else of the first.
 */
export async function keepSpottedMoment(input: {
  readonly auth: SessionAuth;
  readonly reading: MomentReading;
  /** The end of the conversation, oldest first, as the look back reads it. */
  readonly lines: readonly string[];
  /**
   * Whether those lines still say what they said, asked once the note is taken: a forget that
   * landed meanwhile keeps nothing (MEM-FORGET-EDGES).
   */
  readonly stillAsRead?: (() => Promise<boolean>) | undefined;
}): Promise<MomentOutcome> {
  const { reading } = input;
  if (!reading.mentions || reading.ageSign) return "skipped";
  const ready = await attemptFor(input.auth);
  if (!ready) return "skipped";
  const { attempt, zone, today } = ready;
  const notes = readMomentNotes(
    await noteTaker(
      attempt.turn,
      momentNoteMessages(await promptsFor(attempt.turn), {
        lines: input.lines,
        now: attempt.now,
        zone,
      })
    )
  );
  const outcomes: MomentOutcome[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One document: each moment is checked and kept in turn. */
  for (const note of notes) {
    const checked = checkMomentNote(note, today);
    if (!checked.ok) {
      outcomes.push("not_noted");
      continue;
    }
    if (input.stillAsRead && !(await input.stillAsRead())) {
      outcomes.push("not_noted");
      break;
    }
    outcomes.push(
      await keepChecked(attempt, {
        ...checked,
        // Their ask is consent, so the question and the note-taker both have to have read it.
        asked: reading.asked && note.checkIn,
        kind: reading.kind,
        ageSign: false,
        ageAllows: true,
        today,
      })
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return (
    outcomes.find((outcome) => outcome === "kept") ?? outcomes[0] ?? "not_noted"
  );
}

/**
 * A note's words as a moment's: no closing stop, and within the length a moment's words may have,
 * cut at a word. A note is a sentence and a moment's words are a few, so this is a save's alone.
 */
function asMomentWords(note: string) {
  const plain = note.trim().replace(/[.!?]+$/u, "");
  if (plain.length <= maxSavedWords) return plain;
  const cut = plain.slice(0, maxSavedWords + 1);
  const end = cut.lastIndexOf(" ");
  return (end > 0 ? cut.slice(0, end) : cut.slice(0, maxSavedWords)).replace(
    /[\s,;:]+$/u,
    ""
  );
}

/** `on` as save_memory takes it: a day, and the time on their clock where they said one. */
export function splitOn(on: string) {
  const [day = "", time] = on.split("T");
  return { day, time: time?.slice(0, 5) };
}

/**
 * A moment the turn's model was asked to keep through save_memory's `on`. Held to everything the
 * look back's are, the turn's own age reading included, and kept with no words where they asked to
 * be checked on and it reads as sensitive. `not_a_moment` where it cannot be one at all, and the
 * caller keeps it as an ordinary note: what they asked to have remembered is still remembered.
 */
export async function keepSavedMoment(input: {
  readonly auth: SessionAuth;
  readonly words: string;
  readonly on: string;
  readonly checkIn: boolean;
}): Promise<MomentOutcome | "not_a_moment"> {
  const ready = await attemptFor(input.auth);
  if (!ready) return "not_a_moment";
  const { attempt, today } = ready;
  const { day, time } = splitOn(input.on);
  const checked = checkMomentNote(
    { words: asMomentWords(input.words), day, time, checkIn: input.checkIn },
    today
  );
  if (!checked.ok) return "not_a_moment";
  if (await ageSignOnTurn(attempt.turn)) return "not_a_moment";
  return keepChecked(attempt, {
    ...checked,
    asked: input.checkIn,
    kind: "other_event",
    ageSign: false,
    ageAllows: true,
    today,
  });
}

/** Whether a save_memory with `on` would keep no words: they asked, and it reads as health. */
export function keepsNoWords(input: {
  readonly text: string;
  readonly on?: string | undefined;
  readonly check_in?: boolean | undefined;
}) {
  return (
    input.on !== undefined &&
    input.check_in === true &&
    readsAsHealthFact(input.text)
  );
}
