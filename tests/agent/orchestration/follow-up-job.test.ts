/**
 * A job that changes or follows up their last one carries that job's request first (W14, decision
 * KJ4), on the decision layer's clear yes alone: the founders' "actually just 3 banks, and add Wise
 * and Payoneer" started a job that knew nothing of the comparison it changed, so it gave no table,
 * sources or pick. No answer, a late one or an unsure one carries nothing. On real SQL; made-up
 * people and banks; no worker ever starts.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { followUpLine } from "@core/browser/offer-pass";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { ScheduleToFn } from "eve/schedules";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import { conversationMessages } from "@db/schema/messaging";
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
import { plantedWords } from "@tests/helpers/kept-words";

const client = new PGlite();
const database = drizzle(client);

/** What the scripted decision layer answers, and the questions it was asked. */
interface Decided {
  chance: number | undefined;
  readonly asked: (readonly string[])[];
}

const decided = vi.hoisted((): Decided => ({
  chance: undefined,
  asked: [],
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The day a person spends within, as the meter holds them (PRG212): the market's here.
    spendFor: (market: string) => controlPlane.markets[market]?.spend,
    // The real registry on its deployed seeds: questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    // The decision layer, scripted per test: the follow-up's chance, or no answer at all.
    stackFor: () => ({
      llm: {
        decide: (request: {
          readonly questions: readonly { readonly id: string }[];
        }) => {
          decided.asked.push(request.questions.map(({ id }) => id));
          return decided.chance === undefined
            ? Promise.reject(new Error("No model here."))
            : Promise.resolve({
                answers: [
                  {
                    id: "follows_up_earlier_job",
                    value: decided.chance >= 0.5,
                    probability: decided.chance,
                  },
                ],
              });
        },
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

const comparison =
  "Compare the 5 best business bank accounts at https://bank-list.example for a small software company. Give me a table with sources and your one pick.";
let count = 0;

/** Their earlier comparison job, begun three minutes ago, and a turn after it. */
async function aFollowUp(body: string) {
  count += 1;
  const externalId = `follow-${String(count)}`;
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
  const earlier = randomUUID();
  // The message the earlier job answered, on its own turn, before that job began.
  const [asked] = await database
    .insert(conversationMessages)
    .values({
      conversationId,
      channel: "simulator",
      direction: "in",
      body: comparison,
      status: "received",
      providerMessageId: `message-earlier-${externalId}`,
      claimKey: `turn-earlier-${externalId}`,
      createdAt: new Date(Date.now() - 4 * 60_000),
    })
    .returning({ id: conversationMessages.id });
  if (!asked) throw new Error("no message");
  await database.insert(backgroundTasks).values({
    id: earlier,
    rootId: earlier,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-earlier-${externalId}`,
    ownMessageIds: [String(asked.id)],
    kind: "research",
    label: "India business accounts",
    request: comparison,
    assignment: comparison,
    // Its words by their pieces, as a job written now keeps them (registry batch 7b, PRG238).
    asked: plantedWords([{ framed: "person", words: comparison }]),
    told: plantedWords([{ framed: "model", words: comparison }]),
    vouchedHosts: ["bank-list.example"],
    grantedTools: [],
    readOnly: true,
    tainted: false,
    status: "done",
    stepLimit: 10,
    deadlineAt: new Date(Date.now()),
    budgetMicros: 0,
    traceId: "0".repeat(32),
    createdAt: new Date(Date.now() - 3 * 60_000),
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
  const started = await startTaskFromTurn(
    { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
    turn,
    {
      kind: "research",
      label: "Three banks, Wise and Payoneer",
      firstLine: "Comparing three banks with Wise and Payoneer now.",
      assignment:
        "Compare three Indian banks with Wise and Payoneer for a software company billing US clients.",
    }
  );
  expect(started.started).toBe(true);
  const job = (
    await database
      .select({
        id: backgroundTasks.id,
        rootId: backgroundTasks.rootId,
        request: backgroundTasks.request,
        vouchedHosts: backgroundTasks.vouchedHosts,
        ownMessageIds: backgroundTasks.ownMessageIds,
        originMessageId: backgroundTasks.originMessageId,
      })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId))
  ).find(({ id, rootId }) => id === rootId && id !== earlier);
  return (
    job && { ...job, ownId: String(stored.id), earlierId: String(asked.id) }
  );
}

const change = "actually just 3 banks, and add Wise and Payoneer";

describe("a job that follows up the last one (W14)", () => {
  it("carries the earlier job's request first, and its hosts, on a clear yes", async () => {
    decided.chance = 0.92;
    const job = await aFollowUp(change);
    expect(job?.request).toBe(`${comparison}\n${followUpLine}\n${change}`);
    expect(job?.vouchedHosts).toEqual(["bank-list.example"]);
    expect(decided.asked.at(-1)).toContain("follows_up_earlier_job");
  }, 30_000);

  it("keeps the earlier job's message by its id, after its own, and is quoted under its own (SXS2-P1-3)", async () => {
    decided.chance = 0.92;
    const job = await aFollowUp(change);
    expect(job?.ownMessageIds).toEqual([job?.ownId, job?.earlierId]);
    expect(job?.originMessageId).toMatch(/^message-follow-/u);
  }, 30_000);

  it("carries nothing of it on an unsure answer", async () => {
    decided.chance = 0.55;
    const job = await aFollowUp(change);
    expect(job?.request).toBe(change);
    expect(job?.vouchedHosts).toEqual([]);
    expect(job?.ownMessageIds).toEqual([job?.ownId]);
  }, 30_000);

  it("carries nothing of it with no answer at all (fails closed to its own words)", async () => {
    decided.chance = undefined;
    const job = await aFollowUp(change);
    expect(job?.request).toBe(change);
  }, 30_000);
});
