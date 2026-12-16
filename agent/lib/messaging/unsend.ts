/**
 * "Forget X" reaches the chat itself (decision BD10, wave 6's leftover 6, PR12's limit). Our own
 * answers that name X are edited, not deleted, where the channel changes a message in place
 * (FGT9): one that names it in passing keeps its words with X taken out, and any other keeps its
 * place with its words replaced by "(forgotten)", so nothing of ours goes from their screen
 * without a word. What cannot be edited (a picture, a file, a channel with no such edit, an edit
 * it refused) is taken back where the channel lets a bot do that (Telegram: its own messages,
 * within 48 hours), one by one, so every one counted is one it said it took back (FGT10), and what
 * it cannot take back is counted, so the one line that says it was forgotten also says what came
 * off their screen, what is still there and how to clear it. A stretch of time takes back what we
 * said then, as they asked, and says so. A legal hold keeps the chat as it keeps the transcript.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { productionComposition } from "@compose/production";
import { withoutTerms } from "@core/memory/edits";
import { asUntrustedData } from "@core/safety/untrusted";
import { settledAt } from "@core/turn/chance";
import { quickThresholds } from "@core/turn/questions";
import { db } from "@db";
import { ourMessagesAbout, ourMessagesSince } from "@db/services/board";
import type { ConversationRef } from "@core/ports/channel";
import type { TurnAttributes } from "./attributes";
import { logFailure } from "./trace";

/** A little inside Telegram's 48 hours, so a message at the edge is not refused as the call lands. */
export const takeBackWindowMs = 47 * 60 * 60 * 1000;

export interface TakenBack {
  /** Taken back from their screen, each one the channel said it took back (FGT10). */
  readonly unsent: number;
  /** Still in the chat: older than the window, or refused. */
  readonly kept: number;
  /** Answers of ours edited in place, with it taken out or their words replaced (FGT9). */
  readonly edited: number;
  /** The ids taken back, so a later step does not count one again (FGT8). */
  readonly taken: readonly string[];
}

const nothingTaken: TakenBack = { unsent: 0, kept: 0, edited: 0, taken: [] };

export async function takeBackOurMessagesAbout(input: {
  readonly turn: TurnAttributes;
  readonly terms: readonly string[];
  readonly held: boolean;
  /** Everything about it (B4's topic scope): no answer that names it keeps any of its words. */
  readonly whole?: boolean | undefined;
}): Promise<TakenBack> {
  const { turn, terms } = input;
  if (input.held || terms.length === 0) return nothingTaken;
  try {
    const found = await ourMessagesAbout(db, {
      conversationId: turn.conversationId,
      terms,
      now: Date.now(),
      windowMs: takeBackWindowMs,
    });
    if (found.recent.length === 0)
      return { ...nothingTaken, kept: found.older };
    // Only where the channel changes a message in place with no time limit of its own: elsewhere
    // an edit goes as a new message, so every one is taken back whole, as before (AZ8).
    if (!(await editsInPlace(turn))) {
      const taken = await takeBackIds(targetOf(turn), found.recent);
      return { ...taken, kept: found.older + taken.kept };
    }
    // An answer about something else that names it in passing keeps its words, with those gone
    // from it (BST6); every other answer keeps its place with its words replaced (FGT9).
    const inPassing =
      input.whole === true
        ? []
        : await namedInPassing(turn, terms, found.recentRows);
    const passing = new Set(inPassing.flatMap((row) => row.ids));
    const edited = await editInPlace(turn, terms, found.recentRows, passing);
    // An edit the channel refused, or a message that has no words to edit (a picture, a file), is
    // taken back, so the old words do not stay, and said with the rest (AZ8, FGT9).
    const again = await takeBackIds(targetOf(turn), edited.fellBack);
    return {
      unsent: again.unsent,
      kept: found.older + again.kept,
      edited: edited.edited,
      taken: again.taken,
    };
  } catch (cause) {
    logFailure("take back", cause);
    return nothingTaken;
  }
}

/** Where messages of ours are taken back: the chat, its market and whose chat it is. */
export interface TakeBackTarget {
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly correlationHash?: string | undefined;
}

function targetOf(turn: TurnAttributes): TakeBackTarget {
  return {
    conversation: turn.conversation,
    market: turn.market,
    correlationHash: turn.subjectHash,
  };
}

/**
 * Our own messages taken back by their ids, one by one through the channel, each counted only on
 * its answer (FGT10). Those it would not take back are counted as still in the chat.
 */
export async function takeBackIds(
  target: TakeBackTarget,
  ids: readonly string[]
): Promise<TakenBack> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return nothingTaken;
  const taken = await productionComposition
    .stackFor(target.market)
    .channel.unsendMany?.(target.conversation, unique, {
      market: target.market,
      signal: AbortSignal.timeout(30_000),
      correlationHash: target.correlationHash,
    });
  if (taken === undefined) return { ...nothingTaken, kept: unique.length };
  // A channel that does not say which went counts all only where it took all (FGT10).
  const took = taken.taken ?? (taken.unsent === unique.length ? unique : []);
  return {
    unsent: took.length,
    kept: unique.length - took.length,
    edited: 0,
    taken: took,
  };
}

/**
 * How long the reading of which messages only name it may take. Past it, every answer keeps its
 * place with its words replaced. 2.5 s lost the reading under load in the clean-up of 26 November,
 * and an unsure reading costs an answer's words, so it has more (FGT9).
 */
const inPassingMs = 6000;
/** The most messages read in one call; any past it keep none of their words, as any unsure one. */
const inPassingMost = 12;
const inPassingCacheKey = "forget-in-passing-v1";
const inPassingPrefix = "in_passing_";
const inPassingArtifact = "question/forget.in-passing";

/** One typed question per message (BST6): about the forgotten thing, or naming it in passing. */
function inPassingQuestions(prompts: RegistryView, count: number) {
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return asDecideQuestion(prompts.question(inPassingArtifact, { number }), {
      id: `${inPassingPrefix}${String(number)}`,
    });
  });
}

/**
 * The messages that name the forgotten thing only in passing, on a clear yes for each. A message
 * sent as several parts, a late, failed or unsure reading, and any past the first few are about it,
 * and so keep none of their words: a forget errs toward taking them out.
 */
async function namedInPassing(
  turn: TurnAttributes,
  terms: readonly string[],
  rows: readonly { readonly body: string; readonly ids: readonly string[] }[]
) {
  const one = rows
    .filter((row) => row.ids.length === 1)
    .slice(0, inPassingMost);
  if (one.length === 0) return [];
  try {
    // A registry this process cannot read is a reading that failed: all are taken back, as before.
    const prompts = await turnPrompts(turn);
    const questions = inPassingQuestions(prompts, one.length);
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: [
                  `<forgotten>${asUntrustedData(terms.join(", "))}</forgotten>`,
                  `<messages>\n${one.map((row, index) => `${String(index + 1)}. ${asUntrustedData(row.body.slice(0, 1200))}`).join("\n")}\n</messages>`,
                ].join("\n"),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf(inPassingCacheKey, [
          inPassingArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(inPassingMs),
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
    return one.filter(
      (_, index) =>
        settledAt(
          result.answers.find(
            ({ id }) => id === `${inPassingPrefix}${String(index + 1)}`
          ),
          { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
        ) === "yes"
    );
  } catch (cause) {
    logFailure("forget in passing", cause);
    return [];
  }
}

/** Shown where the forgotten words stood, in an answer that stays on their screen. */
const forgottenOnScreen = "(forgotten)";

/**
 * Whether this conversation's channel changes a message in place, natively and with no window of
 * its own (AZ8). Unknown, slow or failed is no, and the messages are taken back as before.
 */
async function editsInPlace(turn: TurnAttributes) {
  try {
    const { edit } = await productionComposition
      .stackFor(turn.market)
      .channel.capabilities(turn.conversation, {
        market: turn.market,
        signal: AbortSignal.timeout(inPassingMs),
        correlationHash: turn.subjectHash,
      });
    return edit.support === "native" && edit.windowMs === undefined;
  } catch (cause) {
    logFailure("forget in place", cause);
    return false;
  }
}

/**
 * Each answer edited in place (FGT9): one named in passing with the forgotten words taken out of
 * it, and every other with its words replaced by "(forgotten)", bubble by bubble. How many were
 * edited, and the ids to take back for each that was not: a refused edit sends nothing new
 * (`inPlaceOnly`), and the message is taken back instead.
 */
async function editInPlace(
  turn: TurnAttributes,
  terms: readonly string[],
  rows: readonly { readonly body: string; readonly ids: readonly string[] }[],
  passing: ReadonlySet<string>
) {
  const channel = productionComposition.stackFor(turn.market).channel;
  const outcomes = await Promise.all(
    rows.flatMap((row) =>
      row.ids.map((messageId) =>
        channel
          .edit(
            { conversation: turn.conversation, messageId },
            passing.has(messageId) && row.ids.length === 1
              ? withoutTerms(row.body, terms, forgottenOnScreen)
              : forgottenOnScreen,
            {
              market: turn.market,
              signal: AbortSignal.timeout(30_000),
              correlationHash: turn.subjectHash,
            },
            { inPlaceOnly: true }
          )
          .then((outcome) =>
            outcome.mode === "native"
              ? { edited: true, fellBack: [] }
              : {
                  edited: false,
                  // A channel that sent the words anew all the same: that one goes too (AZ8).
                  fellBack:
                    outcome.mode === "degraded" && outcome.id !== undefined
                      ? [messageId, outcome.id]
                      : [messageId],
                }
          )
          .catch((cause: unknown) => {
            logFailure("forget in place", cause);
            return { edited: false, fellBack: [messageId] };
          })
      )
    )
  );
  return {
    edited: outcomes.filter((one) => one.edited).length,
    fellBack: outcomes.flatMap((one) => one.fellBack),
  };
}

/**
 * The same for a stretch of time in this conversation (B4's time window and conversation scopes):
 * what we sent since then, or only what of it says one of the terms. Read before the transcript
 * goes, because the transcript holds the ids.
 */
export async function takeBackOurMessagesSince(input: {
  readonly turn: TurnAttributes;
  readonly from: Date;
  readonly terms: readonly string[];
  readonly held: boolean;
}): Promise<TakenBack> {
  const { turn } = input;
  if (input.held) return nothingTaken;
  try {
    const found = await ourMessagesSince(db, {
      conversationId: turn.conversationId,
      from: input.from,
      terms: input.terms,
      now: Date.now(),
      windowMs: takeBackWindowMs,
    });
    if (found.recent.length === 0)
      return { ...nothingTaken, kept: found.older };
    const taken = await takeBackIds(targetOf(turn), found.recent);
    return { ...taken, kept: found.older + taken.kept };
  } catch (cause) {
    logFailure("take back", cause);
    return nothingTaken;
  }
}

/**
 * The line the model adds when messages of ours came off their screen (QM5): the reach stays, and
 * they are told it in a few words, by how many and never by what they said, so nothing of ours
 * goes from their screen unsaid (FGT9).
 */
export function takenBackNote(unsent: number) {
  return unsent === 0
    ? ""
    : ` Say too, in the same short line, that ${String(unsent)} earlier ${unsent === 1 ? "message" : "messages"} of yours that showed it ${unsent === 1 ? "is" : "are"} gone from this chat, and never what ${unsent === 1 ? "it" : "they"} said.`;
}

/** The line the model adds when answers of ours were edited in place (FGT9). */
export function editedNote(edited: number) {
  return edited === 0
    ? ""
    : ` Say too, in the same short line, that you took it out of ${String(edited)} earlier ${edited === 1 ? "answer" : "answers"} of yours in this chat, which now ${edited === 1 ? "says" : "say"} (forgotten) where it was.`;
}

/** The line the model adds when some of it is still on their screen. */
export function stillInChatNote(kept: number) {
  return kept === 0
    ? ""
    : ` Say too, in one short line, that ${String(kept)} ${kept === 1 ? "message" : "messages"} of ours about it ${kept === 1 ? "is" : "are"} still in this chat, since the app lets me take back only the last 48 hours, or would not take ${kept === 1 ? "it" : "them"} back just now, and that they can delete ${kept === 1 ? "it" : "them"} themselves.`;
}
