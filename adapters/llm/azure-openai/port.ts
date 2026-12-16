import { createAzure } from "@ai-sdk/azure";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type {
  DataHandling,
  JsonObject,
  JsonValue,
  LlmRouteSpec,
} from "@core/control-plane/types";
import { PortError, withRequiredParams } from "@core/ports/common";
import type { AdapterDeps, RouteIssue } from "@core/ports/common";
import type { LlmPort, TierDegradation } from "@core/ports/llm";
import { createRoutePort, degradedIssues } from "@core/ports/llm-route/port";
import type { RouteVendor } from "@core/ports/llm-route/model";
import { endpointOrigin, offeringRefusal } from "./offerings";
import type { AzureOffering } from "./offerings";
import { guardedFetch } from "./wire";

/**
 * Provider options a caller may set. It is a list of what is allowed, not of what
 * is banned, so an option a future SDK adds cannot carry an identity out by default.
 */
const callerOptions = [
  "allowedTools",
  "include",
  "maxToolCalls",
  "parallelToolCalls",
  "strictJsonSchema",
] as const;

/** Only what is set. A key holding undefined would still reach the SDK's option parser. */
function withoutUnset(values: Readonly<Record<string, JsonValue | undefined>>) {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  );
}

function wireOptions(input: {
  readonly handling: DataHandling;
  readonly kept: Readonly<Record<string, JsonValue>>;
  readonly spec: LlmRouteSpec;
  readonly promptCacheKey: string | undefined;
}): JsonObject {
  const { kept, spec, promptCacheKey } = input;
  return withRequiredParams(
    input.handling,
    jsonObjectSchema.parse(
      withoutUnset({
        ...kept,
        reasoningSummary: null,
        // The SDK's capability table is keyed by model name. Stating these means a
        // model it has never heard of gets the same request as one it knows.
        systemMessageMode: "developer",
        forceReasoning: spec.reasoning === undefined ? undefined : true,
        reasoningEffort: spec.reasoning,
        textVerbosity: spec.verbosity,
        promptCacheKey,
      })
    )
  );
}

/**
 * Azure has no Fast or Ultrafast, and its Priority tier is not on an EU Data Zone or a
 * Regional deployment, so a route asking for a faster tier runs on the standard one.
 */
function degradationsOf(spec: LlmRouteSpec): readonly TierDegradation[] {
  return spec.serviceTier && spec.serviceTier !== "standard"
    ? [{ setting: "serviceTier", asked: spec.serviceTier, sent: "standard" }]
    : [];
}

/** What this offering would do with a route, for the doctor. */
export function checkAzureRoute(
  offering: AzureOffering,
  spec: LlmRouteSpec
): readonly RouteIssue[] {
  const refusals = [spec.model, ...(spec.fallbacks ?? [])].flatMap(
    (modelId): readonly RouteIssue[] => {
      const why = offeringRefusal(offering, modelId);
      return why ? [{ kind: "refused", modelId, why }] : [];
    }
  );
  return [...refusals, ...degradedIssues(spec.model, degradationsOf(spec))];
}

const refusalChunkSchema = z.looseObject({
  type: z.enum(["response.refusal.delta", "response.refusal.done"]),
});

/** The one refusal event whose words the SDK hands on as a text delta (DEP2). */
const refusalDeltaSchema = z.looseObject({
  type: z.literal("response.refusal.delta"),
  delta: z.string(),
});

const refusedBodySchema = z.looseObject({
  output: z.array(
    z.looseObject({
      content: z
        .array(
          z.looseObject({
            type: z.string(),
            refusal: z.string().optional(),
          })
        )
        .optional(),
    })
  ),
});

export function createAzureOpenaiPort(
  handling: DataHandling,
  deps: AdapterDeps,
  offering: AzureOffering
): LlmPort {
  const egress = guardedFetch(handling, deps.fetch, (modelId) =>
    offeringRefusal(offering, modelId)
  );
  let provider: ReturnType<typeof createAzure> | undefined;

  const azure = () => {
    if (provider) return provider;
    const apiKey = deps.env.AZURE_OPENAI_API_KEY;
    const origin = endpointOrigin(deps.env.AZURE_OPENAI_ENDPOINT ?? "");
    if (!apiKey || !origin) {
      throw new PortError(
        "azure.not_configured",
        "AZURE_OPENAI_API_KEY and an Azure AZURE_OPENAI_ENDPOINT are required.",
        { retryable: true }
      );
    }
    provider = createAzure({
      apiKey,
      // Explicit, or the SDK would read an ambient resource name behind our back.
      baseURL: `${origin}/openai`,
      fetch: egress,
    });
    return provider;
  };

  const vendor: RouteVendor = {
    open: (modelId) => azure().responses(modelId),
    // See `llm.billing`.
    saysOutOfCredit: (responseBody) =>
      /insufficient_quota|exceeded your current quota/iu.test(responseBody),
    prepare({ spec, call, promptCacheKey }) {
      const given = jsonObjectSchema.parse(
        call.providerOptions?.azure ?? call.providerOptions?.openai ?? {}
      );
      const kept = Object.fromEntries(
        callerOptions.flatMap((name) => {
          const value = given[name];
          return value === undefined ? [] : [[name, value] as const];
        })
      );
      return {
        call: {
          ...call,
          reasoning: spec.reasoning ?? call.reasoning,
          providerOptions: {
            azure: wireOptions({ handling, kept, spec, promptCacheKey }),
          },
        },
        degraded: degradationsOf(spec),
      };
    },
    bindingOptions: ({ spec, promptCacheKey }) => ({
      providerOptions: {
        azure: wireOptions({ handling, kept: {}, spec, promptCacheKey }),
      },
    }),
    isRefusalChunk: (rawValue) =>
      refusalChunkSchema.safeParse(rawValue).success,
    refusalWordsIn: (rawValue) =>
      refusalDeltaSchema.safeParse(rawValue).data?.delta,
    refusalsInBody(body) {
      const parsed = refusedBodySchema.safeParse(body);
      if (!parsed.success) return [];
      return parsed.data.output.flatMap((item) =>
        (item.content ?? []).flatMap((part) =>
          part.type === "refusal" ? [part.refusal ?? ""] : []
        )
      );
    },
  };

  return createRoutePort({ deps, vendor: () => vendor });
}
