/**
 * Eventbrite's API, for one event the person has in hand (round 2b, builder TX, decision TKX2):
 * its page, its time and place, its cheapest ticket and whether it is sold out. Eventbrite shut its
 * public event search in 2020, so words alone are not searched here: they go to the link adapter,
 * and this answers for an Eventbrite link or event id, such as one pasted into the chat. Buying is
 * on Eventbrite's own checkout, by the person or the browser on their account after their yes.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { EventQuery, TicketsPort } from "@core/ports/booking/verticals";

const api = "https://www.eventbriteapi.com/v3/events/";
const searchLimitMs = 5000;

const eventSchema = z.looseObject({
  id: z.string(),
  name: z.looseObject({ text: z.string() }),
  url: z.string().optional(),
  is_free: z.boolean().optional(),
  start: z
    .looseObject({ local: z.string(), timezone: z.string().optional() })
    .optional(),
  end: z.looseObject({ local: z.string() }).optional(),
  venue: z
    .looseObject({
      name: z.string().nullable().optional(),
      latitude: z.string().nullable().optional(),
      longitude: z.string().nullable().optional(),
      address: z
        .looseObject({
          city: z.string().nullable().optional(),
          localized_address_display: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  ticket_availability: z
    .looseObject({
      is_sold_out: z.boolean().optional(),
      minimum_ticket_price: z
        .looseObject({ currency: z.string(), value: z.number() })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});

/** An Eventbrite event's id, from its link ("...-tickets-123456789012") or the id itself. */
export function eventIdIn(words: string) {
  return (
    /eventbrite\.[a-z.]+\/e\/[^\s?#]*?-(\d{9,15})\b/iu.exec(words)?.[1] ??
    /^\s*(\d{9,15})\s*$/u.exec(words)?.[1]
  );
}

export function createEventbritePort(deps: AdapterDeps): TicketsPort {
  return {
    books: false,
    async search(query: EventQuery, ctl) {
      const id = eventIdIn(query.keyword);
      if (id === undefined) {
        // Not an event in hand: the link adapter searches words.
        throw new PortUnsupportedError("eventbrite", "search by words");
      }
      const token = deps.env.EVENTBRITE_API_TOKEN;
      if (!token) {
        throw new PortError(
          "tickets.missing_key",
          "EVENTBRITE_API_TOKEN is not set.",
          {
            retryable: true,
          }
        );
      }
      const url = new URL(`${id}/`, api);
      url.searchParams.set("expand", "venue,ticket_availability");
      const response = await deps
        .fetch(url, {
          headers: {
            accept: "application/json",
            authorization: `Bearer ${token}`,
          },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(searchLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "tickets.unreachable",
            "Eventbrite did not answer.",
            {
              retryable: true,
              cause,
            }
          );
        });
      if (response.status === 404) {
        return { offers: [], partial: false, attributions: [] };
      }
      if (!response.ok) {
        throw new PortError(
          "tickets.status",
          `Eventbrite answered ${String(response.status)}.`,
          {
            retryable: true,
          }
        );
      }
      const read = eventSchema.safeParse(await response.json());
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (!read.success) {
        throw new PortError(
          "tickets.unreadable",
          "Eventbrite answered something unreadable.",
          {
            retryable: true,
          }
        );
      }
      const found = read.data;
      const cheapest = found.ticket_availability?.minimum_ticket_price;
      const soldOut = found.ticket_availability?.is_sold_out === true;
      const latitude = Number(found.venue?.latitude);
      const longitude = Number(found.venue?.longitude);
      return {
        offers: [
          {
            id: found.id,
            vertical: "event",
            title: found.name.text,
            supplier: "Eventbrite",
            price: found.is_free
              ? { amountMinor: 0, currency: cheapest?.currency ?? "USD" }
              : cheapest
                ? {
                    amountMinor: cheapest.value,
                    currency: cheapest.currency.toUpperCase(),
                  }
                : undefined,
            startsAt: found.start?.local.slice(0, 16),
            endsAt: found.end?.local.slice(0, 16),
            where: [found.venue?.name, found.venue?.address?.city]
              .filter(Boolean)
              .join(", "),
            point:
              Number.isFinite(latitude) &&
              Number.isFinite(longitude) &&
              found.venue?.latitude
                ? { latitude, longitude }
                : undefined,
            link: found.url,
            completion: "link",
            terms: soldOut
              ? "sold out"
              : "cheapest ticket, before Eventbrite's fees; refunds are the organiser's call",
          },
        ],
        partial: false,
        attributions: [{ text: "Eventbrite" }],
      };
    },
    book() {
      return Promise.reject(new PortUnsupportedError("eventbrite", "booking"));
    },
  };
}
