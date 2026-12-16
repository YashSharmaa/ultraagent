/**
 * The two sign-up nudges (the founders' answer F16 of 2026-11-19; finding 138, record r93;
 * decisions ID10 and C3B4): someone who joined and asked for nothing gets one at about four hours
 * and one a day after joining, and then never again. The day's goes only between 24 and 48 hours
 * after they joined, so a sweep that was down, or a deploy, never sends "a day later" on day 5.
 * The candidates are read in SQL with nobody the sweep would skip on the page, so a fresh joiner
 * is never starved behind them (cold audit 327). Real SQL; the send is mocked at its owner, and
 * nothing reaches a channel. Made-up people only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { user } from "@db/schema/auth";
import {
  channelIdentities,
  conversationMessages,
  conversations,
} from "@db/schema/messaging";

const client = new PGlite();
const database = drizzle(client);

interface Wiring {
  database?: typeof database;
  sent: string[];
}
const wiring = vi.hoisted((): Wiring => ({ sent: [] }));

vi.mock("@db", () => ({
  get db() {
    return wiring.database;
  },
}));

vi.mock("@agent/lib/messaging/proactive", () => ({
  mayOfferHelp: () => Promise.resolve(false),
  reachPerson: (request: { readonly key: string }) => {
    wiring.sent.push(request.key);
    return Promise.resolve({ outcome: "sent" });
  },
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const dev = plane.markets.dev;
  return {
    productionComposition: {
      source: {
        effective: () =>
          Promise.resolve({
            plane: {
              ...plane,
              markets: {
                ...plane.markets,
                dev: dev && {
                  ...dev,
                  features: { ...dev.features, signupNudge: true },
                },
              },
            },
          }),
      },
    },
  };
});

const { nudgeNewcomers } = await import("@agent/lib/proactive/help");

const hourMs = 60 * 60_000;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  wiring.database = database;
});
afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  wiring.sent = [];
  await database.delete(conversationMessages);
  await database.delete(conversations);
  await database.delete(channelIdentities);
  await database.delete(user);
});

/** People who joined so many hours ago, each with their own chat and the nudges they already got. */
async function joined(
  people: readonly {
    readonly id: string;
    readonly hoursAgo: number;
    readonly got: readonly ("first" | "day")[];
  }[]
) {
  const now = Date.now();
  await database
    .insert(user)
    .values(
      people.map(({ id }) => ({ id, name: id, email: `${id}@channel.invalid` }))
    );
  await database.insert(channelIdentities).values(
    people.map(({ id, hoursAgo }) => ({
      channel: "simulator",
      externalId: `ext-${id}`,
      userId: id,
      market: "dev",
      method: "channel_sender",
      createdAt: new Date(now - hoursAgo * hourMs),
    }))
  );
  const chats = await database
    .insert(conversations)
    .values(
      people.map(({ id }) => ({
        channel: "simulator",
        providerConversationId: `chat-${id}`,
        userId: id,
        market: "dev",
      }))
    )
    .returning({ id: conversations.id, userId: conversations.userId });
  const chatOf = new Map(chats.map((chat) => [chat.userId, chat.id]));
  const keys = people.flatMap(({ id, got }) =>
    got.map((stage) => ({
      conversationId: chatOf.get(id) ?? "",
      channel: "simulator",
      direction: "out" as const,
      body: "a nudge",
      status: "sent" as const,
      idempotencyKey:
        stage === "first"
          ? `proactive:nudge:${id}:first`
          : `proactive:nudge:${id}`,
    }))
  );
  if (keys.length > 0) await database.insert(conversationMessages).values(keys);
}

describe("the day's nudge after the same day's (F16)", () => {
  it("goes to someone who joined 26 hours ago and got the four-hour one", async () => {
    await joined([{ id: "ana", hoursAgo: 26, got: ["first"] }]);
    await nudgeNewcomers();
    expect(wiring.sent).toEqual(["nudge:ana"]);
  });

  it("never goes on day 5, to someone who only got the four-hour one", async () => {
    await joined([{ id: "ben", hoursAgo: 5 * 24, got: ["first"] }]);
    await nudgeNewcomers();
    expect(wiring.sent).toEqual([]);
  });

  it("never goes past 48 hours, even to someone who got neither", async () => {
    await joined([
      { id: "cai", hoursAgo: 49, got: [] },
      { id: "dee", hoursAgo: 47, got: [] },
    ]);
    await nudgeNewcomers();
    expect(wiring.sent).toEqual(["nudge:dee"]);
  });

  it("never goes twice, and the four-hour one never after the day's", async () => {
    await joined([
      { id: "eve", hoursAgo: 30, got: ["first", "day"] },
      { id: "fay", hoursAgo: 6, got: ["first"] },
    ]);
    await nudgeNewcomers();
    expect(wiring.sent).toEqual([]);
  });

  it("reaches a fresh joiner behind 202 people the sweep would skip", async () => {
    await joined([
      ...Array.from({ length: 101 }, (_, index) => ({
        id: `both-${String(index).padStart(3, "0")}`,
        hoursAgo: 30 + (index % 17),
        got: ["first", "day"] as const,
      })),
      ...Array.from({ length: 101 }, (_, index) => ({
        id: `late-${String(index).padStart(3, "0")}`,
        hoursAgo: 3 * 24 + (index % 72),
        got: ["first"] as const,
      })),
      { id: "zz-fresh", hoursAgo: 26, got: ["first"] },
    ]);
    await nudgeNewcomers();
    expect(wiring.sent).toEqual(["nudge:zz-fresh"]);
  });

  // C3V14 (cold verifier c2): the list leaves out anyone who got the four-hour one and joined less
  // than a day ago, in the query itself (plan F16, clause b). Listed, 101 of them would fill a
  // sweep's 100 and starve a fresh joiner whose four-hour one is due.
  it("reaches a fresh joiner behind 101 who got the four-hour one today", async () => {
    await joined([
      ...Array.from({ length: 101 }, (_, index) => ({
        id: `today-${String(index).padStart(3, "0")}`,
        hoursAgo: 5 + (index % 15),
        got: ["first"] as const,
      })),
      { id: "zz-new", hoursAgo: 4.5, got: [] },
    ]);
    await nudgeNewcomers();
    expect(wiring.sent).toEqual(["nudge:zz-new:first"]);
  });
});
