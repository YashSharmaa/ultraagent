/**
 * The operator digest and the alerts count real turns only (decision DOP4): the founders', the
 * testers' and the public's, never a synthetic run's. A lane's deliberate failures (a scripted
 * `MODEL_CALL_FAILED` for a made-up person on the simulator) were counted as "Something broke" in
 * the digest and in AL4's P0 arm, and in AL4's burn, AL17 and AL18, wherever the lane shared a
 * database. Real SQL (PGlite with the tree's schema); every person here is made up.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rootSpanIdOf } from "@core/telemetry/trace";
import { telemetryPoints, telemetrySpans } from "@db/schema/audit";
import { conversationTurns } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import { alertQueries } from "@db/services/alerts";
import { foundersCounts } from "@db/services/founders";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const now = Date.parse("2026-11-17T07:00:00Z");
const since = new Date(now - 24 * 60 * minute);

async function aConversation(who: string, channel: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId: who,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `${who}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel,
    providerConversationId: `thread-${who}`,
    userId: identity.userId,
    market: "in",
  });
  return { conversationId, userId: identity.userId };
}

let traceSeq = 0;
function nextTrace() {
  traceSeq += 1;
  return traceSeq.toString(16).padStart(32, "0");
}

/** One turn that ended in "Something broke", with its root span saying whose it was. */
async function brokenTurn(input: {
  readonly conversationId: string;
  readonly turnKey: string;
  readonly population: string | undefined;
  readonly at: number;
}) {
  const traceId = nextTrace();
  await database.insert(conversationTurns).values({
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: "in",
    stages: {},
    outcome: "failed",
    errorCode: "MODEL_CALL_FAILED",
    createdAt: new Date(input.at),
  });
  if (input.population === undefined) return traceId;
  await database.insert(telemetrySpans).values({
    traceId,
    spanId: rootSpanIdOf(traceId),
    name: "turn",
    startedAt: new Date(input.at),
    durationMs: 900,
    outcome: "failed",
    errorTag: "model_call_failed",
    attributes: {
      market: "in",
      turn_key: input.turnKey,
      population: input.population,
    },
  });
  return traceId;
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  const founder = await aConversation("made-up-founder", "telegram");
  const lane = await aConversation("made-up-lane-person", "simulator");
  // The founders' one real failure, one with no span at all, and a lane's eight on purpose.
  await brokenTurn({
    conversationId: founder.conversationId,
    turnKey: "turn-founder-1",
    population: "founder",
    at: now - 30 * minute,
  });
  await brokenTurn({
    conversationId: founder.conversationId,
    turnKey: "turn-unlabelled-1",
    population: undefined,
    at: now - 25 * minute,
  });
  for (let index = 0; index < 8; index += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In order, like a lane's scenarios.
    const traceId = await brokenTurn({
      conversationId: lane.conversationId,
      turnKey: `turn-lane-${String(index)}`,
      population: "synthetic",
      at: now - (20 - index) * minute,
    });
    const id = randomUUID();
    // oxlint-disable-next-line eslint/no-await-in-loop -- One job per scenario.
    await database.insert(backgroundTasks).values({
      id,
      rootId: id,
      conversationId: lane.conversationId,
      userId: lane.userId,
      market: "in",
      channel: "simulator",
      subjectHash: "h",
      kind: "research",
      status: "failed",
      label: "label",
      request: "request",
      assignment: "assignment",
      stepLimit: 20,
      deadlineAt: new Date(now + 60 * minute),
      budgetMicros: 1,
      traceId,
      updatedAt: new Date(now - 10 * minute),
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- One point per scripted failure.
    await database.insert(telemetryPoints).values({
      name: "ops.failure",
      value: 1,
      labels: { type: "ask", population: "synthetic" },
      at: new Date(now - 5 * minute),
    });
  }
  await database.insert(telemetryPoints).values({
    name: "ops.failure",
    value: 1,
    labels: { type: "ask", population: "founder" },
    at: new Date(now - 5 * minute),
  });
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("only real turns count (DOP4)", () => {
  it("the digest's \"Something broke\" counts the founders' failure and an unlabelled one, never the lane's", async () => {
    const counts = await foundersCounts(database, { since });
    expect(counts.brokenTurns).toEqual([
      { code: "MODEL_CALL_FAILED", count: 2 },
    ]);
    // Its turns are the founders' one span, never the lane's eight.
    expect(counts.turns).toBe(1);
    expect(counts.failedJobs).toBe(0);
  });

  it("AL4's burn, AL17's minutes and AL18's jobs leave the synthetic run out", async () => {
    const queries = alertQueries(database);
    const [window] = await queries.turnWindows({
      now,
      minutes: [60],
      bad: ["failed"],
    });
    expect(window).toEqual({ minutes: 60, good: 0, total: 1 });
    const minutes = await queries.failuresByMinute({ now, minutes: 10 });
    expect(minutes.get("ask")?.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await queries.jobsFinished(new Date(now - 60 * minute))).toBe(0);
  });
});
