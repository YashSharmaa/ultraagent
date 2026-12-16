/**
 * Azure OpenAI in Australia East, in dollars per million tokens: gpt-5.6-sol at $4 in, $0.40
 * cached and $20 out on Global Standard, effective 2026-09-01 (read
 * 2026-11-10). No regional meter was found for any other model, so the
 * EU cells' models stay unpriced, and each call there is an unknown, never nothing.
 */
import type { CallUsage } from "@core/ports/common";

interface AzurePrice {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

const australiaEast = {
  "gpt-5.6-sol": { input: 4, cached: 0.4, output: 20 },
} as const satisfies Readonly<Record<string, AzurePrice>>;

export const azureAuPriceBook = {
  readOn: "2026-11-10",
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

/** Rounded up, because a ledger that errs should not err low. */
export function azureAuModelPrice(usage: CallUsage) {
  const price: AzurePrice | undefined = listed(australiaEast, usage.model);
  const { inputTokens, outputTokens } = usage;
  if (!price || inputTokens === undefined || outputTokens === undefined) {
    return undefined;
  }
  const cached = usage.cachedInputTokens ?? 0;
  return Math.ceil(
    Math.max(0, inputTokens - cached) * price.input +
      cached * price.cached +
      outputTokens * price.output
  );
}
