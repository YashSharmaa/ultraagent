/**
 * A second `start_task` in one turn, on real SQL (ON-SAME-MATTER-A, the direction rule; decision
 * ME2): two asks whose words match but which go different ways both start, where the rule before
 * started one and called the other "already under way", and the turn says so as a code; the same
 * ask worded shorter (CH12's pair) is still one errand. Made-up people; no worker ever starts.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { ScheduleToFn } from "eve/schedules";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import { conversationTurns } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";

const client = new PGlite();
const database = drizzle(client);

/** Where a case says so, the reading takes its parts as separate asks (GAP-14); else no model. */
const reading = vi.hoisted(() => ({ separate: false }));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal()
  )
);
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The day a person spends within, as the meter holds them (PRG212): the market's here.
    spendFor: (market: string) => controlPlane.markets[market]?.spend,
    // The real registry on its deployed seeds: questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    // The kind reader is a model call; with none here the job keeps the coordinator's kind.
    stackFor: () => ({
      llm: {
        decide: () =>
          reading.separate
            ? Promise.resolve({
                answers: [
                  {
                    id: "parts_are_separate_asks",
                    value: true,
                    probability: 0.95,
                  },
                ],
                usage: {
                  inputTokens: 1,
                  cachedInputTokens: 0,
                  outputTokens: 1,
                },
                asked: "one_judgment",
              })
            : Promise.reject(new Error("No model here.")),
      },
    }),
    meter: { flush: () => Promise.resolve() },
    telemetry: { newTraceId: () => "e".repeat(32) },
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
        available: () => Promise.resolve(true),
      },
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: () => Promise.resolve({ outcome: "sent", parts: [] }),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  startWorker: () => Promise.resolve(),
  sendToWorker: () => Promise.resolve(),
  retireWorkers: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/status", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  silenceLaterFor: () => undefined,
}));
vi.mock("@agent/lib/topics/open", () => ({ openTopicSoon: () => undefined }));
vi.mock("@agent/lib/messaging/incident-line", () => ({
  tellOfIncident: () => Promise.resolve(),
}));
vi.mock("@agent/lib/errands/siblings", () => ({
  tellSiblingsOf: () => Promise.resolve(),
}));

const { startTaskFromTurn } = await import("@agent/lib/orchestration/start");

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

/** A person's turn asking for two things, and what one `start_task` call of it answers. */
async function aTurn(body: string) {
  count += 1;
  const externalId = `direction-${String(count)}`;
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
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${externalId}`,
    providerMessageId: `message-${externalId}`,
    body,
  });
  const turnKey = `turn-${externalId}`;
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  const auth = {
    current: messagingAuth({
      userId: identity.userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: stored.id,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  const start = (label: string, parts?: readonly string[]) =>
    startTaskFromTurn(
      { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
      turn,
      {
        kind: "research",
        label,
        firstLine: `Looking at ${label} now.`,
        assignment: `Find the cheapest ${label} this week.`,
        parts: parts === undefined ? undefined : [...parts],
      }
    );
  const rows = async () =>
    database
      .select({
        id: backgroundTasks.id,
        rootId: backgroundTasks.rootId,
        kind: backgroundTasks.kind,
        label: backgroundTasks.label,
      })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId));
  const roots = async () =>
    (await rows()).filter(({ id, rootId }) => id === rootId);
  const parts = async () =>
    (await rows()).filter(({ id, rootId }) => id !== rootId);
  const tags = async () =>
    (
      await database
        .select({ tags: conversationTurns.tags })
        .from(conversationTurns)
        .where(eq(conversationTurns.turnKey, turnKey))
    )[0]?.tags ?? {};
  return { start, roots, parts, tags };
}

describe("a second start in one turn", () => {
  it("starts both a flight to Mumbai and a flight from Mumbai, and says so on the turn", async () => {
    const turn = await aTurn("find me flights to Mumbai and back from Mumbai");
    const first = await turn.start("Flight to Mumbai");
    const second = await turn.start("Flight from Mumbai");
    expect(first.started).toBe(true);
    expect(second.started).toBe(true);
    expect(second.note).not.toContain("already under way");
    expect(await turn.roots()).toHaveLength(2);
    // `recordTag` writes beside the turn without waiting: give it its moment.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await turn.tags()).toMatchObject({ same_matter_apart: "direction" });
  }, 30_000);

  it("starts the same ask worded shorter once (CH12's pair)", async () => {
    const turn = await aTurn("plan me a 4-day Tokyo trip");
    await turn.start("4-day Tokyo trip");
    const again = await turn.start("Tokyo trip");
    expect(again.note).toContain("already under way");
    expect(await turn.roots()).toHaveLength(1);
    expect(await turn.tags()).not.toHaveProperty("same_matter_apart");
  }, 30_000);
});

describe("two separate asks in one start (GAP-14)", () => {
  // OWN6: where one reply holds, two asks in one message are one plan answered in one message,
  // each a part of the reading's kind under its own label.
  it("starts one plan of two parts under one reply, each under its own label", async () => {
    reading.separate = true;
    try {
      const turn = await aTurn(
        "plan me a 4-day Tokyo trip, and find the cheapest US LLC"
      );
      const answer = await turn.start("Tokyo trip and US LLC", [
        "Plan a 4-day Tokyo trip.",
        "Find the cheapest way to form a US LLC.",
      ]);
      expect(answer.started).toBe(true);
      expect(await turn.roots()).toHaveLength(1);
      const parts = await turn.parts();
      expect(parts.map(({ kind }) => kind)).toEqual(["research", "research"]);
      expect(parts.map(({ label }) => label)).toHaveLength(2);
    } finally {
      reading.separate = false;
    }
  }, 30_000);

  it("names each job to the model by what it is, its #n only for the tools, where one reply is off (PW9)", async () => {
    oneReplyOffForThisTest();
    reading.separate = true;
    try {
      const turn = await aTurn(
        "plan me a 4-day Tokyo trip, and find the cheapest US LLC"
      );
      const answer = await turn.start("Tokyo trip and US LLC", [
        "Plan a 4-day Tokyo trip.",
        "Find the cheapest way to form a US LLC.",
      ]);
      expect(answer.started).toBe(true);
      expect(await turn.roots()).toHaveLength(2);
      expect(answer.note).toMatch(/Tokyo trip \(#\d+ to your tools\)/u);
      expect(answer.note).toMatch(/US LLC \(#\d+ to your tools\)/u);
      expect(answer.note).toContain("never by its number");
      // Never "#2 Tokyo trip", which the model said back as the job's name.
      expect(answer.note).not.toMatch(/#\d+ (?:Tokyo|US)/u);
    } finally {
      reading.separate = false;
    }
  }, 30_000);
});
