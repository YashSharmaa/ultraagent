/**
 * What only direct OpenAI needs from the shared route model: the provider options that
 * must be on every Responses call, how a refusal looks, and which hosted tool a search
 * adapter's declaration covers. Budgets, retries, the sentinel and the admission gate live
 * in `core/ports/llm-route`, because every LLM vendor gets the same behaviour.
 */
import type { OpenAIProvider } from "@ai-sdk/openai";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type {
  JsonObject,
  JsonValue,
  LlmRouteSpec,
} from "@core/control-plane/types";
import type { RouteVendor } from "@core/ports/llm-route/model";
import { effortDegradations, effortFor } from "./efforts";
import { withImageDetail } from "./image-detail";

export type ResponsesModel = ReturnType<OpenAIProvider["responses"]>;
export type ModelCallOptions = Parameters<ResponsesModel["doStream"]>[0];
type StreamResult = Awaited<ReturnType<ResponsesModel["doStream"]>>;
export type StreamPart =
  StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;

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

/**
 * Explicit mode with no breakpoint, for a call nothing reads again (a summary, decision CS2): the
 * vendor's guide says such a call neither uses the cache nor writes to it. Implicit mode, the
 * default, writes almost every token it does not read, at 1.25 times the input price.
 */
const writesNothing = { mode: "explicit" } as const;

function wireProviderOptions(input: {
  readonly kept: Readonly<Record<string, JsonValue>>;
  readonly spec: LlmRouteSpec;
  readonly promptCacheKey: string | undefined;
  readonly cacheWrites?: "none" | undefined;
}): JsonObject {
  const { kept, spec, promptCacheKey } = input;
  return jsonObjectSchema.parse(
    withoutUnset({
      ...kept,
      store: false,
      reasoningSummary: null,
      // The SDK's capability table is keyed by model name. Stating these means a
      // model it has never heard of gets the same request as one it knows.
      systemMessageMode: "developer",
      forceReasoning: spec.reasoning === undefined ? undefined : true,
      reasoningEffort: spec.reasoning,
      textVerbosity: spec.verbosity,
      serviceTier:
        spec.serviceTier === "standard" ? undefined : spec.serviceTier,
      promptCacheKey,
      promptCacheOptions:
        input.cacheWrites === "none" ? writesNothing : undefined,
    })
  );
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

/** What this vendor says when an account has nothing left. See `llm.billing`. */
const outOfCredit =
  /insufficient_quota|billing_hard_limit|billing_not_active|credit_balance|exceeded your current quota/iu;

export const saysOutOfCredit = (responseBody: string) =>
  outOfCredit.test(responseBody);

/**
 * A setting this model does not take, as the API says it: `unsupported_value` (or an unsupported
 * parameter) on the reasoning effort, the verbosity or the service tier, which another model on
 * the route may take (decision EQ77). Anything else refused stays a refusal.
 */
const refusedSettingSchema = z.looseObject({
  error: z.looseObject({
    code: z.enum(["unsupported_value", "unsupported_parameter"]),
    param: z.enum([
      "reasoning.effort",
      "reasoning",
      "text.verbosity",
      "service_tier",
    ]),
  }),
});

function refusesSetting(responseBody: string) {
  try {
    return refusedSettingSchema.safeParse(JSON.parse(responseBody)).success;
  } catch {
    return false;
  }
}

export function openaiVendor(provider: OpenAIProvider): RouteVendor {
  return {
    open: (modelId) => provider.responses(modelId),
    prepare({ spec, modelId, call, promptCacheKey, cacheWrites }) {
      const given = jsonObjectSchema.parse(call.providerOptions?.openai ?? {});
      const kept = Object.fromEntries(
        callerOptions.flatMap((name) => {
          const value = given[name];
          return value === undefined ? [] : [[name, value] as const];
        })
      );
      // The effort this model takes, which is the route's unless the model refuses that one (EQ77).
      const sent = { ...spec, reasoning: effortFor(modelId, spec.reasoning) };
      return {
        call: {
          ...call,
          // A picture that names its detail is looked at that closely (MVQ4).
          prompt: withImageDetail(call.prompt),
          reasoning: sent.reasoning ?? call.reasoning,
          providerOptions: {
            openai: wireProviderOptions({
              kept,
              spec: sent,
              promptCacheKey,
              cacheWrites,
            }),
          },
        },
        // Direct OpenAI honours every setting a route can name, but an effort a model refuses.
        degraded: effortDegradations(modelId, spec.reasoning),
      };
    },
    bindingOptions: ({ spec, promptCacheKey }) => ({
      providerOptions: {
        openai: wireProviderOptions({
          kept: {},
          spec: { ...spec, reasoning: effortFor(spec.model, spec.reasoning) },
          promptCacheKey,
        }),
      },
    }),
    saysOutOfCredit,
    refusesSetting,
    // The SDK says a refusal's words as text: only the raw events show they were a refusal.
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
    // Every tool stays on the wire and only these may be called, one of them required: the
    // Responses API's `allowed_tools`, which keeps the cached prefix (decision LQC4).
    allowsOnly: (call, names) => ({
      ...call,
      providerOptions: {
        ...call.providerOptions,
        openai: {
          ...jsonObjectSchema.parse(call.providerOptions?.openai ?? {}),
          allowedTools: { toolNames: [...names], mode: "required" },
        },
      },
    }),
    hostedTool: (id, name) =>
      id === "openai.web_search" || id === "openai.web_search_preview"
        ? { name, servedBy: "openai-web-search", port: "search" }
        : { name },
  };
}
