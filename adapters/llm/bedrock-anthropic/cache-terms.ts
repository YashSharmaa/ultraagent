/**
 * Amazon Bedrock's prompt-cache terms for Claude, read on 2026-11-14 (decision SPD1), with
 * Anthropic's own statement for Claude on Bedrock. Nothing is cached unless a call asks.
 */
import type { CacheTerms } from "@core/ports/llm-cache";

export const bedrockAnthropicCacheTerms = {
  readOn: "2026-11-14",
  minTokens: 512,
  isolation:
    "Per organization; an entry is read only on the server that wrote it",
  tiers: [
    {
      id: "bedrock-5m",
      ask: 'cache_control {"type": "ephemeral"} or a cachePoint',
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
      id: "bedrock-1h",
      ask: '"ttl": "1h" on the checkpoint',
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
      url: "https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html",
      quote:
        "The cache has a Time To Live (TTL), which resets with each successful cache hit ... Supported TTL: 5 minutes, 1 hour (Claude Opus 5.5, Sonnet 5.5). A cache entry is stored on the server that processed the request, and a later request can read it only if that server handles it before the entry expires.",
    },
    {
      url: "https://platform.claude.com/docs/en/build-with-claude/prompt-caching",
      quote:
        "Claude Models on Google Cloud (Google managed) and Bedrock maintain organization-level cache isolation. KV cache representations and cryptographic hashes are held in memory for the cache TTL and promptly deleted after expiry.",
    },
  ],
} as const satisfies CacheTerms;
