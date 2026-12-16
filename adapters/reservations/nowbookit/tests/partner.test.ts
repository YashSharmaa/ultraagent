/**
 * NowBookIt's Platform reservation API on a fake of its documented interface (decision RSV3):
 * availability, a booking that stays Unconfirmed until the venue confirms it, a change in place
 * (a new day comes back with a new id), a cancel, and the faults its document names (409 for a
 * slot taken in flight, 501 for a paid one). A booking is proved only when a read says Confirmed.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Ctl } from "@core/ports/common";
import { proofOfPartner } from "@core/bookings/proof";
import { planReminders } from "@core/bookings/reminders";
import { receiptFor } from "@core/bookings/receipts";
import { recordOf, testNow } from "@tests/helpers/market-booking";
import { createNowbookitPartner } from "../partner";

const ctl: Ctl = { market: "au", signal: new AbortController().signal };

/** What the fake reads of a booking or a change it is sent. */
const sentSchema = z.object({
  localBookingDateAndTime: z.string().optional(),
  partySize: z.number().optional(),
});

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("expected a value");
  return value;
}

const deposit = {
  pricing: {
    paymentType: "Deposit",
    pricingType: "PerPerson",
    price: 20,
    peopleRequired: 1,
    isPromotion: false,
  },
};

interface Row {
  id: string;
  bookingRef: string;
  status: string;
  bookingDateTime: string;
  partySize: number;
}

interface Fake {
  readonly fetch: typeof fetch;
  readonly hosts: Set<string>;
  readonly rows: Map<string, Row>;
  readonly taken: Set<string>;
  /** The venue confirms a booking once it is read this many times. */
  confirmOnRead: boolean;
  paid: boolean;
  takeInFlight: boolean;
}

function fakeNowbookit(): Fake {
  let next = 0;
  const times = ["19:00:00", "19:30:00", "20:00:00", "20:30:00"];
  const fake: Fake = {
    hosts: new Set(),
    rows: new Map(),
    taken: new Set(),
    confirmOnRead: true,
    paid: false,
    takeInFlight: false,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      fake.hosts.add(url.host);
      const path = url.pathname.replace("/api/reservations", "");
      const json = sentSchema.parse(
        request.method === "GET" ? {} : await request.json().catch(() => ({}))
      );
      if (path === "/venue/v1/availability") {
        const date = url.searchParams.get("startDate") ?? "";
        return Response.json([
          {
            venueId: "v1",
            date,
            isVenueOpen: true,
            availableServices: [
              {
                serviceId: "dinner",
                serviceName: "Dinner",
                policyAgreementRequired: false,
                pricing: fake.paid ? deposit.pricing : undefined,
                availableSections: [
                  {
                    sectionId: "main",
                    availableTimes: times.filter(
                      (time) => !fake.taken.has(`${date}T${time.slice(0, 5)}`)
                    ),
                  },
                ],
              },
            ],
          },
        ]);
      }
      if (path === "/venue/v1/reservation" && request.method === "POST") {
        const at = (json.localBookingDateAndTime ?? "").slice(0, 16);
        if (fake.paid)
          return Response.json({ detail: "Payment required" }, { status: 501 });
        if (fake.takeInFlight || fake.taken.has(at)) {
          return Response.json(
            { detail: "The slot is no longer available" },
            { status: 409 }
          );
        }
        next += 1;
        const row: Row = {
          id: `r${String(next)}`,
          bookingRef: `NBI${String(4000 + next)}`,
          status: "U",
          bookingDateTime: `${at}:00`,
          partySize: Number(json.partySize),
        };
        fake.rows.set(row.id, row);
        fake.taken.add(at);
        return Response.json(
          {
            ...row,
            paymentDetails: {
              paymentType: "NoPayment",
              total: 0,
              paid: 0,
              state: "None",
            },
          },
          { status: 201 }
        );
      }
      const one = /^\/venue\/v1\/reservation\/([^/]+)(\/cancel)?$/u.exec(path);
      const row = one?.[1] ? fake.rows.get(one[1]) : undefined;
      if (!row) return Response.json({ detail: "Not found" }, { status: 404 });
      if (one?.[2]) {
        if (row.status === "X")
          return Response.json(
            { detail: "Reservation is already cancelled" },
            { status: 409 }
          );
        row.status = "X";
        fake.taken.delete(row.bookingDateTime.slice(0, 16));
        return Response.json({ id: row.id, status: "X" });
      }
      if (request.method === "PATCH") {
        const at = (json.localBookingDateAndTime ?? "").slice(0, 16);
        if (fake.taken.has(at))
          return Response.json(
            { detail: "Time not available" },
            { status: 409 }
          );
        fake.taken.delete(row.bookingDateTime.slice(0, 16));
        fake.taken.add(at);
        if (at.slice(0, 10) !== row.bookingDateTime.slice(0, 10)) {
          // A new day is a replacement reservation with a new id.
          next += 1;
          row.status = "X";
          const moved: Row = {
            ...row,
            id: `r${String(next)}`,
            status: "C",
            bookingDateTime: `${at}:00`,
            partySize: Number(json.partySize),
          };
          fake.rows.set(moved.id, moved);
          return Response.json({ ...moved, movedFromBookingId: row.id });
        }
        row.bookingDateTime = `${at}:00`;
        row.partySize = Number(json.partySize);
        return Response.json(row);
      }
      if (fake.confirmOnRead && row.status === "U") row.status = "C";
      return Response.json(row);
    },
  };
  return fake;
}

const guest = {
  givenName: "Ava",
  familyName: "Sample",
  email: "ava@example.invalid",
  phone: "+61400000000",
};

function partnerOn(fake: Fake) {
  return createNowbookitPartner({
    env: { NOWBOOKIT_API_KEY: "nbi-key-for-tests", NOWBOOKIT_UAT: "1" },
    fetch: fake.fetch,
    now: () => testNow,
    routeFor: () => ({ model: "none" }),
  });
}

async function slotAt(fake: Fake, at: string) {
  const slots = await partnerOn(fake).availability(
    { venueId: "v1", at, partySize: 2, windowMinutes: 60 },
    ctl
  );
  const slot = slots.find((one) => one.at === at);
  if (!slot) throw new Error(`no slot at ${at}`);
  return slot;
}

describe("NowBookIt on a fake of its reservation API", () => {
  it("books, leaves it pending until the venue confirms, then proves it on read", async () => {
    const fake = fakeNowbookit();
    const partner = partnerOn(fake);
    const booked = await partner.book(
      {
        slot: await slotAt(fake, "2026-12-04T19:30"),
        guest,
        idempotencyKey: "k1",
      },
      ctl
    );
    expect(booked.status).toBe("pending");
    expect(
      proofOfPartner({ at: "2026-12-04T19:30", partySize: 2 }, booked).kind
    ).toBe("unproved");
    const read = await partner.lookup(booked.bookingId, "v1", ctl);
    expect(read).not.toBeNull();
    expect(
      proofOfPartner({ at: "2026-12-04T19:30", partySize: 2 }, must(read))
    ).toEqual({
      kind: "proved",
      code: "NBI4001",
    });
    expect([...fake.hosts]).toEqual(["platform.uat.nowbookit.com"]);
  });

  it("moves a booking in place, and a new day comes back under a new id", async () => {
    const fake = fakeNowbookit();
    const partner = partnerOn(fake);
    const booked = await partner.book(
      {
        slot: await slotAt(fake, "2026-12-04T19:00"),
        guest,
        idempotencyKey: "k1",
      },
      ctl
    );
    const later = await partner.change(
      {
        booking: booked,
        to: await slotAt(fake, "2026-12-04T20:30"),
        idempotencyKey: "k2",
      },
      ctl
    );
    expect(later.bookingId).toBe(booked.bookingId);
    const read = await partner.lookup(later.bookingId, "v1", ctl);
    expect(
      proofOfPartner({ at: "2026-12-04T20:30", partySize: 2 }, must(read)).kind
    ).toBe("proved");
    const nextDay = await partner.change(
      {
        booking: must(read),
        to: await slotAt(fake, "2026-12-05T19:00"),
        idempotencyKey: "k3",
      },
      ctl
    );
    expect(nextDay.bookingId).not.toBe(booked.bookingId);
    expect(
      proofOfPartner({ at: "2026-12-05T19:00", partySize: 2 }, nextDay).kind
    ).toBe("proved");
  });

  it("cancels with NowBookIt's own cancelled status, and refuses a second cancel", async () => {
    const fake = fakeNowbookit();
    const partner = partnerOn(fake);
    const booked = await partner.book(
      {
        slot: await slotAt(fake, "2026-12-04T20:00"),
        guest,
        idempotencyKey: "k1",
      },
      ctl
    );
    expect(
      (await partner.cancel({ booking: booked, idempotencyKey: "c1" }, ctl))
        .status
    ).toBe("cancelled");
    expect((await partner.lookup(booked.bookingId, "v1", ctl))?.status).toBe(
      "cancelled"
    );
    await expect(
      partner.cancel({ booking: booked, idempotencyKey: "c2" }, ctl)
    ).rejects.toMatchObject({
      refusal: "already_cancelled",
    });
  });

  it("says the slot is gone when it is taken in flight", async () => {
    const fake = fakeNowbookit();
    const slot = await slotAt(fake, "2026-12-04T20:00");
    fake.takeInFlight = true;
    await expect(
      partnerOn(fake).book({ slot, guest, idempotencyKey: "k1" }, ctl)
    ).rejects.toMatchObject({
      refusal: "slot_gone",
    });
  });

  it("reads a deposit per person for the whole table and books none of it here", async () => {
    const fake = fakeNowbookit();
    fake.paid = true;
    const slot = await slotAt(fake, "2026-12-04T20:00");
    expect(slot.policy.deposit).toEqual({ amountMinor: 4000, currency: "AUD" });
    await expect(
      partnerOn(fake).book({ slot, guest, idempotencyKey: "k1" }, ctl)
    ).rejects.toMatchObject({
      refusal: "not_allowed",
    });
    expect(fake.rows.size).toBe(0);
  });

  it("reads NOWBOOKIT_UAT=on, the value .env.example gives, as the UAT host, and unset as production (cold audit 8)", async () => {
    const hostFor = async (value: string | undefined) => {
      const fake = fakeNowbookit();
      const key = { NOWBOOKIT_API_KEY: "nbi-key-for-tests" };
      await createNowbookitPartner({
        env: value === undefined ? key : { ...key, NOWBOOKIT_UAT: value },
        fetch: fake.fetch,
        now: () => testNow,
        routeFor: () => ({ model: "none" }),
      }).availability(
        {
          venueId: "v1",
          at: "2026-12-04T19:30",
          partySize: 2,
          windowMinutes: 60,
        },
        ctl
      );
      return { value, hosts: [...fake.hosts] };
    };
    const uat = ["1", "on", " ON ", "true"];
    const production = [undefined, "", "0", "off"];
    expect(await Promise.all([...uat, ...production].map(hostFor))).toEqual([
      ...uat.map((value) => ({ value, hosts: ["platform.uat.nowbookit.com"] })),
      ...production.map((value) => ({
        value,
        hosts: ["platform.nowbookit.com"],
      })),
    ]);
  });

  it("plans the reminder and writes each receipt from what it read back", async () => {
    const fake = fakeNowbookit();
    const partner = partnerOn(fake);
    const booked = await partner.book(
      {
        slot: await slotAt(fake, "2026-12-04T19:30"),
        guest,
        idempotencyKey: "k1",
      },
      ctl
    );
    const read = must(await partner.lookup(booked.bookingId, "v1", ctl));
    const record = recordOf({
      via: "nowbookit",
      route: "partner",
      venueName: "Sample Bistro",
      timeZone: "Australia/Sydney",
      at: read.at,
      partySize: read.partySize,
      code: read.confirmationCode,
      externalId: read.bookingId,
      changeInPlace: true,
    });
    expect(planReminders(record, testNow).map((one) => one.kind)).toEqual([
      "before",
    ]);
    expect(receiptFor("booked", record, testNow).code).toBe("NBI4001");
    expect(
      receiptFor("cancelled", { ...record, status: "cancelled" }, testNow)
        .lines[0]
    ).toContain("Cancelled");
  });
});
