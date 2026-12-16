/**
 * What a route's tier means on OpenRouter (decision ORA6). Every setting a route can name is either
 * sent under OpenRouter's documented name for it, or said as a degradation, so it reaches the
 * turn's trace and the doctor and never vanishes:
 * - reasoning goes out as `reasoning_effort`, which every zero-retention endpoint of every listed
 *   model takes: the effort asked, or, where the model does not take that one, the nearest it does,
 *   the next one up first;
 * - verbosity goes out as `verbosity` on OpenAI's own models alone. No open model's endpoints take
 *   it, and on Claude OpenRouter turns it into Anthropic's effort, which is not what it means here;
 * - a service tier is never sent: OpenRouter serves `fast`, `flex` and the rest from endpoints of
 *   their own, at prices this adapter's table does not hold, so the call goes at the standard tier;
 * - a prompt cache key is never sent: it ties calls together (ORA2), and OpenRouter's sticky routing
 *   keeps a prefix warm without it, keyed on the opening messages (measured on OpenAI's models on
 *   Azure, decision ORF7); Claude caches at the breakpoint the wire guard writes (LS7).
 * Jev stays the model for quick decisions (founder decisions, 2026-11-08): no stack asks this
 * adapter a quick question.
 */
import type { LlmRouteSpec } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { RouteIssue } from "@core/ports/common";
import type { TierDegradation } from "@core/ports/llm";
import { degradedIssues } from "@core/ports/llm-route/port";
import { modelFacts, modelRefusal } from "./models";

type Effort = NonNullable<LlmRouteSpec["reasoning"]>;

/** Least to most, as OpenRouter orders them. */
const ladder = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly Effort[];

const isEffort = (value: string | undefined): value is Effort =>
  ladder.some((effort) => effort === value);

/** The effort asked, or the nearest this model takes, the next one up first. */
function effortFor(takes: readonly Effort[], asked: Effort): Effort {
  if (takes.includes(asked)) return asked;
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

interface OpenrouterTier {
  readonly reasoningEffort?: Effort | undefined;
  readonly textVerbosity?: LlmRouteSpec["verbosity"];
  /** The output cap goes out as `max_completion_tokens`, the only name this model's endpoints take. */
  readonly completionTokens: boolean;
  readonly degraded: readonly TierDegradation[];
}

/**
 * What a call to this model sends for the route's tier, and what it could not. A call's own level
 * counts only when the route does not state one.
 */
export function openrouterTier(
  modelId: string,
  spec: LlmRouteSpec,
  options: {
    readonly fromCall?: string | undefined;
    readonly promptCacheKey?: string | undefined;
  } = {}
): OpenrouterTier {
  const facts = modelFacts(modelId);
  const degraded: TierDegradation[] = [];
  const asked =
    spec.reasoning ??
    (isEffort(options.fromCall) ? options.fromCall : undefined);
  const reasoningEffort =
    asked === undefined || facts === undefined
      ? asked
      : effortFor(facts.efforts, asked);
  if (asked !== undefined && reasoningEffort !== asked) {
    degraded.push({
      setting: "reasoning",
      asked,
      sent: reasoningEffort ?? "not sent",
    });
  }
  const textVerbosity = facts?.verbosity === true ? spec.verbosity : undefined;
  if (spec.verbosity !== undefined && textVerbosity === undefined) {
    degraded.push({
      setting: "verbosity",
      asked: spec.verbosity,
      sent: "not sent",
    });
  }
  if (spec.serviceTier !== undefined && spec.serviceTier !== "standard") {
    degraded.push({
      setting: "serviceTier",
      asked: spec.serviceTier,
      sent: "standard",
    });
  }
  // The key itself is never written down: only that one was asked for.
  if (options.promptCacheKey !== undefined) {
    degraded.push({
      setting: "promptCacheKey",
      asked: "set",
      sent: "not sent",
    });
  }
  return {
    reasoningEffort,
    textVerbosity,
    completionTokens: facts?.completionTokens === true,
    degraded,
  };
}

/** Why this route cannot go to this model at all, or nothing when it can. */
function routeRefusal(modelId: string, spec: LlmRouteSpec) {
  const why = modelRefusal(modelId);
  if (why !== undefined) return why;
  const window = spec.contextWindowTokens;
  const takes = modelFacts(modelId)?.contextTokens;
  return window !== undefined && takes !== undefined && window > takes
    ? `"${modelId}" holds ${String(takes)} tokens of context, and the route counts on ${String(window)}, so a long conversation would overflow it before it was compacted.`
    : undefined;
}

/** Thrown before anything is sent, for a model or a window this adapter will not use. */
export function assertRouteFits(modelId: string, spec: LlmRouteSpec) {
  const why = routeRefusal(modelId, spec);
  if (why !== undefined) {
    throw new PortError("openrouter.model_refused", why);
  }
}

/** What this adapter would do with a route, for the doctor: each model it may call. */
export function checkOpenrouterRoute(
  spec: LlmRouteSpec
): readonly RouteIssue[] {
  const models = [
    ...new Set([
      spec.model,
      ...(spec.fallbacks ?? []),
      ...(spec.escalateTo === undefined ? [] : [spec.escalateTo]),
    ]),
  ];
  return models.flatMap((modelId): readonly RouteIssue[] => {
    const why = routeRefusal(modelId, spec);
    return why === undefined
      ? degradedIssues(modelId, openrouterTier(modelId, spec).degraded)
      : [{ kind: "refused", modelId, why }];
  });
}
