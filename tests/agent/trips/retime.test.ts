/**
 * A later ticket for the same booking moves the trip they have (ON-RECOGNITION, ontology I5(d);
 * decision FC11), on real SQL (PGlite with the tree's schema). A trip's key is its flights with their
 * departure times, so a schedule change that moved a flight by 40 minutes made a second trip and a
 * second errand, both watched. Now the same booking reference and a flight in common is the same
 * trip, moved, with its earlier times kept in its state; the same old ticket sent again changes
 * nothing back. A retime that renumbers every flight shares none, and makes a second trip, which is
 * what an airline's own new booking looks like: that case is documented here, not guessed at.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { tripLimits, tripStateOf, tripStateSchema } from "@core/trips/model";
import { errands } from "@db/schema/errands";
import { trips } from "@db/schema/trips";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { createTrip, setTripStatus } from "@db/services/trips";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const shown = vi.hoisted((): string[] => []);

vi.mock("@agent/lib/trips/context", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tripsOn: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/trips/pinned", () => ({
  showTrip: (id: string) => {
    shown.push(id);
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const reached = vi.hoisted(
  (): { readonly key: string; readonly text: string }[] => []
);
const mailProposal = vi.hoisted(() => ({ text: "" }));
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: (input: { readonly key: string; readonly text: string }) => {
    reached.push({ key: input.key, text: input.text });
    return Promise.resolve();
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      llm: {
        complete: () => Promise.resolve({ text: mailProposal.text }),
      },
    }),
  },
}));

const { tripFromTicket } = await import("@agent/lib/trips/intake");
const { offerTripFromMail } = await import("@agent/lib/trips/mail");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
});

const now = Date.parse("2026-11-01T00:00:00Z");
let count = 0;

/** Someone with a chat of their own, who forwards tickets. */
async function aTraveller() {
  count += 1;
  const externalId = `traveller-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  return {
    conversationId,
    conversation: { channel: "simulator" as const, conversationId: "thread" },
    userId: identity.userId,
    market: "dev",
    subjectHash: "abcdefabcdefabcd",
    zone: "Australia/Sydney",
  };
}

interface Leg {
  readonly number: string;
  readonly from: string;
  readonly to: string;
  readonly date: string;
  readonly day: string;
  readonly departs: string;
  readonly arrives: string;
}

/** A made-up e-ticket for these flights, and what a model reading it would propose. */
function ticketOf(reference: string, legs: readonly Leg[]) {
  const text = [
    "Qantas e-ticket receipt",
    `Booking reference: ${reference}`,
    "Passenger: MR TEST PERSON",
    ...legs.flatMap((leg) => [
      "",
      `Flight QF ${leg.number}`,
      leg.day,
      `Departs: (${leg.from}) ${leg.departs}`,
      `Arrives: (${leg.to}) ${leg.arrives}`,
    ]),
  ].join("\n");
  const proposal = {
    airline: "Qantas",
    reference,
    legs: legs.map((leg) => ({
      flight: `QF ${leg.number}`,
      from: leg.from,
      to: leg.to,
      departDate: leg.date,
      departDateWritten: leg.day,
      departTime: leg.departs,
      departTimeWritten: leg.departs,
      arriveTime: leg.arrives,
      arriveTimeWritten: leg.arrives,
    })),
  };
  return { text, proposal: JSON.stringify(proposal) };
}

async function forward(
  maker: Awaited<ReturnType<typeof aTraveller>>,
  ticket: ReturnType<typeof ticketOf>
) {
  return tripFromTicket({
    maker,
    text: ticket.text,
    source: "forward",
    status: "active",
    // SAFETY: the one port an intake calls is `llm.complete`, and this answers it as a model would.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stack with only the port it calls.
    stack: {
      llm: { complete: () => Promise.resolve({ text: ticket.proposal }) },
    } as never,
    ctl: { market: "dev", signal: new AbortController().signal },
    now,
  });
}

const out: Leg = {
  number: "401",
  from: "SYD",
  to: "MEL",
  date: "2026-11-12",
  day: "Thu 12 Nov 2026",
  departs: "09:15",
  arrives: "10:45",
};
const back: Leg = {
  number: "432",
  from: "MEL",
  to: "SYD",
  date: "2026-11-15",
  day: "Sun 15 Nov 2026",
  departs: "18:00",
  arrives: "19:25",
};

async function tripsOf(userId: string) {
  return database.select().from(trips).where(eq(trips.userId, userId));
}

describe("the same booking, retimed", () => {
  it("40 minutes later is the one trip they have, moved, with one errand", async () => {
    const maker = await aTraveller();
    const first = await forward(maker, ticketOf("QX7K2P", [out, back]));
    expect(first.outcome).toBe("made");
    const moved = await forward(
      maker,
      ticketOf("QX7K2P", [{ ...out, departs: "09:55", arrives: "11:25" }, back])
    );
    expect(moved.outcome).toBe("existing");
    const held = await tripsOf(maker.userId);
    expect(held).toHaveLength(1);
    expect(held[0]?.legs[0]?.departs).toBe("2026-11-12T09:55");
    expect(tripStateOf(held[0]?.state).retimedFrom).toEqual([
      [
        expect.objectContaining({ number: "401", departs: "2026-11-12T09:15" }),
        expect.objectContaining({ number: "432" }),
      ],
    ]);
    const tripErrands = await database
      .select()
      .from(errands)
      .where(eq(errands.userId, maker.userId));
    expect(tripErrands.filter((row) => row.kind === "trip")).toHaveLength(1);
    // Its pinned itinerary is shown again with the new times.
    expect(shown.filter((id) => id === held[0]?.id).length).toBeGreaterThan(1);
    // The old ticket again changes nothing back.
    const again = await forward(maker, ticketOf("QX7K2P", [out, back]));
    expect(again.outcome).toBe("existing");
    const still = await tripsOf(maker.userId);
    expect(still).toHaveLength(1);
    expect(still[0]?.legs[0]?.departs).toBe("2026-11-12T09:55");
  });

  it("with every flight renumbered is a second trip: no flight is shared, so nothing is guessed", async () => {
    const maker = await aTraveller();
    await forward(maker, ticketOf("QX7K2P", [out]));
    await forward(
      maker,
      ticketOf("QX7K2P", [{ ...out, number: "409", departs: "09:55" }])
    );
    expect(await tripsOf(maker.userId)).toHaveLength(2);
  });

  it("is never another booking's trip: a reference alone, or a flight alone, is not enough", async () => {
    const maker = await aTraveller();
    await forward(maker, ticketOf("QX7K2P", [out]));
    // Another booking on the same flight number, moved.
    await forward(maker, ticketOf("ZZ9Y8W", [{ ...out, departs: "09:55" }]));
    expect(await tripsOf(maker.userId)).toHaveLength(2);
  });
});

describe("the open-trip limit", () => {
  it("does not count paused trips whose flights are long over (cold audit 143)", async () => {
    const maker = await aTraveller();
    for (let index = 0; index < tripLimits.open; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A handful, in order.
      const { trip } = await createTrip(database, {
        conversationId: maker.conversationId,
        userId: maker.userId,
        market: "dev",
        channel: "simulator",
        subjectHash: maker.subjectHash,
        status: "active",
        source: "forward",
        sourceKey: `legs:paused-${String(index)}`,
        title: `Old trip ${String(index)}`,
        legs: [],
        zone: maker.zone,
        startsAt: now - 20 * 86_400_000,
        endsAt: now - 19 * 86_400_000,
        state: tripStateSchema.parse({}),
        nextCheckAt: now,
        now: now - 21 * 86_400_000,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- A handful, in order.
      await setTripStatus(database, { id: trip.id, status: "paused", now });
    }
    const made = await forward(maker, ticketOf("PZ4R8L", [out, back]));
    expect(made.outcome).toBe("made");
  });
});

describe("a mail that moves a trip they are on", () => {
  it("tells them once, naming both times (cold audit 229)", async () => {
    const maker = await aTraveller();
    const first = await forward(maker, ticketOf("RT5M3N", [out, back]));
    expect(first.outcome).toBe("made");
    const moved = ticketOf("RT5M3N", [
      { ...out, departs: "12:15", arrives: "13:45" },
      back,
    ]);
    mailProposal.text = moved.proposal;
    const before = reached.length;
    await offerTripFromMail({
      userId: maker.userId,
      market: "dev",
      conversationId: maker.conversationId,
      text: moved.text,
      subject: "Your flight time has changed",
      filedItemId: "00000000-0000-0000-0000-000000000000",
      now,
    });
    const said = reached.slice(before);
    expect(said).toHaveLength(1);
    expect(said[0]?.text).toContain("12:15");
    expect(said[0]?.text).toContain("9:15");
  });
});
