/**
 * OpenAI's prompt-cache terms, read from its prompt-caching guide on 2026-11-14 (decision SPD1).
 * The 30-minute tier is what every call gets today; the 12-hour tier is the founders' to choose.
 */
import type { CacheTerms } from "@core/ports/llm-cache";

export const openaiCacheTerms = {
  readOn: "2026-11-14",
  minTokens: 1024,
  isolation:
    "Per organization; never reused across regional processing boundaries",
  tiers: [
    {
      id: "openai-30m",
      ask: 'automatic; prompt_cache_options.ttl "30m" on gpt-5.6 and later',
      minLifeMinutes: 30,
      storage: "gpu-local",
      zdrCompatible: true,
      staysInRegion: true,
      writeMultiplier: 1.25,
      readMultiplier: 0.05,
      automatic: true,
    },
    {
      id: "openai-12h",
      ask: 'prompt_cache_options.ttl "12h" (Responses API)',
      minLifeMinutes: 720,
      storage: "gpu-local",
      zdrCompatible: true,
      staysInRegion: true,
      writeMultiplier: 2.5,
      readMultiplier: 0.05,
      automatic: false,
    },
  ],
  evidence: [
    {
      url: "https://developers.openai.com/api/docs/guides/prompt-caching",
      quote:
        "All prompt caching features are compatible with Zero Data Retention (ZDR). Prompt caching may store encrypted key/value tensors in GPU-local storage as application state. For GPT-5.6 and later the default minimum lifetime is 30 minutes, and 12h is available in the Responses API. OpenAI may retain entries longer than the requested minimum; 12h does not set a deletion deadline. Caches are not shared across organizations and cannot be reused across regional processing boundaries. For busy groups, aim for about 15 requests per minute in total across all prefixes using each key.",
    },
  ],
} as const satisfies CacheTerms;
