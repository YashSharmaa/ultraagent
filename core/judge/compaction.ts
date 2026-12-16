/**
 * Whether a compaction's summary kept what it must. A summary is written by a model and nothing
 * reads it, so a remembered fact or an open job can quietly fall out of a long conversation. One
 * literal question per thing that has to survive, and a miss keeps the older text.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { chanceOfYes } from "../turn/chance";

const keptArtifact = "question/compaction.still-stated";

export function compactionCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("compaction-check-v1", [keptArtifact]);
}

/** One request per fact, so a long summary is not asked twelve things at once. */
export function keptQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(keptArtifact));
}

/** Under this chance the summary lost the fact, as the seed sets it. */
export function keptFrom(prompts: RegistryView) {
  return prompts.line(keptArtifact, "lostBelow");
}

export function keptInput(input: {
  readonly summary: string;
  readonly fact: string;
}): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<summary>\n${asUntrustedData(input.summary)}\n</summary>\n<fact>\n${asUntrustedData(input.fact)}\n</fact>`,
        },
      ],
    },
  ];
}

/**
 * Only a clear miss counts, and a failed call says nothing about what was kept. Nor does a value with
 * no chance (decision QQ1), which is not a clear miss.
 */
export function factWasLost(answer: DecideAnswer | undefined, line: number) {
  const chance = chanceOfYes(answer);
  return chance !== undefined && chance < line;
}
