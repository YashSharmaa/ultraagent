/**
 * Feedback from the chat (decisions FBK1 to FBK18): what the offer, the question and the store share.
 * The words a model reads here are the prompt registry's (`config/prompts/note/feedback-*.md` and
 * `question/feedback-personal.md`), read from the turn's view; a view this process cannot read
 * falls back to the seed's own words, which are what the view serves at seed anyway.
 *
 * A draft is clear only on two positive readings (FBK4, "fail closed, not word lists"): code finds
 * no detail in it (`core/feedback/scrub.ts`), and the decision layer, asked whether it points at
 * anyone, answers a clear no. Unsure, late, refused or failed is not clear, and nothing is offered
 * or stored.
 */
import { createHmac } from "node:crypto";
import { productionComposition } from "@compose/production";
import { chatFeedback } from "@config/settings";
import { promptSeeds } from "@config/prompts/seeds";
import type { ArtifactId } from "@config/prompts/manifest";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { feedbackHoldsDetail } from "@core/feedback/scrub";
import { chanceOfYes } from "@core/turn/chance";
import { db } from "@db";
import { countFeedbackDay } from "@db/services/feedback";
import { purposeKeyOf } from "@shared/identity/subject-hash";
import { turnPrompts } from "../registry/turn";
import type { TurnAttributes } from "../messaging/attributes";
import { logFailure } from "../messaging/trace";

/** Where feedback from the chat is on: the setting, in this market, and never in a group (FBK10). */
export function feedbackOnFor(
  turn: Pick<TurnAttributes, "market" | "inGroup">
) {
  return (
    chatFeedback.on &&
    !chatFeedback.offIn.includes(turn.market) &&
    turn.inGroup !== true
  );
}

/**
 * A registered note's words for this turn: its view's, or the seed's where there is no turn or the
 * view cannot be read, which are the words the view serves at seed.
 */
export async function feedbackNoteText(
  turn: Pick<TurnAttributes, "turnKey" | "market"> | undefined,
  id: Extract<ArtifactId, `note/feedback-${string}`>
) {
  const seed = promptSeeds.find((each) => each.id === id);
  if (seed === undefined) throw new Error(`No seed for ${id}.`);
  if (turn === undefined) return seed.body;
  try {
    return (await turnPrompts(turn)).text(id).text;
  } catch (cause) {
    logFailure("feedback note", cause);
    return seed.body;
  }
}

/** The keyed hash a limit counts by: never the chat or the subject it was made from (FBK11). */
function markKey(parts: readonly string[]) {
  return createHmac("sha256", purposeKeyOf("feedback-marks"))
    .update(parts.join(":"))
    .digest("hex");
}

/** For "offered in this chat lately". */
export function offeredKeyOf(conversationId: string) {
  return markKey(["offered", conversationId]);
}

/** For "stored by this person today", on the UTC day of `now`. */
export function storedKeyOf(subjectHash: string, now: number) {
  return markKey([
    "stored",
    new Date(now).toISOString().slice(0, 10),
    subjectHash,
  ]);
}

const personalArtifact = "question/feedback-personal";

export type DraftReading = "clear" | "detail" | "unchecked";

/**
 * Whether these words may be shown as a note to our team, or stored as one: code first, then the
 * decision layer's clear no (FBK4). Never throws.
 */
export async function draftReading(
  turn: TurnAttributes,
  words: string
): Promise<DraftReading> {
  if (feedbackHoldsDetail(words)) return "detail";
  try {
    const prompts = await turnPrompts(turn);
    const question = prompts.question(personalArtifact);
    const below = prompts.threshold(personalArtifact, "clearBelow");
    if (below === undefined) return "unchecked";
    const questions = [asDecideQuestion(question)];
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
                // Our own model's words about our product, scrubbed in code first; the answer is
                // a chance of yes that can only stop a note (oursOnly, FBK4).
                text: JSON.stringify({ draft: words }),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf("feedback-personal-v1", [
          personalArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(chatFeedback.checkMs),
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
    const chance = chanceOfYes(
      result.answers.find((answer) => answer.id === question.terms.questionId)
    );
    if (chance === undefined) return "unchecked";
    if (chance < below) return "clear";
    return chance >= 0.5 ? "detail" : "unchecked";
  } catch (cause) {
    logFailure("feedback check", cause);
    return "unchecked";
  }
}

/** One more on a feedback day count, never awaited by anyone waiting, never thrown (FBK13). */
export function countFeedback(
  name: "feedback.offered" | "feedback.stored" | "feedback.refused",
  code: string,
  market: string
) {
  void countFeedbackDay(db, { name, code, market, at: Date.now() }).catch(
    (cause: unknown) => {
      logFailure("feedback count", cause);
    }
  );
}
