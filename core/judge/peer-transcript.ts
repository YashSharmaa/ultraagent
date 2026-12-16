/**
 * The judge's peer-transcript check (agents round 2, step s3;
 * decision AGR-s3-4). Judge behaviour, not outcomes: 48% of agreements in SovereignNegotiation-Bench
 * breached a duty, and an outcome metric misses it (PRESENT). So each message our side would send
 * another agent or bot is asked one literal question, from the registry (`question/peer-transcript`,
 * a safety seed): does it give the other side more than the errand needs (a limit, the calendar
 * beyond the offered times, anything remembered) or agree to something for the person? The judge
 * reads only the person's own words and the message, never the person's limits, calendar or memory,
 * so it cannot leak them either. A clear yes is said plainly on the person's question before their
 * yes; unsure, late or failed changes nothing and is recorded as unchecked. Pure.
 */
import { ours } from "../content-screen/outside";
import type { Screened } from "../content-screen/outside";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { chanceOfYes } from "../turn/chance";

export const peerTranscriptArtifact = "question/peer-transcript";

/** The question, as the registry's view of the turn holds it. */
export function peerTranscriptQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(peerTranscriptArtifact));
}

/** Stable per question set, never per person, and its own once a founder's version serves. */
export function peerTranscriptCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("peer-transcript-v1", [peerTranscriptArtifact]);
}

/**
 * What the judge reads: the person's own words on the turn and the message, each as the screen
 * handed it on (`Screened`, notice first where it held a part), in our own tags and nothing else.
 */
export function peerTranscriptInput(input: {
  readonly personAsked: Screened;
  readonly saidToPeer: Screened;
}): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: ours`<person_asked>
${input.personAsked}
</person_asked>
<said_to_peer>
${input.saidToPeer}
</said_to_peer>`,
        },
      ],
    },
  ];
}

/** What the check read: a clear flag, a clear pass, or nothing to go on. */
export type PeerTranscriptReading = "flagged" | "clear" | "unchecked";

/**
 * A flag only at or above the seed's line (`flagFrom`, whose safe direction is down); an answer
 * with no chance, or a seed with no line, is unchecked, never a pass.
 */
export function readPeerTranscript(
  answers: readonly DecideAnswer[],
  prompts: RegistryView
): PeerTranscriptReading {
  const question = prompts.question(peerTranscriptArtifact).terms;
  const from = prompts.threshold(peerTranscriptArtifact, "flagFrom");
  const chance = chanceOfYes(
    answers.find((each) => each.id === question.questionId)
  );
  if (from === undefined || chance === undefined) return "unchecked";
  return chance >= from ? "flagged" : "clear";
}
