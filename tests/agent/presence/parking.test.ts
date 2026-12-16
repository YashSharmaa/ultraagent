/**
 * The presence store and "where did I park?" on real SQL (wave 8, 8F from 8E; decisions LOC1 to
 * LOC5, LC-04): a live share's newest point only, gone when the share ends; a parking pin from the
 * location sent just before the words, or the one sent next when asked, kept for a day; the answer
 * with a walking link the channel makes and a straight-line "about" from where they are now; a day
 * of history only once they turn it on; and "forget my location" taking every point. Made up.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { presenceHistory, presencePoints } from "@db/schema/presence";
import {
  ensureConversation,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { purgePresence } from "@db/services/presence";
import { presenceLimits } from "@core/presence/latest";
import type {
  ConversationRef,
  InboundMessage,
  SharedItem,
} from "@core/ports/channel";
import { applyTreeSchema } from "../../helpers/living-world";

interface Said {
  readonly body: string;
  readonly options?: readonly { readonly id: string }[];
}
interface Seen {
  readonly said: Said[];
}
const out = vi.hoisted((): Seen => ({ said: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        channel: {
          capabilities: async () => ({
            location: { share: "native", request: "native", live: "native" },
          }),
          placeLink: async (
            _conversation: ConversationRef,
            point: { latitude: number; longitude: number }
          ) =>
            `https://maps.example/walk?to=${point.latitude.toFixed(4)},${point.longitude.toFixed(4)}`,
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: Said) => {
    out.said.push(input);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { passPresenceWords } = await import("@agent/lib/presence/parking");
const { notePresence, latestPointOf } =
  await import("@agent/lib/presence/live");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

let count = 0;

async function someone() {
  count += 1;
  const externalId = String(81_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    timezone: "Asia/Kolkata",
    timezoneSource: "stated",
    method: "channel_sender",
    syntheticEmail: `presence-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  return { identity, conversationId, externalId };
}

type Someone = Awaited<ReturnType<typeof someone>>;

function message(
  who: Someone,
  text: string,
  shared?: SharedItem
): InboundMessage {
  count += 1;
  return {
    type: "message.in",
    eventId: `presence-event-${String(count)}`,
    occurredAt: new Date().toISOString(),
    conversation: { channel: "telegram", conversationId: who.externalId },
    message: {
      conversation: { channel: "telegram", conversationId: who.externalId },
      messageId: `presence-m-${String(count)}`,
    },
    senderId: who.externalId,
    text,
    attachments: [],
    shared,
    transport: "telegram",
  };
}

// SAFETY: the door is only handed on, and no path under test reads it.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- An opaque handle nothing here reads.
const door = {} as never;

async function send(who: Someone, text: string, shared?: SharedItem) {
  const step = await passPresenceWords({
    door,
    message: message(who, text, shared),
    identity: who.identity,
    market: "in",
    subject: `subject-${who.externalId}`,
    conversationId: who.conversationId,
  });
  await step?.();
  return step !== undefined;
}

const said = () => out.said.at(-1)?.body ?? "";

beforeEach(() => {
  out.said.length = 0;
});

describe("the presence store (LOC1, LOC2)", () => {
  it("holds a live share's newest point only, and nothing once it ends", async () => {
    const who = await someone();
    const now = Date.now();
    for (let move = 0; move < 5; move += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Moves arrive one after another.
      await notePresence({
        userId: who.identity.userId,
        conversationId: who.conversationId,
        providerMessageId: "share-1",
        latitude: 12.97 + move * 0.001,
        longitude: 77.59,
        sharedAt: now,
        livePeriodSeconds: 1200,
        now: now + move * 1000,
      });
    }
    const point = await latestPointOf(who.identity.userId, now + 5000);
    expect(point?.latitude).toBeCloseTo(12.974, 6);
    const rows = await database
      .select()
      .from(presencePoints)
      .where(eq(presencePoints.userId, who.identity.userId));
    expect(rows).toHaveLength(1);
    // History is off until they turn it on, so nothing else was kept.
    const history = await database
      .select()
      .from(presenceHistory)
      .where(eq(presenceHistory.userId, who.identity.userId));
    expect(history).toHaveLength(0);
    // Past the share's end there is nothing, and the sweep deletes the row.
    expect(
      await latestPointOf(who.identity.userId, now + 1_200_001)
    ).toBeUndefined();
    await purgePresence(database, now + 1_200_001);
    expect(
      await database
        .select()
        .from(presencePoints)
        .where(eq(presencePoints.userId, who.identity.userId))
    ).toHaveLength(0);
  });

  it("keeps a point every few minutes only once history is on, and off deletes them", async () => {
    const who = await someone();
    expect(await send(who, "location history on")).toBe(true);
    expect(said()).toContain("goes after 24 hours");
    const now = Date.now();
    for (const minutes of [0, 1, 2, 6, 7, 12]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- In order, as a phone sends them.
      await notePresence({
        userId: who.identity.userId,
        conversationId: who.conversationId,
        providerMessageId: "share-h",
        latitude: 12.9 + minutes / 1000,
        longitude: 77.5,
        sharedAt: now,
        livePeriodSeconds: 3600,
        now: now + minutes * 60_000,
      });
    }
    const kept = await database
      .select()
      .from(presenceHistory)
      .where(eq(presenceHistory.userId, who.identity.userId));
    expect(kept.map((row) => row.kind)).toEqual(["move", "move", "move"]);
    expect(await send(who, "location history off")).toBe(true);
    expect(
      await database
        .select()
        .from(presenceHistory)
        .where(eq(presenceHistory.userId, who.identity.userId))
    ).toHaveLength(0);
  });
});

describe('"I parked here" and "where did I park?" (LC-04, LOC3, LOC4)', () => {
  it("takes the pin they sent just before the words, and answers with it", async () => {
    const who = await someone();
    // The pin arrived as its own message, and a turn has it.
    await storeInboundMessage(database, {
      conversationId: who.conversationId,
      channel: "telegram",
      providerEventId: `telegram:pin-${String(count)}`,
      providerMessageId: `pin-${String(count)}`,
      body: "[shared a location: 12.9716, 77.5946]",
    });
    expect(await send(who, "I parked here")).toBe(true);
    expect(said()).toContain("that's where you parked");
    // Sharing live a few hundred metres away, they ask.
    await notePresence({
      userId: who.identity.userId,
      conversationId: who.conversationId,
      providerMessageId: "share-p",
      latitude: 12.9746,
      longitude: 77.5946,
      sharedAt: Date.now(),
      livePeriodSeconds: 900,
      now: Date.now(),
    });
    expect(await send(who, "where did I park?")).toBe(true);
    expect(said()).toMatch(
      /^You parked here today at .+, about 330 m from you now\.\n/u
    );
    expect(said()).toContain(
      "Walk there: https://maps.example/walk?to=12.9716,77.5946"
    );
  });

  it("asks for a pin with the location button, and takes the next location as it", async () => {
    const who = await someone();
    expect(await send(who, "remember where I parked")).toBe(true);
    expect(said()).toContain("Send me your location");
    expect(out.said.at(-1)?.options?.[0]?.id).toBe("location");
    expect(
      await send(who, "", {
        kind: "location",
        latitude: -33.8688,
        longitude: 151.2093,
      })
    ).toBe(true);
    expect(said()).toContain("that's where you parked");
    // A location with no pin asked for goes on to its turn, untouched.
    expect(
      await send(who, "", {
        kind: "location",
        latitude: -33.87,
        longitude: 151.21,
      })
    ).toBe(false);
    expect(await send(who, "where's my car")).toBe(true);
    expect(said()).toContain("maps.example/walk?to=-33.8688,151.2093");
  });

  it("says plainly when it has nothing, and a pin goes after a day", async () => {
    const who = await someone();
    expect(await send(who, "where did I park")).toBe(true);
    expect(said()).toContain("I don't have where you parked");
    await storeInboundMessage(database, {
      conversationId: who.conversationId,
      channel: "telegram",
      providerEventId: `telegram:pin-${String(count)}`,
      providerMessageId: `pin-${String(count)}`,
      body: "[shared a location: 28.4595, 77.0266]",
    });
    await send(who, "parked here");
    await purgePresence(
      database,
      Date.now() + presenceLimits.parkedKeepsMs + 1
    );
    expect(await send(who, "where did I park")).toBe(true);
    expect(said()).toContain("I don't have where you parked");
  });

  it('"forget my location" takes the point, the pin and the history', async () => {
    const who = await someone();
    await send(who, "location history on");
    await notePresence({
      userId: who.identity.userId,
      conversationId: who.conversationId,
      providerMessageId: "share-f",
      latitude: 1.3521,
      longitude: 103.8198,
      sharedAt: Date.now(),
      livePeriodSeconds: 900,
      now: Date.now(),
    });
    await send(who, "I parked here");
    expect(await send(who, "forget my location")).toBe(true);
    expect(said()).toContain("deleted every location");
    expect(await latestPointOf(who.identity.userId)).toBeUndefined();
    expect(
      await database
        .select()
        .from(presenceHistory)
        .where(eq(presenceHistory.userId, who.identity.userId))
    ).toHaveLength(0);
  });
});
