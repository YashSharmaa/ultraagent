/**
 * Noticing that a person says something of ours is not working (decisions FBK1, FBK2). Code reads
 * first whether an offer may be made at all: the switch, their own chat and not a group, no crisis,
 * not incognito, their own words and not someone else's, not an answer to an offer of ours, a turn
 * that holds tools, and no offer in this chat within `chatFeedback.offerEveryMs`. Only then is one registered question asked
 * (`question/feedback-about-us`), started beside the turn's other reads and read when its note is
 * built. A clear yes puts the registered note (`note/feedback-offer`) in the turn's note; unsure,
 * late or failed puts nothing there, and nothing is offered.
 */
import type { RegisteredText } from "@core/ports/registered-text";
import { productionComposition } from "@compose/production";
import { chatFeedback } from "@config/settings";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { yesFrom } from "@core/turn/chance";
import type { ChannelId } from "@core/control-plane/types";
import { db } from "@db";
import { feedbackOfferedSince } from "@db/services/feedback";
import { turnPrompts } from "../registry/turn";
import { logFailure } from "../messaging/trace";
import { feedbackOnFor, offeredKeyOf } from "./draft";

const aboutUs = "question/feedback-about-us";

/** Their words, as far as the question needs them. */
const mostChars = 1200;

export interface FeedbackNoticeInput {
  readonly market: string;
  readonly channel: ChannelId;
  readonly conversationId: string;
  readonly turnKey: string;
  readonly subjectHash: string;
  readonly traceId?: string | undefined;
  /** What they typed or said on this turn, their own words only. */
  readonly words: string;
  readonly inGroup: boolean;
  /** A crisis held or referred on this turn: never an offer (FBK2). */
  readonly crisis: boolean;
  /** Whether their chat is in incognito, read only once code's other reads let an offer be made. */
  readonly incognito: () => Promise<boolean>;
  /** Someone else's words came in on this turn. */
  readonly carriesForward: boolean;
  /** They are answering an offer of ours. */
  readonly answersOffer: boolean;
  /** The turn holds tools: the offer is `offer_next`'s, which the reply route has not. */
  readonly toolsOn: boolean;
  /**
   * Where the turn's read of what a reply needs was asked (the EQ read), its chance that they say
   * the assistant got something wrong or isn't helping (`owned_mistake`): the question is asked
   * only from `chatFeedback.mistakeFrom`, and an unread one asks nothing. Left out where that read
   * is not asked at all, and then the question is asked on its own.
   */
  readonly mistake?: number | undefined;
  readonly now: number;
}

/** What code alone decides, before any model is asked. */
function feedbackMayBeOffered(input: FeedbackNoticeInput) {
  return (
    feedbackOnFor(input) &&
    !input.crisis &&
    !input.carriesForward &&
    !input.answersOffer &&
    input.toolsOn &&
    input.words.trim() !== ""
  );
}

/**
 * The turn's note line that asks the model to offer a note to our team, or undefined. Started as
 * soon as their words and the crisis read are known; never throws, and never takes longer than
 * `chatFeedback.noticeMs` once asked.
 */
export async function feedbackNoteFor(
  input: FeedbackNoticeInput
): Promise<RegisteredText | undefined> {
  if (!feedbackMayBeOffered(input)) return undefined;
  if (
    "mistake" in input &&
    (input.mistake === undefined || input.mistake < chatFeedback.mistakeFrom)
  ) {
    return undefined;
  }
  try {
    // A read that fails says it is incognito, which only ever offers less.
    if (await input.incognito().catch(() => true)) return undefined;
    const recently = await feedbackOfferedSince(db, {
      key: offeredKeyOf(input.conversationId),
      since: new Date(input.now - chatFeedback.offerEveryMs),
    });
    if (recently) return undefined;
    const prompts = await turnPrompts(input);
    const question = prompts.question(aboutUs);
    const from = prompts.threshold(aboutUs, "yesFrom");
    if (from === undefined) return undefined;
    const questions = [asDecideQuestion(question)];
    const result = await productionComposition
      .stackFor(input.market)
      .llm.decide(
        {
          route: "triage",
          family: "message",
          channel: input.channel,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  // Their own words this turn, typed or said, and never anyone else's: a turn
                  // that carries someone else's words asks nothing (oursOnly, FBK2).
                  text: JSON.stringify({
                    message: input.words.slice(0, mostChars),
                  }),
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: prompts.cacheKeyOf("feedback-about-us-v1", [aboutUs]),
        },
        {
          market: input.market,
          signal: AbortSignal.timeout(chatFeedback.noticeMs),
          correlationHash: input.subjectHash,
          trace: input.traceId
            ? {
                traceId: input.traceId,
                turnKey: input.turnKey,
                artifactSet: prompts.set,
              }
            : undefined,
        }
      );
    if (!yesFrom(result.answers, question.terms.questionId, from)) {
      return undefined;
    }
    // The registry's own words, handed to the turn as registered text (the merge, PRG297).
    return prompts.text("note/feedback-offer");
  } catch (cause) {
    // A question that could not be asked is never a yes: nothing is offered (fails closed).
    logFailure("feedback notice", cause);
    return undefined;
  }
}
