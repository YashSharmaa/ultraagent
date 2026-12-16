/**
 * Anthropic's prompt-cache terms, read from its prompt-caching page on 2026-11-14 (decision SPD1).
 * Nothing is cached unless a call asks; the five minutes is allowed; the hour, also held in memory
 * only and costing twice the input to write, is the founders' to choose and is refused at the wire
 * today (SPD1).
 */
import type { CacheTerms } from "@core/ports/llm-cache";

export const anthropicCacheTerms = {
  readOn: "2026-11-14",
  minTokens: 512,
  isolation: "Per workspace on Anthropic's own API",
  tiers: [
    {
      id: "anthropic-5m",
      ask: 'cache_control {"type": "ephemeral"}',
      minLifeMinutes: 5,
      maxLifeMinutes: 5,
      storage: "memory",
      zdrCompatible: true,
      staysInRegion: true,
      writeMultiplier: 1.25,
      readMultiplier: 0.05,
      automatic: false,
    },
    {
      id: "anthropic-1h",
      ask: 'cache_control {"type": "ephemeral", "ttl": "1h"}',
      minLifeMinutes: 60,
      maxLifeMinutes: 60,
      storage: "memory",
      zdrCompatible: true,
      staysInRegion: true,
      writeMultiplier: 2,
      readMultiplier: 0.05,
      automatic: false,
    },
  ],
  evidence: [
    {
      url: "https://platform.claude.com/docs/en/build-with-claude/prompt-caching",
      quote:
        "ZDR eligible: Your prompts and Claude's outputs are not stored. KV cache representations and cryptographic hashes are held in memory for the cache TTL and promptly deleted after expiry. By default, the cache has a 5-minute lifetime ... a 1-hour cache duration at additional cost. Caches are isolated between organizations. Cache hits and refreshes on Claude Opus 5.5 and Claude Sonnet 5.5 are priced at 0.05x the base input price.",
    },
  ],
} as const satisfies CacheTerms;
