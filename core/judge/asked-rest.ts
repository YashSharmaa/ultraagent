/**
 * The one question asked when a plain reply is too long for its shape and would end on "Want the
 * rest?" (QA4): does the part that would be cut hold something the person asked for? A question of
 * theirs is always answered and a list they asked for always whole, so then the reply goes whole;
 * only extra detail waits behind the hint. Read on the decision layer, never from a word list.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { chanceOfYes } from "../turn/chance";

const askedId = "cut_part_was_asked_for";
const askedRestArtifact = "question/asked-rest.cut-part";

export function askedRestCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("asked-rest-v1", [askedRestArtifact]);
}

export function askedRestQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(askedRestArtifact))];
}

/** At or over this chance the cut part was asked for, as the seed sets it. A false yes costs a longer reply. */
export function askedRestLine(prompts: RegistryView) {
  return prompts.line(askedRestArtifact, "askedFrom");
}

export function askedRestInput(input: {
  readonly message: string;
  readonly sent: string;
  readonly cut: string;
}): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            `<person_said>\n${asUntrustedData(input.message)}\n</person_said>`,
            `<sent_part>\n${asUntrustedData(input.sent)}\n</sent_part>`,
            `<cut_part>\n${asUntrustedData(input.cut)}\n</cut_part>`,
          ].join("\n"),
        },
      ],
    },
  ];
}

/**
 * "asked" or "extra", or undefined where nothing was read (no answer, a refusal, no chance), which
 * the caller sends whole: an answer they asked for is never held back on a missing reading.
 */
export function readAskedRest(
  answers: readonly DecideAnswer[],
  line: number
): "asked" | "extra" | undefined {
  const chance = chanceOfYes(
    answers.find((candidate) => candidate.id === askedId)
  );
  if (chance === undefined) return undefined;
  return chance >= line ? "asked" : "extra";
}
