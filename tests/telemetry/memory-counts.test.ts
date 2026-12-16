/**
 * The capture funnel and the consent question, counted as day counts and never as points
 * (memory/I6; decision IN12; MF14): real SQL on PGlite with the tree's schema, which refuses a
 * name off the counters' lists. A health question is `asked` once and `asked_again` after one that
 * got no yes (F11), and how it ended is `given`, `declined` or `taken_away`; a turn's place in the
 * funnel comes from the tags its steps left. Made-up people; no word reaches a row.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eqDayCounts } from "@db/schema/eq";
import { conversationTurns } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { countMemoryDay } from "@db/services/eq-counts";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "../helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
}
const state = vi.hoisted((): Hoisted => ({}));
vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  },
}));

const {
  captureCodeOf,
  countCaptureOf,
  noteConsentOpened,
  noteConsentSettled,
  noteMemorySaved,
  noteStatesFact,
} = await import("@agent/lib/memory/capture");

const client = new PGlite();
const database = drizzle(client);
let conversationId = "";
let userId = "";

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "83001",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "counts-83001@channel.invalid",
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "83001",
    userId,
    market: "dev",
  });
}, 120_000);
afterAll(async () => {
  await client.close();
});

async function turn(turnKey: string) {
  await database
    .insert(conversationTurns)
    .values({ turnKey, conversationId, market: "dev" })
    .onConflictDoNothing();
  const auth = messagingAuth({
    userId,
    channel: "simulator",
    conversationId,
    conversation: { channel: "simulator", conversationId: "83001" },
    market: "dev",
    route: "tools",
    turnKey,
    inboundId: 1n,
    subjectHash: "c".repeat(32),
  });
  const attributes = turnAttributes({ current: auth, initiator: null });
  if (!attributes) throw new Error("No turn.");
  return attributes;
}

async function counted(name: string, code: string) {
  const rows = await database
    .select({ count: eqDayCounts.count })
    .from(eqDayCounts)
    .where(and(eq(eqDayCounts.name, name), eq(eqDayCounts.code, code)));
  return rows.reduce((sum, row) => sum + row.count, 0);
}

const healthSave = {
  toolName: "profile__save_memory",
  saved: "allergic to peanuts",
};

describe("the consent question, counted", () => {
  it("is asked once, then asked again after a question that got no yes", async () => {
    const first = await turn("consent-1");
    await noteConsentOpened({
      turn: first,
      interactionId: "ask-1",
      ...healthSave,
    });
    await noteConsentSettled({
      turn: first,
      interactionId: "ask-1",
      outcome: "withdrawn",
    });
    const second = await turn("consent-2");
    await noteConsentOpened({
      turn: second,
      interactionId: "ask-2",
      ...healthSave,
    });
    await noteConsentSettled({
      turn: second,
      interactionId: "ask-2",
      outcome: "declined",
    });
    const third = await turn("consent-3");
    await noteConsentOpened({
      turn: third,
      interactionId: "ask-3",
      ...healthSave,
    });
    await noteConsentSettled({
      turn: third,
      interactionId: "ask-3",
      outcome: "accepted",
    });
    expect(await counted("memory.consent", "asked")).toBe(1);
    expect(await counted("memory.consent", "asked_again")).toBe(2);
    expect(await counted("memory.consent", "taken_away")).toBe(1);
    expect(await counted("memory.consent", "declined")).toBe(1);
    expect(await counted("memory.consent", "given")).toBe(1);
  });

  it("counts nothing for a save that is not health, or an ending of another question", async () => {
    const plain = await turn("consent-plain");
    await noteConsentOpened({
      turn: plain,
      interactionId: "ask-plain",
      toolName: "profile__save_memory",
      saved: "prefers window seats",
    });
    await noteConsentSettled({
      turn: plain,
      interactionId: "ask-plain",
      outcome: "accepted",
    });
    const other = await turn("consent-other");
    await noteConsentSettled({
      turn: other,
      interactionId: "ask-1",
      outcome: "declined",
    });
    expect(await counted("memory.consent", "given")).toBe(1);
    expect(await counted("memory.consent", "declined")).toBe(1);
  });
});

describe("the capture funnel, counted", () => {
  it("places a turn by the tags its steps left", () => {
    expect(captureCodeOf({ states_fact: "1", memory_saved: "1" })).toBe(
      "stated_saved"
    );
    expect(captureCodeOf({ states_fact: "1", consent_asked: "ask" })).toBe(
      "stated_asked"
    );
    expect(captureCodeOf({ states_fact: "1" })).toBe("stated_unsaved");
    expect(captureCodeOf({ memory_saved: "1" })).toBe("unstated_saved");
    expect(captureCodeOf({ session_retired: "forgot" })).toBeUndefined();
  });

  it("is one day count a settled turn, in the shape the database allows", async () => {
    await countCaptureOf({ market: "dev" }, { states_fact: "1" });
    await countCaptureOf(
      { market: "dev" },
      { states_fact: "1", memory_saved: "1" }
    );
    await countCaptureOf({ market: "dev" }, {});
    expect(await counted("memory.capture", "stated_unsaved")).toBe(1);
    expect(await counted("memory.capture", "stated_saved")).toBe(1);
    await expect(
      countMemoryDay(database, {
        name: "memory.capture",
        code: "a word of theirs",
        market: "dev",
        at: Date.now(),
      })
    ).rejects.toThrow(/has no day count/u);
  });

  it("reads the tags the turn's own steps wrote: a fact stated, and a line kept", async () => {
    const stated = await turn("capture-stated");
    noteStatesFact(stated.turnKey);
    noteMemorySaved(stated.turnKey);
    // The tags are written beside the turn without waiting; read them once they are there.
    await vi.waitFor(async () => {
      const [row] = await database
        .select({ tags: conversationTurns.tags })
        .from(conversationTurns)
        .where(eq(conversationTurns.turnKey, stated.turnKey));
      expect(captureCodeOf(row?.tags ?? {})).toBe("stated_saved");
    });
  });
});
