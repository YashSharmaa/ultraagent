/**
 * Ticketmaster's Discovery API: what is on, where and when, with the event's own page. Buying is
 * never done here. Its partner interface is closed to anyone without a distribution deal, its
 * consumer terms bar automated buying, and ticket-bot laws apply, so every event is a link.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { Offer } from "@core/ports/booking/offers";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

const endpoint = "https://app.ticketmaster.com/discovery/v2/events.json";
const searchLimitMs = 5000;

const eventSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  url: z.string().optional(),
  dates: z
    .looseObject({
      start: z
        .looseObject({
          localDate: z.string().optional(),
          localTime: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  priceRanges: z
    .array(z.looseObject({ min: z.number(), currency: z.string() }))
    .optional(),
  _embedded: z
    .looseObject({
      venues: z
        .array(
          z.looseObject({
            name: z.string().optional(),
            city: z.looseObject({ name: z.string() }).optional(),
          })
        )
        .optional(),
    })
    .optional(),
});
const responseSchema = z.looseObject({
  _embedded: z.looseObject({ events: z.array(z.unknown()) }).optional(),
});

function digitsOf(currency: string) {
  return (
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

export function createTicketmasterPort(deps: AdapterDeps): TicketsPort {
  return {
    books: false,
    async search(query: EventQuery, ctl) {
      const key = deps.env.TICKETMASTER_API_KEY;
      if (!key) {
        throw new PortError(
          "tickets.missing_key",
          "TICKETMASTER_API_KEY is not set.",
          {
            retryable: true,
          }
        );
      }
      const url = new URL(endpoint);
      url.searchParams.set("apikey", key);
      url.searchParams.set("keyword", query.keyword);
      url.searchParams.set("size", String(Math.min(query.maxResults, 20)));
      url.searchParams.set("sort", "date,asc");
      if (query.city) url.searchParams.set("city", query.city);
      if (query.countryCode)
        url.searchParams.set("countryCode", query.countryCode);
      if (query.from)
        url.searchParams.set("startDateTime", `${query.from}T00:00:00Z`);
      if (query.to)
        url.searchParams.set("endDateTime", `${query.to}T23:59:59Z`);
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
            "Ticketmaster did not answer.",
            {
              retryable: true,
              cause,
            }
          );
        });
      if (!response.ok) {
        throw new PortError(
          "tickets.status",
          `Ticketmaster answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const read = responseSchema.safeParse(await response.json());
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (!read.success) {
        throw new PortError(
          "tickets.unreadable",
          "Ticketmaster answered something unreadable.",
          {
            retryable: true,
          }
        );
      }
      // oxlint-disable-next-line eslint/no-underscore-dangle -- Ticketmaster names its own field.
      const events = read.data._embedded?.events ?? [];
      const offers = events.flatMap((raw): Offer[] => {
        const event = eventSchema.safeParse(raw);
        if (!event.success) return [];
        const found = event.data;
        const start = found.dates?.start;
        // oxlint-disable-next-line eslint/no-underscore-dangle -- As above.
        const venue = found._embedded?.venues?.[0];
        const from = found.priceRanges?.[0];
        return [
          {
            id: found.id,
            vertical: "event",
            title: found.name,
            supplier: "Ticketmaster",
            price: from
              ? {
                  amountMinor: Math.round(
                    from.min * 10 ** digitsOf(from.currency)
                  ),
                  currency: from.currency,
                }
              : undefined,
            startsAt:
              start?.localDate && start.localTime
                ? `${start.localDate}T${start.localTime}`
                : start?.localDate,
            where: [venue?.name, venue?.city?.name].filter(Boolean).join(", "),
            link: found.url,
            completion: "link",
            terms: from ? "price shown is the lowest, before fees" : undefined,
          },
        ];
      });
      return {
        offers,
        partial: false,
        attributions: [{ text: "Ticketmaster" }],
      };
    },
    book() {
      return Promise.reject(
        new PortUnsupportedError("ticketmaster", "booking")
      );
    },
  };
}
