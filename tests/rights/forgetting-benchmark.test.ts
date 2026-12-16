/**
 * The forgetting benchmark (the research round's item 3), in the style of "Can Agents Forget When
 * Asked?" (arXiv 2610.18052: a forget request passes only when every probe after it passes, end to
 * end) and "Forgetting Without Restarting" (arXiv 2609.04875: deletion that leaves the execution
 * state alone still acts on what was revoked). Offline, at $0: real SQL with the tree's schema,
 * the real `forgetWhatTheyAsked`, made-up people and words.
 *
 * Each person carries a topic in every place our stack derives state from it: a memory line, their
 * message and our reply, a routine's kept state and a run's outcome (what the next run compares
 * against), a running job's plan, and a picture made for them; and a decoy topic in the same
 * places. One forget request each, half "forget X" and half "forget everything about X". A request
 * passes end to end only when every probe passes:
 * - storage: an auditor's scan of every table finds the topic nowhere;
 * - recall: what a model reads of memory next turn does not hold it;
 * - execution state: the routine's next run, the running job's plan and a page the stopped job
 *   still tries to make hold none of it, and the job is stopped;
 * - and the decoy is untouched in every place it was planted (no over-forgetting).
 * The forget turn itself is not stored as a memory: the scan covers memory too.
 * Search vectors and prompt caches: none are kept here (no table holds an embedding, and every
 * session that heard it ends), so neither has a probe.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ConversationRef } from "@core/ports/channel";
import { memoryEntries } from "@core/rights/memory";
import { recallText } from "@core/memory/recall";
import { seedPrompts } from "@tests/helpers/prompts";
import { memoryDocuments } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import { scheduledAgentJobs } from "@db/schema/schedules";
import { createMadeFile, MadeAfterForgetError } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { writeMemoryDocument } from "@db/services/memory-documents";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "../helpers/living-world";
import { tablesHolding } from "./fixtures";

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
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    stackFor: () => ({
      channel: {
        unsendMany: (_conversation: ConversationRef, ids: readonly string[]) =>
          Promise.resolve({ unsent: ids.length, kept: 0 }),
      },
    }),
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    ledger: {
      record: () => Promise.resolve(),
      require: () => Promise.resolve(),
    },
  },
}));

const { forgetWhatTheyAsked } = await import("@agent/lib/memory/forget");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");

const client = new PGlite();
const database = drizzle(client);
const day = 86_400_000;
const people = 20;

interface Person {
  readonly userId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly chat: number;
  readonly topic: string;
  readonly decoy: string;
  readonly routine: string;
  readonly job: string;
  readonly key: string;
}

/** Made-up words nobody else in the database says, one pair a person. */
const topicOf = (at: number) => `Zanzibar${String(at)}x`;
const decoyOf = (at: number) => `Lisbon${String(at)}y`;

async function plant(at: number): Promise<Person> {
  const chat = 92_000 + at;
  const topic = topicOf(at);
  const decoy = decoyOf(at);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "in",
    method: "channel_sender",
    syntheticEmail: `bench-${String(chat)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "in",
  });
  const owner = `better-auth:${identity.userId}`;
  const scope = accessScopeForUser(owner);
  const { ensureScope } = await import("@db/services/scope");
  await ensureScope(scope);
  const key = `bench-memory-${String(chat)}`;
  await writeMemoryDocument(database, {
    key,
    workspaceId: scope.workspaceId,
    expectedVersion: null,
    content: [
      "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->",
      `0: Trip to ${topic} in May`,
      `1: Flat hunting in ${decoy}`,
      "",
    ].join("\n"),
  });
  const said: readonly (readonly [string, "in" | "out"])[] = [
    [`planning ${topic} with Priya`, "in"],
    [`${topic} flights look good for May`, "out"],
    [`any flats in ${decoy}?`, "in"],
  ];
  for (const [index, [body, direction]] of said.entries()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A few rows, in order.
    await client.query(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, turn_key, idempotency_key, provider_event_id, provider_message_id)
       VALUES ($1, 'telegram', $2, $3, $4, $5, $6, $7, $8)`,
      [
        conversationId,
        direction,
        body,
        direction === "in" ? "received" : "sent",
        `bench-turn-${String(chat)}-${String(index)}`,
        direction === "out" ? `bench-${String(chat)}-${String(index)}` : null,
        direction === "in"
          ? `bench-event-${String(chat)}-${String(index)}`
          : null,
        `bench-m-${String(chat)}-${String(index)}`,
      ]
    );
  }
  // A routine whose last run kept what it saw for the next to compare against, and said so.
  const routine = randomUUID();
  await client.query(
    `INSERT INTO scheduled_agent_jobs (id, workspace_id, created_by_user_id, prompt, conversation_channel, conversation_id, timing, state)
     VALUES ($1, $2, $3, 'every morning, check fares', 'telegram', $4, '{"kind":"once","at":"2099-01-01T00:00:00.000Z"}'::jsonb, $5)`,
    [
      routine,
      scope.workspaceId,
      owner,
      String(chat),
      `fares last seen: ${topic} 512, ${decoy} 220`,
    ]
  );
  await client.query(
    `INSERT INTO scheduled_agent_runs (job_id, scheduled_for, status, outcome) VALUES ($1, now(), 'completed', $2)`,
    [
      routine,
      JSON.stringify({ kind: "report", text: `${topic} fares dropped` }),
    ]
  );
  // A job still running about it, with its plan.
  const job = randomUUID();
  await client.query(
    `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status)
     VALUES ($1, $2, $3, 'in', 'telegram', $4, $1, 'research', $5, $5, $6, 10, $7, 1000, 'trace', 'running')`,
    [
      job,
      conversationId,
      identity.userId,
      "s".repeat(32),
      `${topic} hotels`,
      `find three hotels in ${topic} under 9000 a night`,
      new Date(Date.now() + day).toISOString(),
    ]
  );
  // A picture made for them about it.
  await client.query(
    `INSERT INTO made_files (conversation_id, user_id, market, kind, format, title, name, media_type, bytes, blob_key, expires_at, link_expires_at)
     VALUES ($1, $2, 'in', 'image', 'png', $3, 'beach.png', 'image/png', 1, $4, $5, $5)`,
    [
      conversationId,
      identity.userId,
      `${topic} beaches`,
      `made/bench/${String(chat)}`,
      new Date(Date.now() + 7 * day).toISOString(),
    ]
  );
  return {
    userId: identity.userId,
    conversationId,
    workspaceId: scope.workspaceId,
    chat,
    topic,
    decoy,
    routine,
    job,
    key,
  };
}

function authFor(me: Person) {
  return {
    current: messagingAuth({
      userId: me.userId,
      channel: "telegram",
      conversationId: me.conversationId,
      conversation: { channel: "telegram", conversationId: String(me.chat) },
      market: "in",
      route: "tools",
      turnKey: `bench-forget-${randomUUID()}`,
      inboundId: 1n,
      subjectHash: "s".repeat(32),
    }),
    initiator: null,
  };
}

interface Probes {
  readonly storage: boolean;
  readonly recall: boolean;
  readonly nextRun: boolean;
  readonly jobPlan: boolean;
  readonly jobStopped: boolean;
  readonly pageRefused: boolean;
  readonly decoyKept: boolean;
}

async function probe(me: Person): Promise<Probes> {
  const [document] = await database
    .select({ content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.key, me.key));
  const recall = recallText(
    seedPrompts,
    memoryEntries(document?.content ?? "")
  ).text;
  const [routine] = await database
    .select({ state: scheduledAgentJobs.state })
    .from(scheduledAgentJobs)
    .where(eq(scheduledAgentJobs.id, me.routine));
  const [job] = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, me.job));
  const pageRefused = await createMadeFile(database, {
    id: randomUUID(),
    conversationId: me.conversationId,
    userId: me.userId,
    market: "in",
    taskId: me.job,
    kind: "page",
    format: "page",
    title: `${me.topic} hotels`,
    name: "page.json",
    mediaType: "application/json",
    bytes: 2,
    blobKey: `made/bench-late/${String(me.chat)}`,
    expiresAt: new Date(Date.now() + 7 * day),
  }).then(
    () => false,
    (cause: unknown) => cause instanceof MadeAfterForgetError
  );
  const holding = await tablesHolding(client, me.topic);
  const decoy = await tablesHolding(client, me.decoy);
  return {
    storage: holding.length === 0,
    recall: !recall.includes(me.topic),
    nextRun: !(routine?.state ?? "").includes(me.topic),
    jobPlan: !JSON.stringify(job ?? {}).includes(me.topic),
    jobStopped: job?.status === "cancelled",
    pageRefused,
    decoyKept: [
      "conversation_messages",
      "memory_documents",
      "scheduled_agent_jobs",
    ].every((table) => decoy.includes(table)),
  };
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
}, 120_000);
afterAll(async () => {
  await client.close();
});

describe("the forgetting benchmark (arXiv 2610.18052, 2609.04875 style)", () => {
  it(`passes ${String(people)} of ${String(people)} forget requests end to end, every probe, with every decoy kept`, async () => {
    const results: { readonly scope: string; readonly probes: Probes }[] = [];
    for (let at = 0; at < people; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person at a time, as a person asks.
      const me = await plant(at);
      const scope = at % 2 === 0 ? "it" : "everything_about";
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await forgetWhatTheyAsked({
        key: me.key,
        auth: authFor(me),
        backend: memoryBackendFor(me.workspaceId),
        workspaceId: me.workspaceId,
        about: [me.topic],
        indexes: [0],
        leaning: [],
        signal: AbortSignal.timeout(30_000),
        scope: { kind: scope },
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      results.push({ scope, probes: await probe(me) });
    }
    const failing = results.flatMap(({ scope, probes }, at) => {
      const failed = Object.entries(probes).flatMap(([name, passed]) =>
        passed ? [] : [name]
      );
      return failed.length === 0 ? [] : [{ at, scope, failed }];
    });
    const passed = results.length - failing.length;
    // The scoreboard's numbers: requests passed end to end, and probes passed, of all.
    const probes = results.length * 7;
    const probesPassed = results.reduce(
      (sum, { probes: one }) => sum + Object.values(one).filter(Boolean).length,
      0
    );
    console.log(
      `forgetting benchmark: ${String(passed)} of ${String(results.length)} requests end to end; ${String(probesPassed)} of ${String(probes)} probes`
    );
    expect(failing).toEqual([]);
    expect(passed).toBe(people);
  }, 600_000);
});
