/**
 * Who may serve each model, and at what precision (decision LS6). Read on 2026-11-13 from
 * OpenRouter's public list of zero-retention endpoints (`/api/v1/endpoints/zdr`, 1,099 endpoints),
 * each model's endpoints that are not Safety Retention:
 *
 * - **Pinned.** `only` names the providers that served the model then, at a precision this table
 *   allows, by OpenRouter's provider slug. A provider that joins the model's list later serves
 *   nothing until the list is read again, so a new host in a country nobody checked, or at a
 *   precision nobody checked, never takes a call by default.
 * - **Fallbacks inside the pin.** Every call says `allow_fallbacks: true` (decision BM2): when one
 *   endpoint fails, OpenRouter moves the call to another that passes every filter the call carries,
 *   the pin, zero retention and no data collection among them, and never to one outside them. It
 *   is OpenRouter's own default, written so the bytes on the wire say it. Claude's pin was read
 *   again on 2026-11-14 (1,108 zero-retention endpoints): Opus 5.5 and Sonnet 5.5 each have six,
 *   on Amazon Bedrock (plain, us-east-1, eu-west-1) and Google Vertex (global, us, europe), none
 *   Safety Retention. Anthropic's own endpoints, Azure's and Claude Platform on AWS serve Opus 5.5
 *   too, and none is on the zero-retention list, so none is pinned.
 * - **Precision.** An open model is served at the precision its maker serves or publishes it at,
 *   or finer, or at one its host does not state (`unknown`, which first-party clouds and several
 *   large hosts report): gpt-oss ships four-bit expert weights (MXFP4) and Moonshot serves Kimi at
 *   MXFP4, so four-bit is their own precision; Z.AI serves GLM at FP8, and DeepSeek and Qwen are
 *   held to FP8 and finer. A host's four-bit copy of a model made at eight bits is left out. Claude
 *   and GPT run on their makers' clouds only, where no precision is stated or needed.
 * - **Parameters.** `partialTools` is true where not every pinned endpoint takes both `tools` and
 *   `tool_choice` (gpt-oss and GLM, as the OpenRouter round's verifier found): a call that carries
 *   tools then asks `require_parameters`, so it never lands on an endpoint that would drop its
 *   tools. `neverTakes` lists what no pinned endpoint takes; a route's call never carries one
 *   (`tiers.ts` says it as a degradation), and the wire guard refuses one before the network,
 *   since with `require_parameters` it would leave no endpoint at all.
 *
 * Read again weekly with the model list (ORA3), or when a call is refused for a pin nothing serves.
 */

import type { JsonValue } from "@core/control-plane/types";

/** OpenRouter's names for what a call may carry, as `wire.ts` sends them. */
const routedParameters = [
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "stop",
  "seed",
  "response_format",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "reasoning_effort",
  "verbosity",
] as const;
type RoutedParameter = (typeof routedParameters)[number];

/** OpenRouter's quantization names, from its OpenAPI document's `Quantization` (2026-11-13). */
type Quantization =
  | "int4"
  | "int8"
  | "fp4"
  | "mxfp4"
  | "nvfp4"
  | "fp6"
  | "fp8"
  | "mxfp8"
  | "fp16"
  | "bf16"
  | "fp32"
  | "unknown";

export interface ModelRouting {
  /** Provider slugs that may serve it. */
  readonly only: readonly string[];
  /** Precisions it may be served at. Absent on a maker's own cloud. */
  readonly quantizations?: readonly Quantization[] | undefined;
  /** Not every pinned endpoint takes tools and tool choice: a call with tools asks for both. */
  readonly partialTools: boolean;
  /** What no pinned endpoint takes. */
  readonly neverTakes: readonly RoutedParameter[];
  /**
   * Its family caches a prompt only where a call asks (Anthropic's): a call carries OpenRouter's
   * automatic breakpoint at the five-minute life, never the hour (decision LS7).
   */
  readonly cachesWhenAsked?: true | undefined;
  /** Zero-retention endpoints that were not Safety Retention, and how many of them it is pinned to. */
  readonly endpoints: { readonly listed: number; readonly pinned: number };
}

/** Four-bit and finer, for a model its maker ships or serves at four bits. */
const fourBitAndFiner = [
  "fp4",
  "mxfp4",
  "nvfp4",
  "int8",
  "fp8",
  "bf16",
  "fp16",
  "fp32",
  "unknown",
] as const satisfies readonly Quantization[];

/** Eight-bit and finer, for a model made and served at eight bits or more. */
const eightBitAndFiner = [
  "fp8",
  "bf16",
  "fp16",
  "fp32",
  "unknown",
] as const satisfies readonly Quantization[];

const claude = {
  only: ["amazon-bedrock", "google-vertex"],
  partialTools: false,
  cachesWhenAsked: true,
  neverTakes: [
    "max_completion_tokens",
    "temperature",
    "top_p",
    "frequency_penalty",
    "presence_penalty",
    "seed",
    "parallel_tool_calls",
  ],
  endpoints: { listed: 6, pinned: 6 },
} as const satisfies ModelRouting;

const gpt = {
  only: ["azure"],
  partialTools: false,
  neverTakes: [
    "max_tokens",
    "temperature",
    "top_p",
    "frequency_penalty",
    "presence_penalty",
    "stop",
    "parallel_tool_calls",
  ],
  endpoints: { listed: 3, pinned: 3 },
} as const satisfies ModelRouting;

const openNeverTakes = [
  "max_completion_tokens",
  "parallel_tool_calls",
  "verbosity",
] as const satisfies readonly RoutedParameter[];

const routing = {
  "anthropic/claude-opus-5.5": claude,
  "anthropic/claude-sonnet-5.5": claude,
  "anthropic/claude-haiku-5.5": claude,
  "anthropic/claude-opus-5": claude,
  "openai/gpt-6-astra": { ...gpt, endpoints: { listed: 2, pinned: 2 } },
  // Round l12 (L12): the zero-retention list read 2026-11-20 (1,049 endpoints) has one row for
  // each, Azure's, as it now has for 6.1 Sol; same parameters as the other GPT rows.
  "openai/gpt-6.2-astra": { ...gpt, endpoints: { listed: 1, pinned: 1 } },
  "openai/gpt-6.2-sol": { ...gpt, endpoints: { listed: 1, pinned: 1 } },
  "openai/gpt-6.1-sol": gpt,
  "openai/gpt-6.1-terra": gpt,
  "openai/gpt-6-luna": gpt,
  // Venice's int4 copy is left out; two hosts (DigitalOcean, SiliconFlow) take no tools.
  "openai/gpt-oss-120b": {
    only: [
      "akashml",
      "amazon-bedrock",
      "baseten",
      "cerebras",
      "coreweave",
      "crusoe",
      "deepinfra",
      "dekallm",
      "digitalocean",
      "groq",
      "io-net",
      "mancer",
      "near-ai",
      "nebius",
      "parasail",
      "primeintellect",
      "sail-research",
      "sambanova",
      "siliconflow",
      "together",
    ],
    quantizations: fourBitAndFiner,
    partialTools: true,
    neverTakes: openNeverTakes,
    endpoints: { listed: 25, pinned: 24 },
  },
  "openai/gpt-oss-20b": {
    only: [
      "akashml",
      "amazon-bedrock",
      "coreweave",
      "deepinfra",
      "dekallm",
      "groq",
      "parasail",
      "primeintellect",
      "siliconflow",
    ],
    quantizations: fourBitAndFiner,
    partialTools: true,
    neverTakes: openNeverTakes,
    endpoints: { listed: 10, pinned: 10 },
  },
  "deepseek/deepseek-v4-pro-0813": {
    only: [
      "cloudflare",
      "coreweave",
      "deepinfra",
      "digitalocean",
      "nebius",
      "novita",
      "parasail",
      "siliconflow",
      "together",
      "venice",
    ],
    quantizations: eightBitAndFiner,
    partialTools: false,
    neverTakes: openNeverTakes,
    endpoints: { listed: 17, pinned: 11 },
  },
  "deepseek/deepseek-v4.1-flash-1017": {
    only: [
      "baseten",
      "cloudflare",
      "cohere",
      "coreweave",
      "crusoe",
      "deepinfra",
      "dekallm",
      "digitalocean",
      "fireworks",
      "inference-net",
      "ionstream",
      "makora",
      "mistral",
      "modal",
      "morph",
      "near-ai",
      "nebius",
      "novita",
      "parasail",
      "particle-ai",
      "primalabs",
      "primeintellect",
      "reka",
      "river",
      "siliconflow",
      "stepfun",
      "together",
      "venice",
    ],
    quantizations: eightBitAndFiner,
    partialTools: false,
    neverTakes: ["verbosity"],
    endpoints: { listed: 42, pinned: 36 },
  },
  "moonshotai/kimi-k3.1-pro": {
    only: [
      "akashml",
      "decart",
      "deepinfra",
      "digitalocean",
      "fireworks",
      "inference-net",
      "modal",
      "moonshotai",
      "morph",
      "nebius",
      "parasail",
      "primalabs",
      "relace",
      "river",
      "sail-research",
      "together",
      "wafer",
    ],
    quantizations: fourBitAndFiner,
    partialTools: false,
    neverTakes: openNeverTakes,
    endpoints: { listed: 23, pinned: 23 },
  },
  // Amazon Bedrock's endpoint takes tools but no tool choice.
  "z-ai/glm-5.3": {
    only: [
      "amazon-bedrock",
      "baseten",
      "cloudflare",
      "digitalocean",
      "fireworks",
      "modal",
      "morph",
      "novita",
      "parasail",
      "reka",
      "sail-research",
      "sambanova",
      "siliconflow",
      "tenstorrent",
      "together",
      "venice",
      "z-ai",
    ],
    quantizations: eightBitAndFiner,
    partialTools: true,
    neverTakes: openNeverTakes,
    endpoints: { listed: 40, pinned: 22 },
  },
  // Tenstorrent's endpoint takes tools but no tool choice.
  "z-ai/glm-5.3-flash": {
    only: [
      "baseten",
      "dekallm",
      "digitalocean",
      "fireworks",
      "inceptron",
      "mistral",
      "morph",
      "near-ai",
      "novita",
      "reka",
      "river",
      "siliconflow",
      "tenstorrent",
      "together",
      "venice",
      "z-ai",
    ],
    quantizations: eightBitAndFiner,
    partialTools: true,
    neverTakes: ["max_completion_tokens", "verbosity"],
    endpoints: { listed: 36, pinned: 17 },
  },
  "qwen/qwen3.8-2.4t-a95b": {
    only: ["novita", "siliconflow", "venice"],
    quantizations: eightBitAndFiner,
    partialTools: false,
    neverTakes: openNeverTakes,
    endpoints: { listed: 3, pinned: 3 },
  },
} as const satisfies Readonly<Record<string, ModelRouting>>;

function listed<TValue>(table: Readonly<Record<string, TValue>>, key: string) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Who may serve this model, or nothing for a model off the list (which is never sent). */
export function routingFor(modelId: string): ModelRouting | undefined {
  return listed<ModelRouting>(routing, modelId);
}

/** Every model the table pins, for a test that holds it to the allow-list. */
export function routedModels(): readonly string[] {
  return Object.keys(routing);
}

/**
 * OpenRouter's name for a provider in an answer's routing metadata, to its slug in a pin. Read
 * from the same list, for every provider that served an allow-listed model that day.
 */
const slugsByName = {
  AkashML: "akashml",
  "Amazon Bedrock": "amazon-bedrock",
  Azure: "azure",
  BaseTen: "baseten",
  Cerebras: "cerebras",
  Cloudflare: "cloudflare",
  Cohere: "cohere",
  CoreWeave: "coreweave",
  Crusoe: "crusoe",
  Decart: "decart",
  DeepInfra: "deepinfra",
  DekaLLM: "dekallm",
  DigitalOcean: "digitalocean",
  Fireworks: "fireworks",
  Google: "google-vertex",
  Groq: "groq",
  Inceptron: "inceptron",
  InferenceNet: "inference-net",
  "Io Net": "io-net",
  Ionstream: "ionstream",
  Makora: "makora",
  "Mancer 2": "mancer",
  Mistral: "mistral",
  Modal: "modal",
  "Moonshot AI": "moonshotai",
  Morph: "morph",
  "Near AI": "near-ai",
  Nebius: "nebius",
  NextBit: "nextbit",
  Novita: "novita",
  OpenInference: "open-inference",
  Parasail: "parasail",
  "Particle AI": "particle-ai",
  PrimaLabs: "primalabs",
  PrimeIntellect: "primeintellect",
  Reka: "reka",
  Relace: "relace",
  River: "river",
  "Sail Research": "sail-research",
  SambaNova: "sambanova",
  SiliconFlow: "siliconflow",
  StepFun: "stepfun",
  Tenstorrent: "tenstorrent",
  Together: "together",
  Venice: "venice",
  Wafer: "wafer",
  "Z.AI": "z-ai",
} as const satisfies Readonly<Record<string, string>>;

/** A provider's slug from the name an answer gives it, or nothing for a name not on the list. */
export function providerSlugOf(name: string): string | undefined {
  return listed<string>(slugsByName, name);
}

/**
 * The routing preferences a call to this model carries beside the declaration's: the pin, with
 * OpenRouter's fallback between the endpoints inside it, the precisions, and `require_parameters`
 * when it carries tools and not every pinned endpoint takes them.
 */
export function routingPreferences(
  routed: ModelRouting,
  call: { readonly tools: boolean }
): RoutingPreferences {
  const pinned = { only: [...routed.only], allow_fallbacks: true };
  const precise =
    routed.quantizations === undefined
      ? pinned
      : { ...pinned, quantizations: [...routed.quantizations] };
  const takenWhole = call.tools && routed.partialTools;
  return {
    preferences: takenWhole
      ? { ...precise, require_parameters: true }
      : precise,
    takenWhole,
  };
}

/** A call's routing beside the declaration's, and whether it asks for every parameter taken. */
interface RoutingPreferences {
  readonly preferences: Readonly<Record<string, JsonValue>>;
  readonly takenWhole: boolean;
}
