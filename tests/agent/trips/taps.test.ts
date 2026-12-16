/**
 * A tap on a trip's "every 15 minutes" or "hourly" button only changes a trip that is still being
 * looked after (decisions TR4 to TR9). A paused, stopped or finished trip gets the gone line, and
 * its watch is not changed and no look is started (cold audit 69). On real SQL.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { tripKey } from "@core/trips/itinerary";
import { tripStateSchema } from "@core/trips/model";
import { tripWords } from "@core/trips/words";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { createTrip, readTrip, setTripStatus } from "@db/services/trips";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const said = vi.hoisted((): string[] => []);
const looked = vi.hoisted((): string[] => []);
const proven = vi.hoisted(() => ({ userId: "", conversationId: "" }));

vi.mock("@agent/lib/messaging/board", () => ({
  provenOwnerOf: () => Promise.resolve(proven),
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: (input: { readonly body: string }) => {
    said.push(input.body);
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/trips/context", async (original) => ({
  ...(await original<object>()),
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
vi.mock("@agent/lib/trips/sweep", () => ({
  lookAtTripNow: (id: string) => {
    looked.push(id);
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/messaging/trace", async (original) => ({
  ...(await original<object>()),
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { passTripTap } = await import("@agent/lib/trips/taps");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
});

const now = Date.now();

describe("a tap on a trip that is not being looked after", () => {
  it("gets the gone line, and its watch and looks stay as they were", async () => {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId: "tapper",
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "tapper@channel.invalid",
    });
    const conversationId = await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: "thread-tapper",
      userId: identity.userId,
      market: "dev",
    });
    proven.userId = identity.userId;
    proven.conversationId = conversationId;
    const { trip } = await createTrip(database, {
      conversationId,
      userId: identity.userId,
      market: "dev",
      channel: "simulator",
      subjectHash: "abcdefabcdefabcd",
      status: "active",
      source: "forward",
      sourceKey: "legs:tap",
      title: "Trip to Melbourne",
      legs: [],
      zone: "Australia/Sydney",
      startsAt: now + 86_400_000,
      endsAt: now + 90_000_000,
      state: tripStateSchema.parse({}),
      nextCheckAt: now,
      now,
    });
    await setTripStatus(database, { id: trip.id, status: "paused", now });
    const before = await readTrip(database, trip.id);
    const outcome = await passTripTap({
      // SAFETY: a tap's door is read only by `provenOwnerOf`, which this test stands in for.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read here.
      door: {} as never,
      // SAFETY: a choice event with the fields a trip tap reads: its id, its option and its chat.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What the tap reads.
      event: {
        type: "choice.in",
        eventId: "tap-1",
        optionId: tripKey(trip.id, "faster"),
        conversation: { channel: "simulator", conversationId: "thread-tapper" },
      } as never,
    });
    expect(outcome).toBe("handled");
    expect(said).toEqual([tripWords.gone]);
    expect(looked).toEqual([]);
    const after = await readTrip(database, trip.id);
    expect(after?.everyMinutes).toBe(before?.everyMinutes);
    expect(after?.fasterAgreed).toBe(before?.fasterAgreed);
  });
});
