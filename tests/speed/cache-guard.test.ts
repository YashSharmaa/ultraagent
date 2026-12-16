/**
 * No cache that conflicts with zero retention is ever asked for (SP item 3; decisions SPD1, WVR9).
 * Each model adapter's wire reads the cache asks in the bytes about to go, wherever they sit, maps
 * them to its vendor's tiers, and refuses any tier `cacheTierVerdict` does not call allowed, read
 * as for a market that needs data in-country. What each sends today (OpenAI's and Azure's own
 * in-memory cache, Claude's five minutes) still goes.
 */
import { describe, expect, it, vi } from "vitest";
import { anthropicCacheTerms } from "@adapters/llm/anthropic/cache-terms";
import {
  cacheTiersAskedOf as anthropicTiers,
  guardedFetch as anthropicFetch,
} from "@adapters/llm/anthropic/wire";
import { azureOpenaiCacheTerms } from "@adapters/llm/azure-openai/cache-terms";
import { cacheTiersAskedOf as azureTiers } from "@adapters/llm/azure-openai/wire";
import { bedrockAnthropicCacheTerms } from "@adapters/llm/bedrock-anthropic/cache-terms";
import { cacheTiersAskedOf as bedrockTiers } from "@adapters/llm/bedrock-anthropic/wire";
import { openaiCacheTerms } from "@adapters/llm/openai/cache-terms";
import {
  cacheTiersAskedOf as openaiTiers,
  guardedFetch as openaiFetch,
} from "@adapters/llm/openai/wire";
import { openrouterCacheTerms } from "@adapters/llm/openrouter/cache-terms";
import { cacheTiersAskedOf as openrouterTiers } from "@adapters/llm/openrouter/wire";
import type { DataHandling, JsonValue } from "@core/control-plane/types";
import {
  cacheAsksIn,
  cacheTierVerdict,
  refusedCacheTier,
} from "@core/ports/llm-cache";
import type { CacheTerms } from "@core/ports/llm-cache";

const vendors: readonly {
  readonly name: string;
  readonly terms: CacheTerms;
  readonly tiersOf: (body: JsonValue) => readonly string[];
  /** What the adapter sends today, which must still go. */
  readonly today: JsonValue;
  /** One ask for every tier the promise does not allow. */
  readonly conflicting: readonly JsonValue[];
}[] = [
  {
    name: "openai",
    terms: openaiCacheTerms,
    tiersOf: openaiTiers,
    today: { model: "m", prompt_cache_key: "k", input: [] },
    conflicting: [
      { prompt_cache_retention: "24h" },
      { prompt_cache_retention: "forever" },
      { input: [{ cache_control: { type: "ephemeral" } }] },
      // How GPT-5.6 and later ask for the 12-hour tier, in the guide the terms quote (R3BY4).
      { prompt_cache_options: { ttl: "12h" } },
      { prompt_cache_options: { ttl: "12h", scope: "org" } },
      { prompt_cache_options: "12h" },
    ],
  },
  {
    name: "azure",
    terms: azureOpenaiCacheTerms,
    tiersOf: azureTiers,
    today: {
      model: "m",
      prompt_cache_key: "k",
      prompt_cache_retention: "in_memory",
    },
    conflicting: [
      { prompt_cache_retention: "24h" },
      { prompt_cache_options: { ttl: "12h" } },
    ],
  },
  {
    name: "anthropic",
    terms: anthropicCacheTerms,
    tiersOf: anthropicTiers,
    today: {
      system: [
        { type: "text", text: "x", cache_control: { type: "ephemeral" } },
      ],
    },
    conflicting: [
      {
        messages: [
          { content: [{ cache_control: { type: "ephemeral", ttl: "1h" } }] },
        ],
      },
      { cache_control: { type: "ephemeral", ttl: "24h" } },
    ],
  },
  {
    name: "bedrock",
    terms: bedrockAnthropicCacheTerms,
    tiersOf: bedrockTiers,
    today: { system: [{ cache_control: { type: "ephemeral", ttl: "5m" } }] },
    conflicting: [
      { tools: [{ cache_control: { type: "ephemeral", ttl: "1h" } }] },
    ],
  },
  {
    name: "openrouter",
    terms: openrouterCacheTerms,
    tiersOf: openrouterTiers,
    today: { model: "m", cache_control: { type: "ephemeral", ttl: "5m" } },
    conflicting: [
      { cache_control: { type: "ephemeral", ttl: "1h" } },
      { messages: [{ content: [{ cache_control: { ttl: "1h" } }] }] },
    ],
  },
];

describe("no cache that conflicts with zero retention is asked for (WVR9)", () => {
  it("finds every cache ask in a body, however deep", () => {
    expect(
      cacheAsksIn({
        prompt_cache_retention: "24h",
        messages: [
          {
            content: [{ cache_control: { ttl: "1h" } }, { cache_control: {} }],
          },
        ],
      })
    ).toEqual({ ttls: ["1h", undefined], retentions: ["24h"] });
  });

  it.each(vendors)(
    "$name: what it sends today still goes",
    ({ terms, tiersOf, today }) => {
      expect(refusedCacheTier(terms, tiersOf(today))).toBeUndefined();
    }
  );

  it.each(vendors)(
    "$name: every tier the promise does not allow is refused, in any market",
    ({ terms, tiersOf, conflicting }) => {
      for (const body of conflicting) {
        expect(refusedCacheTier(terms, tiersOf(body))).toBeDefined();
      }
      // Every tier the vendor lists that is not plainly allowed somewhere has an ask refused here.
      const longer = terms.tiers.filter(
        (tier) =>
          cacheTierVerdict(terms, tier.id, { needsInCountry: true }).verdict !==
          "allowed"
      );
      for (const tier of longer) {
        const asked = conflicting.flatMap((body) => tiersOf(body));
        expect(asked).toContain(tier.id);
      }
    }
  );

  it("stops a longer hold at OpenAI's wire before anything leaves", async () => {
    const egress = vi.fn<typeof fetch>();
    // SAFETY: the guard reads the declaration's required parameters only after the cache check.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only the fields this path reads.
    const send = openaiFetch({} as DataHandling, egress);
    await expect(
      send("https://api.openai.com/v1/responses", {
        method: "POST",
        body: JSON.stringify({
          model: "m",
          store: false,
          prompt_cache_retention: "24h",
          input: [],
        }),
      })
    ).rejects.toMatchObject({ code: "openai.cache_tier_refused" });
    expect(egress).not.toHaveBeenCalled();
  });

  it("stops the 12-hour tier asked the newer way at OpenAI's wire, before anything leaves (R3BY4)", async () => {
    const egress = vi.fn<typeof fetch>();
    // SAFETY: the guard reads the declaration's required parameters only after the cache check.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only the fields this path reads.
    const send = openaiFetch({} as DataHandling, egress);
    await expect(
      send("https://api.openai.com/v1/responses", {
        method: "POST",
        body: JSON.stringify({
          model: "m",
          store: false,
          prompt_cache_key: "k",
          prompt_cache_options: { ttl: "12h" },
          input: [],
        }),
      })
    ).rejects.toMatchObject({ code: "openai.cache_tier_refused" });
    expect(egress).not.toHaveBeenCalled();
  });

  it("reads the newer way of asking as an ask, and the 30 minutes everyone gets as allowed", () => {
    expect(
      cacheAsksIn({ prompt_cache_options: { ttl: "30m" } }).retentions
    ).toEqual(["30m"]);
    expect(
      refusedCacheTier(
        openaiCacheTerms,
        openaiTiers({ prompt_cache_options: { ttl: "30m" } })
      )
    ).toBeUndefined();
  });

  it("stops Claude's hour at Anthropic's wire before anything leaves", async () => {
    const egress = vi.fn<typeof fetch>();
    await expect(
      anthropicFetch(egress)("https://api.anthropic.com/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "m",
          inference_geo: "us",
          system: [
            {
              type: "text",
              text: "x",
              cache_control: { type: "ephemeral", ttl: "1h" },
            },
          ],
          messages: [],
        }),
      })
    ).rejects.toMatchObject({ code: "anthropic.cache_tier_refused" });
    expect(egress).not.toHaveBeenCalled();
  });
});

describe("each adapter's cache use today, as explain prints it (SP item 3)", () => {
  it("is allowed for every model adapter in every market, an in-country one included", async () => {
    const { cacheUseOf } = await import("@compose/cache-terms");
    const ids = [
      "openai",
      "azure-openai",
      "azure-openai-eu",
      "azure-openai-au",
      "anthropic",
      "bedrock-anthropic",
      "bedrock-anthropic-eu",
      "bedrock-anthropic-uk",
      "bedrock-anthropic-au",
      "openrouter",
    ];
    for (const id of ids) {
      for (const needsInCountry of [false, true]) {
        expect(cacheUseOf(id, { needsInCountry })?.reading.verdict).toBe(
          "allowed"
        );
      }
    }
    expect(cacheUseOf("typesafe", { needsInCountry: false })).toBeUndefined();
  });
});
