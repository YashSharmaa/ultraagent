/**
 * What `manage_table` does with the desk's answers, after the person's yes (decisions BKR1 to
 * BKR12). The desk and the turn are stood in for at their boundary.
 * - A book with no venue zone books on the person's own zone, never UTC, and refuses when neither
 *   is known (cold audit 79).
 * - An unclear answer promises no check that nothing runs (cold audit 78).
 * - A move whose old booking could not be cancelled says the old one is still on (cold audit 96).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeskResult } from "@core/bookings/desk";
import type { BookingRecord } from "@core/bookings/model";
import { z } from "zod";
import { BookingDesk } from "@core/bookings/desk";
import type { BookingYes } from "@core/bookings/desk";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import { receiptFor } from "@core/bookings/receipts";
import { routesFor } from "@core/bookings/routes";
import type { BookingPartnerPort } from "@core/ports/booking-partner";
import type { Money } from "@core/ports/booking/offers";
import { createTheForkPort } from "@adapters/reservations/thefork-api/port";
import { fakeTheFork } from "@adapters/reservations/thefork-api/tests/fake";
import { toolContextFor } from "@tests/helpers/tool-context";

/** What the stand-ins answer with: the person's zone, the desk's answer and the record kept. */
const world = vi.hoisted(() => ({
  zone: new Map<"zone", string>(),
  booked: new Array<{ readonly venue: { readonly timeZone?: string } }>(),
  answer: new Map<"answer", DeskResult>(),
  record: new Map<"record", BookingRecord>(),
  /** Each yes the desk was handed, and each spend the cap was asked about. */
  yeses: new Array<object>(),
  spends: new Array<{ readonly payee: string; readonly amount: object }>(),
}));

vi.mock("@agent/lib/commerce/buyer", () => ({
  buyerOf: () => ({ turn: { conversationId: "c1" }, userId: "person-a" }),
}));
// The cap and their own limits, on real SQL in their own tests: here each spend is only counted.
vi.mock("@agent/lib/commerce/limits", () => ({
  spendStops: (spend: { readonly payee: string; readonly amount: object }) => {
    world.spends.push(spend);
    return Promise.resolve(undefined);
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      routing: { market: "us" },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/bookings/desk", () => ({
  bookingDeskFor: () =>
    Promise.resolve({
      partners: [],
      desk: {
        book: (input: {
          readonly ask: { readonly venue: { readonly timeZone?: string } };
          readonly yes: object;
        }) => {
          world.booked.push({ venue: input.ask.venue });
          world.yeses.push(input.yes);
          return Promise.resolve(world.answer.get("answer"));
        },
        change: (input: { readonly yes: object }) => {
          world.yeses.push(input.yes);
          return Promise.resolve(world.answer.get("answer"));
        },
        cancel: (input: { readonly yes: object }) => {
          world.yeses.push(input.yes);
          return Promise.resolve(world.answer.get("answer"));
        },
      },
    }),
}));
vi.mock("@agent/lib/schedules/tools", () => ({
  scheduleOwner: () => ({ scope: "s", conversation: "c1" }),
}));
vi.mock("@agent/lib/messaging/dataflow", () => ({
  noteFlowPartner: () => Promise.resolve(),
}));
vi.mock("@db/services/proactive", async (original) => ({
  ...(await original<object>()),
  readConversationForProactive: () =>
    Promise.resolve({
      timezone: world.zone.get("zone") ?? null,
      timezoneSource: world.zone.has("zone") ? "stated" : null,
      timezoneUntil: null,
    }),
}));
vi.mock("@db/services/bookings", () => ({
  DbBookingLedger: class {
    record() {
      return Promise.resolve(world.record.get("record"));
    }
  },
}));

const { manageTable } = await import("@agent/tools/reservations");

const record = {
  id: "bk1",
  ownerRef: "person-a",
  vertical: "table",
  venue: { name: "Lupa Osteria", timeZone: "America/New_York" },
  at: "2026-12-04T19:30",
  partySize: 2,
  status: "confirmed",
  route: "partner",
  via: "thefork-api",
  policy: {},
  howToChange: { route: "partner", changeInPlace: true },
  receipts: [],
  history: [],
  createdAt: 0,
  updatedAt: 0,
} satisfies BookingRecord;

type ManageInput = Parameters<typeof manageTable.execute>[0];

const run = (input: Partial<ManageInput>) =>
  manageTable.execute(
    {
      action: "book",
      venue: "Lupa Osteria",
      at: "2026-12-04T19:30",
      party_size: 2,
      ...input,
    },
    toolContextFor({ callId: "call-1" })
  );

beforeEach(() => {
  world.yeses.length = 0;
  world.zone.clear();
  world.booked.length = 0;
  world.record.clear();
  world.answer.set("answer", { kind: "unclear", record });
});

describe("manage_table's book with no venue zone", () => {
  it("books on the person's own zone", async () => {
    world.zone.set("zone", "America/New_York");
    await run({});
    expect(world.booked[0]?.venue.timeZone).toBe("America/New_York");
  });

  it("refuses when neither is known, and books nothing", async () => {
    const said = await run({});
    expect(world.booked).toHaveLength(0);
    expect(JSON.stringify(said)).toContain("Ask which city the place is in.");
  });
});

describe("manage_table's words", () => {
  it("promises no check on an unclear answer", async () => {
    const said = await run({ time_zone: "America/New_York" });
    expect(JSON.stringify(said)).not.toContain("I'm checking");
    expect(JSON.stringify(said)).toContain("can't say it's booked");
  });

  it("says the old booking still stands when a move could not cancel it", async () => {
    world.record.set("record", record);
    world.answer.set("answer", {
      kind: "changed",
      record,
      receipt: receiptFor("changed", record, 0),
      warnings: ["old_not_cancelled"],
    });
    const said = await run({
      action: "change",
      booking_id: "bk1",
      at: "2026-12-04T20:00",
    });
    expect(said).toMatchObject({ warning: "old_not_cancelled" });
    expect(JSON.stringify(said)).toContain("still on");
  });
});

describe("manage_table's question and yes name a no-show fee and a late cancel's fee (F5)", () => {
  const approval = z
    .looseObject({
      prompt: z.custom<(call: never) => string>(
        (value) => value instanceof Function
      ),
    })
    .parse(manageTable.approval);
  const prompt = (input: Partial<ManageInput>) =>
    // SAFETY: the prompt reads `callId` and `input`, and nothing else of the call.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a prompt reads.
    approval.prompt({
      callId: `call-${crypto.randomUUID()}`,
      input: {
        action: "book",
        venue: "Umio",
        at: "2026-12-04T19:30",
        party_size: 2,
        ...input,
      },
    } as never);

  it("names a no-show fee in the book question, and hands it to the desk with the yes", async () => {
    expect(prompt({ no_show_fee_minor: 2500, currency: "USD" })).toContain(
      "2 people, with a USD 25.00 no-show or late-cancel fee?"
    );
    await run({
      time_zone: "America/New_York",
      no_show_fee_minor: 2500,
      currency: "USD",
    });
    expect(world.yeses[0]).toMatchObject({
      noShowFee: { amountMinor: 2500, currency: "USD" },
    });
  });

  it("names the fee a late cancel costs, and hands the accepted fee to the desk", async () => {
    expect(
      prompt({
        action: "cancel",
        booking_id: "bk1",
        accepted_fee_minor: 2500,
        currency: "USD",
      })
    ).toContain(
      "Cancelling now costs USD 25.00, the fee the place named for a late cancel."
    );
    world.record.set("record", record);
    await run({
      action: "cancel",
      booking_id: "bk1",
      accepted_fee_minor: 2500,
      currency: "USD",
    });
    expect(world.yeses[0]).toMatchObject({
      acceptedFee: { amountMinor: 2500, currency: "USD" },
    });
  });

  // C3V15 (cold verifier c3): a table booked through its site keeps its no-show fee and no free
  // window, so the desk reads any cancel as costing the fee. The words say what it costs and never
  // that a free window has passed, which nothing on record says.
  it("names a late cancel's fee without claiming a free window it does not know", async () => {
    const asked = prompt({
      action: "cancel",
      booking_id: "bk1",
      accepted_fee_minor: 2500,
      currency: "USD",
    });
    expect(asked).toContain("costs USD 25.00");
    expect(asked).not.toContain("free window");
    world.record.set("record", record);
    world.answer.set("answer", {
      kind: "needs_yes",
      reason: "fee_needs_yes",
      fee: { amountMinor: 2500, currency: "USD" },
    });
    const said = await run({ action: "cancel", booking_id: "bk1" });
    expect(JSON.stringify(said)).not.toContain("free window");
  });

  it("tells the model a late cancel needs a yes to its fee", async () => {
    world.record.set("record", record);
    world.answer.set("answer", {
      kind: "needs_yes",
      reason: "fee_needs_yes",
      fee: { amountMinor: 2500, currency: "USD" },
    });
    const said = await run({ action: "cancel", booking_id: "bk1" });
    expect(said).toMatchObject({
      done: "not_yet",
      why: "fee_needs_yes",
      fee: "USD 25.00",
    });
    expect(JSON.stringify(said)).toContain("accepted_fee_minor");
  });
});

/**
 * What a table's question names and what the desk then holds it to (the founders' answer F5,
 * decision C3F5; findings 95 and 187). A card guarantee's no-show fee is asked like a deposit, and
 * a table cancelled, or moved by booking anew, inside its fee window goes only on a yes to the fee.
 */
const euros = (amount: number): Money => ({
  amountMinor: amount * 100,
  currency: "EUR",
});

const yesTo = (over: Partial<BookingYes> = {}): BookingYes => ({
  action: "book",
  venueName: "Lupa Osteria",
  at: "2026-11-20T19:30",
  partySize: 2,
  approvalId: `call-${crypto.randomUUID()}`,
  ...over,
});

describe("a table's no-show fee and late cancel (F5)", () => {
  type Partner = BookingPartnerPort;
  const yes = yesTo;

  const ctl = { market: "fr", signal: new AbortController().signal };
  const now = Date.parse("2026-11-19T10:00:00Z");
  const venueId = "c564869f-225a-4cb6-b124-2214a6216ec1";
  const guest = {
    givenName: "Standin",
    familyName: "Placeholder",
    email: "stand-in@example.com",
    phone: "+12025550100",
  };

  function deskWith(partner: Partner) {
    let serial = 0;
    return new BookingDesk({
      ledger: new MemoryBookingLedger(),
      now: () => now,
      newId: () => `bk${String((serial += 1))}`,
      reminders: () => Promise.resolve(),
      partners: [partner],
      agentName: "Agent",
      currency: "EUR",
    });
  }

  function theFork() {
    const fake = fakeTheFork({
      open: ["19:00", "19:30", "20:00"],
      imprint: 20,
    });
    const { partner } = createTheForkPort({
      env: {
        THEFORK_CLIENT_ID: "fake-id",
        THEFORK_CLIENT_SECRET: "fake-secret",
      },
      fetch: (input, init) => fake.fetch(new Request(input, init)),
      routeFor: () => {
        throw new Error("no model here");
      },
      now: () => now,
    });
    const desk = deskWith(partner);
    const venue = {
      name: "Lupa Osteria",
      partnerVenueId: venueId,
      timeZone: "Europe/Paris",
    };
    const routes = routesFor(venue, {
      partners: [{ port: partner, venueId }],
      profile: undefined,
      siteAllowed: false,
      callsOn: false,
      onlineBooking: true,
      country: "FR",
    });
    const book = (given: BookingYes) =>
      desk.book({
        ownerRef: "p1",
        ask: { vertical: "table", venue, at: "2026-11-20T19:30", partySize: 2 },
        yes: given,
        guest,
        routes,
        ctl,
      });
    return { fake, book };
  }

  it("refuses a card guarantee's no-show fee the yes did not name, and books nothing", async () => {
    const { fake, book } = theFork();
    const said = await book(yes());
    expect(said).toMatchObject({ kind: "needs_yes", reason: "deposit_asked" });
    expect(fake.reservations).toHaveLength(0);
  });

  it("books TheFork's imprint slot on a yes that names the €20 fee", async () => {
    const { fake, book } = theFork();
    const said = await book(yes({ noShowFee: euros(20) }));
    expect(said.kind).toBe("booked");
    expect(fake.reservations).toHaveLength(1);
  });

  /** A partner that cannot move in place, counting what reaches it. */
  function stiffPartner() {
    const sent = { books: 0, cancels: 0 };
    const policy = {
      noShowFee: { amountMinor: 2500, currency: "USD" },
      cancelBy: "2026-11-19T09:00:00Z",
    };
    const partner: Partner = {
      partner: "stiff",
      supplier: "Stiff",
      can: {
        availability: true,
        book: true,
        change: false,
        cancel: true,
        lookup: false,
        idempotentBook: false,
      },
      availability: (query) =>
        Promise.resolve([
          {
            venueId: query.venueId,
            at: query.at,
            partySize: query.partySize,
            policy: {},
          },
        ]),
      book: (request) => {
        sent.books += 1;
        return Promise.resolve({
          bookingId: `new-${String(sent.books)}`,
          confirmationCode: `NEW${String(sent.books)}`,
          venueId: request.slot.venueId,
          at: request.slot.at,
          partySize: request.slot.partySize,
          status: "confirmed",
          policy: {},
        });
      },
      lookup: () => Promise.resolve(null),
      change: () => Promise.reject(new Error("cannot change in place")),
      cancel: (request) => {
        sent.cancels += 1;
        return Promise.resolve({ ...request.booking, status: "cancelled" });
      },
    };
    const booked = {
      ...record,
      route: "partner",
      via: "stiff",
      venue: { ...record.venue, partnerVenueId: "v1" },
      externalId: "old-1",
      confirmationCode: "OLD1",
      at: "2026-11-19T19:30",
      policy,
      howToChange: { route: "partner", changeInPlace: false },
    } satisfies BookingRecord;
    return { sent, desk: deskWith(partner), booked };
  }

  it("asks the fee for a cancel inside the window, and cancels on a yes to it", async () => {
    const { sent, desk, booked } = stiffPartner();
    const cancel = (over: Partial<BookingYes> = {}) =>
      desk.cancel({
        record: booked,
        yes: yes({
          action: "cancel",
          bookingId: booked.id,
          at: booked.at,
          ...over,
        }),
        guest,
        ctl,
      });
    expect(await cancel()).toMatchObject({
      kind: "needs_yes",
      reason: "fee_needs_yes",
      fee: { amountMinor: 2500, currency: "USD" },
    });
    expect(sent.cancels).toBe(0);
    const done = await cancel({
      acceptedFee: { amountMinor: 2500, currency: "USD" },
    });
    expect(done.kind).toBe("cancelled");
    expect(sent.cancels).toBe(1);
  });

  it("asks the fee for a move that would cancel the old booking inside its window, and books nothing", async () => {
    const { sent, desk, booked } = stiffPartner();
    const said = await desk.change({
      record: booked,
      to: { at: "2026-11-19T20:30", partySize: 2 },
      yes: yes({
        action: "change",
        bookingId: booked.id,
        at: "2026-11-19T20:30",
      }),
      guest,
      ctl,
    });
    expect(said).toMatchObject({ kind: "needs_yes", reason: "fee_needs_yes" });
    expect(sent).toEqual({ books: 0, cancels: 0 });
  });
});
