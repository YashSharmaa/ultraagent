/**
 * Square's Bookings API against a fake in its own shapes: book, move and cancel through the
 * appointment lifecycle, each proved by Square's own record, with the seller's cancellation window
 * and fee shown before the yes. Made-up seller, times and person.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import {
  bookAppointment,
  cancelAppointment,
  changeAppointment,
  present,
} from "@core/appointments/lifecycle";
import { createSquareAppointmentsPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const client = {
  givenName: "Asha",
  familyName: "Rao",
  email: "asha@example.com",
  phone: "+15550100",
};

const reply = (value: JsonValue, status = 200) =>
  Response.json(value, { status });
const bodyOf = async (request: Request) =>
  request.method === "GET"
    ? undefined
    : jsonValueSchema.parse(await request.json());

function fakeSquare(
  options: {
    lose?: "book" | undefined;
    gone?: boolean | undefined;
    /** Answers the n-th business-profile read (from 1) in place of the default, when it returns one. */
    profile?:
      | ((n: number, request: Request) => Promise<Response | undefined>)
      | undefined;
    /** Answers a location read in place of the default, when it returns one. */
    location?: (() => Response | undefined) | undefined;
  } = {}
) {
  let profileReads = 0;
  const seen: {
    method: string;
    path: string;
    body: JsonValue | undefined;
    headers: Headers;
  }[] = [];
  const bookings = new Map<string, JsonObject>();
  const keys = new Map<string, string>();
  let lost = false;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = await bodyOf(request);
    seen.push({
      method: request.method,
      path: url.pathname,
      body,
      headers: request.headers,
    });
    if (url.pathname === "/v2/locations/L1")
      return (
        options.location?.() ??
        reply({ location: { id: "L1", timezone: "America/New_York" } })
      );
    if (url.pathname === "/v2/bookings/business-booking-profile") {
      profileReads += 1;
      const answer = await options.profile?.(profileReads, request);
      if (answer) return answer;
      return reply({
        business_booking_profile: {
          allow_user_cancel: true,
          business_appointment_settings: {
            cancellation_window_seconds: 86_400,
            cancellation_fee_money: { amount: 2500, currency: "USD" },
          },
        },
      });
    }
    if (url.pathname === "/v2/bookings/availability/search") {
      const segments = [
        {
          duration_minutes: 45,
          service_variation_id: "SV1",
          team_member_id: "TM1",
          service_variation_version: 7,
        },
      ];
      return reply({
        availabilities: [
          {
            start_at: "2026-12-03T15:00:00Z",
            location_id: "L1",
            appointment_segments: segments,
          },
          {
            start_at: "2026-12-03T19:30:00Z",
            location_id: "L1",
            appointment_segments: segments,
          },
        ],
      });
    }
    if (url.pathname === "/v2/customers")
      return reply({ customer: { id: "C1" } });
    const record = (value: JsonObject) => reply({ booking: value });
    if (url.pathname === "/v2/bookings" && request.method === "POST") {
      const sent = z
        .object({ idempotency_key: z.string(), booking: jsonObjectSchema })
        .parse(body);
      if (options.gone)
        return reply(
          { errors: [{ code: "CONFLICT", category: "INVALID_REQUEST_ERROR" }] },
          409
        );
      const id =
        keys.get(sent.idempotency_key) ?? `BK${String(bookings.size + 4821)}`;
      keys.set(sent.idempotency_key, id);
      const made = { id, version: 0, status: "ACCEPTED", ...sent.booking };
      bookings.set(id, made);
      if (options.lose === "book" && !lost) {
        lost = true;
        throw new TypeError("socket hang up");
      }
      return record(made);
    }
    const one = /^\/v2\/bookings\/([^/]+)(\/cancel)?$/u.exec(url.pathname);
    if (one?.[1]) {
      const found = bookings.get(one[1]);
      if (!found) return reply({ errors: [{ code: "NOT_FOUND" }] }, 404);
      if (one[2]) {
        const cancelled = {
          ...found,
          status: "CANCELLED_BY_CUSTOMER",
          version: Number(found.version) + 1,
        };
        bookings.set(one[1], cancelled);
        return record(cancelled);
      }
      if (request.method === "PUT") {
        const sent = z.object({ booking: jsonObjectSchema }).parse(body);
        if (sent.booking.version !== found.version)
          return reply({ errors: [{ code: "VERSION_MISMATCH" }] }, 400);
        const moved = {
          ...found,
          ...sent.booking,
          version: Number(found.version) + 1,
        };
        bookings.set(one[1], moved);
        return record(moved);
      }
      return record(found);
    }
    return reply({ errors: [{ code: "NOT_FOUND" }] }, 404);
  };
  return { fetch, seen, bookings, profileReads: () => profileReads };
}

function portOn(
  fake: ReturnType<typeof fakeSquare>,
  now: () => number = () => 0
) {
  return createSquareAppointmentsPort({
    env: { SQUARE_APPOINTMENTS_ACCESS_TOKEN: "test-token" },
    fetch: fake.fetch,
    now,
    routeFor: () => ({ model: "unused" }),
  });
}

const ask = (at: string) => ({
  locationId: "L1",
  serviceId: "SV1",
  staffId: "TM1",
  at,
  placeName: "Sample Salon",
});

describe("Square Appointments through the lifecycle", () => {
  it("finds slots on the seller's clock, shows the window and fee, books, moves and cancels with proof", async () => {
    const fake = fakeSquare();
    const port = portOn(fake);
    const slots = await port.availability(
      {
        locationId: "L1",
        serviceId: "SV1",
        from: "2026-12-03T09:00",
        to: "2026-12-03T18:00",
      },
      ctl
    );
    expect(slots.map((slot) => slot.at)).toEqual([
      "2026-12-03T10:00",
      "2026-12-03T14:30",
    ]);
    expect(
      fake.seen.find((one) => one.path.endsWith("/availability/search"))?.body
    ).toMatchObject({
      query: {
        filter: {
          start_at_range: {
            start_at: "2026-12-03T14:00:00Z",
            end_at: "2026-12-03T23:00:00Z",
          },
          location_id: "L1",
        },
      },
    });
    const [first, second] = slots;
    if (!first || !second) throw new Error("no slots");
    const shown = present(first, "Sample Salon");
    expect(shown.lines).toEqual([
      "Sample Salon, 2026-12-03 at 10:00.",
      "Free to cancel or move until 2 Dec, 10:00 am.",
      "After that, or if nobody turns up, it costs $25.00.",
    ]);

    const booked = await bookAppointment(
      {
        port,
        slot: first,
        approval: shown.approval,
        ask: ask(first.at),
        category: "beauty",
        client,
        idempotencyKey: "k1",
      },
      ctl
    );
    expect(booked).toMatchObject({
      kind: "done",
      proof: { kind: "proved", code: "BK4821" },
    });
    if (booked.kind !== "done") throw new Error("not booked");
    expect(
      fake.seen.find((one) => one.path === "/v2/bookings")?.body
    ).toMatchObject({
      idempotency_key: "k1",
      booking: {
        start_at: "2026-12-03T15:00:00Z",
        location_id: "L1",
        customer_id: "C1",
      },
    });

    const moved = await changeAppointment(
      {
        port,
        booking: booked.booking,
        to: second,
        approval: present(second, "Sample Salon").approval,
        ask: ask(second.at),
        category: "beauty",
        client,
        idempotencyKey: "k2",
        now: Date.parse("2026-11-20T00:00:00Z"),
      },
      ctl
    );
    expect(moved).toMatchObject({
      kind: "done",
      booking: { at: "2026-12-03T14:30" },
      proof: { code: "BK4821" },
    });
    if (moved.kind !== "done") throw new Error("not moved");

    const cancelled = await cancelAppointment(
      {
        port,
        booking: moved.booking,
        idempotencyKey: "k3",
        now: Date.parse("2026-11-20T00:00:00Z"),
      },
      ctl
    );
    expect(cancelled).toMatchObject({
      kind: "done",
      booking: { status: "cancelled" },
      proof: { code: "BK4821" },
    });
    expect(fake.seen.find((one) => one.path.endsWith("/cancel"))?.body).toEqual(
      { idempotency_key: "k3", booking_version: 1 }
    );
    expect(
      fake.seen.every(
        (one) => one.headers.get("authorization") === "Bearer test-token"
      )
    ).toBe(true);
  });

  it("asks before a cancel inside the seller's window, which costs its fee", async () => {
    const fake = fakeSquare();
    const port = portOn(fake);
    const [slot] = await port.availability(
      { locationId: "L1", from: "2026-12-03T09:00", to: "2026-12-03T18:00" },
      ctl
    );
    if (!slot) throw new Error("no slot");
    const booked = await bookAppointment(
      {
        port,
        slot,
        approval: present(slot, "Sample Salon").approval,
        ask: ask(slot.at),
        category: "beauty",
        client,
        idempotencyKey: "k1",
      },
      ctl
    );
    if (booked.kind !== "done") throw new Error("not booked");
    const late = Date.parse("2026-12-03T12:00:00Z");
    expect(
      await cancelAppointment(
        { port, booking: booked.booking, idempotencyKey: "k2", now: late },
        ctl
      )
    ).toMatchObject({
      kind: "fee_needs_yes",
      verdict: { kind: "fee", fee: { amountMinor: 2500, currency: "USD" } },
    });
    expect(fake.seen.some((one) => one.path.endsWith("/cancel"))).toBe(false);
    expect(
      await cancelAppointment(
        {
          port,
          booking: booked.booking,
          idempotencyKey: "k2",
          now: late,
          acceptedFee: { amountMinor: 2500, currency: "USD" },
        },
        ctl
      )
    ).toMatchObject({ kind: "done" });
  });

  it("re-sends a lost booking with the same key, which Square honours, so it books once", async () => {
    const fake = fakeSquare({ lose: "book" });
    const port = portOn(fake);
    const [slot] = await port.availability(
      { locationId: "L1", from: "2026-12-03T09:00", to: "2026-12-03T18:00" },
      ctl
    );
    if (!slot) throw new Error("no slot");
    const booked = await bookAppointment(
      {
        port,
        slot,
        approval: present(slot, "Sample Salon").approval,
        ask: ask(slot.at),
        category: "beauty",
        client,
        idempotencyKey: "k1",
      },
      ctl
    );
    expect(booked).toMatchObject({ kind: "done" });
    expect(fake.bookings.size).toBe(1);
  });

  it("does not book a slot whose policy changed since the yes, and a gone slot is refused", async () => {
    const fake = fakeSquare({ gone: true });
    const port = portOn(fake);
    const [slot] = await port.availability(
      { locationId: "L1", from: "2026-12-03T09:00", to: "2026-12-03T18:00" },
      ctl
    );
    if (!slot) throw new Error("no slot");
    const stale = { ...present(slot, "Sample Salon").approval, policy: {} };
    expect(
      await bookAppointment(
        {
          port,
          slot,
          approval: stale,
          ask: ask(slot.at),
          category: "beauty",
          client,
          idempotencyKey: "k1",
        },
        ctl
      )
    ).toMatchObject({ kind: "ask_again" });
    expect(
      await bookAppointment(
        {
          port,
          slot,
          approval: present(slot, "Sample Salon").approval,
          ask: ask(slot.at),
          category: "beauty",
          client,
          idempotencyKey: "k1",
        },
        ctl
      )
    ).toEqual({ kind: "refused", refusal: "slot_gone" });
  });
});

describe("Square's business profile, read once and shared (cold audit 10)", () => {
  const window = {
    locationId: "L1",
    from: "2026-12-03T09:00",
    to: "2026-12-03T18:00",
  };
  const profileWith = (amount: number) =>
    reply({
      business_booking_profile: {
        business_appointment_settings: {
          cancellation_window_seconds: 86_400,
          cancellation_fee_money: { amount, currency: "USD" },
        },
      },
    });

  it("reads the profile again after a failed read, so one 503 does not fail every later call", async () => {
    const fake = fakeSquare({
      profile: async (n) =>
        n === 1
          ? reply({ errors: [{ code: "SERVICE_UNAVAILABLE" }] }, 503)
          : undefined,
    });
    const port = portOn(fake);
    await expect(port.availability(window, ctl)).rejects.toMatchObject({
      code: "appointments.status",
    });
    const slots = await port.availability(window, ctl);
    expect(slots[0]?.policy.noShowFee).toEqual({
      amountMinor: 2500,
      currency: "USD",
    });
    expect(fake.profileReads()).toBe(2);
  });

  it("does not let one caller's hang-up fail the shared read another caller is waiting on", async () => {
    const first = new AbortController();
    const { promise: held, resolve: release } =
      Promise.withResolvers<undefined>();
    const fake = fakeSquare({
      profile: async (_n, request) => {
        first.abort();
        await held;
        if (request.signal.aborted)
          throw new DOMException("The operation was aborted.", "AbortError");
        return undefined;
      },
    });
    const port = portOn(fake);
    const second: Ctl = { market: "us", signal: new AbortController().signal };
    const a = port
      .availability(window, { market: "us", signal: first.signal })
      .catch(() => "first gave up");
    const b = port.availability(window, second);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release(undefined);
    await a;
    expect((await b)[0]?.policy.noShowFee).toEqual({
      amountMinor: 2500,
      currency: "USD",
    });
  });

  it("reads the profile again once it is ten minutes old, so a changed fee is shown before the yes", async () => {
    let clock = 0;
    const fake = fakeSquare({
      profile: async (n) => (n === 1 ? undefined : profileWith(4000)),
    });
    const port = portOn(fake, () => clock);
    expect(
      (await port.availability(window, ctl))[0]?.policy.noShowFee?.amountMinor
    ).toBe(2500);
    clock = 9 * 60_000;
    expect(
      (await port.availability(window, ctl))[0]?.policy.noShowFee?.amountMinor
    ).toBe(2500);
    clock = 11 * 60_000;
    expect(
      (await port.availability(window, ctl))[0]?.policy.noShowFee?.amountMinor
    ).toBe(4000);
  });

  it("returns a booking Square made when the profile read after it fails, under the policy shown before the yes", async () => {
    let failing = false;
    const fake = fakeSquare({
      profile: async () =>
        failing
          ? reply({ errors: [{ code: "SERVICE_UNAVAILABLE" }] }, 503)
          : undefined,
    });
    const [slot, later] = await portOn(fake).availability(window, ctl);
    if (!slot || !later) throw new Error("no slot");
    // Another process (or a restart) holds no profile yet, and Square's profile read now fails.
    failing = true;
    const port = portOn(fake);
    const booked = await port.book({ slot, client, idempotencyKey: "k1" }, ctl);
    expect(booked).toMatchObject({ bookingId: "BK4821", status: "confirmed" });
    expect(booked.policy).toEqual(slot.policy);
    const moved = await port.change(
      { booking: booked, to: later, idempotencyKey: "k2" },
      ctl
    );
    expect(moved).toMatchObject({ bookingId: "BK4821", at: later.at });
    expect(moved.policy).toEqual(later.policy);
    const cancelled = await port.cancel(
      { booking: moved, idempotencyKey: "k3" },
      ctl
    );
    expect(cancelled).toMatchObject({ status: "cancelled" });
    expect(cancelled.policy).toEqual(moved.policy);
    expect(fake.bookings.size).toBe(1);
  });

  it("never reports a cancel Square made as failed because the seller's clock could not be read after it", async () => {
    let locationDown = false;
    const fake = fakeSquare({
      location: () =>
        locationDown
          ? reply({ errors: [{ code: "SERVICE_UNAVAILABLE" }] }, 503)
          : undefined,
    });
    const first = portOn(fake);
    const [slot] = await first.availability(window, ctl);
    if (!slot) throw new Error("no slot");
    const booked = await first.book(
      { slot, client, idempotencyKey: "k1" },
      ctl
    );
    // A fresh process knows no location's clock, and Square's location read now fails.
    locationDown = true;
    const outcome = await portOn(fake)
      .cancel({ booking: booked, idempotencyKey: "k2" }, ctl)
      .then(
        () => "cancelled",
        () => "failed"
      );
    const kept = fake.bookings.get(booked.bookingId);
    expect({ outcome, status: kept?.status }).toEqual(
      outcome === "cancelled"
        ? { outcome, status: "CANCELLED_BY_CUSTOMER" }
        : { outcome, status: "ACCEPTED" }
    );
  });
});
