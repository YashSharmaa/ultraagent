/**
 * The pick across a planned comparison's options (decision SXSY2-8), asked as the judge asks: one
 * choice among the options that have a stood fact naming them, from what they asked and those
 * facts alone, and the item it turned on, each a literal question whose words are the registry's.
 * The pick is a judgment, so it is asked here and never stands on its own: the reason said beside it
 * is the stood facts that name it (`gridLead`), and an answer under the seed's line, "none", or no
 * answer is no pick. Pure apart from the port it is handed; a failed call throws for its caller.
 *
 * A pick may hold only under a condition (decision DDD5): the founder's "Decide, and give me the
 * reasons" had facts that backed Product Hunt first only where people can try the product the
 * moment they land, and none was named. The same reading says whether the pick holds as the facts
 * stand or turns on one numbered stood fact, which is then said beside it in its own words: a
 * condition is never words of the model's.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { Ctl } from "../ports/common";
import type { LlmPort } from "../ports/llm";
import { coverList } from "../research/grid/plan";
import type { ResearchGrid } from "../research/grid/plan";
import type { GridPick } from "../research/grid/tables";
import { chanceOfChosen } from "../turn/chance";
import { pickInput } from "./questions";

const pickArtifact = "question/research.pick";
const turnsOnArtifact = "question/research.pick-item";
const conditionArtifact = "question/research.pick-condition";

/** Which option fits what they asked, and the item it turned on, or no pick. */
export async function pickAcross(
  llm: LlmPort,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly grid: ResearchGrid;
    /** Each option's facts that stood, in the plan's order. */
    readonly facts: readonly (readonly string[])[];
    /** The options a stood fact names, by their place: the only ones that may be picked. */
    readonly pickable: readonly number[];
  }
): Promise<GridPick | undefined> {
  if (input.pickable.length === 0) return undefined;
  // Every fact read for the pick, numbered once across the options as `pickInput` numbers them.
  const factCount = input.facts.reduce((sum, facts) => sum + facts.length, 0);
  const questions = [
    asDecideQuestion(
      prompts.question(
        pickArtifact,
        undefined,
        input.pickable.map((at) => ({
          value: `option_${String(at + 1)}`,
          values: { number: at + 1 },
        }))
      )
    ),
    ...(input.grid.items.length < 2
      ? []
      : [
          asDecideQuestion(
            prompts.question(
              turnsOnArtifact,
              undefined,
              input.grid.items.map((_, at) => ({
                value: `item_${String(at + 1)}`,
                values: { number: at + 1 },
              }))
            )
          ),
        ]),
    ...(factCount === 0
      ? []
      : [
          asDecideQuestion(
            prompts.question(
              conditionArtifact,
              undefined,
              Array.from({ length: factCount }, (_, at) => ({
                value: `fact_${String(at + 1)}`,
                values: { number: at + 1 },
              }))
            )
          ),
        ]),
  ];
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      input: pickInput(prompts, {
        request: input.request,
        cover: coverList(input.grid),
        options: input.grid.options.map((name, at) => ({
          name,
          facts: input.facts[at] ?? [],
        })),
      }),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("research-pick-v2", [
        pickArtifact,
        turnsOnArtifact,
        conditionArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  const picked = result.answers.find(({ id }) => id === "pick");
  const chance = chanceOfChosen(picked);
  const option = /^option_(\d)$/u.exec(String(picked?.value ?? ""))?.[1];
  if (
    option === undefined ||
    chance === undefined ||
    chance < prompts.line(pickArtifact, "pickFrom") ||
    !input.pickable.includes(Number(option) - 1)
  ) {
    return undefined;
  }
  const turnedOn = /^item_(\d)$/u.exec(
    String(result.answers.find(({ id }) => id === "turns_on")?.value ?? "")
  )?.[1];
  // The fact the pick turns on, only on the reading's clear choice of one (DDD5); unsure, or
  // `outright`, it is said as it stands.
  const held = result.answers.find(({ id }) => id === "holds_on");
  const heldChance = chanceOfChosen(held);
  const fact = /^fact_(\d+)$/u.exec(String(held?.value ?? ""))?.[1];
  const condition =
    fact === undefined ||
    heldChance === undefined ||
    heldChance < prompts.line(conditionArtifact, "conditionFrom") ||
    Number(fact) < 1 ||
    Number(fact) > factCount
      ? undefined
      : Number(fact) - 1;
  return {
    option: Number(option) - 1,
    item: turnedOn === undefined ? undefined : Number(turnedOn) - 1,
    condition,
  };
}
