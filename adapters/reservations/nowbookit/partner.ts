/**
 * NowBookIt's Platform reservation API (decision RSV3), from its own OpenAPI document
 * (api-docs.nowbookit.com, read 2026-11-14): availability, create, read, update and cancel, with
 * bearer keys and a UAT host for testing. A new reservation comes back Unconfirmed until the venue
 * confirms it, so it is `pending` here and proved only when a read says Confirmed. Payment is not
 * taken through this API and a paid reservation cannot be cancelled through it, so a slot that
 * asks for money is never booked here: the person books it on the venue's own page.
 *
 * A slot's token is NowBookIt's service and section ids, which a booking and a change need.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { Money } from "@core/ports/booking/offers";
import {
  PartnerRefusedError,
  type BookingPartnerPort,
  type PartnerBooking,
  type PartnerBookingStatus,
  type PartnerSlot,
} from "@core/ports/booking-partner";

const production = "https://platform.nowbookit.com/api/reservations";
const uat = "https://platform.uat.nowbookit.com/api/reservations";
const limitMs = 8000;

const availabilitySchema = z.array(
  z.looseObject({
    date: z.string(),
    isVenueOpen: z.boolean().optional(),
    availableServices: z
      .array(
        z.looseObject({
          serviceId: z.string(),
          serviceName: z.string().optional(),
          policyAgreementRequired: z.boolean().optional(),
          policyAgreementText: z.string().optional(),
          pricing: z
            .looseObject({
              paymentType: z.string().optional(),
              pricingType: z.string().optional(),
              price: z.number().optional(),
            })
            .optional(),
          availableSections: z
            .array(
              z.looseObject({
                sectionId: z.string(),
                availableTimes: z.array(z.string()),
              })
            )
            .optional(),
        })
      )
      .optional(),
  })
);

const reservationSchema = z.looseObject({
  id: z.string(),
  bookingRef: z.string().optional(),
  status: z.string(),
  bookingDateTime: z.string().optional(),
  partySize: z.number().int().optional(),
  paymentDetails: z
    .looseObject({
      currency: z.string().optional(),
      total: z.number().optional(),
      state: z.string().optional(),
    })
    .optional(),
});

const cancelSchema = z.looseObject({ id: z.string(), status: z.string() });
const detailSchema = z.looseObject({ detail: z.string().optional() });

/** NowBookIt's coarse status codes. Anything else is not yet a booking, which fails closed. */
function statusOf(code: string): PartnerBookingStatus {
  if (code === "C" || code === "S" || code === "F") return "confirmed";
  if (code === "X" || code === "NS") return "cancelled";
  return "pending";
}

const minutesOf = (local: string) =>
  Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));

const currencyOf = (ctl: Ctl) => (ctl.market === "nz" ? "NZD" : "AUD");

function unreadable(): never {
  throw new PortError(
    "reservations.unreadable",
    "NowBookIt's answer was unreadable."
  );
}

function tokenOf(serviceId: string, sectionId: string) {
  return `${serviceId}|${sectionId}`;
}

function idsOf(token: string | undefined) {
  const [serviceId, sectionId] = (token ?? "").split("|");
  if (!serviceId) {
    throw new PartnerRefusedError(
      "slot_gone",
      "That NowBookIt slot has no service."
    );
  }
  return { serviceId, sectionId: sectionId === "" ? undefined : sectionId };
}

function unexpected(status: number): never {
  throw new PortError(
    "reservations.status",
    `NowBookIt answered ${String(status)}.`,
    {
      retryable: status === 429 || status >= 500,
    }
  );
}

type Reservation = z.infer<typeof reservationSchema>;

function bookingOf(
  read: Reservation,
  venueId: string,
  fallback: { readonly at: string; readonly partySize: number }
): PartnerBooking {
  const paid = read.paymentDetails;
  const deposit: Money | undefined =
    paid?.total !== undefined && paid.total > 0 && paid.currency
      ? {
          amountMinor: Math.round(paid.total * 100),
          currency: paid.currency.toUpperCase(),
        }
      : undefined;
  return {
    bookingId: read.id,
    confirmationCode: read.bookingRef ?? read.id,
    venueId,
    at: read.bookingDateTime?.slice(0, 16) ?? fallback.at,
    partySize: read.partySize ?? fallback.partySize,
    status: statusOf(read.status),
    policy: deposit ? { deposit } : {},
  };
}

function refusalOf(
  status: number,
  detail: string,
  action: "book" | "change" | "cancel"
) {
  if (status === 404)
    return new PartnerRefusedError(
      "not_found",
      "NowBookIt has no such booking."
    );
  if (status === 501) {
    return new PartnerRefusedError(
      "not_allowed",
      "NowBookIt takes this one only on the venue's own page."
    );
  }
  if (status === 409) {
    if (action === "book")
      return new PartnerRefusedError(
        "slot_gone",
        "NowBookIt says that time is gone."
      );
    if (/cancel/iu.test(detail) && action === "cancel") {
      return new PartnerRefusedError(
        "already_cancelled",
        "NowBookIt says it is already cancelled."
      );
    }
    if (action === "change" && /availab|taken|full/iu.test(detail)) {
      return new PartnerRefusedError(
        "slot_gone",
        "NowBookIt says that time is gone."
      );
    }
    return new PartnerRefusedError(
      "too_late",
      "NowBookIt refused it in this booking's state."
    );
  }
  return undefined;
}

/** What a booking or a change sends: only the fields present, as NowBookIt asks. */
type Body = Readonly<Record<string, string | number>>;

/** The fields that are present, as NowBookIt takes only those. */
function present(
  fields: Readonly<Record<string, string | number | undefined>>
): Body {
  return Object.fromEntries(
    Object.entries(fields).filter(
      (entry): entry is [string, string | number] => entry[1] !== undefined
    )
  );
}

export function createNowbookitPartner(deps: AdapterDeps): BookingPartnerPort {
  /** One call, its answer read at the boundary by the schema the caller expects. */
  async function call<T>(
    path: string,
    ctl: Ctl,
    init: { readonly method: "GET" | "POST" | "PATCH"; readonly json?: Body },
    schema: z.ZodType<T>
  ) {
    const key = deps.env.NOWBOOKIT_API_KEY;
    if (!key) {
      throw new PortError(
        "reservations.missing_key",
        "NOWBOOKIT_API_KEY is not set.",
        { retryable: true }
      );
    }
    // ".env.example" and architecture.md write NOWBOOKIT_UAT=on, definition.ts =1: each
    // of those, and "true", means the UAT host (cold audit 8). Anything else is production.
    const host = ["1", "on", "true"].includes(
      deps.env.NOWBOOKIT_UAT?.trim().toLowerCase() ?? ""
    )
      ? uat
      : production;
    const headers = new Headers({
      accept: "application/json",
      authorization: `Bearer ${key}`,
    });
    if (init.json !== undefined)
      headers.set("content-type", "application/json");
    const response = await deps
      .fetch(`${host}${path}`, {
        method: init.method,
        headers,
        body: init.json === undefined ? undefined : JSON.stringify(init.json),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "reservations.unreachable",
          "NowBookIt did not answer.",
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
      detail: detailSchema.safeParse(body).data?.detail ?? "",
    };
  }

  return {
    partner: "nowbookit",
    supplier: "NowBookIt",
    can: {
      availability: true,
      book: true,
      change: true,
      cancel: true,
      lookup: true,
      idempotentBook: false,
    },

    async availability(query, ctl) {
      const params = new URLSearchParams({
        startDate: query.at.slice(0, 10),
        partySize: String(query.partySize),
      });
      const { status, data } = await call(
        `/venue/${encodeURIComponent(query.venueId)}/availability?${params.toString()}`,
        ctl,
        { method: "GET" },
        availabilitySchema
      );
      if (status === 404) return [];
      if (status !== 200) unexpected(status);
      if (!data) {
        throw new PortError(
          "reservations.unreadable",
          "NowBookIt's availability was unreadable."
        );
      }
      const wanted = minutesOf(query.at);
      const seen = new Set<string>();
      return data.flatMap((day) =>
        day.isVenueOpen === false
          ? []
          : (day.availableServices ?? []).flatMap((service) => {
              const price = service.pricing?.price ?? 0;
              const paid =
                price > 0 &&
                (service.pricing?.paymentType ?? "NoPayment") !== "NoPayment";
              const each = /person|guest|head|cover/iu.test(
                service.pricing?.pricingType ?? ""
              );
              const deposit: Money | undefined = paid
                ? {
                    amountMinor:
                      Math.round(price * 100) * (each ? query.partySize : 1),
                    currency: currencyOf(ctl),
                  }
                : undefined;
              return (service.availableSections ?? []).flatMap((section) =>
                section.availableTimes.flatMap((time): PartnerSlot[] => {
                  const at = `${day.date}T${time.slice(0, 5)}`;
                  const key = `${at}|${service.serviceId}`;
                  if (
                    seen.has(key) ||
                    Math.abs(minutesOf(at) - wanted) > query.windowMinutes
                  ) {
                    return [];
                  }
                  seen.add(key);
                  return [
                    {
                      venueId: query.venueId,
                      at,
                      partySize: query.partySize,
                      token: tokenOf(service.serviceId, section.sectionId),
                      kind: service.serviceName,
                      policy: {
                        deposit,
                        terms: service.policyAgreementRequired
                          ? service.policyAgreementText
                          : undefined,
                      },
                    },
                  ];
                })
              );
            })
      );
    },

    async book(request, ctl) {
      const { slot, guest } = request;
      if (slot.policy.deposit) {
        // NowBookIt takes no payment through this API: a paid slot is the venue's own page.
        throw new PartnerRefusedError(
          "not_allowed",
          "NowBookIt takes a paid booking only on the venue's own page."
        );
      }
      const ids = idsOf(slot.token);
      const json = present({
        localBookingDateAndTime: `${slot.at}:00`,
        partySize: slot.partySize,
        serviceId: ids.serviceId,
        sectionId: ids.sectionId,
        firstName: guest.givenName,
        lastName: guest.familyName,
        email: guest.email,
        mobileNumber: guest.phone,
        notes: request.note,
      });
      const { status, data, detail } = await call(
        `/venue/${encodeURIComponent(slot.venueId)}/reservation`,
        ctl,
        { method: "POST", json },
        reservationSchema
      );
      const refused = refusalOf(status, detail, "book");
      if (refused) throw refused;
      if (status !== 201 && status !== 200) unexpected(status);
      if (!data) unreadable();
      return bookingOf(data, slot.venueId, slot);
    },

    async lookup(bookingId, venueId, ctl) {
      const { status, data } = await call(
        `/venue/${encodeURIComponent(venueId)}/reservation/${encodeURIComponent(bookingId)}`,
        ctl,
        { method: "GET" },
        reservationSchema
      );
      if (status === 404) return null;
      if (status !== 200) unexpected(status);
      if (!data) unreadable();
      return bookingOf(data, venueId, { at: "", partySize: 0 });
    },

    async change(request, ctl) {
      const ids = idsOf(request.to.token);
      if (request.to.policy.deposit) {
        throw new PartnerRefusedError(
          "not_allowed",
          "NowBookIt takes a paid booking only on the venue's own page."
        );
      }
      const { booking } = request;
      const json = present({
        localBookingDateAndTime: `${request.to.at}:00`,
        partySize: request.to.partySize,
        serviceId: ids.serviceId,
        sectionId: ids.sectionId,
      });
      const { status, data, detail } = await call(
        `/venue/${encodeURIComponent(booking.venueId)}/reservation/${encodeURIComponent(booking.bookingId)}`,
        ctl,
        { method: "PATCH", json },
        reservationSchema
      );
      const refused = refusalOf(status, detail, "change");
      if (refused) throw refused;
      if (status !== 200) unexpected(status);
      if (!data) unreadable();
      // A new day is a new reservation with a new id, which the answer carries.
      return bookingOf(data, booking.venueId, request.to);
    },

    async cancel(request, ctl) {
      const { booking } = request;
      const { status, data, detail } = await call(
        `/venue/${encodeURIComponent(booking.venueId)}/reservation/${encodeURIComponent(booking.bookingId)}/cancel`,
        ctl,
        { method: "POST" },
        cancelSchema
      );
      const refused = refusalOf(status, detail, "cancel");
      if (refused) throw refused;
      if (status !== 200) unexpected(status);
      if (!data || statusOf(data.status) !== "cancelled") {
        throw new PortError(
          "reservations.unclear",
          "NowBookIt took the cancel but did not say cancelled.",
          { retryable: false }
        );
      }
      const cancelled: PartnerBooking = { ...booking, status: "cancelled" };
      return cancelled;
    },
  };
}
