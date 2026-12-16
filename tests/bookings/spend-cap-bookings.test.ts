/**
 * The circle cap's second yes on the booking tools that spend (the founders' answer F4, decision
 * C3F4, finding 223). "Your spends over {{cap}} wait for {{other}}'s tap" held for `buy` and the
 * browser's press, while tickets, a table's deposit and an appointment's accepted late fee moved
 * money on the spender's yes alone. Each now goes through `spendStops` (their own limits, then
 * `secondYesFor`) before anything reaches a seller, a place or a provider, and over the cap it waits
 * with nothing bought, booked, cancelled or charged.
 *
 * The real `spendStops` runs; the cap's own decision is stood in for at `secondYesFor` (proved on
 * real SQL in tests/agent/circles), answering "waiting" as a ₹20,000 cap does for these spends,
 * and their own limits read as none set.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Approvals from "@agent/lib/circles/approvals";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface Asked {
  readonly payee: string;
  readonly amountMinor: number;
  readonly currency: string;
}
const world = vi.hoisted(() => ({
  /** Every spend the cap was asked about. */
  asked: new Array<Asked>(),
  /** Everything that reached a seller, a place or a provider. */
  sent: new Array<string>(),
}));

vi.mock("@db/services/purchases", async (original) => ({
  ...(await original<object>()),
  readSpendLimits: () => Promise.resolve(undefined),
  spentSince: () => Promise.resolve(0),
  recordPurchase: () => Promise.resolve(),
}));
vi.mock("@agent/lib/circles/approvals", async (original) => ({
  ...(await original<typeof Approvals>()),
  secondYesFor: (input: Asked) => {
    world.asked.push({
      payee: input.payee,
      amountMinor: input.amountMinor,
      currency: input.currency,
    });
    return Promise.resolve({
      outcome: "waiting",
      approver: "Meera",
      cap: "₹20,000.00",
      askedNow: true,
    });
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      routing: { market: "in" },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
    }),
}));
const sentBy = (what: string) => () => {
  world.sent.push(what);
  return Promise.reject(new Error(`${what} reached the other side`));
};
vi.mock("@agent/lib/bookings/verticals", () => ({
  ticketDeskFor: () => ({ buy: sentBy("tickets"), hold: sentBy("hold") }),
  ticketHandsHere: () => Promise.resolve(true),
  appointmentDeskFor: () =>
    Promise.resolve({
      desk: {
        book: sentBy("appointment book"),
        change: sentBy("appointment change"),
        cancel: sentBy("appointment cancel"),
      },
    }),
}));
vi.mock("@agent/lib/bookings/desk", () => ({
  bookingDeskFor: () =>
    Promise.resolve({
      partners: [],
      desk: {
        book: sentBy("table book"),
        change: sentBy("table change"),
        cancel: sentBy("table cancel"),
      },
    }),
}));
vi.mock("@agent/lib/schedules/tools", () => ({
  scheduleOwner: () => ({ scope: "s", conversation: "c1" }),
}));
vi.mock("@db/services/bookings", () => ({
  DbBookingLedger: class {
    record() {
      return Promise.resolve({
        id: "b1",
        ownerRef: "person-a",
        vertical: "table",
        status: "confirmed",
      });
    }
  },
}));
vi.mock("@db/services/appointments", () => ({
  DbAppointmentLedger: class {
    record() {
      return Promise.resolve({
        id: "ap1",
        ownerRef: "person-a",
        placeName: "Glow Studio",
        service: "Haircut",
        at: "2026-11-19T18:00",
        policy: {},
      });
    }
  },
}));

const { buyTickets } = await import("@agent/tools/tickets");
const { manageTable } = await import("@agent/tools/reservations");
const { bookAppointment, cancelAppointment } =
  await import("@agent/tools/appointments");

const auth = {
  current: messagingAuth({
    userId: "person-a",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "in",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
};
const context = () => toolContextFor({ auth, callId: "call-1" });

beforeEach(() => {
  world.asked.length = 0;
  world.sent.length = 0;
});

describe("the circle cap on the booking tools that spend (F4)", () => {
  it("buy_tickets over the cap waits for the other person's tap and buys nothing", async () => {
    const said = await buyTickets.execute(
      // SAFETY: the buy's fields as its schema gives them, seats and fees included.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A parsed input's shape.
      {
        seller: "bookmyshow",
        title: "Kalki 2",
        venue: "PVR Lakeview",
        at: "2026-11-21T19:00",
        count: 2,
        time_zone: "Asia/Kolkata",
        seats: [],
        fees: [],
        total_minor: 2_500_000,
        currency: "INR",
      } as never,
      context()
    );
    expect(world.asked).toEqual([
      expect.objectContaining({ amountMinor: 2_500_000, currency: "INR" }),
    ]);
    expect(JSON.stringify(said)).toContain("waits for Meera's tap");
    expect(world.sent).toEqual([]);
  });

  it("a table whose yes names a deposit over the cap books nothing", async () => {
    const said = await manageTable.execute(
      {
        action: "book",
        venue: "Copper Lantern",
        at: "2026-11-21T20:00",
        party_size: 8,
        time_zone: "Asia/Kolkata",
        deposit_minor: 2_400_000,
        currency: "INR",
      },
      context()
    );
    expect(world.asked).toEqual([
      { payee: "Copper Lantern", amountMinor: 2_400_000, currency: "INR" },
    ]);
    expect(JSON.stringify(said)).toContain("waits for Meera's tap");
    expect(world.sent).toEqual([]);
  });

  it("an appointment cancel with an accepted late fee over the cap cancels nothing and charges nothing", async () => {
    const said = await cancelAppointment.execute(
      {
        appointment_id: "ap1",
        place: "Glow Studio",
        service: "Haircut",
        at: "2026-11-19T18:00",
        category: "beauty",
        accepted_fee_minor: 2_100_000,
        currency: "INR",
      },
      context()
    );
    expect(world.asked).toEqual([
      { payee: "Glow Studio", amountMinor: 2_100_000, currency: "INR" },
    ]);
    expect(JSON.stringify(said)).toContain("waits for Meera's tap");
    expect(world.sent).toEqual([]);
  });

  it("an appointment whose deposit is over the cap books nothing", async () => {
    const said = await bookAppointment.execute(
      {
        partner: "fresha",
        place: "Glow Studio",
        service: "Bridal makeup",
        category: "beauty",
        at: "2026-11-28T09:00",
        time_zone: "Asia/Kolkata",
        location_id: "loc-1",
        deposit_minor: 2_200_000,
        currency: "INR",
        given_name: "Asha",
        family_name: "Rao",
        share: [],
      },
      context()
    );
    expect(world.asked).toEqual([
      { payee: "Glow Studio", amountMinor: 2_200_000, currency: "INR" },
    ]);
    expect(JSON.stringify(said)).toContain("waits for Meera's tap");
    expect(world.sent).toEqual([]);
  });

  // The plan's F4 caps a table's deposit, which is taken at booking, and not a late cancel's fee
  // (C3V2, cold verifier c4): a cancel that the cap or their limits held back would leave the
  // booking standing, so the same fee would fall due at the no-show anyway.
  it("lets a table's late cancel go to the place with its accepted fee, asking the cap nothing", async () => {
    await expect(
      manageTable.execute(
        {
          action: "cancel",
          venue: "Copper Lantern",
          at: "2026-11-21T20:00",
          party_size: 8,
          time_zone: "Asia/Kolkata",
          booking_id: "b1",
          accepted_fee_minor: 2_400_000,
          currency: "INR",
        },
        context()
      )
    ).rejects.toThrow(/table cancel reached the other side/u);
    expect(world.asked).toEqual([]);
  });

  it("asks the cap nothing where no money moves now: a table with a no-show fee alone", async () => {
    // The desk is reached (it refuses here), and the cap was asked nothing on the way.
    await expect(
      manageTable.execute(
        {
          action: "book",
          venue: "Copper Lantern",
          at: "2026-11-21T20:00",
          party_size: 2,
          time_zone: "Asia/Kolkata",
          no_show_fee_minor: 200_000,
          currency: "INR",
        },
        context()
      )
    ).rejects.toThrow(/table book reached the other side/u);
    expect(world.asked).toEqual([]);
  });
});
