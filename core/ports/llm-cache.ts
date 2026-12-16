/**
 * A model vendor's prompt-cache terms, as part of what its adapter declares about data handling
 * (decision SPD1), and what our zero-retention promise allows of each tier. A cache holds a
 * prompt's computed state for a while, so it is a kind of keeping: we use a tier only where it
 * keeps nothing longer than the vendor's own zero-retention terms allow. Each adapter's
 * `cache-terms.ts` holds its vendor's tiers, read from the vendor's own pages, with the quote.
 *
 * The rule (SPD1), which keeps LS7's five minutes and leaves the other options of the cold-cache
 * notes with the founders:
 * - **allowed**: what a call gets today without asking, where the vendor states it is compatible
 *   with zero data retention or holds it in memory for an hour at most (already inside each
 *   adapter's declaration); and a tier a call asks for that is held in memory only, stated
 *   compatible with zero retention, for 30 minutes or less (Anthropic's five minutes, LS7).
 * - **founders**: any longer hold a call must ask for (Anthropic's hour, OpenAI's 12 hours, Azure's
 *   extended retention), or a tier with no limit and no zero-retention statement.
 * - **refused**: state written at rest with no zero-retention statement for it, or, in a market
 *   that needs data in-country, a tier the vendor does not keep inside its region.
 */
import { z } from "zod";
import type { JsonValue } from "../control-plane/types";
import { forEachJsonNode } from "./json-walk";

/** A `cache_control` breakpoint as the vendors write it: its life, where one is named. */
const cacheControlSchema = z.looseObject({ ttl: z.string().optional() });
/** `prompt_cache_options` as read: a tier's `ttl`, and the mode (explicit writes only at breakpoints). */
const cacheOptionsSchema = z.strictObject({
  ttl: z.string().optional(),
  mode: z.enum(["explicit", "implicit"]).optional(),
});

export type CacheStorage = "memory" | "gpu-local" | "at-rest";

export interface CacheTier {
  readonly id: string;
  /** How a call asks for it, as the vendor's API writes it. */
  readonly ask: string;
  /** The least the vendor promises to keep it, in minutes after last use. */
  readonly minLifeMinutes: number;
  /** The most it says it keeps it; absent when no limit is stated. */
  readonly maxLifeMinutes?: number | undefined;
  readonly storage: CacheStorage;
  /** The vendor states this tier is compatible with zero data retention. */
  readonly zdrCompatible: boolean;
  /** The vendor states the state stays inside its regional or data-zone boundary. */
  readonly staysInRegion: boolean;
  /** A write's and a read's price, as multiples of uncached input. */
  readonly writeMultiplier: number;
  readonly readMultiplier: number;
  /** Used today without anyone asking. */
  readonly automatic: boolean;
}

export interface CacheTerms {
  readonly readOn: string;
  readonly tiers: readonly CacheTier[];
  /** Who can read a cache entry. */
  readonly isolation: string;
  /** Smallest prefix it caches, in tokens. */
  readonly minTokens: number;
  readonly evidence: readonly {
    readonly url: string;
    readonly quote: string;
  }[];
}

export type CacheVerdict = "allowed" | "founders" | "refused";

export interface CacheTierReading {
  readonly verdict: CacheVerdict;
  readonly reason:
    | "unknown_tier"
    | "written_at_rest"
    | "leaves_region"
    | "automatic_today"
    | "short_memory"
    | "longer_hold";
}

/** What our zero-retention promise allows of one tier, in a market (SPD1). */
export function cacheTierVerdict(
  terms: CacheTerms,
  tierId: string,
  market: { readonly needsInCountry: boolean }
): CacheTierReading {
  const tier = terms.tiers.find(({ id }) => id === tierId);
  if (!tier) return { verdict: "refused", reason: "unknown_tier" };
  if (tier.storage === "at-rest" && !tier.zdrCompatible) {
    return { verdict: "refused", reason: "written_at_rest" };
  }
  if (market.needsInCountry && !tier.staysInRegion) {
    return { verdict: "refused", reason: "leaves_region" };
  }
  const statedLimit =
    tier.storage === "memory" &&
    tier.maxLifeMinutes !== undefined &&
    tier.maxLifeMinutes <= 60;
  if (tier.automatic && (tier.zdrCompatible || statedLimit)) {
    return { verdict: "allowed", reason: "automatic_today" };
  }
  if (
    !tier.automatic &&
    tier.storage === "memory" &&
    tier.zdrCompatible &&
    tier.minLifeMinutes <= 30
  ) {
    return { verdict: "allowed", reason: "short_memory" };
  }
  return { verdict: "founders", reason: "longer_hold" };
}

/** The tier a call uses today without asking, which the warmer plans against. */
export function automaticTier(terms: CacheTerms) {
  return terms.tiers.find(({ automatic }) => automatic);
}

/**
 * What a request body asks of a vendor's cache, wherever in it the ask sits (decision WVR9): the
 * life of every `cache_control` breakpoint (absent is the vendor's default), any
 * `prompt_cache_retention`, and any `prompt_cache_options.ttl` (R3BY4). Read from the bytes about to go, so no caller can ask for a longer
 * hold by a route the adapter did not think of.
 */
export function cacheAsksIn(body: JsonValue) {
  const ttls: (string | undefined)[] = [];
  const retentions: string[] = [];
  // One walk on an explicit stack, in the order the body is written, with no copy of any level
  // (RLY5): every node is read once, with the key it sits under.
  forEachJsonNode(body, (inner, key) => {
    if (key === "cache_control") {
      const ask = cacheControlSchema.safeParse(inner);
      // An ask that cannot be read is an unknown tier, which is refused.
      ttls.push(ask.success ? ask.data.ttl : JSON.stringify(inner));
    } else if (key === "prompt_cache_retention") {
      const retention = z.string().safeParse(inner);
      retentions.push(
        retention.success ? retention.data : JSON.stringify(inner)
      );
    } else if (key === "prompt_cache_options") {
      // How the newer models ask for a tier (`ttl` "30m" or "12h"), read as a retention (R3BY4).
      // Anything in it beside a `ttl` and the mode is an ask nobody here has read: an unknown tier.
      const options = cacheOptionsSchema.safeParse(inner);
      if (!options.success) retentions.push(JSON.stringify(inner));
      else if (options.data.ttl !== undefined)
        retentions.push(options.data.ttl);
    }
  });
  return { ttls, retentions };
}

/**
 * The first tier asked that our zero-retention promise does not allow, or undefined when every one
 * is allowed. Read as for a market that needs data in-country, the strictest reading, because the
 * wire does not know the market: a tier that is not plainly allowed is never sent (WVR9).
 */
export function refusedCacheTier(
  terms: CacheTerms,
  tiersAsked: readonly string[]
) {
  return tiersAsked.find(
    (tier) =>
      cacheTierVerdict(terms, tier, { needsInCountry: true }).verdict !==
      "allowed"
  );
}
