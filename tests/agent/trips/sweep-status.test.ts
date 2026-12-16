/**
 * A look at a trip that is no longer being looked after says nothing and changes nothing (cold audit
 * 69's second guard). `lookAtTripNow` holds a trip by its id whatever its status, so a tool or a tap
 * that reached a paused, stopped or finished trip used to start a full look: check-in, the status page
 * ask, the faster ask and the reads. Now only an active or offered trip is looked at; any other has
 * its lease let go and stays off the sweep. On real SQL, with a made-up flight.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { tripStateSchema } from "@core/trips/model";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { createTrip, readTrip, setTripStatus } from "@db/services/trips";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const said = vi.hoisted((): string[] => []);

vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: (input: { readonly text: string }) => {
    said.push(input.text);
    return Promise.resolve({ outcome: "sent" });
  },
}));
vi.mock("@agent/lib/trips/context", async (original) => ({
  ...(await original<object>()),
  tripsOn: () => Promise.resolve(true),
  ownerOf: (row: {
    readonly conversationId: string;
    readonly userId: string;
  }) =>
    Promise.resolve({
      conversationId: row.conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      userId: row.userId,
      market: "dev",
      subjectHash: "abcdefabcdefabcd",
      zone: "Australia/Sydney",
    }),
}));
vi.mock("@agent/lib/trips/pinned", async (original) => ({
  ...(await original<object>()),
  showTrip: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  newTraceId: () => "trace-a",
  withTrace: <T>(_trace: { readonly traceId: string }, work: () => T) => work(),
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { lookAtTripNow } = await import("@agent/lib/trips/sweep");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
});

// 11:00 in Sydney; the flight leaves at 14:00 there, inside the watch's six hours.
const now = Date.parse("2026-12-04T00:00:00Z");

async function tripWith(key: string, status: "active" | "paused") {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `looker-${key}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `looker-${key}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${key}`,
    userId: identity.userId,
    market: "dev",
  });
  const { trip } = await createTrip(database, {
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "abcdefabcdefabcd",
    status: "active",
    source: "forward",
    sourceKey: `legs:${key}`,
    title: "Trip to Melbourne",
    legs: [
      {
        carrier: "QF",
        number: "401",
        from: "SYD",
        to: "MEL",
        departs: "2026-12-04T14:00",
      },
    ],
    zone: "Australia/Sydney",
    startsAt: now + 3 * 3_600_000,
    endsAt: now + 5 * 3_600_000,
    state: tripStateSchema.parse({}),
    nextCheckAt: now,
    now,
  });
  if (status === "paused") {
    await setTripStatus(database, {
      id: trip.id,
      status: "paused",
      nextCheckAt: null,
      now,
    });
  }
  return trip.id;
}

describe("a look at a trip that is not being looked after", () => {
  it("says nothing, keeps its state and leaves it off the sweep", async () => {
    const id = await tripWith("paused", "paused");
    const before = await readTrip(database, id);
    said.length = 0;
    expect(await lookAtTripNow(id, now)).toBe(true);
    expect(said).toEqual([]);
    const after = await readTrip(database, id);
    expect(after?.status).toBe("paused");
    expect(after?.state).toEqual(before?.state);
    expect(after?.nextCheckAt).toBeNull();
    expect(after?.leaseUntil).toBeNull();
  });

  it("still looks at an active one, so the guard stops only what it should", async () => {
    const id = await tripWith("active", "active");
    said.length = 0;
    expect(await lookAtTripNow(id, now)).toBe(true);
    expect(said.length).toBeGreaterThan(0);
  });
});
