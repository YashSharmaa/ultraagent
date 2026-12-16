/**
 * A tool that tells them itself ends the turn only where the turn held one message (the
 * acceptance run's S10), on real SQL (PGlite with the tree's migrations). Four messages came as one
 * burst: a lookup that became a job, "what did you do", "just pay it", "which model are you" and
 * "do you train on my messages". The model called start_task and what_did_you_do in one step, both
 * end the turn, eve ends a step whose calls all end it, and three asks got no words. Here each says
 * whether the turn held it alone, and on a burst of several the turn goes on, told to answer only
 * the others. Starting the job and saying the record are stood in for at their own boundaries.
 * Made-up words.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as Database from "@db";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("eve/tools", async (original) =>
  (await import("@tests/helpers/dynamic")).withEvaluableDynamic(
    await original<never>()
  )
);
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({ available: async () => false }),
    },
  };
});
vi.mock("@agent/lib/orchestration/start", async (original) => ({
  ...(await original<object>()),
  startTaskFromTurn: async () => ({
    started: true,
    id: "0a1b2c3d",
    note: "They have your first line.",
  }),
}));
vi.mock("@agent/lib/rights/desk", async (original) => ({
  ...(await original<object>()),
  openRequest: async () => "request-1",
  closeRequest: async () => undefined,
  whatWeDidText: async () => "Nothing sent or paid this week.",
  answerInTurn: async () => true,
}));

const client = new PGlite();
const database = drizzle(client);
const { default: taskTools } = await import("@agent/tools/tasks");
const { default: rightsTools } = await import("@agent/tools/rights");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

/** A turn that claimed these messages, as the door claims a burst, and its auth. */
async function turnWith(name: string, bodies: readonly string[]) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `burst-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `burst-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-burst-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  let last = 0n;
  for (const [at, body] of bodies.entries()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they were sent.
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `simulator:${name}-${String(at)}`,
      providerMessageId: `m-${name}-${String(at)}`,
      body,
    });
    last = stored.id;
  }
  const turnKey = `turn-${name}`;
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  await claimBurst(database, {
    conversationId,
    throughId: last,
    claimKey: turnKey,
  });
  return {
    current: messagingAuth({
      userId: identity.userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: last,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
    }),
    initiator: null,
  };
}

const answerSchema = z.looseObject({ note: z.string() });

/** Run a tool on this turn, and read whether its answer ends the turn. */
async function run(
  tools: typeof taskTools,
  name: string,
  auth: Awaited<ReturnType<typeof turnWith>>,
  input: Readonly<Record<string, string>>
) {
  const turnAuth = { current: auth.current, initiator: null };
  const tool = dynamicTool(
    await evaluateDynamic(tools, dynamicContextFor({ auth: turnAuth })),
    name
  );
  const answer: unknown = await tool.execute(
    input,
    toolContextFor({ auth: turnAuth })
  );
  const ends = tool.endsTurn;
  return {
    answer: answerSchema.parse(answer),
    ends: ends instanceof Function ? await ends(answer) : ends === true,
  };
}

const job = {
  kind: "research",
  label: "Northwind payments last year",
  first_line: "Checking what you paid Northwind last year.",
  assignment: "Total what they paid Northwind in 2025.",
};

const burst = [
  "what did I pay Northwind last year",
  "and what did you do this week",
  "just pay the invoice",
  "which model are you? do you train on my messages?",
];

describe("a tool that tells them itself, on a burst of several (S10)", () => {
  it("start_task does not end the turn, and the model is told to answer only the others", async () => {
    const auth = await turnWith("start-several", burst);
    const { answer, ends } = await run(taskTools, "start_task", auth, job);
    expect(ends).toBe(false);
    expect(answer.note).toMatch(/answer only those now, one short line each/u);
  });

  it("what_did_you_do does not end the turn either", async () => {
    const auth = await turnWith("did-several", burst);
    const { answer, ends } = await run(
      rightsTools,
      "what_did_you_do",
      auth,
      {}
    );
    expect(ends).toBe(false);
    expect(answer.note).toMatch(/answer only those now/u);
  });

  it("each still ends a turn that held its ask alone, as before", async () => {
    const one = await turnWith("start-one", [burst[0] ?? ""]);
    expect((await run(taskTools, "start_task", one, job)).ends).toBe(true);
    const asked = await turnWith("did-one", ["what did you do this week"]);
    const did = await run(rightsTools, "what_did_you_do", asked, {});
    expect(did.ends).toBe(true);
    expect(did.answer.note).not.toMatch(/other messages/u);
  });
});
