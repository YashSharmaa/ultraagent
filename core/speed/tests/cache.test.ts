/**
 * Cache keys (SPD3) and the warmer's plan (SPD4), on made-up cache terms shaped as the vendors'
 * (the vendors' own are read in tests/speed/cache-terms.test.ts).
 */
import { describe, expect, it } from "vitest";
import type { CacheTerms } from "@core/ports/llm-cache";
import { cacheKeyFor, checkCacheKey, shardOf, shardsFor } from "../cache-key";
import { digestOf } from "../prefix";
import type { WarmablePrefix } from "../prefix";
import {
  dueAfterMs,
  planWarmups,
  warmupLine,
  warmupParts,
  warmupsPerDay,
} from "../warmer";

describe("cache keys (SPD3)", () => {
  const digest = digestOf("instructions and tools");

  it("is one key per cell, route and prompt version, and names no one", () => {
    const key = cacheKeyFor({
      cell: "in-1",
      route: "reply",
      prefixDigest: digest,
    });
    expect(key).toBe(`in-1-${digest}-reply`);
    expect(checkCacheKey(key, ["subject-7f3a91", "+919800000000"])).toEqual([]);
    expect(
      cacheKeyFor({
        cell: "in-1",
        route: "reply",
        prefixDigest: digestOf("v2"),
      })
    ).not.toBe(key);
  });

  it("refuses a key that carries a person, a session or odd characters", () => {
    expect(
      checkCacheKey("in-1-reply-subject-7f3a91", ["subject-7f3a91"])
    ).toEqual(["names_someone"]);
    expect(checkCacheKey("in-1 reply/ana", [])).toEqual(["not_plain"]);
    expect(checkCacheKey("k".repeat(65), [])).toEqual(["too_long"]);
  });

  it("splits a busy route into shards under 15 calls a minute each, a conversation keeping its shard", () => {
    expect(shardsFor(1)).toBe(1);
    expect(shardsFor(12)).toBe(1);
    expect(shardsFor(13)).toBe(2);
    expect(shardsFor(60)).toBe(5);
    const shard = shardOf("conversation-1", 5);
    expect(shardOf("conversation-1", 5)).toBe(shard);
    expect(shard).toBeGreaterThanOrEqual(0);
    expect(shard).toBeLessThan(5);
    expect(
      cacheKeyFor({
        cell: "us-1",
        route: "coordinator",
        prefixDigest: digest,
        shard: 3,
      })
    ).toMatch(/-coordinator-s3$/u);
  });
});

const thirtyMinutes: CacheTerms = {
  readOn: "2026-11-14",
  minTokens: 1024,
  isolation: "organization",
  evidence: [],
  tiers: [
    {
      id: "short",
      ask: "automatic",
      minLifeMinutes: 30,
      storage: "gpu-local",
      zdrCompatible: true,
      staysInRegion: true,
      writeMultiplier: 1.25,
      readMultiplier: 0.05,
      automatic: true,
    },
    {
      id: "long",
      ask: "ttl 12h",
      minLifeMinutes: 720,
      storage: "gpu-local",
      zdrCompatible: true,
      staysInRegion: true,
      writeMultiplier: 2.5,
      readMultiplier: 0.05,
      automatic: false,
    },
    {
      id: "hour",
      ask: "ttl 1h",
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
};

describe("the warmer's plan (SPD4)", () => {
  const prefix: WarmablePrefix = {
    parts: [{ kind: "instructions", text: "x".repeat(40_000) }],
    tokens: 10_000,
    digest: digestOf("x"),
  };
  const minute = 60_000;
  const now = 1_000 * minute;
  const key = (
    over: Partial<Parameters<typeof planWarmups>[0]["keys"][number]> = {}
  ) => ({
    key: "in-1-abc-reply",
    prefix,
    terms: thirtyMinutes,
    tierId: "short",
    inputUsdPerMillion: 1,
    lastRealAt: now - 40 * minute,
    lastAnyAt: now - 40 * minute,
    ...over,
  });
  const plan = (keys: ReturnType<typeof key>[], spent = 0) =>
    planWarmups({
      now,
      keys,
      needsInCountry: true,
      marginMinutes: 5,
      idleStopHours: 12,
      dailyCapUsd: 0.25,
      spentTodayUsd: spent,
    });

  it("warms a key gone 25 minutes unused on the 30-minute tier, at most a write's price", () => {
    expect(dueAfterMs(30, 5)).toBe(25 * minute);
    expect(plan([key()]).warm).toEqual([
      { key: "in-1-abc-reply", costUsd: 0.0125 },
    ]);
  });

  it("leaves a key real traffic keeps warm, a quiet cell, a key never used, and anything past the cap", () => {
    expect(plan([key({ lastAnyAt: now - 10 * minute })]).skipped[0]?.why).toBe(
      "recently_used"
    );
    expect(
      plan([key({ lastRealAt: now - 13 * 60 * minute })]).skipped[0]?.why
    ).toBe("idle_cell");
    expect(plan([key({ lastRealAt: undefined })]).skipped[0]?.why).toBe(
      "never_used"
    );
    expect(plan([key()], 0.245).skipped[0]?.why).toBe("over_cap");
  });

  it("never warms on a tier that holds for hours", () => {
    expect(plan([key({ tierId: "long" })]).skipped[0]?.why).toBe(
      "tier_not_allowed"
    );
    expect(plan([key({ tierId: "hour" })]).skipped[0]?.why).toBe(
      "tier_not_allowed"
    );
  });

  it("sends the shared prefix and one fixed made-up line, nothing else", () => {
    expect(warmupParts(prefix)).toEqual([
      ...prefix.parts,
      { kind: "message", text: warmupLine },
    ]);
  });

  it("costs nothing while real calls come inside the tier's life", () => {
    expect(
      warmupsPerDay({
        lifeMinutes: 30,
        marginMinutes: 5,
        activeHours: 16,
        realGapMinutes: 10,
      })
    ).toBe(0);
    expect(
      warmupsPerDay({
        lifeMinutes: 30,
        marginMinutes: 5,
        activeHours: 16,
        realGapMinutes: 45,
      })
    ).toBe(39);
  });
});
