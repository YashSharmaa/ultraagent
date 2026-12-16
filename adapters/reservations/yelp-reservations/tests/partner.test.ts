/**
 * Yelp's Reservations API on a fake of its documented interface (decision RSV2): openings, a hold,
 * a booking, a status read and a cancel, with the faults its reference names (the slot taken
 * between hold and booking, a card hold, a duplicate). A change is a new booking then a cancel,
 * because Yelp cannot edit one. Every booking is read back against what was asked.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import { proofOfPartner } from "@core/bookings/proof";
import { planReminders } from "@core/bookings/reminders";
import { receiptFor } from "@core/bookings/receipts";
import { recordOf, testNow } from "@tests/helpers/market-booking";
import { createYelpPartner, YelpCardHoldError } from "../partner";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

interface Fake {
  readonly fetch: typeof fetch;
  readonly calls: {
    method: string;
    path: string;
    body: string;
    auth: string;
  }[];
  taken: Set<string>;
  cardFor: Set<string>;
  readonly reservations: Map<
    string,
    { date: string; time: string; covers: number; active: boolean }
  >;
  takeBetweenHoldAndBook: boolean;
}

const slot = (date: string, time: string) => `${date}T${time}`;

function fakeYelp(): Fake {
  let next = 0;
  const fake: Fake = {
    calls: [],
    taken: new Set(),
    cardFor: new Set(),
    reservations: new Map(),
    takeBetweenHoldAndBook: false,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body = await request.text();
      fake.calls.push({
        method: request.method,
        path: url.pathname + url.search,
        body,
        auth: request.headers.get("authorization") ?? "",
      });
      const form = new URLSearchParams(body);
      const path = url.pathname.replace("/v3/bookings", "");
      if (request.method === "GET" && path.endsWith("/openings")) {
        const date = url.searchParams.get("date") ?? "";
        return Response.json({
          reservation_times: [
            {
              date,
              times: ["19:00", "19:30", "20:00", "20:30"]
                .filter((time) => !fake.taken.has(slot(date, time)))
                .map((time) => ({
                  time,
                  credit_card_required: fake.cardFor.has(slot(date, time)),
                })),
            },
          ],
          covers_range: { min_party_size: 1, max_party_size: 10 },
        });
      }
      if (path.endsWith("/holds")) {
        const at = slot(form.get("date") ?? "", form.get("time") ?? "");
        if (fake.taken.has(at)) {
          return Response.json(
            { error: { code: "HOLD_SLOT_NOT_AVAILABLE" } },
            { status: 409 }
          );
        }
        const card = fake.cardFor.has(at);
        return Response.json({
          hold_id: card ? null : "HOLD1234567890abcdefgh",
          expires_at: 1_800_000_000,
          cancellation_policy: "Cancel by noon on the day.",
          credit_card_hold: card,
          last_cancellation_date: Date.parse("2026-12-04T12:00:00Z") / 1000,
          reserve_url: card
            ? "https://www.yelp.com/reservations/sample-bistro?hold=1"
            : undefined,
        });
      }
      if (path.endsWith("/reservations")) {
        const date = form.get("date") ?? "";
        const time = form.get("time") ?? "";
        if (fake.takeBetweenHoldAndBook) {
          return Response.json(
            { error: { code: "RESERVATION_SLOT_NO_LONGER_AVAILABLE" } },
            { status: 409 }
          );
        }
        next += 1;
        const id = `0000000${String(next)}-aaaa-4bbb-8ccc-dddddddddddd`;
        fake.reservations.set(id, {
          date,
          time,
          covers: Number(form.get("covers")),
          active: true,
        });
        fake.taken.add(slot(date, time));
        return Response.json({
          reservation_id: id,
          confirmation_url: `https://www.yelp.com/reservations/confirmation/${id}`,
          notes: "",
        });
      }
      const status = /^\/reservation\/([^/]+)\/status$/u.exec(path);
      if (status?.[1]) {
        const found = fake.reservations.get(status[1]);
        if (!found) return Response.json({}, { status: 404 });
        if (!found.active) {
          return Response.json(
            { error: { code: "RESERVATION_CANCELED" } },
            { status: 400 }
          );
        }
        return Response.json({
          active: true,
          date: found.date,
          time: `${found.time}:00`,
          covers: found.covers,
        });
      }
      const cancel = /^\/reservation\/([^/]+)\/cancel$/u.exec(path);
      if (cancel?.[1]) {
        const found = fake.reservations.get(cancel[1]);
        if (!found)
          return Response.json(
            { error: { code: "INVALID_RESERVATION_ID" } },
            { status: 404 }
          );
        if (!found.active) {
          return Response.json(
            { error: { code: "RESERVATION_ALREADY_CANCELED" } },
            { status: 409 }
          );
        }
        found.active = false;
        fake.taken.delete(slot(found.date, found.time));
        return Response.json({});
      }
      return Response.json({}, { status: 500 });
    },
  };
  return fake;
}

const guest = {
  givenName: "Sam",
  familyName: "Sample",
  email: "sam@example.invalid",
  phone: "+15550100000",
};

function partnerOn(fake: Fake) {
  return createYelpPartner({
    env: { YELP_API_KEY: "yelp-key-for-tests" },
    fetch: fake.fetch,
    now: () => testNow,
    routeFor: () => ({ model: "none" }),
  });
}

async function bookAt(fake: Fake, at: string, key: string) {
  const partner = partnerOn(fake);
  const slots = await partner.availability(
    { venueId: "sample-bistro", at, partySize: 2, windowMinutes: 30 },
    ctl
  );
  const chosen = slots.find((one) => one.at === at);
  if (!chosen) throw new Error(`no slot at ${at}`);
  return partner.book({ slot: chosen, guest, idempotencyKey: key }, ctl);
}

describe("Yelp reservations on a fake of its API", () => {
  it("books a free slot through a hold, and its own status read proves it", async () => {
    const fake = fakeYelp();
    const booked = await bookAt(fake, "2026-12-04T20:00", "key-book-1");
    expect(booked.status).toBe("confirmed");
    expect(
      fake.calls.map(
        (call) => `${call.method} ${call.path.split("?")[0] ?? ""}`
      )
    ).toEqual([
      "GET /v3/bookings/sample-bistro/openings",
      "POST /v3/bookings/sample-bistro/holds",
      "POST /v3/bookings/sample-bistro/reservations",
    ]);
    // Their details went only into the booking, after the hold, as form fields Yelp needs.
    expect(fake.calls[2]?.body).toContain("first_name=Sam");
    expect(fake.calls[0]?.path).not.toContain("Sam");
    const read = await partnerOn(fake).lookup(
      booked.bookingId,
      "sample-bistro",
      ctl
    );
    expect(read?.status).toBe("confirmed");
    expect(read?.at).toBe("2026-12-04T20:00");
    expect(read?.partySize).toBe(2);
    // Yelp's own reservation id is the code: a 36-character UUID, which BK's proof takes.
    if (!read) throw new Error("Yelp read nothing back");
    expect(
      proofOfPartner({ at: "2026-12-04T20:00", partySize: 2 }, read)
    ).toEqual({
      kind: "proved",
      code: booked.confirmationCode,
    });
    expect(booked.confirmationCode).toMatch(
      /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u
    );
  });

  it("changes by booking the new time first, then cancelling the old, each read back", async () => {
    const fake = fakeYelp();
    const first = await bookAt(fake, "2026-12-04T19:00", "key-1");
    const partner = partnerOn(fake);
    await expect(
      partner.change(
        { booking: first, to: { ...first, policy: {} }, idempotencyKey: "k" },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "not_allowed" });
    const moved = await bookAt(fake, "2026-12-04T20:30", "key-2");
    const cancelled = await partner.cancel(
      { booking: first, idempotencyKey: "key-3" },
      ctl
    );
    expect(cancelled.status).toBe("cancelled");
    expect(
      (await partner.lookup(moved.bookingId, "sample-bistro", ctl))?.at
    ).toBe("2026-12-04T20:30");
    expect(
      await partner.lookup(first.bookingId, "sample-bistro", ctl)
    ).toBeNull();
  });

  it("cancels, proved by Yelp's own status, and says so when it is already cancelled", async () => {
    const fake = fakeYelp();
    const booked = await bookAt(fake, "2026-12-04T20:00", "key-1");
    const partner = partnerOn(fake);
    expect(
      (await partner.cancel({ booking: booked, idempotencyKey: "c1" }, ctl))
        .status
    ).toBe("cancelled");
    await expect(
      partner.cancel({ booking: booked, idempotencyKey: "c2" }, ctl)
    ).rejects.toMatchObject({
      refusal: "already_cancelled",
    });
  });

  it("says the slot is gone when it is taken between the hold and the booking", async () => {
    const fake = fakeYelp();
    fake.takeBetweenHoldAndBook = true;
    await expect(
      bookAt(fake, "2026-12-04T20:00", "key-1")
    ).rejects.toMatchObject({
      refusal: "slot_gone",
    });
  });

  it("hands a place that wants a card to Yelp's own page and books nothing", async () => {
    const fake = fakeYelp();
    fake.cardFor.add("2026-12-04T20:00");
    const booking = bookAt(fake, "2026-12-04T20:00", "key-1");
    await expect(booking).rejects.toBeInstanceOf(YelpCardHoldError);
    await expect(booking).rejects.toBeInstanceOf(PartnerRefusedError);
    await expect(booking).rejects.toMatchObject({
      refusal: "not_allowed",
      link: "https://www.yelp.com/reservations/sample-bistro?hold=1",
    });
    expect(fake.reservations.size).toBe(0);
  });

  it("plans the reminder and writes the receipt from the booking it read back", async () => {
    const fake = fakeYelp();
    const booked = await bookAt(fake, "2026-12-04T20:00", "key-1");
    const record = recordOf({
      via: "yelp-reservations",
      route: "partner",
      venueName: "Sample Bistro",
      timeZone: "America/Chicago",
      at: booked.at,
      partySize: booked.partySize,
      code: booked.confirmationCode,
      externalId: booked.bookingId,
      policy: booked.policy,
      link: booked.manageLink,
      changeInPlace: false,
    });
    const reminders = planReminders(record, testNow);
    expect(reminders.map((one) => one.kind)).toEqual(["before"]);
    const receipt = receiptFor("booked", record, testNow);
    expect(receipt.code).toBe(booked.confirmationCode);
    expect(receipt.lines[0]).toContain("Sample Bistro");
  });

  it("sends the key only to Yelp, as a bearer token", async () => {
    const fake = fakeYelp();
    await bookAt(fake, "2026-12-04T20:00", "key-1");
    expect(
      fake.calls.every((call) => call.auth === "Bearer yelp-key-for-tests")
    ).toBe(true);
  });
});
