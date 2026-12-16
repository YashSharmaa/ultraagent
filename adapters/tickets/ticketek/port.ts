/**
 * Ticketek's Ignition partner API, for what is on in Australia (round 2b, builder TX, decision
 * TKX2): its Product Search, read with the partner key and token Ticketek provisions. Ticketek
 * gives both only to a partner it has approved, and its Baskets API (a hold with an expiry, then a
 * purchase) waits on that agreement and its sandbox: the search is built from the public pages and
 * proved on a fake of their documented envelope, and each hit's own fields, which those pages do
 * not list, are read by the names they are most likely to carry and checked again on the sandbox.
 * Off until the founders sign and add the key. Buying stays on Ticketek's own site.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { Offer } from "@core/ports/booking/offers";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

const endpoint = "https://ignition.ticketek.com.au/products/search";
const searchLimitMs = 5000;

/** A field's value as a search index returns it: one value, or a list of them. */
const value = z.union([
  z.string(),
  z.number(),
  z.array(z.union([z.string(), z.number()])),
]);
const responseSchema = z.looseObject({
  hits: z.looseObject({
    found: z.number().optional(),
    hit: z.array(
      z.looseObject({
        id: z.string(),
        fields: z.record(z.string(), value).optional(),
      })
    ),
  }),
});

function first(
  fields: Readonly<Record<string, z.infer<typeof value>>>,
  names: readonly string[]
) {
  for (const name of names) {
    const found = fields[name];
    const one = Array.isArray(found) ? found[0] : found;
    if (one !== undefined && String(one).trim() !== "") return String(one);
  }
  return undefined;
}

export function createTicketekPort(deps: AdapterDeps): TicketsPort {
  return {
    books: false,
    async search(query: EventQuery, ctl) {
      const key = deps.env.TICKETEK_API_KEY;
      const token = deps.env.TICKETEK_ACCESS_TOKEN;
      if (!key || !token) {
        throw new PortError(
          "tickets.missing_key",
          "TICKETEK_API_KEY and TICKETEK_ACCESS_TOKEN are not both set.",
          { retryable: true }
        );
      }
      const url = new URL(endpoint);
      url.searchParams.set(
        "q",
        [query.keyword, query.city].filter(Boolean).join(" ")
      );
      const response = await deps
        .fetch(url, {
          headers: {
            accept: "application/json",
            "x-api-key": key,
            authorization: `Bearer ${token}`,
            // Ticketek's tracing id for one request, made fresh: nothing of the person in it.
            correlationid: crypto.randomUUID(),
          },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(searchLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "tickets.unreachable",
            "Ticketek did not answer.",
            {
              retryable: true,
              cause,
            }
          );
        });
      if (!response.ok) {
        throw new PortError(
          "tickets.status",
          `Ticketek answered ${String(response.status)}.`,
          {
            retryable: true,
          }
        );
      }
      const read = responseSchema.safeParse(await response.json());
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (!read.success) {
        throw new PortError(
          "tickets.unreadable",
          "Ticketek answered something unreadable.",
          {
            retryable: true,
          }
        );
      }
      const offers = read.data.hits.hit
        .slice(0, query.maxResults)
        .flatMap((hit): Offer[] => {
          const fields = hit.fields ?? {};
          const title = first(fields, [
            "name",
            "title",
            "product_name",
            "productname",
          ]);
          if (title === undefined) return [];
          const page = first(fields, ["url", "product_url", "link"]);
          const starts = first(fields, [
            "start_date",
            "performance_date",
            "date",
            "first_date",
          ]);
          const price = Number(
            first(fields, ["min_price", "price_from", "lowest_price"])
          );
          return [
            {
              id: hit.id,
              vertical: "event",
              title,
              supplier: "Ticketek",
              price:
                Number.isFinite(price) && price > 0
                  ? { amountMinor: Math.round(price * 100), currency: "AUD" }
                  : undefined,
              startsAt: starts?.slice(0, 16),
              where: [
                first(fields, ["venue", "venue_name"]),
                first(fields, ["city", "venue_city", "state"]),
              ]
                .filter(Boolean)
                .join(", "),
              link: page?.startsWith("https://") ? page : undefined,
              completion: "link",
              terms:
                "no change-of-mind refunds unless Refundable Tickets is added",
            },
          ];
        });
      return { offers, partial: false, attributions: [{ text: "Ticketek" }] };
    },
    book() {
      return Promise.reject(new PortUnsupportedError("ticketek", "booking"));
    },
  };
}
