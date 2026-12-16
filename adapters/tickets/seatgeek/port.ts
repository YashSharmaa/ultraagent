/**
 * SeatGeek's Platform API: what is on, where and when, with the lowest listed price and the
 * event's own page (round 2b, builder TX, decision TKX2). Buying is never done here: SeatGeek's
 * checkout is the person's own, and buying event tickets by machine is what the ticket laws are
 * about (TKX3), so every event is a link. The search carries words, a city and dates, and nothing
 * about who is asking.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { Offer } from "@core/ports/booking/offers";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

const endpoint = "https://api.seatgeek.com/2/events";
const searchLimitMs = 5000;

const eventSchema = z.looseObject({
  id: z.number(),
  title: z.string(),
  url: z.string().optional(),
  datetime_local: z.string().optional(),
  datetime_tbd: z.boolean().optional(),
  venue: z
    .looseObject({
      name: z.string().optional(),
      city: z.string().optional(),
      state: z.string().nullable().optional(),
      timezone: z.string().optional(),
      location: z.looseObject({ lat: z.number(), lon: z.number() }).optional(),
    })
    .optional(),
  stats: z
    .looseObject({ lowest_price: z.number().nullable().optional() })
    .optional(),
});
const responseSchema = z.looseObject({ events: z.array(z.unknown()) });

export function createSeatGeekPort(deps: AdapterDeps): TicketsPort {
  return {
    books: false,
    async search(query: EventQuery, ctl) {
      const clientId = deps.env.SEATGEEK_CLIENT_ID;
      if (!clientId) {
        throw new PortError(
          "tickets.missing_key",
          "SEATGEEK_CLIENT_ID is not set.",
          {
            retryable: true,
          }
        );
      }
      const url = new URL(endpoint);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("q", query.keyword);
      url.searchParams.set("per_page", String(Math.min(query.maxResults, 20)));
      url.searchParams.set("sort", "datetime_local.asc");
      if (query.city) url.searchParams.set("venue.city", query.city);
      if (query.countryCode)
        url.searchParams.set("venue.country", query.countryCode.toUpperCase());
      if (query.from)
        url.searchParams.set("datetime_local.gte", `${query.from}T00:00:00`);
      if (query.to)
        url.searchParams.set("datetime_local.lte", `${query.to}T23:59:59`);
      const response = await deps
        .fetch(url, {
          headers: { accept: "application/json" },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(searchLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "tickets.unreachable",
            "SeatGeek did not answer.",
            {
              retryable: true,
              cause,
            }
          );
        });
      if (!response.ok) {
        throw new PortError(
          "tickets.status",
          `SeatGeek answered ${String(response.status)}.`,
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
          "SeatGeek answered something unreadable.",
          {
            retryable: true,
          }
        );
      }
      const offers = read.data.events.flatMap((raw): Offer[] => {
        const event = eventSchema.safeParse(raw);
        if (!event.success) return [];
        const found = event.data;
        const lowest = found.stats?.lowest_price;
        return [
          {
            id: String(found.id),
            vertical: "event",
            title: found.title,
            supplier: "SeatGeek",
            price:
              lowest !== undefined && lowest !== null
                ? { amountMinor: Math.round(lowest * 100), currency: "USD" }
                : undefined,
            // A time still to be announced is a day only, never a made-up clock.
            startsAt:
              found.datetime_tbd === true
                ? found.datetime_local?.slice(0, 10)
                : found.datetime_local?.slice(0, 16),
            where: [found.venue?.name, found.venue?.city]
              .filter(Boolean)
              .join(", "),
            point: found.venue?.location
              ? {
                  latitude: found.venue.location.lat,
                  longitude: found.venue.location.lon,
                }
              : undefined,
            link: found.url,
            completion: "link",
            terms:
              lowest !== undefined && lowest !== null
                ? "lowest listed price, before SeatGeek's fees; all sales are final"
                : "all sales are final",
          },
        ];
      });
      return { offers, partial: false, attributions: [{ text: "SeatGeek" }] };
    },
    book() {
      return Promise.reject(new PortUnsupportedError("seatgeek", "booking"));
    },
  };
}
