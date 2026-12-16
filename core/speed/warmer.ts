/**
 * Keeping the shared prefix warm between sparse chats (decision SPD4; option 2 of
 * the cold-cache notes). A small deployment started 92% of its model spend cold because their
 * turns come further apart than a vendor keeps a prefix, not because the prefix moves (LS10). A
 * warm-up call sends only the shared prefix, our instructions and tool list, which are the same for
 * everyone, followed by one fixed made-up line, so nobody's words are kept any longer than before.
 *
 * A key is warmed only when:
 * - its prefix passed `warmablePrefix` (our own parts, shared by two or more people, no per-call
 *   value inside, above the cache floor);
 * - its tier is `allowed` by `cacheTierVerdict`, never a tier that holds state for hours;
 * - it has gone `life − margin` without a call, real or warm-up, so real traffic warms it for free;
 * - a real call came within `idleStopHours`, so a quiet night costs nothing;
 * - the day's warm-ups stay under the cap.
 */
import type { CacheTerms, CacheTier } from "@core/ports/llm-cache";
import { cacheTierVerdict } from "@core/ports/llm-cache";
import type { WarmablePrefix } from "./prefix";

interface WarmKey {
  readonly key: string;
  readonly prefix: WarmablePrefix;
  readonly terms: CacheTerms;
  readonly tierId: string;
  /** Uncached input price, dollars a million tokens. */
  readonly inputUsdPerMillion: number;
  /** When a real call last used this key. */
  readonly lastRealAt: number | undefined;
  /** When a call of any kind, warm-up included, last used it. */
  readonly lastAnyAt: number | undefined;
}

export interface WarmPlanInput {
  readonly now: number;
  readonly keys: readonly WarmKey[];
  readonly needsInCountry: boolean;
  readonly marginMinutes: number;
  readonly idleStopHours: number;
  readonly dailyCapUsd: number;
  readonly spentTodayUsd: number;
}

type WarmSkip =
  | "tier_not_allowed"
  | "unknown_tier"
  | "recently_used"
  | "idle_cell"
  | "never_used"
  | "over_cap";

export interface WarmPlan {
  readonly warm: readonly { readonly key: string; readonly costUsd: number }[];
  readonly skipped: readonly { readonly key: string; readonly why: WarmSkip }[];
}

/**
 * What a warm-up costs at most: the prefix written afresh, at the tier's write price. A warm-up
 * that lands while the prefix is still cached reads instead, and costs a twentieth of that.
 */
function warmCostUsd(
  prefix: WarmablePrefix,
  tier: CacheTier,
  inputUsdPerMillion: number
) {
  return (prefix.tokens * inputUsdPerMillion * tier.writeMultiplier) / 1e6;
}

/** A key is due once it has gone its tier's life, less the margin (at most half the life), unused. */
export function dueAfterMs(lifeMinutes: number, marginMinutes: number) {
  return (lifeMinutes - Math.min(marginMinutes, lifeMinutes / 2)) * 60_000;
}

export function planWarmups(input: WarmPlanInput): WarmPlan {
  const warm: { key: string; costUsd: number }[] = [];
  const skipped: { key: string; why: WarmSkip }[] = [];
  let spent = input.spentTodayUsd;
  for (const entry of input.keys) {
    const tier = entry.terms.tiers.find(({ id }) => id === entry.tierId);
    if (!tier) {
      skipped.push({ key: entry.key, why: "unknown_tier" });
      continue;
    }
    const reading = cacheTierVerdict(entry.terms, entry.tierId, {
      needsInCountry: input.needsInCountry,
    });
    if (reading.verdict !== "allowed") {
      skipped.push({ key: entry.key, why: "tier_not_allowed" });
      continue;
    }
    if (entry.lastRealAt === undefined) {
      skipped.push({ key: entry.key, why: "never_used" });
      continue;
    }
    if (input.now - entry.lastRealAt > input.idleStopHours * 3_600_000) {
      skipped.push({ key: entry.key, why: "idle_cell" });
      continue;
    }
    const due = dueAfterMs(tier.minLifeMinutes, input.marginMinutes);
    const last = Math.max(entry.lastAnyAt ?? 0, entry.lastRealAt);
    if (input.now - last < due) {
      skipped.push({ key: entry.key, why: "recently_used" });
      continue;
    }
    const costUsd = warmCostUsd(entry.prefix, tier, entry.inputUsdPerMillion);
    if (spent + costUsd > input.dailyCapUsd) {
      skipped.push({ key: entry.key, why: "over_cap" });
      continue;
    }
    spent += costUsd;
    warm.push({ key: entry.key, costUsd });
  }
  return { warm, skipped };
}

/** The one line a warm-up asks after the prefix: made up, the same every time, nobody's words. */
export const warmupLine = "Reply with the single word: ready.";

/**
 * A warm-up's parts: the shared prefix exactly as real calls send it, then the fixed line. The
 * adapter sends it with the route's own cache key and the smallest output it allows.
 */
export function warmupParts(prefix: WarmablePrefix) {
  return [
    ...prefix.parts,
    { kind: "message" as const, text: warmupLine },
  ] as const;
}

/**
 * How many warm-ups a key needs a day at a given gap between real calls: none while real calls
 * come inside the tier's life, else one every `life − margin` while the cell is not idle.
 */
export function warmupsPerDay(input: {
  readonly lifeMinutes: number;
  readonly marginMinutes: number;
  readonly activeHours: number;
  readonly realGapMinutes: number;
}) {
  const every = dueAfterMs(input.lifeMinutes, input.marginMinutes) / 60_000;
  if (input.realGapMinutes <= every) return 0;
  return Math.ceil((input.activeHours * 60) / every);
}
