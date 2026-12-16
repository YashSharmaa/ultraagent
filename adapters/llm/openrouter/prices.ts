/**
 * What each model on the allow-list costs through OpenRouter, from its public model list
 * (`/api/v1/models`, the model's own `pricing`), read 2026-11-13, in dollars per million tokens: a
 * millionth of a dollar per token, which is what the ledger counts in (decision ORA4). Cached
 * input and cache writes are priced where the list prices them, and at the input rate where it
 * does not, so a ledger that errs does not err low.
 *
 * OpenRouter routes each call to one of a model's zero-retention endpoints, and an endpoint can
 * cost more than the list: Claude and GPT add 10% on a regional one, and an open model's hosts
 * price it as they please. Every answer says what the call cost, so the ledger takes that figure
 * where it came, and `charges.ts` counts every call where it differs from this table. A model not
 * here has no price, and the adapter refuses to send it at all.
 *
 * The list also prices some models higher for a long prompt (its `overrides` with
 * `min_prompt_tokens`, decision ORA12): Haiku 5.5 from 100,000 prompt tokens, at five times, and
 * the GPT-6 family from 272,000. A call that long is priced at those rates throughout. DeepSeek
 * V4.1 Flash costs twice as much on weekdays from 01:00 to 04:00 and from 06:00 to 10:00 UTC; this
 * table holds that dearer price, so a call at any other hour counts as below the list.
 */
import type { CallUsage } from "@core/ports/common";

interface Rates {
  readonly input: number;
  readonly output: number;
  /** Input read from the provider's cache, where the list prices it. */
  readonly cached?: number | undefined;
  /** Input written to it, where the list prices that. */
  readonly cacheWrite?: number | undefined;
}

interface ModelPrice extends Rates {
  /** The rates for a call whose prompt holds at least `from` tokens, where the list has them. */
  readonly long?: (Rates & { readonly from: number }) | undefined;
}

const listPrices = {
  "anthropic/claude-opus-5.5": {
    input: 4,
    output: 20,
    cached: 0.2,
    cacheWrite: 5,
  },
  "anthropic/claude-sonnet-5.5": {
    input: 2,
    output: 10,
    cached: 0.1,
    cacheWrite: 2.5,
  },
  "anthropic/claude-haiku-5.5": {
    input: 0.1,
    output: 0.5,
    cached: 0.01,
    cacheWrite: 0.125,
    long: {
      from: 100_000,
      input: 0.5,
      output: 2.5,
      cached: 0.05,
      cacheWrite: 0.625,
    },
  },
  "anthropic/claude-opus-5": {
    input: 5,
    output: 25,
    cached: 0.5,
    cacheWrite: 6.25,
  },
  "openai/gpt-6-astra": {
    input: 10,
    output: 50,
    cached: 1,
    cacheWrite: 12.5,
    long: { from: 272_000, input: 20, output: 75, cached: 2, cacheWrite: 25 },
  },
  // Round l12 (L12): OpenRouter's public model list, read 2026-11-20, OpenAI's own price.
  "openai/gpt-6.2-astra": {
    input: 8,
    output: 40,
    cached: 0.4,
    cacheWrite: 10,
    long: { from: 272_000, input: 16, output: 60, cached: 0.8, cacheWrite: 20 },
  },
  "openai/gpt-6.2-sol": {
    input: 2,
    output: 10,
    cached: 0.1,
    cacheWrite: 2.5,
    long: { from: 272_000, input: 4, output: 15, cached: 0.2, cacheWrite: 5 },
  },
  "openai/gpt-6.1-sol": {
    input: 2,
    output: 10,
    cached: 0.1,
    cacheWrite: 2.5,
    long: { from: 272_000, input: 4, output: 15, cached: 0.2, cacheWrite: 5 },
  },
  "openai/gpt-6.1-terra": {
    input: 1,
    output: 5,
    cached: 0.05,
    cacheWrite: 1.25,
    long: {
      from: 272_000,
      input: 2,
      output: 7.5,
      cached: 0.1,
      cacheWrite: 2.5,
    },
  },
  "openai/gpt-6-luna": {
    input: 0.1,
    output: 0.5,
    cached: 0.01,
    cacheWrite: 0.125,
    long: {
      from: 272_000,
      input: 0.2,
      output: 0.75,
      cached: 0.02,
      cacheWrite: 0.25,
    },
  },
  "openai/gpt-oss-120b": { input: 0.15, output: 0.6, cached: 0.075 },
  "openai/gpt-oss-20b": { input: 0.03, output: 0.13, cached: 0.03 },
  "deepseek/deepseek-v4-pro-0813": {
    input: 0.111,
    output: 4.44,
    cached: 0.097,
  },
  // The weekday peak price. At other hours the list says 0.15, 0.6 and 0.003.
  "deepseek/deepseek-v4.1-flash-1017": {
    input: 0.3,
    output: 1.2,
    cached: 0.006,
  },
  "moonshotai/kimi-k3.1-pro": { input: 0.2375, output: 8.4114, cached: 0.2 },
  "z-ai/glm-5.3": { input: 0.084, output: 3.6, cached: 0.079 },
  "z-ai/glm-5.3-flash": { input: 0.0399, output: 0.0784, cached: 0.03 },
  "qwen/qwen3.8-2.4t-a95b": { input: 2, output: 6, cached: 0.25 },
} as const satisfies Readonly<Record<string, ModelPrice>>;

/** When the table was read (decision OV7). No figure on it ends on a known day. */
export const openrouterPriceBook = {
  readOn: "2026-11-13",
  validUntil: {},
} as const;

function listed<TValue>(
  table: Readonly<Record<string, TValue>>,
  key: string | undefined
) {
  return key !== undefined && Object.hasOwn(table, key)
    ? table[key]
    : undefined;
}

/** Whether this model has a price here. One that has none is never sent. */
export function hasPrice(modelId: string) {
  return listed(listPrices, modelId) !== undefined;
}

/** Up to the next micro, after a multiplier's floating-point dust is cleared. */
export function roundedUp(micros: number) {
  return Math.ceil(Math.round(micros * 1e6) / 1e6);
}

/** A call at the list price, in millionths of a dollar, rounded up. Undefined when unpriced. */
export function openrouterModelPrice(usage: CallUsage) {
  const price: ModelPrice | undefined = listed(listPrices, usage.model);
  const { inputTokens, outputTokens } = usage;
  if (!price || inputTokens === undefined || outputTokens === undefined) {
    return undefined;
  }
  const rates: Rates =
    price.long !== undefined && inputTokens >= price.long.from
      ? price.long
      : price;
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  const plain = Math.max(0, inputTokens - cached - written);
  return roundedUp(
    plain * rates.input +
      cached * (rates.cached ?? rates.input) +
      written * (rates.cacheWrite ?? rates.input) +
      outputTokens * rates.output
  );
}
