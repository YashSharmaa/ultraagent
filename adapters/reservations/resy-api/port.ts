/**
 * Resy through a partner key (decision BKR1). Resy has no self-serve developer programme: its
 * partner access is granted by its partnerships team (Resy's Global Restaurant Network demand
 * partners). The paths here are the ones Resy's own clients use (find, details, book, cancel and
 * the user's reservations), and are confirmed with Resy at onboarding; they are called only with
 * a key Resy issues to the operator under an agreement, never a key read from its site (decision
 * 14: Resy's terms forbid automated access). OFF until an operator signs and adds `RESY_API_KEY`
 * and `RESY_AUTH_TOKEN`.
 *
 * Resy cannot move a booking in place, so a change books the new time first and cancels the old
 * one once the new one is proved. A booking is read back from the account's reservations before
 * it is called made, so its day, time and party come from Resy and not from what we sent.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { Offer } from "@core/ports/booking/offers";
import type { ReservationsPort } from "@core/ports/booking/verticals";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import type {
  BookingPartnerPort,
  PartnerBooking,
} from "@core/ports/booking-partner";

const base = "https://api.resy.com";
const limitMs = 15_000;

const reservationSchema = z.looseObject({
  resy_token: z.string(),
  reservation_id: z.union([z.string(), z.number()]).transform(String),
  day: z.string(),
  time_slot: z.string(),
  num_seats: z.number().int(),
  venue: z
    .looseObject({ id: z.union([z.string(), z.number()]).transform(String) })
    .optional(),
  status: z
    .looseObject({
      finished: z.number().optional(),
      no_show: z.number().optional(),
    })
    .optional(),
  cancellation: z
    .looseObject({
      date_refund_cut_off: z.string().nullable().optional(),
      fee: z.looseObject({ amount: z.number() }).nullable().optional(),
    })
    .nullable()
    .optional(),
  cancelled: z.boolean().optional(),
});

/** A body read by its schema at the boundary. */
async function parsedFrom<T>(
  response: Response,
  schema: z.ZodType<T>
): Promise<T> {
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success)
    throw new PortError(
      "reservations.bad_answer",
      "Resy answered in a shape we do not read."
    );
  return parsed.data;
}

function bookingOf(
  one: z.infer<typeof reservationSchema>,
  venueId: string
): PartnerBooking {
  const fee = one.cancellation?.fee?.amount;
  return {
    bookingId: one.resy_token,
    confirmationCode: one.reservation_id,
    venueId: one.venue?.id ?? venueId,
    at: `${one.day}T${one.time_slot.slice(0, 5)}`,
    partySize: one.num_seats,
    status: one.cancelled === true ? "cancelled" : "confirmed",
    policy: {
      noShowFee: fee
        ? { amountMinor: Math.round(fee * 100), currency: "USD" }
        : undefined,
      cancelBy: one.cancellation?.date_refund_cut_off ?? undefined,
    },
  };
}

export type ResyPort = ReservationsPort & {
  readonly partner: BookingPartnerPort;
};

export function createResyPort(deps: AdapterDeps): ResyPort {
  const fixed = {
    authorization: `ResyAPI api_key="${deps.env.RESY_API_KEY ?? ""}"`,
    "x-resy-auth-token": deps.env.RESY_AUTH_TOKEN ?? "",
    accept: "application/json",
  };

  /** One request, a form where it sends one. Null for what Resy does not have. */
  async function call(
    method: string,
    path: string,
    ctl: Ctl,
    form?: URLSearchParams
  ) {
    const headers = new Headers(fixed);
    if (form !== undefined)
      headers.set("content-type", "application/x-www-form-urlencoded");
    let response: Response;
    try {
      response = await deps.fetch(`${base}${path}`, {
        method,
        headers,
        body: form?.toString(),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      });
    } catch (cause) {
      throw new PortError("reservations.unreachable", "Resy did not answer.", {
        retryable: true,
        cause,
      });
    }
    if (response.status === 404) return null;
    if (response.status === 412 || response.status === 409)
      throw new PartnerRefusedError(
        "slot_gone",
        "Resy said that table is no longer there."
      );
    if (response.status >= 500 || response.status === 429)
      throw new PortError(
        "reservations.unavailable",
        `Resy answered ${String(response.status)}.`,
        { retryable: true }
      );
    if (!response.ok)
      throw new PortError(
        "reservations.refused",
        `Resy answered ${String(response.status)}.`
      );
    return response;
  }

  async function reservations(ctl: Ctl, resyToken?: string) {
    const query =
      resyToken === undefined
        ? ""
        : `?resy_token=${encodeURIComponent(resyToken)}`;
    const response = await call("GET", `/3/user/reservations${query}`, ctl);
    if (response === null) return [];
    return (
      await parsedFrom(
        response,
        z.looseObject({ reservations: z.array(reservationSchema).default([]) })
      )
    ).reservations;
  }

  const partner: BookingPartnerPort = {
    partner: "resy-api",
    supplier: "Resy",
    can: {
      availability: true,
      book: true,
      change: false,
      cancel: true,
      lookup: true,
      idempotentBook: false,
    },
    async availability(query, ctl) {
      const params = new URLSearchParams({
        lat: "0",
        long: "0",
        day: query.at.slice(0, 10),
        party_size: String(query.partySize),
        venue_id: query.venueId,
      });
      const response = await call("GET", `/4/find?${params.toString()}`, ctl);
      if (response === null) return [];
      const read = await parsedFrom(
        response,
        z.looseObject({
          results: z.looseObject({
            venues: z
              .array(
                z.looseObject({
                  slots: z
                    .array(
                      z.looseObject({
                        config: z.looseObject({
                          token: z.string(),
                          type: z.string().optional(),
                        }),
                        date: z.looseObject({ start: z.string() }),
                      })
                    )
                    .default([]),
                })
              )
              .default([]),
          }),
        })
      );
      const wanted =
        Number(query.at.slice(11, 13)) * 60 + Number(query.at.slice(14, 16));
      return read.results.venues.flatMap((venue) =>
        venue.slots.flatMap((slot) => {
          const at = slot.date.start.replace(" ", "T").slice(0, 16);
          const minutes =
            Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
          return Math.abs(minutes - wanted) > query.windowMinutes
            ? []
            : [
                {
                  venueId: query.venueId,
                  at,
                  partySize: query.partySize,
                  token: slot.config.token,
                  kind: slot.config.type,
                  policy: {},
                },
              ];
        })
      );
    },
    async book(request, ctl) {
      const params = new URLSearchParams({
        config_id: request.slot.token ?? "",
        day: request.slot.at.slice(0, 10),
        party_size: String(request.slot.partySize),
      });
      const found = await call("GET", `/3/details?${params.toString()}`, ctl);
      if (found === null)
        throw new PartnerRefusedError(
          "slot_gone",
          "Resy no longer has that table."
        );
      const details = z
        .looseObject({
          book_token: z.looseObject({ value: z.string() }),
          payment: z
            .looseObject({ deposit_fee: z.number().nullable().optional() })
            .nullable()
            .optional(),
        })
        .safeParse(await found.json());
      if (!details.success)
        throw new PartnerRefusedError(
          "slot_gone",
          "Resy would not hold that table."
        );
      const deposit = details.data.payment?.deposit_fee;
      if (deposit) {
        const asked = {
          amountMinor: Math.round(deposit * 100),
          currency: "USD",
        };
        if (
          !request.approvedDeposit ||
          request.approvedDeposit.currency !== asked.currency ||
          request.approvedDeposit.amountMinor < asked.amountMinor
        ) {
          throw new PartnerRefusedError(
            "deposit_changed",
            "Resy asks for a deposit they did not agree to."
          );
        }
      }
      const made = await call(
        "POST",
        "/3/book",
        ctl,
        new URLSearchParams({
          book_token: details.data.book_token.value,
          source_id: "partner",
        })
      );
      if (made === null)
        throw new PartnerRefusedError(
          "slot_gone",
          "Resy no longer has that table."
        );
      const token = await parsedFrom(
        made,
        z.looseObject({ resy_token: z.string() })
      );
      // Read back: the booking is what Resy now holds, not what we sent.
      const [held] = await reservations(ctl, token.resy_token);
      if (!held)
        return {
          bookingId: token.resy_token,
          confirmationCode: "",
          venueId: request.slot.venueId,
          at: request.slot.at,
          partySize: request.slot.partySize,
          status: "pending",
          policy: {},
        };
      return bookingOf(held, request.slot.venueId);
    },
    async lookup(bookingId, venueId, ctl) {
      const [held] = await reservations(ctl, bookingId);
      return held ? bookingOf(held, venueId) : null;
    },
    change() {
      return Promise.reject(
        new PortUnsupportedError("resy-api", "a change in place")
      );
    },
    async cancel(request, ctl) {
      const gone = await call(
        "POST",
        "/3/cancel",
        ctl,
        new URLSearchParams({ resy_token: request.booking.bookingId })
      );
      if (gone === null)
        throw new PartnerRefusedError("not_found", "Resy has no such booking.");
      return { ...request.booking, status: "cancelled" };
    },
  };

  return {
    books: true,
    partner,
    async search(query, ctl) {
      if (query.placeId === undefined)
        return { offers: [], partial: true, attributions: [] };
      const slots = await partner.availability(
        {
          venueId: query.placeId,
          at: query.at,
          partySize: query.partySize,
          windowMinutes: 90,
        },
        ctl
      );
      const offers: Offer[] = slots.map((slot) => ({
        id: JSON.stringify(slot),
        vertical: "table",
        title: query.name,
        supplier: "Resy",
        startsAt: slot.at,
        completion: "api",
      }));
      return { offers, partial: false, attributions: [] };
    },
    book() {
      return Promise.reject(
        new PortUnsupportedError("resy-api", "booking outside the lifecycle")
      );
    },
  };
}
