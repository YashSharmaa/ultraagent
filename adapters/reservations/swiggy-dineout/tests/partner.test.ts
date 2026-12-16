/**
 * Swiggy's Dineout MCP server on a fake of its documented tools (decision RSV4): the session
 * handshake, slots, a free booking proved by Swiggy's own status read, and what Swiggy does not
 * give us (change and cancel, a paid deal) refused with the app as the way. A lapsed sign-in is
 * handed to the person. The token is theirs, from the connector, and goes only to Swiggy.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import { proofOfPartner } from "@core/bookings/proof";
import { planReminders } from "@core/bookings/reminders";
import { receiptFor } from "@core/bookings/receipts";
import { recordOf, testNow } from "@tests/helpers/market-booking";
import { createSwiggyDineoutPartner, istLocal } from "../partner";

const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const istMs = 330 * 60 * 1000;
const epoch = (local: string) => (Date.parse(`${local}:00Z`) - istMs) / 1000;

/** What the fake reads of each message it is sent. */
const messageSchema = z.object({
  method: z.string(),
  id: z.number().optional(),
  params: z
    .object({
      name: z.string().optional(),
      arguments: z
        .record(z.string(), z.union([z.string(), z.number()]))
        .optional(),
    })
    .optional(),
});

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("expected a value");
  return value;
}

interface Fake {
  readonly fetch: typeof fetch;
  readonly tools: string[];
  readonly sessions: Set<string>;
  readonly orders: Map<string, { at: string; guests: number; status: string }>;
  readonly sold: Set<number>;
  signedOut: boolean;
  stream: boolean;
}

function fakeSwiggy(): Fake {
  let next = 0;
  const fake: Fake = {
    tools: [],
    sessions: new Set(),
    orders: new Map(),
    sold: new Set(),
    signedOut: false,
    stream: false,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (
        request.headers.get("authorization") !== "Bearer person-token" ||
        fake.signedOut
      ) {
        return new Response(null, { status: 401 });
      }
      const body = messageSchema.parse(await request.json());
      const reply = (result: JsonValue, session?: string) => {
        const payload = JSON.stringify({ jsonrpc: "2.0", id: body.id, result });
        const headers: Record<string, string> = session
          ? { "mcp-session-id": session }
          : {};
        return fake.stream
          ? new Response(`event: message\ndata: ${payload}\n\n`, {
              headers: { ...headers, "content-type": "text/event-stream" },
            })
          : new Response(payload, {
              headers: { ...headers, "content-type": "application/json" },
            });
      };
      if (body.method === "initialize") {
        const session = `s${String(fake.sessions.size + 1)}`;
        fake.sessions.add(session);
        return reply(
          { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
          session
        );
      }
      if (body.method === "notifications/initialized")
        return new Response(null, { status: 202 });
      if (!fake.sessions.has(request.headers.get("mcp-session-id") ?? "")) {
        return new Response(null, { status: 400 });
      }
      const name = body.params?.name ?? "";
      const args = body.params?.arguments ?? {};
      fake.tools.push(name);
      const data = (value: JsonValue) =>
        reply({ structuredContent: { data: value }, content: [] });
      if (name === "get_available_slots") {
        const day = String(args.date);
        return data({
          restaurantId: args.restaurantId ?? null,
          date: day,
          slots: (
            [
              ["19:00", 11, true, 0],
              ["20:00", 12, true, 0],
              ["20:30", 13, false, 500],
            ] as const
          ).map(([clock, slotId, isFree, price]) => ({
            slotId,
            reservationTime: epoch(`${day}T${clock}`),
            displayTime: clock,
            slotGroupName: "Dinner",
            availableInventory: fake.sold.has(slotId) ? 0 : 4,
            deals: [
              {
                itemId: `${String(args.restaurantId)}-t${String(slotId)}`,
                ticketId: `t${String(slotId)}`,
                slotId,
                title: isFree ? "Table booking" : "Prebook 20% off",
                isFree,
                bookingPrice: price,
              },
            ],
          })),
        });
      }
      if (name === "book_table") {
        if (fake.sold.has(Number(args.slotId))) {
          return reply({
            isError: true,
            content: [{ type: "text", text: "This slot is sold out" }],
          });
        }
        next += 1;
        const orderId = `DO${String(91_000 + next)}`;
        const at = istLocal(Number(args.reservationTime));
        fake.orders.set(orderId, {
          at,
          guests: Number(args.guestCount),
          status: "confirmed",
        });
        return data({
          orderId,
          isDineout: true,
          restaurantName: "Sample Dhaba",
          reservationDate: at.slice(0, 10),
          reservationTime: at.slice(11, 16),
          guestCount: args.guestCount ?? null,
          status: "CONFIRMED",
        });
      }
      if (name === "get_booking_status") {
        const order = fake.orders.get(String(args.orderId));
        if (!order)
          return reply({
            isError: true,
            content: [{ type: "text", text: "Order not found" }],
          });
        const hour = Number(order.at.slice(11, 13));
        const minute = order.at.slice(14, 16);
        return data({
          orderId: args.orderId ?? null,
          restaurantId: "rest_42",
          restaurantName: "Sample Dhaba",
          reservationDate: order.at.slice(0, 10),
          reservationTime: `${String(hour % 12 === 0 ? 12 : hour % 12)}:${minute} ${hour >= 12 ? "PM" : "AM"}`,
          guestCount: order.guests,
          dealTitle: "Table booking",
          status: order.status,
        });
      }
      return reply({
        isError: true,
        content: [{ type: "text", text: "unknown tool" }],
      });
    },
  };
  return fake;
}

function partnerOn(fake: Fake) {
  return createSwiggyDineoutPartner({
    fetch: fake.fetch,
    token: () => Promise.resolve("person-token"),
  });
}

const venueId = "rest_42@12.9716,77.5946";
const guest = { givenName: "Ria", familyName: "Sample" };

async function slotAt(fake: Fake, at: string) {
  const slots = await partnerOn(fake).availability(
    { venueId, at, partySize: 2, windowMinutes: 60 },
    ctl
  );
  const slot = slots.find((one) => one.at === at);
  if (!slot) throw new Error(`no slot at ${at}`);
  return slot;
}

describe("Swiggy Dineout on a fake of its MCP server", () => {
  it.each([false, true])(
    "books a free slot and Swiggy's own status read proves it (event stream: %s)",
    async (stream) => {
      const fake = fakeSwiggy();
      fake.stream = stream;
      const partner = partnerOn(fake);
      const booked = await partner.book(
        {
          slot: await slotAt(fake, "2026-12-04T20:00"),
          guest,
          idempotencyKey: "k1",
        },
        ctl
      );
      expect(booked.status).toBe("confirmed");
      const read = await partner.lookup(booked.bookingId, venueId, ctl);
      expect(read?.at).toBe("2026-12-04T20:00");
      expect(
        proofOfPartner({ at: "2026-12-04T20:00", partySize: 2 }, must(read))
      ).toEqual({
        kind: "proved",
        code: "DO91001",
      });
      expect(fake.tools).toEqual([
        "get_available_slots",
        "book_table",
        "get_booking_status",
      ]);
    }
  );

  it("refuses a change and a cancel, which Swiggy keeps to its app, and sends nothing", async () => {
    const fake = fakeSwiggy();
    const partner = partnerOn(fake);
    const booked = await partner.book(
      {
        slot: await slotAt(fake, "2026-12-04T19:00"),
        guest,
        idempotencyKey: "k1",
      },
      ctl
    );
    const sent = fake.tools.length;
    await expect(
      partner.change(
        {
          booking: booked,
          to: await slotAt(fake, "2026-12-04T20:00"),
          idempotencyKey: "k2",
        },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "not_allowed" });
    await expect(
      partner.cancel({ booking: booked, idempotencyKey: "k3" }, ctl)
    ).rejects.toMatchObject({
      refusal: "not_allowed",
    });
    expect(fake.tools.length).toBe(sent + 1);
    expect(booked.manageLink).toBe("https://www.swiggy.com/dineout");
    expect(partner.can).toMatchObject({ change: false, cancel: false });
  });

  it("refuses a paid prebook deal, which is paid by UPI in the app, and books nothing", async () => {
    const fake = fakeSwiggy();
    const slot = await slotAt(fake, "2026-12-04T20:30");
    expect(slot.policy.deposit).toEqual({
      amountMinor: 50_000,
      currency: "INR",
    });
    await expect(
      partnerOn(fake).book({ slot, guest, idempotencyKey: "k1" }, ctl)
    ).rejects.toMatchObject({
      refusal: "not_allowed",
    });
    expect(fake.orders.size).toBe(0);
  });

  it("says the slot is gone when it sells out between the slots and the booking", async () => {
    const fake = fakeSwiggy();
    const slot = await slotAt(fake, "2026-12-04T20:00");
    fake.sold.add(12);
    await expect(
      partnerOn(fake).book({ slot, guest, idempotencyKey: "k1" }, ctl)
    ).rejects.toMatchObject({
      refusal: "slot_gone",
    });
  });

  it("hands a lapsed sign-in back to the person instead of trying again", async () => {
    const fake = fakeSwiggy();
    fake.signedOut = true;
    await expect(slotAt(fake, "2026-12-04T20:00")).rejects.toMatchObject({
      code: "reservations.signed_out",
      retryable: false,
    });
  });

  it("plans the reminder and writes the receipt, with the app as the way to change it", async () => {
    const fake = fakeSwiggy();
    const partner = partnerOn(fake);
    const booked = await partner.book(
      {
        slot: await slotAt(fake, "2026-12-04T20:00"),
        guest,
        idempotencyKey: "k1",
      },
      ctl
    );
    const record = recordOf({
      via: "swiggy-dineout",
      route: "partner",
      venueName: "Sample Dhaba",
      timeZone: "Asia/Kolkata",
      at: booked.at,
      partySize: booked.partySize,
      code: booked.confirmationCode,
      link: booked.manageLink,
      changeInPlace: false,
    });
    expect(planReminders(record, testNow).map((one) => one.kind)).toEqual([
      "before",
    ]);
    const receipt = receiptFor("booked", record, testNow);
    expect(receipt.code).toBe("DO91001");
  });
});
