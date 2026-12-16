/**
 * Each vendor's prompt-cache tiers, read on 2026-11-14 from its own pages, against our zero-retention
 * promise (decision SPD1): today's tiers and LS7's five minutes allowed, every longer hold the
 * founders', state at rest refused.
 */
import { describe, expect, it } from "vitest";
import { anthropicCacheTerms } from "@adapters/llm/anthropic/cache-terms";
import { azureOpenaiCacheTerms } from "@adapters/llm/azure-openai/cache-terms";
import { bedrockAnthropicCacheTerms } from "@adapters/llm/bedrock-anthropic/cache-terms";
import { openaiCacheTerms } from "@adapters/llm/openai/cache-terms";
import { openrouterCacheTerms } from "@adapters/llm/openrouter/cache-terms";
import { cacheTierVerdict } from "@core/ports/llm-cache";
import type { CacheTerms } from "@core/ports/llm-cache";

function read(terms: CacheTerms, id: string, needsInCountry = false) {
  return cacheTierVerdict(terms, id, { needsInCountry }).verdict;
}

describe("each vendor's cache tiers, against zero retention (SPD1)", () => {
  it("allows what calls get today, and the five minutes LS7 asks for", () => {
    expect(read(openaiCacheTerms, "openai-30m")).toBe("allowed");
    expect(read(azureOpenaiCacheTerms, "azure-in-memory")).toBe("allowed");
    expect(read(openrouterCacheTerms, "openrouter-provider-in-memory")).toBe(
      "allowed"
    );
    expect(read(anthropicCacheTerms, "anthropic-5m")).toBe("allowed");
    expect(read(bedrockAnthropicCacheTerms, "bedrock-5m")).toBe("allowed");
  });

  it("leaves every longer hold to the founders", () => {
    expect(read(openaiCacheTerms, "openai-12h")).toBe("founders");
    expect(read(azureOpenaiCacheTerms, "azure-extended")).toBe("founders");
    expect(read(anthropicCacheTerms, "anthropic-1h")).toBe("founders");
    expect(read(bedrockAnthropicCacheTerms, "bedrock-1h")).toBe("founders");
  });

  it("refuses state at rest with no zero-retention statement, a tier that leaves the region where a market needs it in-country, and an unknown tier", () => {
    const atRest: CacheTerms = {
      readOn: "2026-11-14",
      minTokens: 1024,
      isolation: "project",
      evidence: [],
      tiers: [
        {
          id: "durable",
          ask: "auto",
          minLifeMinutes: 3,
          storage: "at-rest",
          zdrCompatible: false,
          staysInRegion: true,
          writeMultiplier: 1,
          readMultiplier: 0.1,
          automatic: true,
        },
        {
          id: "roams",
          ask: "auto",
          minLifeMinutes: 5,
          maxLifeMinutes: 10,
          storage: "memory",
          zdrCompatible: true,
          staysInRegion: false,
          writeMultiplier: 1,
          readMultiplier: 0.1,
          automatic: true,
        },
      ],
    };
    expect(read(atRest, "durable")).toBe("refused");
    expect(read(atRest, "roams", true)).toBe("refused");
    expect(read(atRest, "roams", false)).toBe("allowed");
    expect(read(openaiCacheTerms, "nope")).toBe("refused");
  });

  it("cites a page and a quote for every vendor, read today", () => {
    for (const terms of [
      openaiCacheTerms,
      azureOpenaiCacheTerms,
      anthropicCacheTerms,
      bedrockAnthropicCacheTerms,
      openrouterCacheTerms,
    ]) {
      expect(terms.readOn).toBe("2026-11-14");
      expect(terms.evidence.length).toBeGreaterThan(0);
      for (const { url, quote } of terms.evidence) {
        expect(url).toMatch(/^https:\/\//u);
        expect(quote.length).toBeGreaterThan(40);
      }
    }
  });
});
