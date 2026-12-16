import { createAnthropic } from "@ai-sdk/anthropic";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonValue, LlmRouteSpec } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, RouteIssue } from "@core/ports/common";
import type { LlmPort, TierDegradation } from "@core/ports/llm";
import { createRoutePort, degradedIssues } from "@core/ports/llm-route/port";
import type { RouteVendor } from "@core/ports/llm-route/model";
import { claudeTier, rejectsForcedTool } from "./tiers";
import {
  assertNotRefused,
  assertRanWhereAsked,
  guardedFetch,
  inferenceGeo,
} from "./wire";

const apiBase = "https://api.anthropic.com/v1";

/**
 * Provider options a caller may set. It is a list of what is allowed, not of what
 * is banned, so an option a future SDK adds cannot carry an identity out by default.
 * The framework puts `metadata.userId` here, and that one stays home.
 */
const callerOptions = [
  "cacheControl",
  "disableParallelToolUse",
  "sendReasoning",
  "toolStreaming",
] as const;

/** Only what is set. A key holding undefined would still reach the SDK's option parser. */
function withoutUnset(values: Readonly<Record<string, JsonValue | undefined>>) {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  );
}

/** Fast mode is the Claude API's, so this adapter alone may send it (EQ61). */
const direct = { fastMode: true } as const;

/** What this adapter would do with a route, for the doctor. */
export function checkAnthropicRoute(spec: LlmRouteSpec): readonly RouteIssue[] {
  return [spec.model, ...(spec.fallbacks ?? [])].flatMap((modelId) =>
    degradedIssues(
      modelId,
      claudeTier(modelId, spec, undefined, direct).degraded
    )
  );
}

/**
 * Where the vendor ran a call, and whether it declined it. A `refusal` stop is a failure, never an
 * empty or half-written reply, even after some text (EQ61).
 */
function verified(value: JsonValue) {
  assertRanWhereAsked(value);
  assertNotRefused(value);
}

export function createAnthropicPort(deps: AdapterDeps): LlmPort {
  const egress = guardedFetch(deps.fetch);
  let provider: ReturnType<typeof createAnthropic> | undefined;

  const anthropic = () => {
    if (provider) return provider;
    const apiKey = deps.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new PortError(
        "anthropic.missing_key",
        "ANTHROPIC_API_KEY is not set.",
        { retryable: true }
      );
    }
    provider = createAnthropic({
      apiKey,
      // Explicit, or the SDK would read an ambient ANTHROPIC_BASE_URL behind our back.
      baseURL: apiBase,
      fetch: egress,
    });
    return provider;
  };

  const vendor: RouteVendor = {
    open: (modelId) => anthropic().messages(modelId),
    // It says this on a 400. See `llm.billing`.
    saysOutOfCredit: (responseBody) => /credit balance/iu.test(responseBody),
    prepare({ spec, modelId, call }) {
      const given = jsonObjectSchema.parse(
        call.providerOptions?.anthropic ?? {}
      );
      const kept = Object.fromEntries(
        callerOptions.flatMap((name) => {
          const value = given[name];
          return value === undefined ? [] : [[name, value] as const];
        })
      );
      const tier = claudeTier(modelId, spec, call.reasoning, direct);
      const forced =
        (call.toolChoice?.type === "required" ||
          call.toolChoice?.type === "tool") &&
        rejectsForcedTool(modelId)
          ? call.toolChoice
          : undefined;
      const degraded: readonly TierDegradation[] = forced
        ? [
            ...tier.degraded,
            { setting: "toolChoice", asked: forced.type, sent: "auto" },
          ]
        : tier.degraded;
      return {
        call: {
          ...call,
          // The vendor's own terms, set below. The SDK's mapping would add a summary.
          reasoning: undefined,
          toolChoice: forced ? { type: "auto" } : call.toolChoice,
          providerOptions: {
            anthropic: jsonObjectSchema.parse(
              withoutUnset({
                ...kept,
                thinking: tier.thinking,
                effort: tier.effort,
                speed: tier.speed,
                inferenceGeo,
              })
            ),
          },
        },
        degraded,
      };
    },
    bindingOptions: ({ spec }) => {
      const tier = claudeTier(spec.model, spec, undefined, direct);
      return {
        providerOptions: {
          anthropic: jsonObjectSchema.parse(
            withoutUnset({
              thinking: tier.thinking,
              effort: tier.effort,
              speed: tier.speed,
              inferenceGeo,
            })
          ),
        },
      };
    },
    verifyChunk: verified,
    verifyBody: verified,
  };

  return createRoutePort({
    deps,
    vendor: () => vendor,
    // Thinking counts against this, and a decision is one line of JSON.
    decideMaxOutputTokens: 2048,
  });
}
