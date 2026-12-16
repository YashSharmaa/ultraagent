/**
 * Claude 5.5 on Bedrock, in dollars per million tokens, from
 * its pricing page, read 2026-11-10: Anthropic's list price, and 10% more
 * on Bedrock's regional endpoints, which is how the EU, UK and Australian cells call it. Moving a
 * market in-country onto one of these would otherwise blind the ledger (plan 3.3.3).
 *
 * Haiku costs more past 100K prompt tokens. A cache hit is a tenth of input, and a cache write
 * 1.25x input, Anthropic's standard rates for both. A model not here has no price, and that is
 * recorded as an unknown cost, never as nothing.
 */
import type { CallUsage } from "@core/ports/common";

interface ClaudePrice {
  readonly input: number;
  readonly output: number;
  readonly cached: number;
  /** Past `longFrom` prompt tokens, where the model has a higher rate. */
  readonly long?:
    | { readonly input: number; readonly output: number }
    | undefined;
}

const longFrom = 100_000;

const claudePrices = {
  "claude-haiku-5-5": {
    input: 0.1,
    output: 0.5,
    cached: 0.01,
    long: { input: 0.5, output: 2.5 },
  },
  "claude-sonnet-5-5": { input: 2, output: 10, cached: 0.1 },
  "claude-opus-5-5": { input: 4, output: 20, cached: 0.2 },
  // The model gate's challenger (EQ12, EQ61): a cache hit is a tenth of input on Opus 5.
  "claude-opus-5": { input: 5, output: 25, cached: 0.5 },
} as const satisfies Readonly<Record<string, ClaudePrice>>;

export const bedrockPriceBook = {
  readOn: "2026-11-10",
  validUntil: {},
} as const;

/**
 * `eu.anthropic.claude-opus-5-5`, `global.anthropic.claude-opus-5-5` and `claude-opus-5-5` are the
 * same model at a price. A `global.` profile had no price at all before the founders' best-model
 * stack named one (EQ61), so a call there would have been an unknown cost.
 */
function baseModel(model: string | undefined) {
  return model?.replace(/^(?:[a-z]+\.)?(?:anthropic\.)?/u, "");
}

function listed<TValue>(
  table: Readonly<Record<string, TValue>>,
  key: string | undefined
) {
  return key !== undefined && Object.hasOwn(table, key)
    ? table[key]
    : undefined;
}

/** Up to the next micro, after a multiplier's floating-point dust is cleared. */
function roundedUp(micros: number) {
  return Math.ceil(Math.round(micros * 1e6) / 1e6);
}

/**
 * What Bedrock adds to the list for a model id: nothing on a `global.` profile, and 10% on a geo
 * profile (`us.`, `eu.`, `au.`) or an in-Region id, which is how the plain adapter's best-model
 * stack calls it with `us.` (EQ61) and every regional cell calls it.
 */
export function bedrockUplift(model: string | undefined) {
  return model?.startsWith("global.") === true ? 1 : 1.1;
}

/** A Claude call at its list price, times what this way of calling it adds. Rounded up. */
export function claudeModelPrice(usage: CallUsage, uplift: number) {
  const price: ClaudePrice | undefined = listed(
    claudePrices,
    baseModel(usage.model)
  );
  const { inputTokens, outputTokens } = usage;
  if (!price || inputTokens === undefined || outputTokens === undefined) {
    return undefined;
  }
  const longRates = inputTokens > longFrom ? price.long : undefined;
  const input = longRates?.input ?? price.input;
  const output = longRates?.output ?? price.output;
  const cachedRate = longRates === undefined ? price.cached : input / 10;
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  const plain = Math.max(0, inputTokens - cached - written);
  return roundedUp(
    (plain * input +
      cached * cachedRate +
      written * input * 1.25 +
      outputTokens * output) *
      uplift
  );
}
