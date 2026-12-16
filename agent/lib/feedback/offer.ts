/**
 * The offer of a note to our team (FBK3, FBK4), as `offer_next` keeps it when it names
 * `send_feedback`. The draft the model gives is scrubbed in code first, and the scrubbed words are
 * read by the decision layer for anything that still points at someone; only words that read clear
 * on both are kept, and those are the words the reply shows, under the fixed offer line, with a
 * Yes button beneath. A yes brings the turn back to `send_feedback` with exactly those words, which
 * asks again with them. Nothing here sends or stores a note.
 *
 * Code holds when one may be kept at all, not only what the turn was told (FBK17): never near a
 * crisis, never in incognito, and not again within `chatFeedback.offerEveryMs` of the last one in
 * the chat unless a registered question (`question/feedback-asked`) reads their own words as asking
 * to send one.
 */
import { z } from "zod";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { chatFeedback } from "@config/settings";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import {
  feedbackAreaSchema,
  feedbackWordsSchema,
  scrubFeedback,
} from "@core/feedback/scrub";
import type { OfferSlots } from "@core/errands/model";
import { yesFrom } from "@core/turn/chance";
import { db } from "@db";
import {
  feedbackOfferedSince,
  markFeedbackOffered,
} from "@db/services/feedback";
import { offerOfTurn } from "@db/services/offers";
import { keepOfferFor } from "../errands/offers";
import type { TurnAttributes } from "../messaging/attributes";
import { ownWordsSinceOurReply } from "../messaging/taint";
import { logFailure } from "../messaging/trace";
import { turnPrompts } from "../registry/turn";
import {
  countFeedback,
  draftReading,
  feedbackNoteText,
  feedbackOnFor,
  offeredKeyOf,
} from "./draft";

/** The tool a feedback offer names. */
export const feedbackTool = "send_feedback";

const askedArtifact = "question/feedback-asked";

/** Their words, as far as the question needs them. */
const mostChars = 1200;

/**
 * Whether this turn is anywhere near a crisis, as code reads it (FBK17): a pause, a referral on this
 * turn, the days after a referral or grave news that hold unasked warmth back, a crisis turn's
 * reply shape, or a turn that read no referral at all, such as an answer to a question of ours.
 * Only a turn whose own message was read and found none of these may hold an offer.
 */
function nearCrisis(turn: TurnAttributes) {
  return (
    turn.crisis === true ||
    turn.referred !== false ||
    turn.warmthHeld === true ||
    turn.eqMode === "held"
  );
}

/**
 * Whether their own words since our last reply ask to send our team a note (FBK17): one registered
 * question, its clear yes only. Unsure, late, refused or failed is no, which offers nothing.
 */
async function askedToSend(turn: TurnAttributes) {
  try {
    const words = (await ownWordsSinceOurReply(turn)).trim();
    if (words === "") return false;
    const prompts = await turnPrompts(turn);
    const question = prompts.question(askedArtifact);
    const from = prompts.threshold(askedArtifact, "yesFrom");
    if (from === undefined) return false;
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
                // Their own words since our reply, typed or said, never anyone else's; the answer
                // can only let one more offer be kept (oursOnly, FBK17).
                text: JSON.stringify({ message: words.slice(0, mostChars) }),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf("feedback-asked-v1", [
          askedArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(chatFeedback.noticeMs),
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
    return yesFrom(result.answers, question.terms.questionId, from);
  } catch (cause) {
    logFailure("feedback asked", cause);
    return false;
  }
}

/**
 * Whether this chat was offered a note within `chatFeedback.offerEveryMs` (FBK2). A read that fails
 * says it was, which only ever offers less.
 */
async function offeredLately(turn: TurnAttributes, now: number) {
  return feedbackOfferedSince(db, {
    key: offeredKeyOf(turn.conversationId),
    since: new Date(now - chatFeedback.offerEveryMs),
  }).catch((cause: unknown) => {
    logFailure("feedback offered lately", cause);
    return true;
  });
}

/** The offer kept on the turn, or why not, in the registry's words. Never throws past a read. */
export async function offerFeedback(
  turn: TurnAttributes,
  values: OfferSlots
): Promise<
  | { readonly kept: true; readonly offer: string; readonly note: string }
  | { readonly kept: false; readonly note: string }
> {
  if (!feedbackOnFor(turn)) {
    return {
      kept: false,
      note: await feedbackNoteText(turn, "note/feedback-off"),
    };
  }
  // Held in code, whatever the model was or was not told (FBK17): never near a crisis, never in
  // incognito, and never twice within the window unless their own words ask to send one.
  if (
    nearCrisis(turn) ||
    turn.incognito === true ||
    ((await offeredLately(turn, Date.now())) && !(await askedToSend(turn)))
  ) {
    countFeedback("feedback.refused", "held", turn.market);
    return {
      kept: false,
      note: await feedbackNoteText(turn, "note/feedback-not-now"),
    };
  }
  const drafted = z.string().catch("").parse(values.words).trim();
  const area = feedbackAreaSchema.catch("other").parse(values.area);
  const words = scrubFeedback(drafted).text;
  const reading = feedbackWordsSchema.safeParse(words).success
    ? await draftReading(turn, words)
    : "detail";
  if (reading !== "clear") {
    countFeedback(
      "feedback.refused",
      reading === "unchecked" ? "unchecked" : "detail",
      turn.market
    );
    return {
      kept: false,
      note: await feedbackNoteText(turn, "note/feedback-redraft"),
    };
  }
  // Once a reply: a turn that offers something already keeps no second offer (OM-3).
  const standing = await offerOfTurn(db, {
    turnKey: turn.turnKey,
    now: Date.now(),
  }).catch(() => true);
  if (standing) {
    return {
      kept: false,
      note: await feedbackNoteText(turn, "note/feedback-one-offer"),
    };
  }
  const line = controlPlane.copy.feedback.offer;
  const kept = await keepOfferFor({
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
    draft: {
      source: "turn",
      action: "tool",
      tool: feedbackTool,
      label: "a note to our team",
      line,
      slots: { words, area },
    },
  });
  if (kept === undefined) {
    return {
      kept: false,
      note: await feedbackNoteText(turn, "note/feedback-redraft"),
    };
  }
  await markFeedbackOffered(db, {
    key: offeredKeyOf(turn.conversationId),
    now: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("feedback offered", cause);
  });
  countFeedback("feedback.offered", area, turn.market);
  return {
    kept: true,
    offer: `${line}\n\n“${words}”`,
    note: await feedbackNoteText(turn, "note/feedback-offered"),
  };
}
