/**
 * Each model adapter's prompt-cache terms and the tier it uses today, so the retention a cache
 * implies is said where every other retention fact is (SP item 3; decisions SPD1, WVR9). `pnpm ctl
 * explain --port llm` prints it per adapter and market. Nothing here changes what is sent: each
 * adapter's wire refuses any tier that is not allowed (`refusedCacheTier`).
 */
import { anthropicCacheTerms } from "@adapters/llm/anthropic/cache-terms";
import { azureOpenaiCacheTerms } from "@adapters/llm/azure-openai/cache-terms";
import { bedrockAnthropicCacheTerms } from "@adapters/llm/bedrock-anthropic/cache-terms";
import { openaiCacheTerms } from "@adapters/llm/openai/cache-terms";
import { openrouterCacheTerms } from "@adapters/llm/openrouter/cache-terms";
import { cacheTierVerdict } from "@core/ports/llm-cache";
import type { CacheTerms, CacheTierReading } from "@core/ports/llm-cache";

const today = (terms: CacheTerms, tier: string) => ({ terms, tier });

/** By adapter id: its vendor's terms, and the tier its calls use today without asking for more. */
const cacheUseByAdapter = {
  openai: today(openaiCacheTerms, "openai-30m"),
  "azure-openai": today(azureOpenaiCacheTerms, "azure-in-memory"),
  "azure-openai-eu": today(azureOpenaiCacheTerms, "azure-in-memory"),
  "azure-openai-au": today(azureOpenaiCacheTerms, "azure-in-memory"),
  anthropic: today(anthropicCacheTerms, "anthropic-5m"),
  "bedrock-anthropic": today(bedrockAnthropicCacheTerms, "bedrock-5m"),
  "bedrock-anthropic-eu": today(bedrockAnthropicCacheTerms, "bedrock-5m"),
  "bedrock-anthropic-uk": today(bedrockAnthropicCacheTerms, "bedrock-5m"),
  "bedrock-anthropic-au": today(bedrockAnthropicCacheTerms, "bedrock-5m"),
  openrouter: today(openrouterCacheTerms, "openrouter-provider-in-memory"),
} satisfies Readonly<
  Record<string, { readonly terms: CacheTerms; readonly tier: string }>
>;

const cacheUses = new Map(Object.entries(cacheUseByAdapter));

/**
 * An adapter's cache use in a market: the tier and what our promise says of it. Undefined for an
 * adapter with no cache terms on file (the decision model, which caches nothing it says).
 */
export function cacheUseOf(
  adapterId: string,
  market: { readonly needsInCountry: boolean }
):
  | {
      readonly tier: string;
      readonly reading: CacheTierReading;
      readonly readOn: string;
    }
  | undefined {
  const use = cacheUses.get(adapterId);
  if (!use) return undefined;
  return {
    tier: use.tier,
    reading: cacheTierVerdict(use.terms, use.tier, market),
    readOn: use.terms.readOn,
  };
}
