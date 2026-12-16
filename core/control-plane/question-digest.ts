/**
 * What a triage route eval measured, as one label: the questions both wordings ask, as
 * `pnpm eval:route` asks them, what each route option comes to in code, and the lines a route is
 * read on. A pass is keyed to it, so one taken on other questions reads as none (decision RT2).
 * AB3 added an option to the route question and kept the 15 of 15 from the day before, where a run
 * again would have read 4 of 5 cases, and 57 of 117 chat messages went to the dearest route.
 *
 * The questions' words are the prompt registry's since batch 1 (decision PRG38), so the label is
 * worked out from a view of the registry: an eval takes it on the seeds as deployed.
 */
import { questionWords } from "../ports/llm";
import type { RegistryView } from "./registry/snapshot";
import {
  combinedChatFrom,
  messageBundle,
  quickThresholds,
  routeOptions,
  triageQuestions,
} from "../turn/questions";
import { routeForOption } from "../turn/triage";
import { jsonValueSchema } from "./types";
import { digestOf } from "./version";

const routes = (wording: keyof typeof routeOptions) =>
  routeOptions[wording].map((value) => [value, routeForOption(wording, value)]);

/** The label of the questions this view words, worked out each time, so it cannot go stale. */
export function triageQuestionsDigest(prompts: RegistryView) {
  const measured = jsonValueSchema.parse(
    JSON.parse(
      JSON.stringify({
        // Each question's words as the wire reads them: registered text serialises to nothing.
        combined: triageQuestions(prompts).map(questionWords),
        oneJudgment: messageBundle(prompts, {
          crisis: true,
          age: true,
          stop: true,
        }).map(questionWords),
        routes: {
          combined: routes("combined"),
          oneJudgment: routes("oneJudgment"),
        },
        lines: {
          chatFrom: quickThresholds.chatFrom,
          routeFrom: quickThresholds.routeFrom,
          combinedChatFrom,
        },
      })
    )
  );
  return `tq-${digestOf(measured)}`;
}

/**
 * The label of the questions as deployed: `triageQuestionsDigest` over the seeds alone, which
 * `core/control-plane/tests/question-digest.test.ts` holds equal, so a seed's word cannot change
 * without this changing with it. A config check has no turn and no view, and core cannot read the
 * seeds itself (the layer law), so the doctor and the rule on database rows read a pass against
 * this. A registry row that rewords a triage question is measured (`measured: route`), so it
 * serves only with an eval pass keyed to its own digest (design 3.4).
 */
export const deployedTriageQuestions = "tq-b55bd05378dd1a43";
