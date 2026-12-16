/**
 * What a deep dive's plan asks them first (decision SXSY2-10): how many people will use it, the apps
 * it must work with, and what matters most, each asked only where their words leave it out and the
 * pick turns on it. Read on the decision layer from their own message and the plan, which is their
 * own words as code settled them, and nothing else, so nobody's words but theirs and ours reach it.
 * Pure: the caller asks, and reads the answers back here.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { ChannelId } from "../control-plane/types";
import type { DecideAnswer } from "../ports/llm";
import { yesFrom } from "../turn/chance";
import type { ResearchGrid } from "./grid/plan";

/** The questions a plan may ask, in the order they are asked, by their seeds. */
const scopeArtifacts = {
  team: "question/scope.team-size",
  tools: "question/scope.tools",
  priority: "question/scope.priority",
} as const;
export type ScopeAsk = keyof typeof scopeArtifacts;
const askOrder: readonly ScopeAsk[] = ["team", "tools", "priority"];
/** The seeds' question ids, as their answers come back. */
const askIds: Readonly<Record<ScopeAsk, string>> = {
  team: "asks_team_size",
  tools: "asks_tools",
  priority: "asks_priority",
};
/** At most this many are asked in one message: the first with its choices as buttons. */
const mostAsked = 2;

/**
 * The one reading (SXSY2-10): the request, its message and the plan as JSON beside the questions,
 * and how its answers are read. The caller adds the call's market, deadline and correlation.
 */
export function scopeReading(
  prompts: RegistryView,
  input: {
    readonly message: string;
    readonly grid: ResearchGrid;
    readonly channel?: ChannelId | undefined;
  }
) {
  const questions = askOrder.map((ask) =>
    asDecideQuestion(prompts.question(scopeArtifacts[ask]))
  );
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
                options: input.grid.options,
                items: input.grid.items.map(({ name }) => name),
              },
            }),
          },
        ],
      },
    ],
    questions,
    oneJudgment: questions,
    promptCacheKey: prompts.cacheKeyOf(
      "research-scope-v1",
      Object.values(scopeArtifacts)
    ),
  };
  /** What their words leave out and the pick turns on, at the seeds' lines, at most two. */
  const read = (answers: readonly DecideAnswer[]): readonly ScopeAsk[] =>
    askOrder
      .filter((ask) =>
        yesFrom(
          answers,
          askIds[ask],
          prompts.line(scopeArtifacts[ask], "askFrom")
        )
      )
      .slice(0, mostAsked);
  return { request, read };
}
