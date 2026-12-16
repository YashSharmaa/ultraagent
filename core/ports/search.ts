import type { Ctl } from "./common";

/**
 * A vendor found nothing, so the next one in the chain is asked (decision RS5). An answer, not a
 * failure: it is never counted as a vendor's error.
 */
export const searchFoundNothing = "search.no_results";

export interface SearchQuery {
  readonly text: string;
  readonly maxResults?: number;
  readonly country?: string;
  readonly freshness?: "day" | "week" | "any";
  readonly includeDomains?: readonly string[];
}

export interface SearchHit {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
  readonly publishedAt?: string;
}

export interface SearchResults {
  readonly hits: readonly SearchHit[];
  /** What a vendor answered with no address to go with it, as a live weather feed does. */
  readonly answer?: string | undefined;
  readonly latencyMs: number;
}

export interface SearchPort {
  search(query: SearchQuery, ctl: Ctl): Promise<SearchResults>;
}
