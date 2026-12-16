/**
 * OpenRouter's prompt-cache terms, read on 2026-11-14 (decision SPD1). The cache is the serving
 * provider's (Bedrock or Vertex for Claude, Azure for GPT, as `routing.ts` pins them), and
 * OpenRouter keeps a conversation on the provider whose cache is warm, unless a call names an
 * order, which turns that stickiness off (SPD7).
 */
import type { CacheTerms } from "@core/ports/llm-cache";

export const openrouterCacheTerms = {
  readOn: "2026-11-14",
  minTokens: 1024,
  isolation:
    "The serving provider's; a conversation stays on one provider while its cache is warm",
  tiers: [
    {
      id: "openrouter-provider-in-memory",
      ask: "automatic on GPT; top-level cache_control at the five minutes on Claude (LS7)",
      minLifeMinutes: 5,
      maxLifeMinutes: 60,
      storage: "memory",
      zdrCompatible: true,
      staysInRegion: true,
      writeMultiplier: 1.25,
      readMultiplier: 0.1,
      automatic: true,
    },
  ],
  evidence: [
    {
      url: "https://openrouter.ai/docs/guides/privacy/zdr",
      quote:
        "In-memory prompt caching is not counted as retention (read for the adapter's declaration, ORA2).",
    },
    {
      url: "https://openrouter.ai/docs/features/prompt-caching",
      quote:
        "Sticky routing only activates when the provider's cache read pricing is cheaper than regular prompt pricing. Sticky routing is not used when you specify a manual provider order via provider.order. Sticky sessions expire after 60 minutes of inactivity. Anthropic: by default, the cache expires after 5 minutes, but you can extend this to 1 hour.",
    },
  ],
} as const satisfies CacheTerms;
