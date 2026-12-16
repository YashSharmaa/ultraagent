/**
 * A fake booking server speaking Google's Booking Server API v3, as the Actions Center reference
 * describes it: basic auth, BatchAvailabilityLookup, CreateBooking with an idempotency token,
 * UpdateBooking for a move or a cancel, GetBookingStatus, and business failures as a
 * `booking_failure` with HTTP 200.
 */
import type { JsonValue } from "@core/control-plane/types";
import { z } from "zod";

export interface FakeServerBooking {
  booking_id: string;
  merchant_id: string;
  service_id: string;
  start_sec: number;
  duration_sec: number;
  party_size: number;
  status: "CONFIRMED" | "CANCELED";
  token: string;
}

const seconds = z.union([z.string(), z.number()]).transform(Number);
const slotSchema = z.looseObject({
  merchant_id: z.string(),
  service_id: z.string(),
  start_sec: seconds,
  duration_sec: seconds,
  resources: z.looseObject({ party_size: z.number().int() }),
});
const lookupSchema = z.looseObject({
  merchant_id: z.string(),
  slot_time: z.array(
    z.looseObject({
      service_id: z.string(),
      start_sec: seconds,
      duration_sec: seconds,
    })
  ),
});
const createSchema = z.looseObject({
  slot: slotSchema,
  idempotency_token: z.string(),
});
const updateSchema = z.looseObject({
  booking: z.looseObject({
    booking_id: z.string(),
    status: z.string().optional(),
    slot: slotSchema.optional(),
  }),
});
const statusSchema = z.looseObject({ booking_id: z.string() });

const json = (body: JsonValue, status = 200) => Response.json(body, { status });

export function fakeBookingServer(options: {
  readonly openStarts: (day: string) => readonly number[];
  readonly faults?: Set<string>;
  readonly depositMicros?: number;
}) {
  const bookings: FakeServerBooking[] = [];
  const faults = options.faults ?? new Set<string>();
  let serial = 0;
  const taken = (merchant: string, start: number) =>
    bookings.some(
      (one) =>
        one.merchant_id === merchant &&
        one.start_sec === start &&
        one.status === "CONFIRMED"
    );
  const open = (start: number) =>
    options
      .openStarts(new Date(start * 1000).toISOString().slice(0, 10))
      .includes(start);
  const view = (one: FakeServerBooking): JsonValue => {
    const shown: JsonValue = {
      booking_id: one.booking_id,
      slot: {
        merchant_id: one.merchant_id,
        service_id: one.service_id,
        start_sec: String(one.start_sec),
        duration_sec: String(one.duration_sec),
        resources: { party_size: one.party_size },
      },
      status: one.status,
    };
    if (options.depositMicros !== undefined) {
      shown.payment_information = {
        deposit: {
          deposit: {
            price_micros: String(options.depositMicros),
            currency_code: "USD",
          },
        },
      };
    }
    return shown;
  };

  async function handle(request: Request): Promise<Response> {
    if (!(request.headers.get("authorization") ?? "").startsWith("Basic "))
      return json({}, 401);
    const text = await request.text();
    const raw: unknown = text === "" ? {} : JSON.parse(text);
    switch (new URL(request.url).pathname) {
      case "/v3/BatchAvailabilityLookup/": {
        const body = lookupSchema.parse(raw);
        return json({
          slot_time_availability: body.slot_time.map((slot) => ({
            slot_time: {
              service_id: slot.service_id,
              start_sec: String(slot.start_sec),
              duration_sec: String(slot.duration_sec),
            },
            available:
              open(slot.start_sec) && !taken(body.merchant_id, slot.start_sec),
          })),
        });
      }
      case "/v3/CreateBooking/": {
        const body = createSchema.parse(raw);
        const again = bookings.find(
          (one) => one.token === body.idempotency_token
        );
        if (again) return json({ booking: view(again) });
        const { slot } = body;
        if (
          faults.delete("taken_after_lock") ||
          !open(slot.start_sec) ||
          taken(slot.merchant_id, slot.start_sec)
        ) {
          return json({ booking_failure: { cause: "SLOT_UNAVAILABLE" } });
        }
        serial += 1;
        const made: FakeServerBooking = {
          booking_id: `rwg-${String(9000 + serial)}`,
          merchant_id: slot.merchant_id,
          service_id: slot.service_id,
          start_sec: slot.start_sec,
          duration_sec: slot.duration_sec,
          party_size: slot.resources.party_size,
          status: "CONFIRMED",
          token: body.idempotency_token,
        };
        bookings.push(made);
        if (faults.delete("answer_lost")) throw new TypeError("fetch failed");
        return json({ booking: view(made) });
      }
      case "/v3/UpdateBooking/": {
        const body = updateSchema.parse(raw);
        const one = bookings.find(
          (booking) => booking.booking_id === body.booking.booking_id
        );
        if (!one) return json({}, 404);
        if (body.booking.status === "CANCELED") {
          // A merchant whose bookings cannot be cancelled from here, every time it is asked.
          if (faults.has("not_cancellable"))
            return json({
              booking_failure: { cause: "BOOKING_NOT_CANCELLABLE" },
            });
          if (one.status === "CANCELED")
            return json({
              booking_failure: { cause: "BOOKING_ALREADY_CANCELLED" },
            });
          one.status = "CANCELED";
          return json({ booking: view(one) });
        }
        const slot = body.booking.slot;
        if (
          !slot ||
          !open(slot.start_sec) ||
          taken(one.merchant_id, slot.start_sec)
        )
          return json({ booking_failure: { cause: "SLOT_UNAVAILABLE" } });
        one.start_sec = slot.start_sec;
        one.party_size = slot.resources.party_size;
        return json({ booking: view(one) });
      }
      case "/v3/GetBookingStatus/": {
        const body = statusSchema.parse(raw);
        const one = bookings.find(
          (booking) => booking.booking_id === body.booking_id
        );
        return one
          ? json({ booking_id: one.booking_id, booking_status: one.status })
          : json({}, 404);
      }
      default:
        return json({}, 404);
    }
  }

  const fetchFake: typeof fetch = (input, init) =>
    handle(new Request(input, init));
  return { bookings, fetch: fetchFake };
}
