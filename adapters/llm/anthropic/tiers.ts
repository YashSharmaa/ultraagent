/**
 * What a route's tier means on Claude. The levels are named the same, and one of them is
 * not there on every model: reasoning none cannot be honoured where thinking cannot be
 * turned off, and nothing on Claude takes a verbosity. What is sent instead is stated
 * here, so it reaches the turn's trace and the doctor rather than vanishing.
 * Model rules from the Claude docs, read 2026-11-04, and the Claude API reference (cached
 * 2026-10-06) for Opus 5 and fast mode (EQ61). Fast mode is the Claude API's alone, so only
 * the direct adapter asks for it.
 */
import type { LlmRouteSpec } from "@core/control-plane/types";
import type { TierDegradation } from "@core/ports/llm";

type ThinkingOption =
  | { readonly type: "adaptive" }
  | { readonly type: "disabled" }
  | { readonly type: "between_tools" };

interface ClaudeTier {
  readonly thinking?: ThinkingOption;
  readonly effort?: string;
  /** Fast mode, where the route asks for it and the model has it (Claude API only). */
  readonly speed?: "fast";
  readonly degraded: readonly TierDegradation[];
}

type Family = "opus" | "opus5" | "sonnet" | "haiku" | "other";

function familyOf(modelId: string): Family {
  if (modelId.includes("claude-opus-5-5")) return "opus";
  // Opus 5, the challenger in the model gate (EQ12): `claude-opus-5` with nothing after it.
  if (modelId.endsWith("claude-opus-5")) return "opus5";
  if (modelId.includes("claude-sonnet-5-5")) return "sonnet";
  if (modelId.includes("claude-haiku-5-5")) return "haiku";
  return "other";
}

/**
 * Fast mode runs the same model at up to 2.5 times the output speed, on Opus 5.5 and Opus 5 only,
 * and on the Claude API only: `speed: fast` with its beta, at twice the price (plan 6.1, EQ61).
 */
function hasFastMode(modelId: string) {
  const family = familyOf(modelId);
  return family === "opus" || family === "opus5";
}

const levels: ReadonlySet<string> = new Set([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** A call's own level counts only when the route does not state one. */
function askedLevel(spec: LlmRouteSpec, fromCall: string | undefined) {
  const level = spec.reasoning ?? fromCall;
  return level && levels.has(level) ? level : undefined;
}

function reasoningTier(
  modelId: string,
  level: string | undefined
): Omit<ClaudeTier, "degraded"> & {
  readonly degraded?: TierDegradation;
} {
  if (level === undefined) return {};
  if (level !== "none")
    return { thinking: { type: "adaptive" }, effort: level };
  switch (familyOf(modelId)) {
    case "haiku":
      return { thinking: { type: "disabled" }, effort: "low" };
    // Thinking off is taken at effort high or below. Two known faults come with it, a tool call
    // written into the text and a leaked thinking tag, which is one more reason it stays on the
    // tool-free `reply` (plan 6.1); the voice layer strips a leaked block and the gate checks.
    case "opus5":
      return { thinking: { type: "disabled" }, effort: "low" };
    // The lowest this model has. Turning thinking off is a 400 here, so none is not on offer.
    case "sonnet":
      return {
        thinking: { type: "between_tools" },
        effort: "low",
        degraded: {
          setting: "reasoning",
          asked: "none",
          sent: "between_tools",
        },
      };
    default:
      return {
        thinking: { type: "adaptive" },
        effort: "low",
        degraded: { setting: "reasoning", asked: "none", sent: "low" },
      };
  }
}

export function claudeTier(
  modelId: string,
  spec: LlmRouteSpec,
  fromCall?: string,
  where: { readonly fastMode?: boolean } = {}
): ClaudeTier {
  const { degraded, ...reasoning } = reasoningTier(
    modelId,
    askedLevel(spec, fromCall)
  );
  const fast =
    where.fastMode === true &&
    spec.serviceTier === "fast" &&
    hasFastMode(modelId);
  const tier: ClaudeTier = {
    ...reasoning,
    degraded: [
      ...(degraded ? [degraded] : []),
      ...(spec.verbosity
        ? [
            {
              setting: "verbosity" as const,
              asked: spec.verbosity,
              sent: "not sent",
            },
          ]
        : []),
      ...(spec.serviceTier && spec.serviceTier !== "standard" && !fast
        ? [
            {
              setting: "serviceTier" as const,
              asked: spec.serviceTier,
              sent: "standard",
            },
          ]
        : []),
    ],
  };
  return fast ? { ...tier, speed: "fast" } : tier;
}

/** Haiku takes a forced tool. The models that think whatever you say reject it with a 400. */
export function rejectsForcedTool(modelId: string) {
  return familyOf(modelId) !== "haiku";
}
