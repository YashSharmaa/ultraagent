/**
 * Whether a settled plan is what they asked (decisions SXSY2-12 and SXSY2-16), read on the decision
 * layer from their own message and the plan, which is their own words as code settled them, and
 * nothing else: an option they asked to compare that the plan leaves out, a thing they asked to
 * know about each option that it leaves out, or options that are places or things to buy, which
 * one worker compares side by side and shows as a card with their pictures (CBK3 to CBK5), where a
 * worker an option could make none. Settling keeps only what is theirs (`settleGrid`) and cannot
 * see what a planner left out without a word list; this reads it. A plan stands only where every
 * question comes back under its line: a reading that fails, comes late or leaves a question
 * unanswered is no plan, and the job runs as one worker's, as before. Pure: the caller asks, and
 * reads the answers back here.
 *
 * In the same reading, each thing to cover the planner gave, theirs and its own suggestions, is
 * read for whether it is a thing every option can be measured on, or what they want done with the
 * comparison (decision DDD1): the founder's "Decide, and give me the reasons" was planned as two
 * things to check each option for, "Decide" and "the reasons", and the made page had a table under
 * each. A word list cannot tell "the reasons" from "the rules", so the decision layer reads it, and
 * an entry it does not answer is no plan.
 *
 * Each answer counts only from an arm `armsCounted` lists for its question (decisions ARM1, RTD3):
 * the failover's reading of a left-out thing to know (`leaves_out_item`) is no reading, so a plan
 * read only by it is unread, and no plan.
 */
import { countedReading } from "../../control-plane/arms-counted";
import type { ArmsCounted } from "../../control-plane/arms-counted";
import { asDecideQuestion } from "../../control-plane/registry/snapshot";
import type { RegistryView } from "../../control-plane/registry/snapshot";
import type { ChannelId } from "../../control-plane/types";
import type { DecideRequest, DecideResult } from "../../ports/llm";
import { chanceOfYes } from "../../turn/chance";
import { draftEntries } from "./plan";
import type { PlanDraft } from "./plan";

/** The check's questions, in the order they are asked, by their seeds. */
const checkArtifacts = {
  option: "question/research.plan-option",
  item: "question/research.plan-item",
  pictured: "question/research.plan-pictured",
} as const;
type Check = keyof typeof checkArtifacts;
const checkOrder: readonly Check[] = ["option", "item", "pictured"];
/** The seeds' question ids, as their answers come back. */
const checkIds: Readonly<Record<Check, string>> = {
  option: "leaves_out_option",
  item: "leaves_out_item",
  pictured: "options_pictured",
};
/** Each seed's line, at or above which its yes stops the plan. */
const checkLines: Readonly<Record<Check, string>> = {
  option: "leavesOutFrom",
  item: "leavesOutFrom",
  pictured: "picturedFrom",
};

/** What the check came to: the plan holds, or why it is no plan. */
export type PlanCheck = "holds" | "left_out" | "pictured" | "unread";

/** Each entry's question, by its place (DDD1): `is_dimension_0` and on. */
const dimensionArtifact = "question/research.plan-dimension";
const dimensionPrefix = "is_dimension_";

/** The check, and for a plan that holds, whether each entry is a thing to measure (DDD1). */
export interface PlanReading {
  readonly check: PlanCheck;
  /** In `draftEntries`' order; empty unless the check holds. */
  readonly dimensions: readonly boolean[];
}

/**
 * The things the plan is checked as covering: theirs as code settled them, as before PBU1; and
 * the planner's suggestions, the list `gridOfDraft` builds from, only where they settled none and
 * the decision layer read clearly that their message names nothing to compare on
 * (`namesNothingReading`, PBU3). Sent with none there, the plan read as leaving out what they asked
 * (CMD15: 9 of 10 live checks of 2026-12-10). Sent wherever none settled, a thing they named that
 * the planner dropped read as covered by a suggestion that only sounds near it (the cold check of
 * PBU1: 4 of 11 readings bound with it missing); so anything short of that clear yes sends none.
 */
function coveredItems(draft: PlanDraft, namedNothing: boolean) {
  return draft.named.length === 0 && namedNothing
    ? draft.suggested
    : draft.named;
}

const namesNothingArtifact = "question/research.plan-names-nothing";

/**
 * Whether their message names nothing to compare the options on (PBU3), read on the decision layer
 * from their message and the options alone. Asked only where code settled none of their words as a
 * thing to cover and the planner suggested some. The question asks whether they named a thing,
 * and only its clear no, under the seed's line, from an arm `armsCounted` lists for it, lets the
 * plan be checked against the suggestions; a yes, an unsure, a failed or late call, or a
 * failover's answer is read as a thing they may have named. Pure.
 */
export function namesNothingReading(
  prompts: RegistryView,
  input: {
    readonly message: string;
    readonly options: readonly string[];
    readonly channel?: ChannelId | undefined;
    readonly armsCounted: ArmsCounted;
  }
) {
  const question = asDecideQuestion(prompts.question(namesNothingArtifact));
  const request = {
    route: "triage" as const,
    family: "message" as const,
    channel: input.channel,
    input: [
      {
        role: "user" as const,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              message: input.message.slice(0, 3000),
              options: input.options,
            }),
          },
        ],
      },
    ],
    questions: [question],
    oneJudgment: [question],
    promptCacheKey: prompts.cacheKeyOf("research-plan-names-nothing-v1", [
      namesNothingArtifact,
    ]),
  };
  /**
   * The reading: "nothing" on a clear no, "named" on any other chance from a counted arm, and
   * "unread" where no chance came back or an arm not counted answered, which says nothing either way.
   */
  const reading = ({
    answers,
    answeredBy,
  }: Pick<DecideResult, "answers" | "answeredBy">) => {
    const chance = chanceOfYes(answers.find(({ id }) => id === question.id));
    const line = countedReading(
      input.armsCounted,
      prompts,
      namesNothingArtifact,
      answeredBy
    )?.line("nothingBelow");
    if (chance === undefined || line === undefined) return "unread" as const;
    return chance < line ? ("nothing" as const) : ("named" as const);
  };
  const read = (result: Pick<DecideResult, "answers" | "answeredBy">) =>
    reading(result) === "nothing";
  return { request, read, reading };
}

/**
 * The names-nothing reading with one retry (PBU8), within `wholeMs` from its start: the first try
 * may take `firstMs`, and a try that fails, comes late or is answered by an arm not counted is
 * asked once more in what is left of `wholeMs`, so the person never waits longer than the reading
 * alone could take. A failure after the retry stays no clear no (false), so the check is sent as
 * before PBU1. `ask` makes one call that ends by `ms`. Twice in a row on Jev (2026-12-10, 20
 * derived probes) a failed call was 4 or 5 of the misses that kept such a plan from binding.
 */
export async function namesNothingOf(
  ask: (request: DecideRequest, ms: number) => Promise<DecideResult>,
  prompts: RegistryView,
  input: Parameters<typeof namesNothingReading>[1],
  time: {
    readonly firstMs: number;
    readonly wholeMs: number;
    readonly now: () => number;
  }
): Promise<boolean> {
  const { request, reading } = namesNothingReading(prompts, input);
  const startedAt = time.now();
  for (let tries = 0; tries < 2; tries += 1) {
    const left = time.wholeMs - (time.now() - startedAt);
    if (left <= 0) return false;
    let result: DecideResult;
    try {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- A retry waits on the try before it. */
      result = await ask(
        request,
        tries === 0 ? Math.min(time.firstMs, left) : left
      );
    } catch {
      continue;
    }
    const read = reading(result);
    if (read !== "unread") return read === "nothing";
  }
  return false;
}

/**
 * The one reading: their message and the plan as JSON beside the three questions, and how its
 * answers are read. The caller adds the call's market, deadline and correlation.
 */
export function planCheckReading(
  prompts: RegistryView,
  input: {
    readonly message: string;
    readonly draft: PlanDraft;
    readonly channel?: ChannelId | undefined;
    /** Which arms' answers count, by question (`armsCounted` in `config/settings.ts`). */
    readonly armsCounted: ArmsCounted;
    /** `namesNothingReading`'s clear yes; absent, a thing they may have named (PBU3). */
    readonly namedNothing?: boolean | undefined;
  }
) {
  const entries = draftEntries(input.draft);
  const questions = [
    ...checkOrder.map((check) =>
      asDecideQuestion(prompts.question(checkArtifacts[check]))
    ),
    ...entries.map((_, at) =>
      asDecideQuestion(
        prompts.question(dimensionArtifact, { number: at + 1 }),
        {
          id: `${dimensionPrefix}${String(at)}`,
        }
      )
    ),
  ];
  const request = {
    route: "triage" as const,
    family: "message" as const,
    channel: input.channel,
    input: [
      {
        role: "user" as const,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              message: input.message.slice(0, 3000),
              plan: {
                options: input.draft.options,
                items: coveredItems(
                  input.draft,
                  input.namedNothing === true
                ).map(({ name, columns }) =>
                  columns.length === 0 ? { name } : { name, columns }
                ),
              },
              entries,
            }),
          },
        ],
      },
    ],
    questions,
    oneJudgment: questions,
    promptCacheKey: prompts.cacheKeyOf("research-plan-check-v3", [
      ...Object.values(checkArtifacts),
      dimensionArtifact,
    ]),
  };
  /** Each question's line where the arm that answered counts for it, else none (ARM1). */
  const lineOf = (
    answeredBy: string | undefined,
    artifact: string,
    name: string
  ) =>
    countedReading(input.armsCounted, prompts, artifact, answeredBy)?.line(
      name
    );
  type Answered = Pick<DecideResult, "answers" | "answeredBy">;
  /** Holds only where every question came back under its line, from an arm that counts. */
  const checkOf = ({ answers, answeredBy }: Answered): PlanCheck => {
    const over = (check: Check) => {
      const chance = chanceOfYes(
        answers.find(({ id }) => id === checkIds[check])
      );
      const line = lineOf(answeredBy, checkArtifacts[check], checkLines[check]);
      return chance === undefined || line === undefined
        ? undefined
        : chance >= line;
    };
    const [option, item, pictured] = checkOrder.map(over);
    if (option === undefined || item === undefined || pictured === undefined) {
      return "unread";
    }
    if (pictured) return "pictured";
    return option || item ? "left_out" : "holds";
  };
  /**
   * The check, and each entry read as a thing to measure on the seed's line or not: an entry with
   * no answer leaves the whole plan unread, never a guess either way.
   */
  const read = (result: Answered): PlanReading => {
    const check = checkOf(result);
    if (check !== "holds") return { check, dimensions: [] };
    const line = lineOf(result.answeredBy, dimensionArtifact, "dimensionFrom");
    const dimensions = entries.map((_, at) => {
      const chance = chanceOfYes(
        result.answers.find(
          ({ id }) => id === `${dimensionPrefix}${String(at)}`
        )
      );
      return chance === undefined || line === undefined
        ? undefined
        : chance >= line;
    });
    return dimensions.every((dimension) => dimension !== undefined)
      ? { check, dimensions }
      : { check: "unread", dimensions: [] };
  };
  return { request, read };
}
