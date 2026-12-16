/**
 * Latency-aware routing inside a model's pin, as an option (decision SPD7; research item 5, BEAR,
 * arXiv 2607.18253). BEAR predicts each instance's time to first token from its live batch and
 * picks the instance with the best usefulness inside a latency target, +30.5% over the best
 * baseline. A vendor's batches are not ours to see, so we use what we can: each provider's recent
 * first-token times, from content-free probes and real calls, and weigh the chance of answering
 * inside the target against price, as BEAR's utility does.
 *
 * What it never does:
 * - **Widen the pin.** It only reorders providers the model is already pinned to (zero retention, no
 *   data collection, the checked precisions); a provider outside `only` is dropped, never added.
 * - **Break a warm cache.** OpenRouter keeps a conversation on the provider whose cache is warm,
 *   and a call that names an order turns that off. A warm cache skips the prefill that is most of
 *   a first token's wait, so a call whose conversation is warm keeps the default routing.
 * - **Act on noise.** It names an order only when the best provider's chance of answering in time
 *   is clearly better than the default's (its interval's lower end above the other's upper end) on
 *   enough samples. Otherwise it may still ask OpenRouter to deprioritize slow endpoints by a
 *   threshold, which OpenRouter says never stops a call from being served.
 */
import type { LatencyBook } from "./latency";

interface RouteCandidate {
  readonly provider: string;
  /** What a typical call costs on it, in dollars, where providers differ. */
  readonly costUsd?: number | undefined;
}

export type LatencyRouteDecision =
  | {
      readonly kind: "default";
      readonly reason:
        | "off"
        | "cache_warm"
        | "too_few_samples"
        | "no_clear_gap"
        | "one_provider";
    }
  | {
      readonly kind: "thresholds";
      /** OpenRouter's `preferred_max_latency`, in seconds, at p90. */
      readonly preferredMaxLatency: { readonly p90: number };
      readonly reason: "no_clear_gap";
    }
  | {
      readonly kind: "order";
      readonly order: readonly string[];
      readonly reason: "clear_gap";
      readonly chances: Readonly<Record<string, number>>;
    };

export interface LatencyRouteInput {
  readonly enabled: boolean;
  /** The providers the model is pinned to, in the pin's own order. */
  readonly pinned: readonly string[];
  readonly candidates: readonly RouteCandidate[];
  readonly book: LatencyBook;
  /** The book's key for a provider of this model. */
  readonly targetOf: (provider: string) => string;
  readonly targetMs: number;
  readonly minSamples: number;
  readonly costWeight: number;
  /** The conversation's last call read cached tokens inside the cache's life. */
  readonly cacheWarm: boolean;
  /** Also send a threshold when there is no clear gap. */
  readonly thresholds: boolean;
  readonly now: number;
}

export function latencyRoute(input: LatencyRouteInput): LatencyRouteDecision {
  if (!input.enabled) return { kind: "default", reason: "off" };
  if (input.cacheWarm) return { kind: "default", reason: "cache_warm" };
  const pinned = new Set(input.pinned);
  const inPin = input.candidates.filter(({ provider }) => pinned.has(provider));
  if (inPin.length < 2) return { kind: "default", reason: "one_provider" };
  const readings = inPin.map((candidate) => ({
    candidate,
    within: input.book.within(
      input.targetOf(candidate.provider),
      "firstTokenMs",
      input.targetMs,
      input.now
    ),
  }));
  if (readings.some(({ within }) => within.n < input.minSamples)) {
    return { kind: "default", reason: "too_few_samples" };
  }
  const dearest = Math.max(
    ...inPin.map(({ costUsd }) => costUsd ?? 0),
    Number.EPSILON
  );
  const utility = (reading: (typeof readings)[number]) =>
    reading.within.good / reading.within.n -
    input.costWeight * ((reading.candidate.costUsd ?? 0) / dearest);
  const ranked = readings.toSorted((a, b) => utility(b) - utility(a));
  const best = ranked[0];
  // The default is the pin's first provider: what OpenRouter is asked for without an order.
  const fallback = readings.find(
    ({ candidate }) => candidate.provider === input.pinned[0]
  );
  if (
    best &&
    fallback &&
    best.candidate.provider !== fallback.candidate.provider &&
    best.within.low > fallback.within.high
  ) {
    return {
      kind: "order",
      order: ranked.map(({ candidate }) => candidate.provider),
      reason: "clear_gap",
      chances: Object.fromEntries(
        readings.map(({ candidate, within }) => [
          candidate.provider,
          within.good / within.n,
        ])
      ),
    };
  }
  if (input.thresholds) {
    return {
      kind: "thresholds",
      preferredMaxLatency: { p90: input.targetMs / 1000 },
      reason: "no_clear_gap",
    };
  }
  return { kind: "default", reason: "no_clear_gap" };
}

/**
 * The decision as OpenRouter's provider preferences, beside the pin's own, never replacing them.
 * An order names only pinned providers; the result is checked again here.
 */
export interface LatencyPreferences {
  readonly order?: readonly string[];
  readonly preferred_max_latency?: { readonly p90: number };
}

export function routePreferences(
  decision: LatencyRouteDecision,
  pinned: readonly string[]
): LatencyPreferences {
  if (decision.kind === "order") {
    const allowed = new Set(pinned);
    const order = decision.order.filter((provider) => allowed.has(provider));
    return order.length > 0 ? { order } : {};
  }
  if (decision.kind === "thresholds") {
    return { preferred_max_latency: { ...decision.preferredMaxLatency } };
  }
  return {};
}
