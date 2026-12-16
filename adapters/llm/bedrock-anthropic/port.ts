import { createAmazonBedrockAnthropic } from "@ai-sdk/amazon-bedrock/anthropic";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonValue, LlmRouteSpec } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, RouteIssue } from "@core/ports/common";
import type { LlmPort, TierDegradation } from "@core/ports/llm";
import { createRoutePort, degradedIssues } from "@core/ports/llm-route/port";
import type { RouteVendor } from "@core/ports/llm-route/model";
import { modelRefusal, regionUsable } from "./offerings";
import type { BedrockOffering } from "./offerings";
import { retentionGuard } from "./retention";
import { claudeTier, rejectsForcedTool } from "./tiers";
import { guardedFetch } from "./wire";

/**
 * Provider options a caller may set. It is a list of what is allowed, not of what
 * is banned, so an option a future SDK adds cannot carry an identity out by default.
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

/** What this offering would do with a route, for the doctor. */
export function checkBedrockRoute(
  offering: BedrockOffering,
  spec: LlmRouteSpec
): readonly RouteIssue[] {
  const models = [spec.model, ...(spec.fallbacks ?? [])];
  const refusals = models.flatMap((modelId): readonly RouteIssue[] => {
    const why = modelRefusal(offering, modelId);
    return why ? [{ kind: "refused", modelId, why }] : [];
  });
  const degradations = models.flatMap((modelId) =>
    degradedIssues(modelId, claudeTier(modelId, spec).degraded)
  );
  return [...refusals, ...degradations];
}

export function createBedrockAnthropicPort(
  deps: AdapterDeps,
  offering: BedrockOffering
): LlmPort {
  let provider: ReturnType<typeof createAmazonBedrockAnthropic> | undefined;

  const bedrock = () => {
    if (provider) return provider;
    const region = deps.env.AWS_REGION;
    const accessKeyId = deps.env.AWS_ACCESS_KEY_ID;
    const secretAccessKey = deps.env.AWS_SECRET_ACCESS_KEY;
    if (!accessKeyId || !secretAccessKey || !region) {
      throw new PortError(
        "bedrock.not_configured",
        "AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_REGION are required.",
        { retryable: true }
      );
    }
    if (!regionUsable(offering, region)) {
      throw new PortError(
        "bedrock.region_outside_offering",
        `AWS_REGION is outside ${offering.name}.`,
        { retryable: true }
      );
    }
    provider = createAmazonBedrockAnthropic({
      region,
      accessKeyId,
      secretAccessKey,
      // Each of these is explicit, or the SDK would read an ambient variable behind our
      // back: a bearer token, a session token, or an endpoint that sends this elsewhere.
      apiKey: "",
      sessionToken: "",
      baseURL: `https://bedrock-runtime.${region}.amazonaws.com`,
      fetch: guardedFetch({
        region,
        offering,
        egress: deps.fetch,
        retentionVerified: retentionGuard({
          region,
          accessKeyId,
          secretAccessKey,
          fetch: deps.fetch,
          now: deps.now,
        }),
      }),
    });
    return provider;
  };

  const vendor: RouteVendor = {
    open: (modelId) => bedrock()(modelId),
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
      const tier = claudeTier(modelId, spec, call.reasoning);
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
              })
            ),
          },
        },
        degraded,
      };
    },
    bindingOptions: ({ spec }) => {
      const tier = claudeTier(spec.model, spec);
      return {
        providerOptions: {
          anthropic: jsonObjectSchema.parse(
            withoutUnset({ thinking: tier.thinking, effort: tier.effort })
          ),
        },
      };
    },
  };

  return createRoutePort({
    deps,
    vendor: () => vendor,
    // Thinking counts against this, and a decision is one line of JSON.
    decideMaxOutputTokens: 2048,
  });
}
