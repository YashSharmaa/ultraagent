/**
 * Tickets and appointments through chat, on fakes (field round 2, C2; TAT1 to TAT6): the chat
 * tools as the model calls them, each yes's question as the framework asks it, over the ticket
 * sellers' made-up replicas and a fake appointment provider in the partner port's own shapes. A
 * ticket is held, asked with every fee, bought and put in the chat; an appointment is booked,
 * moved and cancelled, each question showing the price and the policy; a health booking sends only
 * what its form requires. Every write tool's gate asks on every call. Made-up people, shows and
 * places; nothing leaves this process.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ToolContext } from "eve/tools";
import type { Approval } from "eve/tools/approval";
import { jsonObjectSchema } from "@core/control-plane/types";
import { AppointmentDesk } from "@core/appointments/desk";
import { MemoryAppointmentLedger } from "@core/appointments/ledger";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import type { PlannedReminder } from "@core/bookings/reminders";
import { TicketDesk } from "@core/tickets/desk";
import { ticketSiteProfiles } from "@core/tickets/sites/profiles";
import * as Database from "@db";
import { user } from "@db/schema/auth";
import { saveSpendLimits, spentSince } from "@db/services/purchases";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as Verticals from "@agent/lib/bookings/verticals";
import { fakeProvider } from "@tests/helpers/fake-appointment-provider";
import { replicaHands } from "@tests/helpers/ticket-hands";
import { toolContextFor } from "@tests/helpers/tool-context";

interface World {
  appointments?: AppointmentDesk;
  appointmentLedger?: MemoryAppointmentLedger;
  partners?: readonly ReturnType<typeof fakeProvider>["port"][];
  tickets?: TicketDesk;
  ticketLedger?: MemoryBookingLedger;
}
const world = vi.hoisted((): World => ({}));
const need = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error("This test set no such fake.");
  return value;
};

vi.mock("@agent/lib/bookings/verticals", () => ({
  appointmentDeskFor: () =>
    Promise.resolve({
      desk: need(world.appointments),
      partners: need(world.partners),
    }),
  ticketDeskFor: () => need(world.tickets),
  // As it is today: no browser drives a seller's checkout from here (TAT4).
  ticketHandsHere: () => false,
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      routing: { market: "us" },
      stack: {
        appointmentPartners: () => Promise.resolve(need(world.partners)),
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
    }),
}));
vi.mock("@db/services/appointments", () => ({
  DbAppointmentLedger: class {
    record(id: string) {
      return need(world.appointmentLedger).record(id);
    }
    recordsOf(ownerRef: string) {
      return need(world.appointmentLedger).recordsOf(ownerRef);
    }
  },
}));
vi.mock("@db/services/bookings", () => ({
  DbBookingLedger: class {
    record(id: string) {
      return need(world.ticketLedger).record(id);
    }
  },
}));
vi.mock("@agent/lib/messaging/dataflow", () => ({
  noteFlowPartner: () => Promise.resolve(),
}));
vi.mock("@agent/lib/schedules/tools", () => ({ scheduleOwner: () => ({}) }));

const appointmentTools = await import("@agent/tools/appointments");
const ticketTools = await import("@agent/tools/tickets");

const auth = {
  current: messagingAuth({
    userId: "chat-person",
    channel: "simulator",
    conversationId: "conversation",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "us",
    route: "tools",
    turnKey: "bookings-turn",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};
const now = Date.parse("2026-12-01T12:00:00Z");

/** The gate reads what the session has read from the database: a throwaway one, the tree's own. */
const client = new PGlite();
const database = drizzle(client);
beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
}, 60_000);
afterAll(async () => {
  await client.close();
});

interface ChatTool<TInput> {
  readonly execute?:
    | ((input: TInput, ctx: ToolContext) => Promise<object> | object)
    | undefined;
  readonly approval?: Approval<TInput> | undefined;
}

/** One tool call as the model makes it, on its own call id: the yes's id, where it asks. */
async function call<TInput>(
  tool: ChatTool<TInput>,
  input: TInput,
  callId: string
) {
  const answer = await tool.execute?.(input, toolContextFor({ auth, callId }));
  return jsonObjectSchema.parse(JSON.parse(JSON.stringify(answer ?? {})));
}

/** What the gate answers and the words it asks with, as the framework would ask them. */
async function asked<TInput>(tool: ChatTool<TInput>, input: TInput) {
  const { approval } = tool;
  if (approval === undefined || !("request" in approval)) {
    throw new Error("This tool asks nothing.");
  }
  const ask = {
    session: { auth, id: "session" },
    toolName: "booking",
    toolInput: input,
    callId: "call-ask",
    abortSignal: new AbortController().signal,
  };
  // SAFETY: a policy reads only the session, input and call id, which this call carries.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a policy reads.
  const verdict = await approval.request(ask as never);
  return {
    verdict,
    words:
      approval.prompt?.({ callId: "call-ask", input, toolName: "booking" }) ??
      "",
  };
}

const text = z.string();
const amount = z.number();

function appointmentWorld(required: Parameters<typeof fakeProvider>[0]) {
  const fake = fakeProvider(required);
  const ledger = new MemoryAppointmentLedger();
  const reminders: PlannedReminder[][] = [];
  world.partners = [fake.port];
  world.appointmentLedger = ledger;
  world.appointments = new AppointmentDesk({
    ledger,
    partners: [fake.port],
    reminders: (change) => {
      reminders.push([...change.add]);
      return Promise.resolve();
    },
    now: () => now,
  });
  return { fake, ledger, reminders };
}

const slot = {
  partner: "fake-clinic",
  place: "Sample Physio",
  service: "Standard consult",
  category: "beauty" as const,
  time_zone: "America/New_York",
  location_id: "L1",
  service_id: "S1",
  given_name: "Asha",
  family_name: "Rao",
  email: "asha@example.com",
  share: [],
};

describe("appointments through chat (C2)", () => {
  it("finds a slot with its policy, then books, moves and cancels it, each yes showing the price and policy", async () => {
    const { fake, reminders } = appointmentWorld({ required: ["email"] });
    const found = await call(
      appointmentTools.findAppointments,
      {
        category: "beauty",
        service: "Standard consult",
        from: "2026-12-03T08:00",
        to: "2026-12-03T18:00",
        partner: "fake-clinic",
        location_id: "L1",
        service_id: "S1",
      },
      "call-find"
    );
    const slots = jsonObjectSchema.array().parse(found.slots);
    const picked = slots.find((one) => one.at === "2026-12-03T10:30");
    expect(picked).toMatchObject({
      price_minor: 9000,
      currency: "USD",
      no_show_fee_minor: 2500,
      cancel_by: "2026-12-02T10:00:00-05:00",
    });

    const book = {
      ...slot,
      at: "2026-12-03T10:30",
      currency: "USD",
      price_minor: 9000,
      no_show_fee_minor: 2500,
      cancel_by: "2026-12-02T10:00:00-05:00",
    };
    const bookGate = await asked(appointmentTools.bookAppointment, book);
    expect(bookGate.verdict).toBe("user-approval");
    expect(bookGate.words).toContain(
      "Book Standard consult at Sample Physio, 3 Dec, 10:30 am, $90.00?"
    );
    expect(bookGate.words).toContain(
      "Free to cancel or move until 2 Dec, 10:00 am."
    );
    expect(bookGate.words).toContain("it costs $25.00");
    const booked = await call(
      appointmentTools.bookAppointment,
      book,
      "call-book"
    );
    expect(booked).toMatchObject({ done: "booked", reminders_planned: 3 });
    expect(booked.receipt).toContain("Reference APT1001.");

    const listed = await call(
      appointmentTools.listAppointments,
      {},
      "call-list"
    );
    const [mine] = jsonObjectSchema.array().parse(listed.appointments);
    const id = text.parse(mine?.appointment_id);

    const move = {
      ...slot,
      appointment_id: id,
      at: "2026-12-03T15:00",
      currency: "USD",
      price_minor: 9000,
      no_show_fee_minor: 2500,
      cancel_by: "2026-12-02T10:00:00-05:00",
    };
    const moveGate = await asked(appointmentTools.changeAppointment, move);
    expect(moveGate.verdict).toBe("user-approval");
    expect(moveGate.words).toContain(
      "Move Standard consult at Sample Physio to 3 Dec, 3:00 pm?"
    );
    expect(moveGate.words).toContain(
      "Free to cancel or move until 2 Dec, 10:00 am."
    );
    expect(
      await call(appointmentTools.changeAppointment, move, "call-move")
    ).toMatchObject({
      done: "changed",
    });

    const cancel = {
      appointment_id: id,
      place: "Sample Physio",
      service: "Standard consult",
      at: "2026-12-03T15:00",
      category: "beauty" as const,
      currency: "USD",
      no_show_fee_minor: 2500,
      cancel_by: "2026-12-02T10:00:00-05:00",
    };
    const cancelGate = await asked(appointmentTools.cancelAppointment, cancel);
    expect(cancelGate.verdict).toBe("user-approval");
    expect(cancelGate.words).toContain(
      "Cancel Standard consult at Sample Physio, 3 Dec, 3:00 pm?"
    );
    expect(cancelGate.words).toContain(
      "Free to cancel or move until 2 Dec, 10:00 am."
    );
    expect(
      await call(appointmentTools.cancelAppointment, cancel, "call-cancel")
    ).toMatchObject({
      done: "cancelled",
    });
    expect(fake.writes).toEqual(["book", "change", "cancel"]);
    // A reminder planned before the booking, again for the new time, and none after the cancel.
    expect(reminders.map((one) => one.length)).toEqual([3, 3, 0]);
  });

  it("sends a health booking only the required and chosen fields, never the note", async () => {
    const { fake } = appointmentWorld({
      required: ["email", "bornOn"],
      optional: ["phone", "insurance"],
    });
    const health = {
      ...slot,
      category: "health" as const,
      place: "Sample Clinic",
      service: "GP",
      at: "2026-12-03T09:00",
      phone: "+15550100",
      born_on: "1990-01-01",
      note: "sharp pain in my left knee",
      currency: "USD",
      price_minor: 9000,
      no_show_fee_minor: 2500,
      cancel_by: "2026-12-02T10:00:00-05:00",
    };
    const gate = await asked(appointmentTools.bookAppointment, health);
    expect(gate.words).toContain(
      "For a health booking only what its form requires goes, and never a note or a reason in words."
    );
    expect(
      await call(appointmentTools.bookAppointment, health, "call-health")
    ).toMatchObject({
      done: "booked",
    });
    const [sent] = fake.booked;
    expect(Object.keys(sent?.client ?? {}).toSorted()).toEqual([
      "bornOn",
      "email",
      "familyName",
      "givenName",
    ]);
    expect(sent?.note).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain("knee");
    expect(JSON.stringify(sent)).not.toContain("+15550100");
  });
});

describe("tickets through chat (C2)", () => {
  it("never says it holds seats while no browser drives a seller's checkout from here (cold audit 204)", async () => {
    const { ticketHandsHere } = await vi.importActual<typeof Verticals>(
      "@agent/lib/bookings/verticals"
    );
    if (ticketHandsHere()) return;
    expect(ticketTools.holdTickets.description).not.toContain("Hold seats");
    expect(ticketTools.holdTickets.description).toContain(
      "nothing is held from here yet"
    );
  });

  it("holds with every fee, asks that once, buys on the yes, and puts the tickets in the chat", async () => {
    const profile = ticketSiteProfiles().find((one) => one.id === "fandango");
    if (!profile) throw new Error("no fandango recipe");
    const on = replicaHands(profile);
    const ledger = new MemoryBookingLedger();
    const reminders: PlannedReminder[][] = [];
    world.ticketLedger = ledger;
    world.tickets = new TicketDesk({
      ledger,
      now: () => now,
      newId: () => "booking-1",
      reminders: (change) => {
        reminders.push([...change.add]);
        return Promise.resolve();
      },
      hands: on.hands,
      details: { email: "sam@example.com" },
    });
    const show = {
      seller: "fandango",
      page: on.show.page,
      title: on.show.title,
      venue: on.show.venueName,
      at: on.show.at,
      count: 2,
      time_zone: on.show.timeZone,
    };
    const hold = await call(
      ticketTools.holdTickets,
      { ...show, rule: on.show.rule },
      "call-hold"
    );
    expect(hold.done).toBe("held");
    expect(on.commits()).toEqual([]);
    const buyWith = jsonObjectSchema.parse(hold.buy_with);
    const buy = {
      ...show,
      seats: z.array(z.string()).parse(buyWith.seats),
      tickets_minor: amount.parse(buyWith.tickets_minor),
      fees: jsonObjectSchema
        .array()
        .parse(buyWith.fees)
        .map((fee) => ({
          label: text.parse(fee.label),
          amount_minor: amount.parse(fee.amount_minor),
        })),
      total_minor: amount.parse(buyWith.total_minor),
      currency: text.parse(buyWith.currency),
    };
    const gate = await asked(ticketTools.buyTickets, buy);
    expect(gate.verdict).toBe("user-approval");
    expect(gate.words).toContain(
      "Tickets $35.00, booking fee $4.38: $39.38 in all."
    );
    expect(gate.words).toContain("Buy them on Fandango for $39.38?");
    expect(JSON.stringify(hold.lines)).toContain("$39.38 in all.");

    const bought = await call(ticketTools.buyTickets, buy, "call-buy");
    expect(bought).toMatchObject({ done: "bought", booking_id: "booking-1" });
    expect(JSON.stringify(bought.tickets)).toContain(
      "Fandango order TKT4202X7."
    );
    expect(on.commits().length).toBeGreaterThan(0);
    expect(reminders[0]?.length).toBeGreaterThan(0);

    const cancelGate = await asked(ticketTools.cancelTickets, {
      booking_id: "booking-1",
      seller: "fandango",
      title: on.show.title,
      at: on.show.at,
      count: 2,
    });
    expect(cancelGate.verdict).toBe("user-approval");
    expect(cancelGate.words).toContain("Cancel your 2 tickets for Sample Film");
    expect(cancelGate.words).toContain(
      "Fandango: refund or exchange in your account"
    );
  });

  it("stops at their own spend limit before anything is pressed, and a ticket bought counts against it (cold audit 36's sibling)", async () => {
    const buyer = "limited-person";
    await database.insert(user).values({
      id: buyer,
      name: "made up",
      email: "limited-person@example.invalid",
    });
    const theirs = {
      current: messagingAuth({
        userId: buyer,
        channel: "simulator",
        conversationId: "conversation-limited",
        conversation: { channel: "simulator", conversationId: "thread-l" },
        market: "us",
        route: "tools",
        turnKey: "limited-turn",
        inboundId: 2n,
        subjectHash: "facefeedfacefeed",
      }),
      initiator: null,
    };
    const profile = ticketSiteProfiles().find((one) => one.id === "fandango");
    if (!profile) throw new Error("no fandango recipe");
    const buyOnce = async (callId: string) => {
      const on = replicaHands(profile);
      world.ticketLedger = new MemoryBookingLedger();
      world.tickets = new TicketDesk({
        ledger: world.ticketLedger,
        now: () => now,
        newId: () => `booking-${callId}`,
        reminders: () => Promise.resolve(),
        hands: on.hands,
        details: { email: "sam@example.com" },
      });
      const show = {
        seller: "fandango",
        page: on.show.page,
        title: on.show.title,
        venue: on.show.venueName,
        at: on.show.at,
        count: 2,
        time_zone: on.show.timeZone,
      };
      const hold = jsonObjectSchema.parse(
        JSON.parse(
          JSON.stringify(
            await ticketTools.holdTickets.execute(
              { ...show, rule: on.show.rule },
              toolContextFor({ auth: theirs, callId: `${callId}-hold` })
            )
          )
        )
      );
      const buyWith = jsonObjectSchema.parse(hold.buy_with);
      const answer = await ticketTools.buyTickets.execute(
        {
          ...show,
          seats: z.array(z.string()).parse(buyWith.seats),
          tickets_minor: amount.parse(buyWith.tickets_minor),
          fees: jsonObjectSchema
            .array()
            .parse(buyWith.fees)
            .map((fee) => ({
              label: text.parse(fee.label),
              amount_minor: amount.parse(fee.amount_minor),
            })),
          total_minor: amount.parse(buyWith.total_minor),
          currency: text.parse(buyWith.currency),
        },
        toolContextFor({ auth: theirs, callId })
      );
      return {
        answer: jsonObjectSchema.parse(JSON.parse(JSON.stringify(answer))),
        commits: on.commits().length,
      };
    };
    await saveSpendLimits(database, buyer, {
      currency: "USD",
      perPurchaseMinor: 2000,
    });
    const over = await buyOnce("call-over");
    expect(
      over.commits,
      "a buy past their own limit pressed the seller's pay button"
    ).toBe(0);
    expect(over.answer.done).toBe("not_done");
    expect(text.parse(over.answer.say)).toContain("Nothing was bought");

    await saveSpendLimits(database, buyer, {
      currency: "USD",
      perPurchaseMinor: null,
      dailyMinor: 5000,
    });
    const first = await buyOnce("call-first");
    expect(first.answer.done).toBe("bought");
    expect(
      await spentSince(database, buyer, "USD", new Date(0)),
      "a ticket bought here was left out of what they have spent"
    ).toBe(3938);
    const second = await buyOnce("call-second");
    expect(second.commits, "the day's limit let a second buy through").toBe(0);
    expect(second.answer.done).toBe("not_done");
  });

  it("hands BookMyShow over with its page and why, and holds nothing", async () => {
    world.ticketLedger = new MemoryBookingLedger();
    world.tickets = new TicketDesk({
      ledger: world.ticketLedger,
      now: () => now,
      newId: () => "booking-2",
      reminders: () => Promise.resolve(),
      details: {},
    });
    const answer = await call(
      ticketTools.holdTickets,
      {
        seller: "bookmyshow",
        page: "https://in.bookmyshow.example/event",
        title: "Sample Film",
        venue: "Sample Hall",
        at: "2026-12-05T19:30",
        count: 2,
        time_zone: "Asia/Kolkata",
      },
      "call-bms"
    );
    expect(answer).toMatchObject({
      done: "link",
      link: "https://in.bookmyshow.example/event",
    });
    expect(text.parse(answer.why)).toContain(
      "BookMyShow blocks automated browsers"
    );
  });
});
