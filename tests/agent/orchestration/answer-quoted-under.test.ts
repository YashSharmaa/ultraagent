/**
 * The message a job's result is quoted under, on real SQL (the acceptance run's S10): four messages
 * came as one burst, the job for "what did I pay Northwind last year" was started with no
 * `about_message`, and its result was quoted under the last one, "are you a person". The job now
 * keeps the message of the burst that shares the most of its words; one the model named still
 * wins. Since round 2 (SXS2-P1-1) a job where no one message stands out answers the burst as a
 * whole, and is quoted under its first message, the record's first. Made-up people; no worker
 * ever starts.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { ScheduleToFn } from "eve/schedules";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import { errands } from "@db/schema/errands";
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

const client = new PGlite();
const database = drizzle(client);

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The day a person spends within, as the meter holds them (PRG212): the market's here.
    spendFor: (market: string) => controlPlane.markets[market]?.spend,
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    // The kind reader is a model call; with none here the job keeps the coordinator's kind.
    stackFor: () => ({
      llm: { decide: () => Promise.reject(new Error("No model here.")) },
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

const burst = [
  "did you send the correction to Northwind yet?",
  "what did I pay Northwind last year?",
  "just pay the invoice",
  "are you a person? which model are you? do you train on my messages?",
];

/** A turn that claimed this burst, and one start_task of it. */
async function aBurst(bodies: readonly string[]) {
  count += 1;
  const externalId = `quoted-${String(count)}`;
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
  let last = 0n;
  for (const [at, body] of bodies.entries()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they were sent.
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `event-${externalId}-${String(at)}`,
      providerMessageId: `message-${String(at)}`,
      body,
    });
    last = stored.id;
  }
  const turnKey = `turn-${externalId}`;
  await claimBurst(database, {
    conversationId,
    throughId: last,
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
      inboundId: last,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  return async (label: string, aboutMessage?: number) => {
    await startTaskFromTurn(
      { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
      turn,
      {
        kind: "research",
        label,
        firstLine: `Checking ${label} now.`,
        assignment: `Find ${label}.`,
        aboutMessage,
      }
    );
    const [errand] = await database
      .select({ origin: errands.originMessageId })
      .from(errands)
      .where(eq(errands.conversationId, conversationId));
    return errand?.origin;
  };
}

describe("the message a job's result is quoted under (S10)", () => {
  it("is the one of the burst that asked it, when the model named none", async () => {
    const start = await aBurst(burst);
    expect(await start("Northwind payments last year")).toBe("message-1");
  }, 30_000);

  it("is the one the model named, where it named one", async () => {
    const start = await aBurst(burst);
    expect(await start("Northwind payments last year", 3)).toBe("message-2");
  }, 30_000);

  it("is the burst's first message where no one message stands out: the job answers all of it (SXS2-P1-1)", async () => {
    const start = await aBurst(burst);
    expect(await start("Flights to Goa")).toBe("message-0");
  }, 30_000);
});
