/**
 * Azure OpenAI's prompt-cache terms, read from Microsoft Learn on 2026-11-14 (decision SPD1).
 * In-memory retention is what calls get today; extended retention is the founders' to choose.
 */
import type { CacheTerms } from "@core/ports/llm-cache";

export const azureOpenaiCacheTerms = {
  readOn: "2026-11-14",
  minTokens: 1024,
  isolation: "Never shared between Azure subscriptions",
  tiers: [
    {
      id: "azure-in-memory",
      ask: "automatic (in-memory retention)",
      minLifeMinutes: 5,
      maxLifeMinutes: 60,
      storage: "memory",
      zdrCompatible: false,
      staysInRegion: true,
      writeMultiplier: 1.25,
      readMultiplier: 0.1,
      automatic: true,
    },
    {
      id: "azure-extended",
      ask: 'prompt_cache_options.ttl "12h", or prompt_cache_retention "24h" on earlier models',
      minLifeMinutes: 720,
      maxLifeMinutes: 1440,
      storage: "gpu-local",
      zdrCompatible: false,
      staysInRegion: true,
      writeMultiplier: 2.5,
      readMultiplier: 0.1,
      automatic: false,
    },
  ],
  evidence: [
    {
      url: "https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/prompt-caching",
      quote:
        "The system typically clears caches within 5 to 10 minutes of inactivity and always removes them within one hour of the cache's last use. The system doesn't share prompt caches between Azure subscriptions. Extended prompt cache retention keeps cached prefixes active for longer, up to a maximum of 24 hours ... by offloading the key/value tensors to GPU-local storage. In-memory prompt caching is compatible with all data residency regions. Data stays within the data zone boundary for Data Zone deployment types, and within the regional boundary for Regional deployment types.",
    },
  ],
} as const satisfies CacheTerms;
