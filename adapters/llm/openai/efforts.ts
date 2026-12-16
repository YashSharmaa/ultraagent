/**
 * The reasoning efforts each model takes, from OpenAI's own model pages (the text
 * models table, read 2026-11-10). GPT-6.1 Sol and GPT-6 Astra start at `low`: asked for
 * `none`, the API refuses the call outright (HTTP 400, `unsupported_value` on `reasoning.effort`),
 * which on 2026-11-12 failed every reply on the openai-best stack, its fallback never tried
 * (decision EQ77). A call goes with the effort its route names, or, where the model does not take
 * that one, the nearest it does, said as a degradation so the doctor and the traces show it. A
 * model not listed here is sent what the route says.
 */
import type { LlmRouteSpec } from "@core/control-plane/types";
import type { RouteIssue } from "@core/ports/common";
import type { TierDegradation } from "@core/ports/llm";
import { degradedIssues } from "@core/ports/llm-route/port";

type Effort = NonNullable<LlmRouteSpec["reasoning"]>;

/** Least to most, as the API orders them. */
const ladder = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly Effort[];
const fromLow = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly Effort[];
const toXhigh = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
] as const satisfies readonly Effort[];

const reasoningEfforts = {
  // Round l12 (L12): taken at `low` and up, as the tier below and Astra 6 are; neither was sent
  // `none` (the page reader's shape check, LO7, sent `low` to both).
  "gpt-6.2-astra": fromLow,
  "gpt-6.2-sol": fromLow,
  "gpt-6-astra": fromLow,
  "gpt-6.1-sol": fromLow,
  "gpt-6.1-terra": ladder,
  "gpt-6-luna": ladder,
  "gpt-6-sol": ladder,
  "gpt-5.6-sol": ladder,
  "gpt-5.6-terra": ladder,
  "gpt-5.6-luna": ladder,
  "gpt-5.5": toXhigh,
  "gpt-5.4-mini": toXhigh,
  "gpt-5.4-nano": toXhigh,
} as const satisfies Readonly<Record<string, readonly Effort[]>>;

function listed(
  table: Readonly<Record<string, readonly Effort[]>>,
  modelId: string
) {
  return Object.hasOwn(table, modelId) ? table[modelId] : undefined;
}

/** The efforts a model takes, where it is listed. */
export function effortsOf(modelId: string): readonly Effort[] | undefined {
  return listed(reasoningEfforts, modelId);
}

/**
 * The effort a call to this model goes with: the one asked for, or the nearest the model takes,
 * the next one up first, since a model that thinks a little more answers where one asked for too
 * little is refused.
 */
export function effortFor(
  modelId: string,
  asked: Effort | undefined
): Effort | undefined {
  const takes = effortsOf(modelId);
  if (asked === undefined || takes === undefined || takes.includes(asked)) {
    return asked;
  }
  const at = ladder.indexOf(asked);
  return (
    ladder.slice(at + 1).find((effort) => takes.includes(effort)) ??
    ladder
      .slice(0, at)
      .toReversed()
      .find((effort) => takes.includes(effort)) ??
    asked
  );
}

/** What a call to this model sends other than the route asked, if anything. */
export function effortDegradations(
  modelId: string,
  asked: Effort | undefined
): readonly TierDegradation[] {
  const sent = effortFor(modelId, asked);
  return asked === undefined || sent === undefined || sent === asked
    ? []
    : [{ setting: "reasoning", asked, sent }];
}

/** What this adapter would do with a route, for the doctor: each model it may call. */
export function checkOpenaiRoute(spec: LlmRouteSpec): readonly RouteIssue[] {
  const models = [
    spec.model,
    ...(spec.fallbacks ?? []),
    ...(spec.escalateTo === undefined ? [] : [spec.escalateTo]),
  ];
  return [...new Set(models)].flatMap((modelId) =>
    degradedIssues(modelId, effortDegradations(modelId, spec.reasoning))
  );
}
