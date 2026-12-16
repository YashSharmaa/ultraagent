/**
 * Deleting the whole account is for someone whose own words ask for that (LPA5). On 2026-11-21 a
 * founder asked to forget his reminders, set-ups and history, and a model chose the tool that
 * erases the account, its connections and its consents. So the erase is asked about only when a
 * typed reading of their own words this turn says they asked for their account, or everything held
 * about them, to go. Anything less, a reading that fails or is unsure, and words that are not
 * theirs, all go to the narrower tools and one question (fail closed).
 */
import { productionComposition } from "@compose/production";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { asUntrustedData } from "@core/safety/untrusted";
import { yesFrom } from "@core/turn/chance";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import { bodiesOfTurn, transcriptBeforeTurn } from "@db/services/messaging";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";

const wholeEraseArtifact = "question/rights.whole-erase";
const wholeEraseId = "asks_whole_erase";

const cacheKey = "whole-erase-v1";
/** A clear yes only: the erase cannot be undone. */
const askedFrom = 0.8;
const readingMs = 3000;

async function asksForTheWholeErase(turn: TurnAttributes) {
  try {
    const bodies = await bodiesOfTurn(db, turn.turnKey);
    const said = bodies.map(ownWordsOfBody).join("\n").trim();
    if (said === "") return false;
    const weAsked = await lastLineBefore(turn);
    const personSaid = said.slice(0, 1500);
    const readingInput =
      weAsked === undefined
        ? { person_said: personSaid }
        : { person_said: personSaid, we_asked: weAsked.slice(0, 600) };
    // A registry this process cannot read is a reading that failed: a clear yes only (fail closed).
    const prompts = await turnPrompts(turn);
    const questions = [asDecideQuestion(prompts.question(wholeEraseArtifact))];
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
                text: asUntrustedData(JSON.stringify(readingInput)),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf(cacheKey, [wholeEraseArtifact]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(readingMs),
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
    return yesFrom(result.answers, wholeEraseId, askedFrom);
  } catch (cause) {
    logFailure("whole erase reading", cause);
    return false;
  }
}

/**
 * The erase calls already read as asked for, by call id. The framework asks a call's approval
 * policy again once the person has answered, and a denial then stands, so the erase they confirmed
 * with their typed word is not read a second time (LPX5): a slow or unsure second reading would
 * refuse it. A remembered reading only lets the call ask; it never grants it. Kept in this process:
 * after a restart the call is read again, and an unsure reading refuses (fail closed).
 */
const readAsAsked = new Set<string>();
const callsKept = 500;

/** Whether this erase call may ask them, from their own words once and the same call after. */
export async function wholeEraseAskedFor(
  turn: TurnAttributes | undefined,
  callId: string
) {
  if (readAsAsked.has(callId)) return true;
  if (!turn || !(await asksForTheWholeErase(turn))) return false;
  readAsAsked.add(callId);
  if (readAsAsked.size > callsKept) {
    const oldest = readAsAsked.values().next().value;
    if (oldest !== undefined) readAsAsked.delete(oldest);
  }
  return true;
}

/** The last thing we said before their message, which a bare yes of theirs answers. */
async function lastLineBefore(turn: TurnAttributes) {
  const rows = await transcriptBeforeTurn(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
    limit: 8,
  });
  return rows.findLast(
    ({ id, direction }) =>
      direction === "out" && BigInt(String(id)) < turn.inboundId
  )?.body;
}

/** What the model hears when their words asked for less than everything. */
export const narrowerFirst = {
  type: "denied",
  reason:
    "Their own words do not ask for their whole account or everything to be deleted, so nothing was deleted and nothing was asked. Do only what they named, with the tools for it, such as cancelling reminders or forgetting what you remember, and if they may want everything gone, ask them that in one question.",
} as const;
