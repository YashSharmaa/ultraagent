/**
 * The models this adapter may call through OpenRouter, and nothing else (decision ORA3). Read on
 * 2026-11-13 from OpenRouter's public model list (`/api/v1/models`) and its public list of
 * zero-retention endpoints (`/api/v1/endpoints/zdr`), aiming at the current best of each family.
 * Every model here had zero-retention endpoints that are not Safety Retention that day, counted
 * below; a list of 2026-11-07 was the starting point.
 *
 * An id is refused before anything is sent when it names a variant after a colon (`:free`,
 * `:floor`, `:nitro`, `:online`, `:extended`, `:batch` or any other: a free endpoint may log or
 * train on what it is sent, and the rest change who serves a call or what it costs), when it is
 * one of OpenRouter's routers (`openrouter/auto` and every other `openrouter/` id picks a model
 * nobody here chose), when no zero-retention endpoint serves it, or when it is not listed here.
 */
import type { LlmRouteSpec } from "@core/control-plane/types";
import { hasPrice } from "./prices";

type Effort = NonNullable<LlmRouteSpec["reasoning"]>;

interface ModelFacts {
  /** The reasoning efforts its listing takes, least first. */
  readonly efforts: readonly Effort[];
  /**
   * It takes `verbosity` as verbosity on every zero-retention endpoint. On Claude OpenRouter maps
   * the field to Anthropic's effort instead, which is not what a route means by it.
   */
  readonly verbosity: boolean;
  /**
   * Its zero-retention endpoints name `max_completion_tokens` and not `max_tokens` (OpenAI's own
   * models on Azure), so the output cap goes out under that name.
   */
  readonly completionTokens: boolean;
  /** Its context window, from the listing. */
  readonly contextTokens: number;
  /** Zero-retention endpoints that were not Safety Retention on 2026-11-13. */
  readonly zdrEndpoints: number;
}

const fromLow = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly Effort[];
const fromNone = ["none", ...fromLow] as const satisfies readonly Effort[];
const sparse = [
  "none",
  "low",
  "high",
  "max",
] as const satisfies readonly Effort[];

const claude = {
  verbosity: false,
  completionTokens: false,
  contextTokens: 1_000_000,
  // Google Vertex (global, us, europe) and Amazon Bedrock (plain, us-east-1, eu-west-1).
  zdrEndpoints: 6,
} as const;

const gpt = {
  verbosity: true,
  completionTokens: true,
  contextTokens: 1_050_000,
  // Azure (global, us, eu).
  zdrEndpoints: 3,
} as const;

const openModel = { verbosity: false, completionTokens: false } as const;

const models = {
  "anthropic/claude-opus-5.5": { ...claude, efforts: fromLow },
  "anthropic/claude-sonnet-5.5": { ...claude, efforts: fromLow },
  "anthropic/claude-haiku-5.5": { ...claude, efforts: fromNone },
  // The model gate's challenger (EQ12).
  "anthropic/claude-opus-5": { ...claude, efforts: fromNone },
  // OpenAI's flagship, above Sol (decision ORA12). Azure global and us only.
  "openai/gpt-6-astra": { ...gpt, efforts: fromLow, zdrEndpoints: 2 },
  // Round l12 (L12): Azure's one zero-retention row each (read 2026-11-20).
  "openai/gpt-6.2-astra": { ...gpt, efforts: fromLow, zdrEndpoints: 1 },
  "openai/gpt-6.2-sol": { ...gpt, efforts: fromLow, zdrEndpoints: 1 },
  "openai/gpt-6.1-sol": { ...gpt, efforts: fromLow },
  "openai/gpt-6.1-terra": { ...gpt, efforts: fromNone },
  "openai/gpt-6-luna": { ...gpt, efforts: fromNone },
  "openai/gpt-oss-120b": {
    ...openModel,
    efforts: ["low", "medium", "high"],
    contextTokens: 131_072,
    zdrEndpoints: 25,
  },
  "openai/gpt-oss-20b": {
    ...openModel,
    efforts: ["low", "medium", "high"],
    contextTokens: 131_072,
    zdrEndpoints: 10,
  },
  // Pinned snapshots, because an alias moves under the same name.
  "deepseek/deepseek-v4-pro-0813": {
    ...openModel,
    efforts: sparse,
    contextTokens: 1_048_576,
    zdrEndpoints: 17,
  },
  "deepseek/deepseek-v4.1-flash-1017": {
    ...openModel,
    efforts: sparse,
    contextTokens: 1_048_576,
    zdrEndpoints: 42,
  },
  "moonshotai/kimi-k3.1-pro": {
    ...openModel,
    efforts: sparse,
    contextTokens: 1_048_576,
    zdrEndpoints: 22,
  },
  "z-ai/glm-5.3": {
    ...openModel,
    efforts: ["low", "high", "max"],
    contextTokens: 1_048_576,
    zdrEndpoints: 41,
  },
  "z-ai/glm-5.3-flash": {
    ...openModel,
    efforts: ["low", "high", "max"],
    contextTokens: 1_048_576,
    zdrEndpoints: 37,
  },
  // The open-weight Qwen 3.8 Max. Qwen 3.8 Max itself has no zero-retention endpoint.
  "qwen/qwen3.8-2.4t-a95b": {
    ...openModel,
    efforts: ["low", "medium", "xhigh"],
    contextTokens: 1_048_576,
    zdrEndpoints: 3,
  },
} as const satisfies Readonly<Record<string, ModelFacts>>;

const safetyRetentionOnly =
  "every zero-retention endpoint OpenRouter lists for it is Safety Retention, which may keep any prompt for abuse checks";
const noPrivateEndpoint = "OpenRouter lists no zero-retention endpoint for it";

/** Models asked for by name that were checked and could not be confirmed, and why. */
const notServed = {
  "google/gemini-4-carbon": safetyRetentionOnly,
  "google/gemini-4-hydrogen": safetyRetentionOnly,
  "google/gemini-4-argon": safetyRetentionOnly,
  "google/gemini-3.8-flash": safetyRetentionOnly,
  "google/gemini-3.5-flash-lite": safetyRetentionOnly,
  "anthropic/claude-fable-5.2": noPrivateEndpoint,
  "anthropic/claude-fable-5.1": noPrivateEndpoint,
  "qwen/qwen3.8-max-prime": noPrivateEndpoint,
  "qwen/qwen3.8-max-0902": noPrivateEndpoint,
  "qwen/qwen3.8-flash": noPrivateEndpoint,
  "z-ai/glm-5.3-prime": noPrivateEndpoint,
} as const satisfies Readonly<Record<string, string>>;

/** The day both lists were read. */
const modelsReadOn = "2026-11-13";

function listed<TValue>(table: Readonly<Record<string, TValue>>, key: string) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** What this adapter knows about a model on its list, or nothing. */
export function modelFacts(modelId: string): ModelFacts | undefined {
  return listed(models, modelId);
}

/** Why this id may not be sent, or nothing when it may. */
export function modelRefusal(modelId: string): string | undefined {
  if (modelId.includes(":")) {
    return `"${modelId}" names a variant after the colon. A free one may log or train on what it is sent, and the others change who serves a call or what it costs, so none is sent.`;
  }
  if (modelId.startsWith("openrouter/")) {
    return `"${modelId}" is one of OpenRouter's routers, which picks a model nobody here chose.`;
  }
  const why: string | undefined = listed(notServed, modelId);
  if (why !== undefined) {
    return `"${modelId}" is not sent: ${why} (read ${modelsReadOn}).`;
  }
  if (modelFacts(modelId) === undefined) {
    return `"${modelId}" is not on this adapter's list of models with a zero-retention endpoint.`;
  }
  if (!hasPrice(modelId)) {
    return `"${modelId}" has no price here, so what it costs could not be counted.`;
  }
  return undefined;
}

/** Every model this adapter may send, for a test and a listing. */
export function allowedModels(): readonly string[] {
  return Object.keys(models);
}
