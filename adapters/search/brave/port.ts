/**
 * Brave's LLM Context search. Results are transient by Brave's terms, so nothing here
 * keeps them. Only the query leaves, and it carries no identity.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { SearchPort, SearchQuery } from "@core/ports/search";

const endpoint = "https://api.search.brave.com/res/v1/llm/context";
const searchLimitMs = 5000;
const freshnessCodes = { day: "pd", week: "pw" } as const;

/**
 * The countries Brave's search takes for `country`, from its own list of country codes. A market's
 * country it does not list is left off the request, as every search went before (S2), so a code
 * it would refuse never fails a search.
 */
const braveCountries: ReadonlySet<string> = new Set([
  "AR",
  "AU",
  "AT",
  "BE",
  "BR",
  "CA",
  "CL",
  "DK",
  "FI",
  "FR",
  "DE",
  "HK",
  "IN",
  "ID",
  "IT",
  "JP",
  "KR",
  "MY",
  "MX",
  "NL",
  "NZ",
  "NO",
  "CN",
  "PL",
  "PT",
  "PH",
  "RU",
  "SA",
  "ZA",
  "ES",
  "SE",
  "CH",
  "TW",
  "TR",
  "GB",
  "US",
]);

const responseSchema = z.looseObject({
  grounding: z.looseObject({
    generic: z
      .array(
        z.looseObject({
          url: z.string(),
          title: z.string().optional(),
          snippets: z.array(z.string()).optional(),
        })
      )
      .default([]),
  }),
});

function requestUrl(query: SearchQuery) {
  const url = new URL(endpoint);
  url.searchParams.set("q", query.text);
  url.searchParams.set("count", String(query.maxResults ?? 6));
  url.searchParams.set("maximum_number_of_tokens", "4096");
  const country = query.country?.toUpperCase();
  if (country !== undefined && braveCountries.has(country)) {
    url.searchParams.set("country", country);
  }
  if (query.freshness && query.freshness !== "any") {
    url.searchParams.set("freshness", freshnessCodes[query.freshness]);
  }
  return url;
}

export function createBravePort(deps: AdapterDeps): SearchPort {
  return {
    async search(query, ctl) {
      const key = deps.env.BRAVE_SEARCH_API_KEY;
      if (!key) {
        throw new PortError(
          "search.missing_key",
          "BRAVE_SEARCH_API_KEY is not set.",
          { retryable: true }
        );
      }
      const started = deps.now();
      const response = await deps
        .fetch(requestUrl(query), {
          headers: {
            accept: "application/json",
            "x-subscription-token": key,
          },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(searchLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          // A slow vendor is a reason to try the next one, not to fail the turn.
          throw new PortError("search.unreachable", "Search did not answer.", {
            retryable: true,
            cause,
          });
        });
      if (!response.ok) {
        throw new PortError(
          "search.status",
          `Search answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const parsed = responseSchema.safeParse(await response.json());
      // Brave bills by the call, and this one was answered.
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (!parsed.success) {
        throw new PortError(
          "search.unreadable",
          "Search answered something this adapter cannot read.",
          { retryable: true }
        );
      }
      return {
        hits: parsed.data.grounding.generic
          .slice(0, query.maxResults ?? 6)
          .map((hit) => ({
            url: hit.url,
            title: hit.title ?? hit.url,
            snippet: (hit.snippets ?? []).join(" "),
          })),
        latencyMs: deps.now() - started,
      };
    },
  };
}
