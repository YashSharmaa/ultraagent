/**
 * Gate 10 (F20, decision WCR6): the typed check at send time on a hard day's reply. The voice
 * layer's two always-on lists are a pre-filter, by the founders' rule that word lists only
 * pre-filter: "You doing okay after all that?" passes them. So on `care`, `heard` and `steady`,
 * each sentence the lists left, and could take out, is asked one typed question in one call: does
 * it ask how they feel or are coping beyond answering them, or say it will always be there or be
 * their support? New York's obligation `no-unprompted-emotional-questions` is what this makes
 * true, and what is taken out is taken out whole, never rewritten, under the voice layer's own rules
 * (a referral, a check that they are safe, a number, a quote, a draft or a fixed line of ours stays).
 *
 * Fail closed: a check that does not come back in time takes out every question the lists could
 * take, since a question is where an unprompted one hides, and keeps the rest. A check that they
 * are okay or safe is kept on a failure only where the turn's danger read is not clear, since there
 * a safety check lost is the dearer miss; where it read clear, "you doing okay after all that?" is
 * the unprompted question this gate is for, so it goes too (F20's failure gap, decision CCO3). A
 * reply it would empty gets the mode's warm line, as the voice layer's always-on lists do. Pure.
 */
import { asDecideQuestion } from "../../control-plane/registry/snapshot";
import type { RegistryView } from "../../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../../ports/llm";
import { yesFrom } from "../chance";
import type { EqMode } from "./modes";
import { trimmable } from "./voice";
import type { VoiceInput } from "./voice";

/** The modes it reads: a hard day's, as the boilerplate list does. */
const checkedModes: ReadonlySet<EqMode> = new Set(["care", "heard", "steady"]);

export const sendCheckCacheKey = "send-check-v1";
const idPrefix = "unprompted_feelings_";
/** The question's seed (decision PRG80). */
const sendCheckArtifact = "question/eq.unprompted-feelings";

export interface SendCheckLimits {
  /** At most this many sentences are asked about; any after are kept as written. */
  readonly mostSentences: number;
  /** How likely a yes has to be to take a sentence out. */
  readonly yesFrom: number;
}

/** Whether a reply in this mode is checked at all. A `held` turn never is. */
export function sendCheckApplies(mode: EqMode | undefined) {
  return mode !== undefined && checkedModes.has(mode);
}

/** The sentences that could be taken out, each with its place in the reply, at most `most`. */
export function sendCheckSentences(
  text: string,
  input: VoiceInput,
  most: number
) {
  return trimmable(text, input).slice(0, most);
}

/** One question a sentence, in one call. */
export function sendCheckQuestions(
  prompts: RegistryView,
  sentences: readonly { readonly index: number; readonly text: string }[]
): readonly DecideQuestion[] {
  // Our own reply's sentence, framed by the seed in its own quotes (PRG82).
  return sentences.map(({ index, text }) =>
    asDecideQuestion(
      prompts.question(sendCheckArtifact, { sentence: text.trim() }),
      { id: `${idPrefix}${String(index)}` }
    )
  );
}

/** One sentence as the check reads it, from `trimmable`. */
interface CheckedSentence {
  readonly index: number;
  readonly text: string;
  readonly asks: boolean;
  readonly checksSafety: boolean;
}

/**
 * Whether a question the lists keep as a check on them asks about their safety itself (hurt, in
 * danger, someone with them, help), and not only whether they are okay. One that does is never
 * taken by a failed check, whatever the danger read said.
 */
const asksAboutSafety =
  /\b(?:safe|safety|hurt|danger|harm|harming|hurting|killing|ending|suicide|emergency|help|someone|somebody|anyone|everyone|with you|call)\b/u;

/**
 * What a failed check takes: a question, and one that only asks whether they are okay where the
 * turn's danger read came back clear. A question about their safety always stays.
 */
const failedTakes = (sentence: CheckedSentence, dangerClear: boolean) =>
  sentence.asks &&
  (!sentence.checksSafety ||
    (dangerClear &&
      !asksAboutSafety.test(
        sentence.text.toLowerCase().replaceAll(/[‘’`´]/gu, "'")
      )));

/** The reply after the check, and how many sentences it took. */
export interface CheckedReply {
  readonly text: string;
  readonly taken: number;
}

/**
 * Which sentences come out. With no answers (the check failed or was late), every question the
 * lists could take comes out, and nothing else does.
 */
export function sendCheckVerdict(input: {
  readonly sentences: readonly CheckedSentence[];
  readonly answers: readonly DecideAnswer[] | undefined;
  readonly limits: Pick<SendCheckLimits, "yesFrom">;
  /**
   * The turn's danger read came back clear. Unread or not clear, a failed check keeps a question
   * that could be asking whether they are safe.
   */
  readonly dangerClear: boolean;
}): ReadonlySet<number> {
  const { dangerClear } = input;
  if (input.answers === undefined) {
    return new Set(
      input.sentences
        .filter((sentence) => failedTakes(sentence, dangerClear))
        .map(({ index }) => index)
    );
  }
  const { answers } = input;
  return new Set(
    input.sentences
      .filter((sentence) => {
        const id = `${idPrefix}${String(sentence.index)}`;
        // A question nobody answered is read as a failed check reads it.
        if (!answers.some((answer) => answer.id === id)) {
          return failedTakes(sentence, dangerClear);
        }
        return yesFrom(answers, id, input.limits.yesFrom);
      })
      .map(({ index }) => index)
  );
}

/** The reply with those sentences out, or the warm line where nothing would be left. */
export function withoutSentences(
  text: string,
  input: VoiceInput,
  out: ReadonlySet<number>
): CheckedReply {
  if (out.size === 0) return { text, taken: 0 };
  const kept = trimmable(text, input, { all: true })
    .filter(({ index }) => !out.has(index))
    .map((sentence) => sentence.text)
    .join("")
    .trim();
  if (/[\p{L}\p{N}]/u.test(kept)) return { text: kept, taken: out.size };
  return input.whenEmptied === undefined
    ? { text, taken: 0 }
    : { text: input.whenEmptied, taken: out.size };
}
