/**
 * "status?" puts the job under way first (the acceptance run's S05), on real SQL with the tree's
 * schema. The founder asked "status?" with two watches going and one job running, and read the two
 * watches first, the job last. Here the job leads, the watches fold into "and 2 watches going", and
 * with one job and only watches beside it the answer is one sentence. With no job going, the
 * watches are the answer and are listed as before. Made-up labels.
 */
import { PGlite } from "@electric-sql/pglite";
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
import { jobWords } from "@tests/helpers/job-words";
import * as Database from "@db";
import { monitors } from "@db/schema/monitors";
import { scheduledAgentJobs } from "@db/schema/schedules";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { createTask } from "@db/services/tasks";
import type { InboundMessage } from "@core/ports/channel";
import type { TaskLimits } from "@core/orchestration/limits";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  readonly said: string[];
  retired: number;
  ticks: number;
}
const out = vi.hoisted((): Seen => ({ said: [], retired: 0, ticks: 0 }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({}),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { body: string }) => {
    out.said.push(input.body);
    return "landed";
  },
}));
vi.mock("@agent/lib/channel-signals", () => ({
  senderMayAnswer: async () => true,
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  retireWorkers: async (tasks: readonly unknown[]) => {
    out.retired += tasks.length;
  },
  tickSoon: () => {
    out.ticks += 1;
  },
  sendToWorker: async () => undefined,
  startWorker: async () => undefined,
}));
vi.mock("@agent/lib/orchestration/status", () => ({
  silenceLaterFor: () => undefined,
  settleJobCardSoon: () => undefined,
  jobCardOf: async () => undefined,
  jobViewOf: async () => ({}),
}));
vi.mock("@agent/lib/orchestration/fan-in", () => ({
  deliverIfFinished: async () => undefined,
}));
vi.mock("@agent/lib/orchestration/approvals", () => ({
  answerWorkByKey: async () => false,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  newTraceId: () => "trace-errands",
  traceMetric: () => undefined,
  traceSpan: () => undefined,
  auditLater: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));

const client = new PGlite();
const database = drizzle(client);
const { passTaskWords } = await import("@agent/lib/orchestration/door");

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
let person = { userId: "", conversationId: "", chat: "" };

beforeEach(async () => {
  out.said.length = 0;
  out.retired = 0;
  out.ticks = 0;
  count += 1;
  const chat = `chat-status-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: chat,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${chat}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: chat,
    userId: identity.userId,
    market: "dev",
  });
  person = { userId: identity.userId, conversationId, chat };
});

const limits: TaskLimits = {
  openPerPerson: 10,
  workersPerPerson: 10,
  workersPerMarket: 50,
  chatHeadroom: 0,
  minBudgetMicros: 0,
  stepMarginMicros: 0,
};

/**
 * The door and the handle a turn holds, which these paths pass on and never read: the one is only
 * asked who may answer, which is mocked, and the other only retires workers, which is mocked too.
 */
// SAFETY: neither value is read on any path under test here.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Opaque handles nothing here reads.
const unread = {} as never;

async function job(label: string, parts?: readonly string[]) {
  const now = Date.now();
  const created = await createTask(database, {
    conversationId: person.conversationId,
    userId: person.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: `subject-status-${String(count)}`,
    kind: "research",
    label,
    ...jobWords({
      request: `please do ${label}`,
      assignment: `Work out ${label}.`,
      parts: parts,
    }),
    vouchedHosts: [],
    grantedTools: ["web_search", "finish_task"],
    readOnly: true,
    tainted: false,
    stepLimit: 12,
    deadlineAt: new Date(now + 6 * 60_000),
    askedMicros: 1000,
    ceiling: undefined,
    limits,
    traceIdFor: () => `trace-${label}`,
    now,
    errand: {
      label,
      plan: {
        kind: "research",
        label,
        vouchedHosts: [],
      },
      partLabels: parts?.map((part) => part.slice(0, 20)),
    },
  });
  if (created.outcome !== "created")
    throw new Error(`not created: ${created.reason}`);
  return created;
}

async function membership() {
  const workspaceId = `ws-${String(count)}`;
  await database
    .insert(workspaces)
    .values({ id: workspaceId })
    .onConflictDoNothing();
  await database
    .insert(workspaceMemberships)
    .values({
      workspaceId,
      userId: `better-auth:${person.userId}`,
      role: "owner",
    })
    .onConflictDoNothing();
  return { workspaceId, userId: `better-auth:${person.userId}` };
}

function said(text: string): InboundMessage {
  return {
    type: "message.in",
    conversation: { channel: "simulator", conversationId: person.chat },
    eventId: `event-${String(Math.random())}`,
    occurredAt: new Date().toISOString(),
    message: {
      conversation: { channel: "simulator", conversationId: person.chat },
      messageId: "m",
    },
    senderId: person.chat,
    transport: "simulator",
    text,
    attachments: [],
  };
}

async function door(text: string) {
  const answer = await passTaskWords({
    door: unread,
    event: said(text),
    to: unread,
  });
  await answer?.();
  return answer !== undefined;
}

async function watch(label: string) {
  const scope = await membership();
  await database.insert(monitors).values({
    workspaceId: scope.workspaceId,
    createdByUserId: scope.userId,
    market: "dev",
    conversationChannel: "simulator",
    conversationId: person.conversationId,
    kind: "price",
    label,
    target: {
      kind: "price",
      url: `https://shop.example/${String(label.length)}`,
      belowMinor: 2_200_000,
    },
    nextCheckAt: new Date(Date.now() + 3_600_000),
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
  });
}

describe('"status?" with a job under way (S05)', () => {
  it("leads with the job, folds the watches, and is one sentence", async () => {
    await watch("Desk lamp under ₹2,000");
    await watch("Kettle under ₹1,500");
    // Read once, so the watches take #1 and #2 before the job, as in the run.
    expect(await door("status")).toBe(true);
    out.said.length = 0;
    await job("Business accounts for US clients");
    expect(await door("status?")).toBe(true);
    expect(out.said).toEqual([
      "#3 Business accounts for US clients: waiting its turn, and 2 watches going.",
    ]);
  });

  it("puts every job ahead of what else is carried, and says the watches last", async () => {
    await watch("Desk lamp under ₹2,000");
    const scope = await membership();
    await database.insert(scheduledAgentJobs).values({
      workspaceId: scope.workspaceId,
      createdByUserId: scope.userId,
      prompt: "remind them to stretch",
      say: "Time to stretch",
      conversationChannel: "simulator",
      conversationId: person.conversationId,
      timing: {
        kind: "once",
        at: new Date(Date.now() + 3_600_000).toISOString(),
      },
      status: "active",
      nextRunAt: new Date(Date.now() + 3_600_000),
    });
    // Read once so the watch and the reminder take their numbers before the jobs do.
    expect(await door("status")).toBe(true);
    out.said.length = 0;
    await job("Tokyo trip");
    await job("US LLC");
    expect(await door("status?")).toBe(true);
    const lines = out.said[0]?.split("\n") ?? [];
    expect(lines[0]).toMatch(/^#3 Tokyo trip/u);
    expect(lines[1]).toMatch(/^#4 US LLC/u);
    expect(lines[2]).toMatch(/^#2 Time to stretch/u);
    expect(lines.at(-1)).toBe("And 1 watch going.");
  });

  it("lists the watches as before when no job is going", async () => {
    await watch("Desk lamp under ₹2,000");
    await watch("Kettle under ₹1,500");
    expect(await door("status")).toBe(true);
    expect(out.said[0]?.split("\n")).toEqual([
      "#1 Desk lamp under ₹2,000: watching",
      "#2 Kettle under ₹1,500: watching",
    ]);
  });
});
