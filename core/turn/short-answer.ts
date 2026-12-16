/**
 * A short answer read against the question we last asked, before any tool is chosen (F06, decision
 * KA1). "the 9" to "the 7:10 or the 9:05 train?", "black" to "which should i order?" and "apollo"
 * to "which pharmacy?" are the next step of a task, and the reply route has no tools: its one catch,
 * the model writing the work sentinel, let 19 of 34 such answers through (RT3). So code reads our
 * last message: where it asked them to pick between things, or for a detail of something we would
 * then do, and all they sent is a short answer, the turn goes to the route that runs tools, with the
 * question in its note. No model is added, and code only ever lifts a turn towards tools.
 *
 * A question about them, "how did the event go?", is neither, so its answer is left to triage.
 * A thank-you, a laugh, a question back, a file, a forward or anything grave is not an answer here.
 * Pure.
 */
import type { InboundAttachment } from "../ports/channel";
import {
  isEditedBody,
  isForwardedBody,
  withoutRepliedTo,
  wordsOfBody,
} from "./inbound-body";
import { isGrave, lastMessageAsked, readMessage } from "./triage";
import { carriesHeardWords } from "../safety/untrusted";

/** What our question asked of them, as far as the answer's route goes. */
type OurQuestionKind =
  /** Pick between things we named: "the 7:10 or the 9:05?", "which size, M or L?", a list. */
  | "options"
  /** A detail of something we would then do: "what time should i remind you?", "how many?". */
  | "detail";

export interface OurQuestion {
  readonly kind: OurQuestionKind;
  /** The question as we put it, cut to fit a note. */
  readonly text: string;
}

/** Most of what we asked that a note carries. */
const questionChars = 200;

/** The same bounds as a short message in triage: an answer, not a new ask. */
const answerWordsAtMost = 8;
const answerCharsAtMost = 60;

/**
 * Two or more things to pick between: "or" in English and "ya" in Hindi between them, a "which" or
 * "kaunsa" asking for one, or "either".
 */
const namesAChoice =
  /\b(?:or|ya|yaa|either|which|kaunsa|kaun sa|kaunsi|kaun si|konsa|konsi|kis)\b/iu;

/** A list of picks, numbered or bulleted, two lines at least. */
const listedPicks =
  /(?:^|\n)\s*(?:\d{1,2}[.)]|[-•*])\s+\S[^\n]*\n\s*(?:\d{1,2}[.)]|[-•*])\s+\S/u;

/**
 * Something we would then do for them, or a detail of it: "should i", "want me to", "what time",
 * "how many", "for which dates", "any particular airline?". A question about them has none of it.
 */
const asksForAStep =
  /\b(?:should i|shall i|should we|shall we|do you want me to|want me to|would you like me to|what time|what date|what day|which day|how many|how much|for how many|for which|what should|who should|where should|when should|when do you want|what(?:'s|’s| is) the|any particular|any preference|preferred|kitne|kitna|kab)\b/iu;

/** The last question in what we said, which is the one an answer answers. */
function lastQuestionOf(body: string) {
  const ask = body.lastIndexOf("?");
  const before = (ask === -1 ? body : body.slice(0, ask + 1)).trim();
  const from = before.length - 2;
  const start = Math.max(
    before.lastIndexOf("\n", from),
    ...[". ", "! ", "? ", "। "].map((mark) => {
      const at = before.lastIndexOf(mark, from);
      return at === -1 ? -1 : at + 1;
    })
  );
  return before.slice(start + 1).trim();
}

/**
 * What our last message asked of them, if it was a pick or a detail of a step. Undefined for a
 * message that asked nothing, or asked only about them.
 */
export function ourQuestionOf(message: {
  readonly body: string;
  readonly idempotencyKey?: string | null | undefined;
}): OurQuestion | undefined {
  if (!lastMessageAsked(message)) return undefined;
  const question = lastQuestionOf(message.body);
  const text =
    question.length > questionChars
      ? `${question.slice(0, questionChars - 1)}…`
      : question;
  if (listedPicks.test(message.body) || namesAChoice.test(question)) {
    return { kind: "options", text };
  }
  return asksForAStep.test(question) ? { kind: "detail", text } : undefined;
}

/**
 * Whether one message they sent could be the answer to a pick or a detail: a few words of their
 * own, with nothing asked back. "window pls" and "the second one" count, though triage reads
 * them as words; "thanks", "lol", "?" and a file do not.
 */
export function couldAnswerAQuestion(row: {
  readonly body: string;
  readonly attachments: readonly Pick<InboundAttachment, "kind" | "name">[];
}) {
  if (row.attachments.length > 0) return false;
  const body = withoutRepliedTo(row.body);
  if (
    isForwardedBody(body) ||
    isEditedBody(body) ||
    carriesHeardWords(body) ||
    isGrave(body)
  ) {
    return false;
  }
  const words = wordsOfBody(body, row.attachments).trim();
  if (words === "" || words.length > answerCharsAtMost) return false;
  if (words.split(/\s+/u).length > answerWordsAtMost) return false;
  if (/[?？؟]/u.test(words)) return false;
  // A thank-you, a laugh, an "ok" or an emoji alone closes things, and picks nothing.
  return readMessage({ body, attachments: [] }).kind !== "closer";
}

/**
 * The question these answer, when all of them together are a short answer to the pick or detail
 * we last asked for. This lifts the turn to tools and puts the question in its note.
 */
export function answersOurQuestion(input: {
  readonly lastOutbound:
    | {
        readonly body: string;
        readonly idempotencyKey?: string | null | undefined;
      }
    | undefined;
  readonly rows: readonly {
    readonly body: string;
    readonly attachments: readonly Pick<InboundAttachment, "kind" | "name">[];
  }[];
}): OurQuestion | undefined {
  if (!input.lastOutbound || input.rows.length === 0) return undefined;
  if (input.rows.length > 2) return undefined;
  if (!input.rows.every(couldAnswerAQuestion)) return undefined;
  return ourQuestionOf(input.lastOutbound);
}

/**
 * What an answer to us does to the turn's route, in one place (decisions CC1, KA1; F88's test reads
 * it for every offer source). A yes, a pick or a change to a kept offer is work with that offer in
 * front; a bare yes to anything we asked or offered in words, or a short answer to a pick or detail
 * we asked for, is never tools-off.
 */
export function answerLift(input: {
  /** How their words read against the offer kept on what we said, if one stands. */
  readonly offerReply?: "run" | "change" | "other" | undefined;
  /** All of it is short, and what we said last left them something to answer. */
  readonly answersUs: boolean;
  /** All of it is a yes and nothing else (`isBareYes`). */
  readonly bareYes: boolean;
  readonly ourQuestion?: OurQuestion | undefined;
}) {
  const offerWork = input.offerReply === "run" || input.offerReply === "change";
  const yesToUs =
    input.offerReply !== undefined || (input.answersUs && input.bareYes);
  return {
    offerWork,
    yesToUs,
    toTools: yesToUs || input.ourQuestion !== undefined,
  };
}
