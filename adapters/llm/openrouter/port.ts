import { createOpenAI } from "@ai-sdk/openai";
import type { OpenAIProvider } from "@ai-sdk/openai";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { DataHandling, JsonValue } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { LlmPort } from "@core/ports/llm";
import { createRoutePort } from "@core/ports/llm-route/port";
import type { RouteVendor } from "@core/ports/llm-route/model";
import { Charges } from "./charges";
import type { PriceChecks, RoutingChecks } from "./charges";
import { assertCarried, withPictureDetail } from "./content";
import { routingFor } from "./routing";
import { takesChatStyle } from "./style";
import { assertRouteFits, openrouterTier } from "./tiers";
import {
  apiBase,
  assertNotFailedMidStream,
  assertServedAsAsked,
  guardedFetch,
  saysOutOfCredit,
} from "./wire";

function requireKey(deps: AdapterDeps) {
  const key = deps.env.OPENROUTER_API_KEY;
  if (!key) {
    throw new PortError(
      "openrouter.missing_key",
      "OPENROUTER_API_KEY is not set.",
      { retryable: true }
    );
  }
  return key;
}

/**
 * Provider options a caller may set. It is a list of what is allowed, not of what is banned, so an
 * option a future SDK adds cannot carry an identity out by default.
 */
const callerOptions = ["parallelToolCalls", "strictJsonSchema"] as const;

/** Only what is set. A key holding undefined would still reach the SDK's option parser. */
function withoutUnset(values: Readonly<Record<string, JsonValue | undefined>>) {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  );
}

/**
 * A refusal, which OpenAI's models say in a field of its own and the SDK hands on as text: only
 * this raw chunk shows those words were a refusal (DEP2).
 */
const refusalChunkSchema = z.looseObject({
  choices: z
    .array(
      z.looseObject({
        delta: z.looseObject({ refusal: z.string().min(1) }),
      })
    )
    .min(1),
});

const refusedBodySchema = z.looseObject({
  choices: z.array(
    z.looseObject({
      message: z.looseObject({ refusal: z.string().nullish() }),
    })
  ),
});

/** What OpenRouter said about a call, checked before any of it is used (BV3, ORV2). */
function verified(value: JsonValue, modelId: string) {
  assertNotFailedMidStream(value);
  assertServedAsAsked(value, modelId, routingFor(modelId)?.only ?? []);
}

/**
 * An LLM port that also says how OpenRouter's own costs compared with the list (ORA4), and which
 * providers served its calls against each call's pin (LS8).
 */
export interface OpenrouterPort extends LlmPort {
  readonly priceChecks: () => PriceChecks;
  readonly routingChecks: () => RoutingChecks;
}

/**
 * Many models through OpenRouter's chat completions API, which speaks OpenAI's, so OpenAI's own
 * provider calls it with an explicit base URL and the wire guard as its fetch.
 */
export function createOpenrouterPort(
  handling: DataHandling,
  deps: AdapterDeps
): OpenrouterPort {
  const charges = new Charges();
  const egress = guardedFetch({ handling, egress: deps.fetch, charges });
  // Lazy, so creating the adapter reads and reaches nothing.
  let provider: OpenAIProvider | undefined;
  const openrouter = () =>
    (provider ??= createOpenAI({
      apiKey: requireKey(deps),
      // Explicit, or the SDK would read an ambient OPENAI_BASE_URL behind our back.
      baseURL: apiBase,
      name: "openrouter",
      fetch: egress,
    }));

  const vendor: RouteVendor = {
    open(modelId) {
      // Refused here too, before any provider exists, as the wire guard refuses it at the last hop.
      assertRouteFits(modelId, { model: modelId });
      return openrouter().chat(modelId);
    },
    prepare({ spec, modelId, call, promptCacheKey }) {
      assertRouteFits(modelId, spec);
      // A picture in a tool's result, or a file that is not a picture, goes to the next adapter.
      assertCarried(call.prompt);
      const given = jsonObjectSchema.parse(call.providerOptions?.openai ?? {});
      const kept = Object.fromEntries(
        callerOptions.flatMap((name) => {
          const value = given[name];
          return value === undefined ? [] : [[name, value] as const];
        })
      );
      const tier = openrouterTier(modelId, spec, {
        fromCall: call.reasoning,
        promptCacheKey,
      });
      return {
        call: {
          ...call,
          // A picture that names its detail is looked at that closely, as on OpenAI (MVQ4).
          prompt: withPictureDetail(call.prompt),
          // The effort goes out as this table says, never by the SDK's own mapping.
          reasoning: undefined,
          maxOutputTokens: tier.completionTokens
            ? undefined
            : call.maxOutputTokens,
          providerOptions: {
            openai: jsonObjectSchema.parse(
              withoutUnset({
                ...kept,
                // Every provider takes a system message; not every one takes a developer one.
                systemMessageMode: "system",
                reasoningEffort: tier.reasoningEffort,
                textVerbosity: tier.textVerbosity,
                maxCompletionTokens: tier.completionTokens
                  ? call.maxOutputTokens
                  : undefined,
              })
            ),
          },
        },
        degraded: tier.degraded,
      };
    },
    bindingOptions: ({ spec }) => {
      const tier = openrouterTier(spec.model, spec);
      return {
        providerOptions: {
          openai: jsonObjectSchema.parse(
            withoutUnset({
              systemMessageMode: "system",
              reasoningEffort: tier.reasoningEffort,
              textVerbosity: tier.textVerbosity,
            })
          ),
        },
      };
    },
    takesChatStyle,
    saysOutOfCredit,
    isRefusalChunk: (rawValue) =>
      refusalChunkSchema.safeParse(rawValue).success,
    // The first choice is the one the SDK reads.
    refusalWordsIn: (rawValue) =>
      refusalChunkSchema.safeParse(rawValue).data?.choices[0]?.delta.refusal,
    refusalsInBody(body) {
      const parsed = refusedBodySchema.safeParse(body);
      if (!parsed.success) return [];
      return parsed.data.choices.flatMap(({ message }) =>
        message.refusal ? [message.refusal] : []
      );
    },
    // OpenRouter's mid-stream error ends a stream as if nothing were wrong: it is a failure (BV3).
    // An answer as another model, or from a provider outside the pin, is never used (ORV2).
    verifyChunk: verified,
    verifyBody: verified,
  };

  const routes = createRoutePort({
    deps,
    vendor: () => vendor,
    // Reasoning counts against this, and a decision is one line of JSON.
    decideMaxOutputTokens: 2048,
  });

  /** The ledger hears what OpenRouter charged, where it said, and the list price otherwise. */
  const metered = (ctl: Ctl): Ctl =>
    ctl.account === undefined
      ? ctl
      : {
          ...ctl,
          account: (usage) => ctl.account?.(charges.settle(usage)),
        };

  return {
    decide: (request, ctl) => routes.decide(request, metered(ctl)),
    complete: (request, ctl) => routes.complete(request, metered(ctl)),
    runtimeModel: (request, ctl) => routes.runtimeModel(request, metered(ctl)),
    priceChecks: () => charges.checks(),
    routingChecks: () => charges.routing(),
  };
}
