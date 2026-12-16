/**
 * Every message of a burst gets its answer (OA-2, ruling E12). People send three or four messages
 * at once, and one reply can answer two of them and leave "just pay the invoice" unsaid, which reads
 * as having done it. Once a burst's turn has ended, one typed question per message asks the decision
 * model whether what we sent, and the jobs the turn set going (BLJ1), dealt with it; a clear no gets
 * one follow-up turn, on the same route with the same tools, told only those messages. A late or
 * failed reading is asked once more (TKA5); one late twice, or an unsure one, sends nothing and is
 * counted, never a second reply on a guess. Once a turn, and never on a crisis, a group, a turn
 * that sent nothing but its status line, or a chat that has moved on since. A lone message is read
 * only where the fixed "I'm an AI" answered one question in it and others stood beside it.
 * `agent/hooks/burst-ledger.ts` runs it when a turn settles and hands the follow-up to the
 * framework as that turn's continuation.
 */
import { promptsFor } from "@agent/lib/registry/call";
import { personTurnOf } from "@agent/lib/registry/eve-words";
import type { PersonTurn } from "@agent/lib/registry/eve-words";
import type { RegisteredText } from "@core/ports/registered-text";
import { turnPrompts } from "@agent/lib/registry/turn";
import { productionComposition } from "@compose/production";
import { asksAboutTraining } from "@core/turn/abilities";
import {
  burstFollowUpNote,
  burstLedgerCacheKey,
  burstLedgerInput,
  burstLedgerQuestions,
  unansweredInBurst,
} from "@core/turn/burst";
import { ownEntry } from "@core/control-plane/decide";
import { buildTurnNote, soundKeptAtVendor } from "@core/turn/context";
import { sincereQuestionIn } from "@core/turn/disclosure";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { quickThresholds } from "@core/turn/questions";
import { db } from "@db";
import {
  bodiesOfTurn,
  newestInboundId,
  readConversationTurn,
  recentTranscript,
} from "@db/services/messaging";
import { rootsOfTurn } from "@db/services/tasks";
import { heldTag } from "../orchestration/chat-check";
import type { TurnAttributes } from "./attributes";
import { zoneOfConversation } from "./taint";
import { logFailure, recordTag } from "./trace";

/**
 * How long one reading may take. It runs after the reply has gone, so nobody waits on it; one that
 * comes to nothing in this time is asked once more, with this time again (TKA5).
 */
const ledgerMs = 4000;
/** A burst longer than this is read as its first messages: a phone screen's worth. */
const mostMessages = 8;
/** How far back our own lines for the turn are looked for. */
const transcriptRows = 60;
/** On the turn's row once a follow-up went, so it goes once whichever process ends the turn. */
export const burstRestTag = "burst_rest";
/**
 * On the turn's row, what the reading came to: a code, never words (`answered`, `followed_up`,
 * `unread`, or `dropped` where the framework would not take the follow-up).
 */
export const burstLedgerTag = "burst_ledger";

/**
 * On the turn's row where the turn read a question about how their words are used, in any language
 * (the typed read as well as the pattern), so a follow-up for the rest of the burst carries the same
 * true line (OX4). A code, never words.
 */
export const asksTrainingTag = "asks_training";

/** A turn's own tags that end it some other way: they asked to stop, to forget, to be erased. */
const settledElsewhere = [
  "stop_requested",
  "session_retired",
  "erasure_requested",
] as const;

/** Turns this process has already read, so the follow-up's own end is never read again. */
const readTurns = new Set<string>();
const readTurnsLimit = 500;

function markRead(turnKey: string) {
  readTurns.add(turnKey);
  const oldest = readTurns.values().next().value;
  if (readTurns.size > readTurnsLimit && oldest !== undefined) {
    readTurns.delete(oldest);
  }
}

/**
 * How the follow-up reaches the framework: the same session, auth and route as the turn. False is
 * the framework not taking it, which goes on the row as `dropped`.
 */
export type SendTheRest = (
  /** Their own messages no reply answered, as their turn's record holds them (registry 7b, PRG234). */
  message: PersonTurn,
  context: readonly RegisteredText[]
) => Promise<boolean>;

export type BurstLedgerOutcome =
  | "single"
  | "skipped"
  | "answered"
  | "followed_up"
  | "dropped"
  | "unread";

/**
 * After a burst's turn has ended and its reply gone: whether each message got its answer, and one
 * follow-up for those that plainly did not. What it came to, for the caller's record and the tests.
 */
export async function answerTheRest(
  turn: TurnAttributes,
  send: SendTheRest
): Promise<BurstLedgerOutcome> {
  if (readTurns.has(turn.turnKey)) return "skipped";
  markRead(turn.turnKey);
  if (turn.crisis === true || turn.inGroup === true) return "skipped";
  const messages = (await bodiesOfTurn(db, turn.turnKey))
    .map(ownWordsOfBody)
    .filter((words) => words.trim() !== "")
    .slice(0, mostMessages);
  // One message is read too where the fixed answer to "are you a person" went with other questions
  // in it: that line answers the one question, never the message (S10's "which model are you?").
  const [only] = messages;
  if (
    messages.length === 0 ||
    (messages.length === 1 &&
      (only === undefined || sincereQuestionIn(only) !== "part"))
  ) {
    return "single";
  }
  const [row, rows, newest, jobs] = await Promise.all([
    readConversationTurn(db, turn.turnKey),
    recentTranscript(db, turn.conversationId, transcriptRows),
    newestInboundId(db, turn.conversationId),
    // A job the turn started deals with what it was set to do, and says so itself (BLJ1).
    rootsOfTurn(db, turn.turnKey),
  ]);
  // A follow-up already went for this turn, or they have written since: the chat has moved on. A
  // reply held for its own rerun, a stop, a forget or an erasure has its own path, and nothing
  // more is said beside it. No row at all is nothing to go on.
  if (
    !row ||
    newest > turn.inboundId ||
    [burstRestTag, heldTag, ...settledElsewhere].some(
      (tag) => row.tags[tag] !== undefined
    )
  ) {
    return "skipped";
  }
  const ours = `${turn.turnKey}:`;
  // The turn's one status line answers nothing: the "On it" line (S2), the still-working line and
  // the reading line go under its status key before the turn settles, and read as its reply a clear
  // no sent a second turn beside a job already under way (PRG304).
  const status = `${turn.turnKey}:status`;
  const replies = rows
    .filter(
      (line) =>
        line.direction === "out" &&
        line.idempotencyKey?.startsWith(ours) === true &&
        line.idempotencyKey !== status
    )
    .map((line) => line.body);
  // A turn that sent nothing, or only its status line, is the silent-turn path's, not this one's.
  if (replies.length === 0) return "skipped";
  const started = jobs.map((job) => `${job.label}\n${job.assignment}`);
  // A late or failed reading is no reading: asked once more before the rest of a burst is left
  // unanswered (TKA5). Only a clear no is ever followed up, so a second try sends no guess.
  const unanswered =
    (await readLedger(turn, messages, replies, started)) ??
    (await readLedger(turn, messages, replies, started));
  if (unanswered === undefined) {
    recordTag(turn.turnKey, burstLedgerTag, "unread");
    return "unread";
  }
  if (unanswered.length === 0) {
    recordTag(turn.turnKey, burstLedgerTag, "answered");
    return "answered";
  }
  const left = unanswered.flatMap((index) => messages[index] ?? []);
  // Marked before it goes, so a second process ending the same turn never sends it again.
  recordTag(turn.turnKey, burstRestTag, String(left.length));
  const words = left.join("\n");
  const training =
    asksAboutTraining(words) || row.tags[asksTrainingTag] === "yes";
  // The turn's own view, or the deployed seeds where the registry cannot be read (PRG47).
  const prompts = await promptsFor({
    market: turn.market,
    turnKey: turn.turnKey,
  });
  const taken = await send(personTurnOf(words), [
    ...buildTurnNote(prompts, {
      now: Date.now(),
      timezone: await zoneOfConversation(turn.conversationId),
      route: turn.route,
      disclosedThisTurn: false,
      unansweredEarlier: false,
      // A question about training gets the true line the turn note already holds for it, and a
      // fixed "I'm an AI" that already went is not said again.
      asksAboutTraining: training,
      // What the audio vendor keeps is said here as on the turn itself, so the training line never
      // says less than is kept (OX4).
      madeAudio: training && (await soundKeptFor(turn)),
      sincereAnswered: sincereQuestionIn(words) !== "none",
    }).notes,
    burstFollowUpNote(prompts, left.length),
  ]);
  const outcome = taken ? "followed_up" : "dropped";
  recordTag(turn.turnKey, burstLedgerTag, outcome);
  return outcome;
}

/**
 * Whether made sound for this person stays at the audio vendor, read as the turn reads it: the
 * market makes sound and the stack has the port. A failed read says it is kept, so the line errs
 * toward saying more.
 */
async function soundKeptFor(turn: TurnAttributes) {
  try {
    const { plane } = await productionComposition.source.effective();
    const market = ownEntry(plane.markets, turn.market);
    return (
      soundKeptAtVendor(market?.features ?? {}) &&
      (await productionComposition.stackFor(turn.market).available("sound", {
        market: turn.market,
        signal: AbortSignal.timeout(ledgerMs),
        correlationHash: turn.subjectHash,
      }))
    );
  } catch (cause) {
    logFailure("burst ledger", cause);
    return true;
  }
}

/** The indexes a clear no left unanswered, or undefined where nothing could read it in time. */
async function readLedger(
  turn: TurnAttributes,
  messages: readonly string[],
  replies: readonly string[],
  started: readonly string[]
) {
  try {
    // A registry this process cannot read is a ledger nothing could read in time.
    const prompts = await turnPrompts(turn);
    const questions = burstLedgerQuestions(prompts, messages.length);
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: burstLedgerInput({ messages, replies, started }),
        questions,
        oneJudgment: questions,
        promptCacheKey: burstLedgerCacheKey(prompts),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(ledgerMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      }
    );
    if (result.answers.length === 0) return undefined;
    return unansweredInBurst(result.answers, messages.length, {
      yesFrom: quickThresholds.yes,
      noBelow: quickThresholds.no,
    });
  } catch (cause) {
    logFailure("burst ledger", cause);
    return undefined;
  }
}
