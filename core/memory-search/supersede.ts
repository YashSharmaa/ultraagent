/**
 * Whether a newer line makes an older one no longer true (MX4): "I moved to Sydney" ends "I live
 * in Bangalore", while "I'm vegetarian" and "I love paneer" both hold. Zep (arXiv 2501.13956) asks
 * a model this about each new edge against the similar ones before it; so do we, as one typed
 * question to the quick-decision chain (Jev first, decisions JF*), and only about the few older
 * lines the embedder says are near.
 *
 * It fails closed in the direction that loses nothing: anything but a confident yes keeps both
 * lines holding, so the worst a wrong "no" does is leave the old line findable, which is today's
 * behaviour. A yes never deletes: it ends the old line on a day, and it stays as history.
 */
import type { DecideFamily, LlmRoute } from "../control-plane/types";
import type { Ctl } from "../ports/common";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideRequest, LlmPort } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { chanceOfYes } from "../turn/chance";

type Supersedes = "replaces" | "both-hold";

export interface SupersedeJudge {
  judge(newer: string, older: string): Promise<Supersedes>;
}

/** A yes this sure or more ends the older line. Below it, both hold. */
export const replacesFrom = 0.8;

/** The question's seed, which frames both facts as data (decision PRG82). */
const replacesArtifact = "question/memory.replaces";

function supersedeRequest(
  prompts: RegistryView,
  newer: string,
  older: string,
  route: LlmRoute,
  family: DecideFamily | undefined
): DecideRequest {
  return {
    route,
    family,
    input: [],
    questions: [
      asDecideQuestion(
        prompts.question(replacesArtifact, {
          older: asUntrustedData(older),
          newer: asUntrustedData(newer),
        })
      ),
    ],
  };
}

/** The quick-decision chain as a supersede judge. A failure is a "both hold", never a throw. */
export function createDecideJudge(options: {
  readonly llm: Pick<LlmPort, "decide">;
  readonly route: LlmRoute;
  readonly family?: DecideFamily | undefined;
  readonly ctl: () => Ctl;
  /** The registry's view the question is worded by, read for each judgment (decision PRG80). */
  readonly prompts: () => RegistryView | Promise<RegistryView>;
}): SupersedeJudge {
  return {
    async judge(newer, older) {
      try {
        // A registry that cannot be read fails as the call does: both hold.
        const prompts = await options.prompts();
        const result = await options.llm.decide(
          supersedeRequest(
            prompts,
            newer,
            older,
            options.route,
            options.family
          ),
          options.ctl()
        );
        const answer = result.answers.find((one) => one.id === "replaces");
        if (answer?.value !== true) return "both-hold";
        const yes = chanceOfYes(answer);
        return yes !== undefined && yes >= replacesFrom
          ? "replaces"
          : "both-hold";
      } catch {
        return "both-hold";
      }
    },
  };
}
