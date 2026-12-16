/**
 * OpenAI's list prices, read from its own model and pricing pages, in dollars per million tokens:
 * the text models table, checked again 2026-11-10. A dollar per million tokens is a millionth of a dollar
 * per token, which is what the ledger counts in. A model not on this list has no price here, and
 * that is recorded as an unknown cost, never as nothing.
 *
 * The table is dated (decision OV7): `readOn` is the day its figures were read, and a figure that
 * stops holding on a known day says so in `validUntil`. `price.review_days_left` counts down to
 * the earlier of the two, and the doctor and AL15 say when it is past.
 */
import type { CallUsage } from "@core/ports/common";

interface ModelPrice {
  readonly input: number;
  readonly cached: number;
  readonly cacheWrite: number;
  readonly output: number;
  /**
   * Released on or after 2026-03-05, so a regional endpoint adds 10% (OpenAI's data residency
   * pricing). The 5.6 family's release day was not read, so it is treated as covered: a ledger
   * that errs should not err low.
   */
  readonly regionalUplift: boolean;
}

const listPrices = {
  // OpenAI's newest of each tier (ruling L12 of round l12), read on its own pricing page
  // (developers.openai.com/api/docs/pricing) on 2026-11-20. The cache write is 1.25 times input,
  // as on every other row; that page does not list one.
  "gpt-6.2-astra": {
    input: 8,
    cached: 0.4,
    cacheWrite: 10,
    output: 40,
    regionalUplift: true,
  },
  "gpt-6.2-sol": {
    input: 2,
    cached: 0.1,
    cacheWrite: 2.5,
    output: 10,
    regionalUplift: true,
  },
  "gpt-6-astra": {
    input: 10,
    cached: 1,
    cacheWrite: 12.5,
    output: 50,
    regionalUplift: true,
  },
  "gpt-6.1-sol": {
    input: 2,
    cached: 0.1,
    cacheWrite: 2.5,
    output: 10,
    regionalUplift: true,
  },
  "gpt-6.1-terra": {
    input: 1,
    cached: 0.05,
    cacheWrite: 1.25,
    output: 5,
    regionalUplift: true,
  },
  "gpt-6-luna": {
    input: 0.1,
    cached: 0.01,
    cacheWrite: 0.125,
    output: 0.5,
    regionalUplift: true,
  },
  "gpt-6-sol": {
    input: 2,
    cached: 0.2,
    cacheWrite: 2.5,
    output: 10,
    regionalUplift: true,
  },
  // The promotional price, until 2026-11-30 (validUntil below).
  "gpt-5.6-sol": {
    input: 4,
    cached: 0.4,
    cacheWrite: 5,
    output: 20,
    regionalUplift: true,
  },
  "gpt-5.6-terra": {
    input: 2,
    cached: 0.2,
    cacheWrite: 2.5,
    output: 12,
    regionalUplift: true,
  },
  "gpt-5.6-luna": {
    input: 0.2,
    cached: 0.02,
    cacheWrite: 0.25,
    output: 1.2,
    regionalUplift: true,
  },
} as const satisfies Readonly<Record<string, ModelPrice>>;

/** When the table was read, and the figures that end on a known day (OV7). */
export const openaiPriceBook = {
  readOn: "2026-11-10",
  validUntil: { "gpt-5.6-sol": "2026-11-30" },
} as const;

/**
 * Fast at 2x and Ultrafast at 6x, from the same research. Flex and Batch are half of Standard
 * (OpenAI's Flex and Batch guides): work nobody is waiting on can use them.
 */
const tierMultipliers = {
  standard: 1,
  fast: 2,
  ultrafast: 6,
  flex: 0.5,
  batch: 0.5,
} as const satisfies Readonly<Record<string, number>>;

/** Above this many input tokens, input and cached cost 2x and output 1.5x. */
const longContextFrom = 272_000;

/** Regional processing endpoints add 10% for the models released on or after 2026-03-05. */
const regionalMultiplier = 1.1;

/** Up to the next micro, after a multiplier's floating-point dust is cleared. */
function roundedUp(micros: number) {
  return Math.ceil(Math.round(micros * 1e6) / 1e6);
}

function listed<TValue>(
  table: Readonly<Record<string, TValue>>,
  key: string | undefined
) {
  return key !== undefined && Object.hasOwn(table, key)
    ? table[key]
    : undefined;
}

/**
 * Rounded up, because a ledger that errs should not err low. `regional` is true once a market's
 * calls go to a regional endpoint: today every call goes to `api.openai.com`, so it is false.
 */
export function openaiModelPrice(
  usage: CallUsage,
  options: { readonly regional?: boolean | undefined } = {}
) {
  const price: ModelPrice | undefined = listed(listPrices, usage.model);
  const multiplier: number | undefined = listed(
    tierMultipliers,
    usage.serviceTier ?? "standard"
  );
  const { inputTokens, outputTokens } = usage;
  if (
    !price ||
    multiplier === undefined ||
    inputTokens === undefined ||
    outputTokens === undefined
  ) {
    return undefined;
  }
  const long = inputTokens > longContextFrom;
  const inputRate = long ? 2 : 1;
  const outputRate = long ? 1.5 : 1;
  const region =
    options.regional && price.regionalUplift ? regionalMultiplier : 1;
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  const plain = Math.max(0, inputTokens - cached - written);
  return roundedUp(
    (inputRate *
      (plain * price.input +
        cached * price.cached +
        written * price.cacheWrite) +
      outputRate * outputTokens * price.output) *
      multiplier *
      region
  );
}

/**
 * Decisions (`POST /v1/decisions`): $0.10 a million uncached input tokens, and output is not
 * charged. Cached input and cache writes are billed at
 * Luna's caching rates, as OpenAI's guide says. Read 2026-11-10, with the table above.
 */
const decisionPrices = { input: 0.1, cached: 0.01, cacheWrite: 0.125 } as const;

export function openaiDecisionPrice(usage: {
  readonly inputTokens?: number | undefined;
  readonly cachedInputTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
}) {
  if (usage.inputTokens === undefined) return undefined;
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  const plain = Math.max(0, usage.inputTokens - cached - written);
  return Math.ceil(
    plain * decisionPrices.input +
      cached * decisionPrices.cached +
      written * decisionPrices.cacheWrite
  );
}
