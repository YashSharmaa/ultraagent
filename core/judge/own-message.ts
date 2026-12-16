/**
 * The one question asked when a tool has already sent the person its own message this turn (a
 * file, a picture, a page) and the model's closing words would be a second message (MW1): do those
 * words carry something the person needs that the sent message does not? Only a clear no lets them
 * go unsent; a yes, a doubt or no reading sends them. Read on the decision layer, never from a word
 * list.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { chanceOfYes } from "../turn/chance";

const addsId = "closing_words_add_what_they_need";
const ownMessageArtifact = "question/own-message.adds";

export function ownMessageCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("own-message-v1", [ownMessageArtifact]);
}

export function ownMessageQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(ownMessageArtifact))];
}

/**
 * Under this chance the words add nothing they need, and only then do they stay unsent: the
 * seed's line.
 */
export function ownMessageLine(prompts: RegistryView) {
  return prompts.line(ownMessageArtifact, "restatesBelow");
}

export function ownMessageInput(input: {
  readonly message: string;
  readonly sent: string;
  readonly words: string;
}): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            `<person_said>\n${asUntrustedData(input.message)}\n</person_said>`,
            `<already_sent>\n${asUntrustedData(input.sent)}\n</already_sent>`,
            `<closing_words>\n${asUntrustedData(input.words)}\n</closing_words>`,
          ].join("\n"),
        },
      ],
    },
  ];
}

/**
 * "restates" only on a clear reading that the words add nothing they need; "adds" otherwise, and
 * undefined where nothing was read (no answer, a refusal, no chance), which the caller sends.
 */
export function readOwnMessage(
  answers: readonly DecideAnswer[],
  line: number
): "adds" | "restates" | undefined {
  const chance = chanceOfYes(
    answers.find((candidate) => candidate.id === addsId)
  );
  if (chance === undefined) return undefined;
  return chance < line ? "restates" : "adds";
}
