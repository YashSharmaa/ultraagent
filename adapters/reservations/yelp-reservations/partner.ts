/**
 * Yelp's Reservations API, the partner interface to Yelp Guest Manager's tables (decision RSV2):
 * openings, a hold, then the reservation, a status read and a cancel, from Yelp's own reference
 * (docs.developer.yelp.com, read 2026-11-14). It is off by default at Yelp and reserved for
 * contracted partners, so this stays off until the founders sign Yelp's partner agreement and add
 * its key. Yelp cannot edit a reservation, so a change is a new booking and then the old one
 * cancelled, which the lifecycle does. A place that wants a card held is booked only on Yelp's own
 * page, which the refusal carries.
 *
 * Yelp's status read needs the party size, so our booking id carries it after a slash. Every
 * answer that says a booking exists carries Yelp's own reservation id as its code.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  PartnerRefusedError,
  type BookingPartnerPort,
  type PartnerBooking,
  type PartnerSlot,
  type SlotQuery,
} from "@core/ports/booking-partner";

const base = "https://api.yelp.com/v3/bookings";
const limitMs = 8000;

/** A place that wants a card held: Yelp books it only on its own page. */
export class YelpCardHoldError extends PartnerRefusedError {
  readonly link: string | undefined;
  constructor(link: string | undefined) {
    super(
      "not_allowed",
      "Yelp asks for a card on its own page for this place."
    );
    this.name = "YelpCardHoldError";
    this.link = link;
  }
}

const openingsSchema = z.looseObject({
  reservation_times: z.array(
    z.looseObject({
      date: z.string(),
      times: z.array(
        z.looseObject({
          time: z.string(),
          credit_card_required: z.boolean().optional(),
        })
      ),
    })
  ),
});

const holdSchema = z.looseObject({
  hold_id: z.string().nullable().optional(),
  expires_at: z.number().optional(),
  cancellation_policy: z.string().optional(),
  credit_card_hold: z.boolean().optional(),
  last_cancellation_date: z.number().optional(),
  reserve_url: z.string().optional(),
});

const reservationSchema = z.looseObject({
  reservation_id: z.string().min(1),
  confirmation_url: z.string().optional(),
});

const statusSchema = z.looseObject({
  active: z.boolean(),
  date: z.string(),
  time: z.string(),
  covers: z.number().int(),
});

const errorSchema = z.looseObject({
  error: z.looseObject({ code: z.string().optional() }).optional(),
});

const minutesOf = (local: string) =>
  Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));

const isoOf = (epochSeconds: number | undefined) =>
  epochSeconds === undefined
    ? undefined
    : new Date(epochSeconds * 1000).toISOString();

function unexpected(status: number): never {
  throw new PortError(
    "reservations.status",
    `Yelp answered ${String(status)}.`,
    {
      retryable: status === 429 || status >= 500,
    }
  );
}

/** An empty answer, such as Yelp's to a cancel. */
const emptySchema = z.looseObject({});

export function createYelpPartner(deps: AdapterDeps): BookingPartnerPort {
  /** One call, its answer read at the boundary by the schema the caller expects. */
  async function call<T>(
    path: string,
    ctl: Ctl,
    init: { readonly method: "GET" | "POST"; readonly form?: URLSearchParams },
    schema: z.ZodType<T>
  ) {
    const key = deps.env.YELP_API_KEY;
    if (!key) {
      throw new PortError(
        "reservations.missing_key",
        "YELP_API_KEY is not set.",
        {
          retryable: true,
        }
      );
    }
    const headers = new Headers({
      accept: "application/json",
      authorization: `Bearer ${key}`,
    });
    if (init.form)
      headers.set("content-type", "application/x-www-form-urlencoded");
    const response = await deps
      .fetch(`${base}${path}`, {
        method: init.method,
        headers,
        body: init.form?.toString(),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "reservations.unreachable",
          "Yelp did not answer.",
          {
            retryable: true,
            cause,
          }
        );
      });
    ctl.account?.({ kind: "search", calls: 1, state: "finished" });
    const body: unknown = await response.json().catch(() => undefined);
    return {
      status: response.status,
      data: schema.safeParse(body).data,
      code: errorSchema.safeParse(body).data?.error?.code ?? "",
    };
  }

  async function lookup(bookingId: string, venueId: string, ctl: Ctl) {
    const [reservationId, covers] = bookingId.split("/");
    if (!reservationId || !covers) return null;
    const { status, data, code } = await call(
      `/reservation/${encodeURIComponent(reservationId)}/status?covers=${encodeURIComponent(covers)}`,
      ctl,
      { method: "GET" },
      statusSchema
    );
    if (status === 404) return null;
    if (status === 400 && code === "RESERVATION_CANCELED") {
      return null;
    }
    if (status !== 200) unexpected(status);
    if (!data) {
      throw new PortError(
        "reservations.unreadable",
        "Yelp's status was unreadable."
      );
    }
    const read = { data };
    const found: PartnerBooking = {
      bookingId,
      confirmationCode: reservationId,
      venueId,
      at: `${read.data.date}T${read.data.time.slice(0, 5)}`,
      partySize: read.data.covers,
      status: read.data.active ? "confirmed" : "cancelled",
      policy: {},
    };
    return found;
  }

  return {
    partner: "yelp-reservations",
    supplier: "Yelp",
    can: {
      availability: true,
      book: true,
      change: false,
      cancel: true,
      lookup: true,
      idempotentBook: false,
    },

    async availability(query: SlotQuery, ctl) {
      const params = new URLSearchParams({
        covers: String(query.partySize),
        date: query.at.slice(0, 10),
        time: query.at.slice(11, 16),
      });
      const { status, data } = await call(
        `/${encodeURIComponent(query.venueId)}/openings?${params.toString()}`,
        ctl,
        { method: "GET" },
        openingsSchema
      );
      if (status === 404) return [];
      if (status !== 200) unexpected(status);
      if (!data) {
        throw new PortError(
          "reservations.unreadable",
          "Yelp's openings were unreadable."
        );
      }
      const wanted = minutesOf(query.at);
      return data.reservation_times.flatMap((day) =>
        day.date !== query.at.slice(0, 10)
          ? []
          : day.times.flatMap((time): PartnerSlot[] => {
              const at = `${day.date}T${time.time.slice(0, 5)}`;
              if (Math.abs(minutesOf(at) - wanted) > query.windowMinutes)
                return [];
              return [
                {
                  venueId: query.venueId,
                  at,
                  partySize: query.partySize,
                  policy: time.credit_card_required
                    ? { terms: "Yelp asks for a card to hold this table." }
                    : {},
                },
              ];
            })
      );
    },

    async book(request, ctl) {
      const { slot, guest } = request;
      const when = {
        covers: String(slot.partySize),
        date: slot.at.slice(0, 10),
        time: slot.at.slice(11, 16),
      };
      const held = await call(
        `/${encodeURIComponent(slot.venueId)}/holds`,
        ctl,
        {
          method: "POST",
          form: new URLSearchParams({
            ...when,
            unique_id: request.idempotencyKey,
          }),
        },
        holdSchema
      );
      if (held.status === 409) {
        throw new PartnerRefusedError(
          "slot_gone",
          "Yelp says that time is gone."
        );
      }
      if (held.status === 404) {
        throw new PartnerRefusedError(
          "not_found",
          "Yelp takes no bookings for this place."
        );
      }
      if (held.status !== 200) unexpected(held.status);
      if (!held.data) {
        throw new PortError(
          "reservations.unreadable",
          "Yelp's hold was unreadable."
        );
      }
      const hold = { data: held.data };
      if (hold.data.credit_card_hold === true || !hold.data.hold_id) {
        throw new YelpCardHoldError(hold.data.reserve_url);
      }
      const form = new URLSearchParams({
        ...when,
        first_name: guest.givenName,
        last_name: guest.familyName,
        phone: guest.phone ?? "",
        email: guest.email ?? "",
        hold_id: hold.data.hold_id,
        unique_id: request.idempotencyKey,
      });
      if (request.note) form.set("notes", request.note);
      const made = await call(
        `/${encodeURIComponent(slot.venueId)}/reservations`,
        ctl,
        { method: "POST", form },
        reservationSchema
      );
      if (made.status === 402)
        throw new YelpCardHoldError(hold.data.reserve_url);
      if (made.status === 409) {
        throw made.code === "DUPLICATE_RESERVATION"
          ? new PartnerRefusedError(
              "double_booking",
              "Yelp already holds this booking."
            )
          : new PartnerRefusedError(
              "slot_gone",
              "Yelp says that time is gone."
            );
      }
      if (made.status === 404 || made.status === 400) {
        throw new PartnerRefusedError(
          "slot_gone",
          "Yelp's hold lapsed before the booking."
        );
      }
      if (made.status !== 200) unexpected(made.status);
      if (!made.data) {
        throw new PortError(
          "reservations.unreadable",
          "Yelp's booking was unreadable."
        );
      }
      const reservation = { data: made.data };
      const booked: PartnerBooking = {
        bookingId: `${reservation.data.reservation_id}/${when.covers}`,
        confirmationCode: reservation.data.reservation_id,
        venueId: slot.venueId,
        at: slot.at,
        partySize: slot.partySize,
        status: "confirmed",
        policy: {
          cancelBy: isoOf(hold.data.last_cancellation_date),
          terms: hold.data.cancellation_policy,
        },
        manageLink: reservation.data.confirmation_url,
      };
      return booked;
    },

    lookup,

    change() {
      return Promise.reject(
        new PartnerRefusedError(
          "not_allowed",
          "Yelp cannot move a booking: book the new time, then cancel this one."
        )
      );
    },

    async cancel(request, ctl) {
      const [reservationId] = request.booking.bookingId.split("/");
      const { status, code } = await call(
        `/reservation/${encodeURIComponent(reservationId ?? "")}/cancel`,
        ctl,
        { method: "POST" },
        emptySchema
      );
      if (status === 404) {
        throw new PartnerRefusedError("not_found", "Yelp has no such booking.");
      }
      if (status === 409) {
        throw code === "RESERVATION_ALREADY_CANCELED"
          ? new PartnerRefusedError(
              "already_cancelled",
              "Yelp says it is already cancelled."
            )
          : new PartnerRefusedError("too_late", "Yelp could not cancel it.");
      }
      if (status !== 200) unexpected(status);
      // Yelp's answer to a cancel is empty, so the proof is its own status read saying so.
      const [, covers] = request.booking.bookingId.split("/");
      const read = await call(
        `/reservation/${encodeURIComponent(reservationId ?? "")}/status?covers=${encodeURIComponent(covers ?? "")}`,
        ctl,
        { method: "GET" },
        statusSchema
      );
      const gone =
        (read.status === 400 && read.code === "RESERVATION_CANCELED") ||
        (read.status === 200 && read.data?.active === false);
      if (!gone) {
        throw new PortError(
          "reservations.unclear",
          "Yelp took the cancel but its status does not say cancelled yet.",
          { retryable: false }
        );
      }
      const cancelled: PartnerBooking = {
        ...request.booking,
        status: "cancelled",
      };
      return cancelled;
    },
  };
}
