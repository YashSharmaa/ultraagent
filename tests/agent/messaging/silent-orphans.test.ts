/**
 * The minute sweep's turns that went quiet (cold audit 133, the sibling of the page fix in
 * `listSilentTurns`). With the page now reaching every quiet turn, two kinds of old row must not
 * hold it or reach a person late:
 *  - a quiet turn whose person has no identity on that channel any more (an erased person) is
 *    settled, with no line sent, so it never comes back to fill the next sweep's page;
 *  - a quiet turn whose last stage is older than a day (one an older sweep never reached) is
 *    settled with no "Something broke" about a message from last week, while one quiet for ten
 *    minutes still gets its line.
 * Real SQL and the real simulator channel; the far end of the simulator is faked.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import { channelIdentities, conversationTurns } from "@db/schema/messaging";
import { outages } from "@db/schema/outages";
import {
  ensureConversation,
  listSilentTurns,
  provisionChannelIdentity,
} from "@db/services/messaging";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const clientUrl = "http://127.0.0.1:7778/callback";

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { sweepMessaging } = await import("@agent/lib/messaging/sweep");

const bubbles: string[] = [];
const callSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
});

function buildComposition(): Composition {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.now(),
    readSignoffs: readEverySignoff,
    decisionSink: () => Promise.resolve(),
    readEnv: (name) =>
      name === "SIMULATOR_WEBHOOK_SECRET" ? "test-simulator-secret" : undefined,
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href === clientUrl) {
        const call = callSchema.parse(JSON.parse(z.string().parse(init?.body)));
        if (call.type === "bubble" && call.text !== undefined) {
          bubbles.push(call.text);
        }
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  });
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  state.composition = buildComposition();
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(() => {
  bubbles.length = 0;
});

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

async function aConversation(externalId: string) {
  const { identity } = await provisionChannelIdentity(testDb, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(testDb, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    deliveryHint: clientUrl,
    userId: identity.userId,
    market: "dev",
  });
  return { conversationId, userId: identity.userId };
}

async function aQuietTurn(input: {
  readonly turnKey: string;
  readonly conversationId: string;
  readonly at: number;
}) {
  await testDb.insert(conversationTurns).values({
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: "dev",
    stages: { dispatched: input.at },
    createdAt: new Date(input.at),
  });
}

async function outcomeOf(turnKey: string) {
  const [row] = await testDb
    .select({ outcome: conversationTurns.outcome })
    .from(conversationTurns)
    .where(eq(conversationTurns.turnKey, turnKey));
  return row?.outcome ?? null;
}

async function errorCodeOf(turnKey: string) {
  const [row] = await testDb
    .select({ errorCode: conversationTurns.errorCode })
    .from(conversationTurns)
    .where(eq(conversationTurns.turnKey, turnKey));
  return row?.errorCode ?? null;
}

const sweepOptions = { senderFor: () => undefined, silentAfterMs: 0 } as const;

describe("turns that went quiet, in the minute sweep (cold audit 133)", () => {
  it("settles one whose person is gone from the channel, sends nothing, and never lists it again", async () => {
    const { conversationId, userId } = await aConversation("orphan-133");
    await aQuietTurn({
      turnKey: "orphan-turn",
      conversationId,
      at: Date.now() - 10 * minuteMs,
    });
    // An erased person: their identity on the channel is gone, the turn row is not.
    await testDb
      .delete(channelIdentities)
      .where(eq(channelIdentities.userId, userId));

    await sweepMessaging(sweepOptions);

    expect(
      await outcomeOf("orphan-turn"),
      "a quiet turn with nobody left to tell was skipped, not settled, so it fills every later page"
    ).toBe("abandoned");
    expect(bubbles).toEqual([]);
    const again = await listSilentTurns(testDb, {
      noProgressMs: 0,
      noAnswerMs: dayMs,
      limit: 25,
      now: Date.now(),
    });
    expect(again.map((row) => row.turnKey)).not.toContain("orphan-turn");
  });

  it("settles one quiet for three days with no late apology, and still tells one quiet for ten minutes", async () => {
    const old = await aConversation("late-133");
    const fresh = await aConversation("fresh-133");
    await aQuietTurn({
      turnKey: "late-turn",
      conversationId: old.conversationId,
      at: Date.now() - 3 * dayMs,
    });
    await aQuietTurn({
      turnKey: "fresh-turn",
      conversationId: fresh.conversationId,
      at: Date.now() - 10 * minuteMs,
    });

    await sweepMessaging(sweepOptions);

    expect(await outcomeOf("late-turn")).toBe("abandoned");
    expect(await outcomeOf("fresh-turn")).toBe("abandoned");
    expect(
      bubbles,
      "a turn quiet for three days got 'Something broke' about a message from days ago"
    ).toHaveLength(1);
    expect(bubbles[0]).toContain("Something broke");
  });

  it("answers again only a turn the outage cut, not one quiet for days before it began (B2V1)", async () => {
    // The deploy's own restart writes an outage. The page now reaches open turns an older sweep
    // never reached, and one quiet for three days was not cut by a restart ten minutes ago.
    const now = Date.now();
    await testDb.insert(outages).values({
      startedAt: new Date(now - 10 * minuteMs),
      endedAt: new Date(now - 5 * minuteMs),
      detectedBy: "shutdown",
    });
    const old = await aConversation("outage-old-b2v1");
    const cut = await aConversation("outage-cut-b2v1");
    await aQuietTurn({
      turnKey: "outage-old-turn",
      conversationId: old.conversationId,
      at: now - 3 * dayMs,
    });
    await aQuietTurn({
      turnKey: "outage-cut-turn",
      conversationId: cut.conversationId,
      at: now - 11 * minuteMs,
    });

    await sweepMessaging({ ...sweepOptions, silentAfterMs: 5 * minuteMs });

    expect(
      await errorCodeOf("outage-old-turn"),
      "a turn quiet for three days before the outage began was answered again as if the outage had cut it"
    ).not.toBe("outage");
    expect(await outcomeOf("outage-old-turn")).toBe("abandoned");
    expect(await errorCodeOf("outage-cut-turn")).toBe("outage");
    await testDb.delete(outages);
  });
});

describe("a turn the next message took over (W12, the acceptance run of 2026-11-20)", () => {
  it("settles as superseded with no 'Something broke' when a later turn was dispatched after it last moved", async () => {
    // "forget Meera" went quiet after its first model call, and "who's my accountant?" 1.6 s later
    // steered the same session, asked, and waited: 5 minutes on, the sweep told them something broke.
    const { conversationId } = await aConversation("steered-w12");
    const now = Date.now();
    await aQuietTurn({
      turnKey: "steered-first",
      conversationId,
      at: now - 6 * minuteMs,
    });
    await testDb.insert(conversationTurns).values({
      turnKey: "steered-second",
      conversationId,
      market: "dev",
      stages: {
        dispatched: now - 6 * minuteMs + 1600,
        asked: now - 6 * minuteMs + 4000,
      },
      createdAt: new Date(now - 6 * minuteMs + 1600),
    });

    await sweepMessaging({ ...sweepOptions, silentAfterMs: 5 * minuteMs });

    expect(await outcomeOf("steered-first")).toBe("superseded");
    expect(
      bubbles,
      "a turn the next message took over got 'Something broke'"
    ).toEqual([]);
    // The turn that took it over is theirs to answer, and untouched.
    expect(await outcomeOf("steered-second")).toBeNull();
  });

  it("still tells them when the later turn ran no model, so answered nothing of it", async () => {
    const { conversationId } = await aConversation("quiet-later-w12");
    const now = Date.now();
    await aQuietTurn({
      turnKey: "quiet-later-first",
      conversationId,
      at: now - 8 * minuteMs,
    });
    await testDb.insert(conversationTurns).values({
      turnKey: "quiet-later-thanks",
      conversationId,
      market: "dev",
      outcome: "quiet",
      stages: { dispatched: now - 7 * minuteMs },
      createdAt: new Date(now - 7 * minuteMs),
    });

    await sweepMessaging({ ...sweepOptions, silentAfterMs: 5 * minuteMs });

    expect(await outcomeOf("quiet-later-first")).toBe("abandoned");
    expect(bubbles).toHaveLength(1);
  });

  it("still tells them when the only later turn was dispatched before it last moved", async () => {
    const { conversationId } = await aConversation("earlier-w12");
    const now = Date.now();
    await testDb.insert(conversationTurns).values({
      turnKey: "earlier-other",
      conversationId,
      market: "dev",
      stages: {
        dispatched: now - 20 * minuteMs,
        asked: now - 20 * minuteMs + 1000,
      },
      createdAt: new Date(now - 20 * minuteMs),
    });
    await aQuietTurn({
      turnKey: "earlier-quiet",
      conversationId,
      at: now - 10 * minuteMs,
    });

    await sweepMessaging({ ...sweepOptions, silentAfterMs: 5 * minuteMs });

    expect(await outcomeOf("earlier-quiet")).toBe("abandoned");
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]).toContain("Something broke");
  });
});
