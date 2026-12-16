/**
 * Claude 5.5's list prices from Anthropic directly, in dollars per million tokens, from
 * its pricing page, read 2026-11-10. This adapter sends
 * `inference_geo: us` on every call, which Anthropic bills at 1.1x. No market's stack lists it
 * today; the table is here so the day one does, the ledger is not blind (plan 3.3.3).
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
  /** It has fast mode, at twice every rate (EQ61). */
  readonly fast?: true | undefined;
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
  "claude-opus-5-5": { input: 4, output: 20, cached: 0.2, fast: true },
  // The model gate's challenger (EQ12, EQ61): a cache hit is a tenth of input on Opus 5.
  "claude-opus-5": { input: 5, output: 25, cached: 0.5, fast: true },
} as const satisfies Readonly<Record<string, ClaudePrice>>;

export const anthropicPriceBook = {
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
 * Fast mode, on Opus 5.5 and Opus 5 only, is twice the list on every rate: $8 and $40 on Opus 5.5,
 * $10 and $50 on Opus 5 (the Claude API reference, cached 2026-10-06; EQ61). A route that asks for
 * it on another model is sent standard, and priced so.
 */
const fastMultiplier = 2;

/** A Claude call at its list price, times what this way of calling it adds. Rounded up. */
export function claudeModelPrice(usage: CallUsage, uplift: number) {
  const base = baseModel(usage.model);
  const price: ClaudePrice | undefined = listed(claudePrices, base);
  // The usage carries the tier the route asked for, and a model with no fast mode was sent standard.
  const speed =
    usage.serviceTier === "fast" && price?.fast === true ? fastMultiplier : 1;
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
      uplift *
      speed
  );
}
