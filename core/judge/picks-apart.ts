/**
 * The one question asked of the words a composer writes after a lead code said (decision RPK5,
 * the step's cold check SXS1-12): do they recommend an option the lead does not pick? The pick is
 * the worker's own, settled on facts the judge supported, and no model picks apart from it: a
 * hand-back that says "My pick: Fireflies Pro." and then "Granola Business is the better fit" names
 * two. Only a clear no lets the words go; a yes, a doubt or no reading sends the findings as they
 * stood instead. Read on the decision layer, never from a word list: a list of pick words let that
 * sentence through and held back "That recommendation rests on auto-delete". Pure.
 */
import { ours } from "../content-screen/outside";
import type { ModelText, Screened } from "../content-screen/outside";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { chanceOfYes } from "../turn/chance";

const apartId = "recommends_another_option";
const pickApartArtifact = "question/fan-in.picks-apart";

export function pickApartCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("picks-apart-v1", [pickApartArtifact]);
}

export function pickApartQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(pickApartArtifact))];
}

/** Under this chance the words recommend nothing apart from the lead, and only then do they go: the seed's line. */
export function pickApartLine(prompts: RegistryView) {
  return prompts.line(pickApartArtifact, "keptBelow");
}

/**
 * What the decision layer reads: what went before the words, the lead with its pick, and the words
 * themselves, each as the screen handed it on (`Screened`, notice first where it held a part), in
 * our own tags and nothing else. The lead's lines are judged findings' words and the composer wrote
 * from findings, so neither is ours (SCV1). With no line ahead of the words, where a pick nothing
 * backs is held unsaid (decision SXS2-P2-12), what went before is our own empty words.
 */
export function pickApartInput(input: {
  readonly saidBefore: ModelText;
  readonly message: Screened;
}): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: ours`<said_before>
${input.saidBefore}
</said_before>
<message>
${input.message}
</message>`,
        },
      ],
    },
  ];
}

/**
 * "backs" only on a clear reading that the words recommend no option the lead does not pick;
 * "apart" otherwise, and undefined where nothing was read (no answer, a refusal, no chance), which
 * the caller reads as "apart": no pick apart from the lead is risked on a reading that did not come.
 */
export function readPickApart(
  answers: readonly DecideAnswer[],
  line: number
): "backs" | "apart" | undefined {
  const chance = chanceOfYes(
    answers.find((candidate) => candidate.id === apartId)
  );
  if (chance === undefined) return undefined;
  return chance < line ? "backs" : "apart";
}
