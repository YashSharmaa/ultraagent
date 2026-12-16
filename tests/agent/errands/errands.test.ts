/**
 * Errands on real SQL (decisions ER1 to ER5, ER7, ER10, GAP-14, GAP-15, GAP-55, GAP-57): every job,
 * watch, routine and reminder gets its own #n; "status" lists them all at once with no model;
 * "cancel #2", "cancel the Tokyo one", "pause #2" and "resume #2" act on exactly that one; a status
 * sent with a change is left to that change's one reply; "cancel that" stops a routine's run when
 * that is all there is; and "forget X" stops the job running about X and takes X off what was kept.
 * Made-up people, jobs and pages.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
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
import { errands, offers, resultSets } from "@db/schema/errands";
import { monitors } from "@db/schema/monitors";
import { scheduledAgentJobs, scheduledAgentRuns } from "@db/schema/schedules";
import { backgroundTasks } from "@db/schema/tasks";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import {
  claimStatusAsk,
  errandByHandle,
  keepResultSet,
  purgeEndedErrands,
} from "@db/services/errands";
import {
  ensureConversation,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { keepOffer } from "@db/services/offers";
import { claimTask, createTask, listQueuedTasks } from "@db/services/tasks";
import type { InboundMessage } from "@core/ports/channel";
import type { TaskLimits } from "@core/orchestration/limits";
import { applyTreeSchema } from "../../helpers/living-world";
import { seedPrompts } from "@tests/helpers/prompts";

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
const { errandsOf } = await import("@agent/lib/errands/views");
const { forgetInErrands } = await import("@agent/lib/errands/forget");
const { errandsNoteOfTurn } = await import("@agent/lib/errands/note");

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
  const chat = `chat-errands-${String(count)}`;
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

const owner = () => ({
  conversationId: person.conversationId,
  userId: person.userId,
  channel: "simulator",
  market: "dev",
  subjectHash: `subject-errands-${String(count)}`,
});

async function job(label: string, parts?: readonly string[]) {
  const now = Date.now();
  const created = await createTask(database, {
    conversationId: person.conversationId,
    userId: person.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: `subject-errands-${String(count)}`,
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

describe("every errand has its own #n", () => {
  it("numbers jobs as they start, and adopts watches and schedules the first time they are read", async () => {
    const tokyo = await job("Tokyo trip");
    await job("US LLC");
    const scope = await membership();
    await database.insert(monitors).values({
      workspaceId: scope.workspaceId,
      createdByUserId: scope.userId,
      market: "dev",
      conversationChannel: "simulator",
      conversationId: person.conversationId,
      kind: "price",
      label: "Sony XM5 under ₹22,000",
      target: {
        kind: "price",
        url: "https://shop.example/xm5",
        belowMinor: 2_200_000,
      },
      state: {
        price: { firstMinor: 2_499_000, lastMinor: 2_399_000, currency: "INR" },
      },
      nextCheckAt: new Date(Date.now() + 3_600_000),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    });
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
    const views = await errandsOf(owner());
    expect(
      views
        .map(({ handle, kind, label }) => [handle, kind, label])
        .toSorted((a, b) => Number(a[0]) - Number(b[0]))
    ).toEqual([
      [1, "job", "Tokyo trip"],
      [2, "job", "US LLC"],
      [3, "watch", "Sony XM5 under ₹22,000"],
      [4, "reminder", "Time to stretch"],
    ]);
    expect(views.find(({ handle }) => handle === 3)?.lastValue).toBe("₹23,990");
    expect(views.find(({ handle }) => handle === 1)?.sourceId).toBe(
      tokyo.root.id
    );
    // Read again, nothing is numbered twice.
    expect((await errandsOf(owner())).length).toBe(4);
  });

  it("keeps a chaser that fired open, as waiting on them, until they send it (WT6, XA6)", async () => {
    const scope = await membership();
    await database.insert(monitors).values({
      workspaceId: scope.workspaceId,
      createdByUserId: scope.userId,
      market: "dev",
      conversationChannel: "simulator",
      conversationId: person.conversationId,
      kind: "reply",
      status: "waiting",
      label: "Neha's reply on the contract",
      target: { kind: "reply", from: "neha@northwind.example" },
      state: { reply: { since: Date.now() - 3 * 86_400_000, seen: [] } },
      nextCheckAt: new Date(Date.now() + 3_600_000),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    });
    const [chaser] = await errandsOf(owner());
    expect(chaser).toMatchObject({
      handle: 1,
      kind: "watch",
      state: "waiting",
    });
    expect(chaser?.endedAt).toBeUndefined();
    expect(await door("status")).toBe(true);
    expect(out.said).toEqual([
      "#1 Neha's reply on the contract: waiting on you",
    ]);
  });

  it("lists them all at once for 'what are you working on?', with no model (I-07, I-08)", async () => {
    await job("Tokyo trip");
    await job("US LLC");
    expect(await door("what are you working on?")).toBe(true);
    expect(out.said).toHaveLength(1);
    expect(out.said[0]?.split("\n")).toEqual([
      "#1 Tokyo trip: waiting its turn",
      "#2 US LLC: waiting its turn",
    ]);
  });

  it("leaves words alone when nothing is carried", async () => {
    expect(await door("status")).toBe(false);
    expect(await door("cancel #1")).toBe(true);
    expect(out.said).toEqual([
      "There's no #1 on the go. Say status to see what is.",
    ]);
  });
});

describe("one errand by its #n or its name", () => {
  it("cancels only the one named, and says what is still going (GAP-14, acceptance test 5)", async () => {
    const tokyo = await job("Tokyo trip");
    const llc = await job("US LLC");
    expect(await door("cancel the Tokyo one")).toBe(true);
    expect(out.said).toEqual([
      "Stopped #1, Tokyo trip.\nStill going: #2, US LLC.",
    ]);
    const rows = await database
      .select({ id: backgroundTasks.id, status: backgroundTasks.status })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, person.conversationId));
    expect(rows.find(({ id }) => id === tokyo.root.id)?.status).toBe(
      "cancelled"
    );
    expect(rows.find(({ id }) => id === llc.root.id)?.status).toBe("queued");
    out.said.length = 0;
    expect(await door("cancel #2")).toBe(true);
    expect(out.said).toEqual(["Stopped #2, US LLC."]);
  });

  it("stops only the part a name fits when one job holds both asks (acceptance test 5's old shape)", async () => {
    const both = await job("Tokyo trip and US LLC", ["Tokyo trip", "US LLC"]);
    expect(await door("cancel the Tokyo one")).toBe(true);
    expect(out.said).toEqual([
      "Stopped the Tokyo trip part of #1.\nStill going: US LLC.",
    ]);
    const parts = await database
      .select({
        id: backgroundTasks.id,
        status: backgroundTasks.status,
        parent: backgroundTasks.parentId,
      })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.rootId, both.root.id));
    expect(
      parts.filter(
        ({ parent, status }) => parent !== null && status === "cancelled"
      )
    ).toHaveLength(1);
    expect(
      parts.filter(
        ({ parent, status }) => parent !== null && status === "queued"
      )
    ).toHaveLength(1);
  });

  it("stops one part of a job and leaves the rest running", async () => {
    const banks = await job("bank accounts", ["HDFC savings", "ICICI savings"]);
    const views = await errandsOf(owner());
    expect(views[0]?.steps?.map(({ label }) => label)).toEqual([
      "HDFC savings",
      "ICICI savings",
    ]);
    const [first] = views;
    if (!first) throw new Error("no errand");
    const { controlErrand } = await import("@agent/lib/errands/control");
    const { default: plane } = await import("@config/control-plane");
    const done = await controlErrand({
      owner: owner(),
      conversation: { channel: "simulator", conversationId: person.chat },
      errand: first,
      action: "cancel",
      part: 1,
      copy: plane.copy.errands,
      key: "k",
    });
    expect(done.line).toBe("Stopped the HDFC savings part of #1.");
    const parts = await database
      .select({ id: backgroundTasks.id, status: backgroundTasks.status })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.rootId, banks.root.id));
    expect(parts.filter(({ status }) => status === "cancelled")).toHaveLength(
      1
    );
    expect(
      parts.filter(
        ({ id, status }) => id !== banks.root.id && status === "queued"
      )
    ).toHaveLength(1);
  });

  it("pauses a job so nothing claims it, and gives its time back on resume (ER5)", async () => {
    const tokyo = await job("Tokyo trip");
    await claimTask(database, {
      taskId: tokyo.root.id,
      limits,
      now: Date.now(),
    });
    expect(await door("pause #1")).toBe(true);
    expect(out.said).toEqual([
      "Paused #1, Tokyo trip. Say resume #1 when you want it back.",
    ]);
    const [held] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, tokyo.root.id));
    expect(held?.status).toBe("queued");
    expect(held?.deadlineAt.getTime()).toBeGreaterThan(
      Date.now() + 6 * 86_400_000
    );
    expect(
      (await listQueuedTasks(database, 25)).map(({ id }) => id)
    ).not.toContain(tokyo.root.id);
    expect(
      await claimTask(database, {
        taskId: tokyo.root.id,
        limits,
        now: Date.now(),
      })
    ).toBeUndefined();
    out.said.length = 0;
    expect(await door("status")).toBe(true);
    expect(out.said).toEqual(["#1 Tokyo trip: paused"]);
    out.said.length = 0;
    expect(await door("resume #1")).toBe(true);
    expect(out.said).toEqual(["Back on #1, Tokyo trip."]);
    const [back] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, tokyo.root.id));
    expect(back?.deadlineAt.getTime()).toBeLessThan(Date.now() + 7 * 60_000);
    expect((await listQueuedTasks(database, 25)).map(({ id }) => id)).toContain(
      tokyo.root.id
    );
    expect(out.ticks).toBe(1);
  });
});

describe("a status sent with a change gets one reply (GAP-57)", () => {
  it("is left to the turn of the message right behind it, and the door says nothing", async () => {
    await job("bank accounts");
    const pending = passTaskWords({
      door: unread,
      event: said("status?"),
      to: unread,
    });
    const answer = await pending;
    const running = answer?.();
    // The change lands while the door waits, and its turn's note takes the status.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const stored = await storeInboundMessage(database, {
      conversationId: person.conversationId,
      channel: "simulator",
      providerEventId: "simulator:change",
      providerMessageId: "change",
      body: "actually just 3 banks, and add Wise and Payoneer",
    });
    const note = await errandsNoteOfTurn(seedPrompts, {
      ...owner(),
      turnKey: "turn-change",
      fromInboundId: stored.id,
    });
    expect(note?.text).toContain("They also asked how their work is going");
    await running;
    expect(out.said).toEqual([]);
  });

  it("is answered by the door when nothing follows it", async () => {
    await job("bank accounts");
    expect(await door("status?")).toBe(true);
    expect(out.said).toEqual(["#1 bank accounts: waiting its turn"]);
    // Claimed already: a turn after it is not told to say it again.
    expect(
      await claimStatusAsk(database, {
        conversationId: person.conversationId,
        by: "late",
        withinMs: 10_000,
        now: Date.now(),
      })
    ).toBe(false);
  });
});

describe("a routine's run, and the door's fixed lines for it (wave 6 leftover 4)", () => {
  it("stops the run under way with 'cancel that' when no job is open, and keeps the routine", async () => {
    const scope = await membership();
    const [routine] = await database
      .insert(scheduledAgentJobs)
      .values({
        workspaceId: scope.workspaceId,
        createdByUserId: scope.userId,
        prompt: "check the Goa fares",
        conversationChannel: "simulator",
        conversationId: person.conversationId,
        timing: { kind: "interval", everyMinutes: 120 },
        status: "active",
        nextRunAt: new Date(Date.now() + 7_200_000),
      })
      .returning();
    if (!routine) throw new Error("no routine");
    const [run] = await database
      .insert(scheduledAgentRuns)
      .values({
        jobId: routine.id,
        scheduledFor: new Date(),
        status: "running",
      })
      .returning();
    expect(await door("status")).toBe(true);
    expect(out.said).toEqual(["#1 check the Goa fares: running now"]);
    out.said.length = 0;
    expect(await door("cancel that")).toBe(true);
    expect(out.said).toEqual([
      "Stopped this run of #1, check the Goa fares. It runs again at its next time.",
    ]);
    const [after] = await database
      .select()
      .from(scheduledAgentRuns)
      .where(eq(scheduledAgentRuns.id, run?.id ?? ""));
    expect(after?.status).toBe("completed");
    const [still] = await database
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, routine.id));
    expect(still?.status).toBe("active");
  });
});

describe("forgetting reaches errands (wave 6 leftover 2)", () => {
  it("stops the job running about it, and takes it off labels, kept picks and offers", async () => {
    const goa = await job("Goa villa trip");
    const other = await job("tax filing");
    await keepResultSet(database, {
      conversationId: person.conversationId,
      userId: person.userId,
      market: "dev",
      action: "checkout",
      label: "Goa villas",
      picks: [
        {
          number: 1,
          title: "Villa Goa Breeze",
          site: "stays.example",
          link: "https://stays.example/goa",
        },
      ],
      pick: 1,
      keepForMs: 86_400_000,
      now: Date.now(),
    });
    await keepOffer(database, {
      conversationId: person.conversationId,
      userId: person.userId,
      market: "dev",
      channel: "simulator",
      source: "help",
      action: "tool",
      tool: "schedules-create",
      label: "Goa packing",
      line: "Want me to remind you to pack for Goa?",
      now: Date.now(),
    });
    const forgot = await forgetInErrands({
      userId: person.userId,
      terms: ["Goa"],
      held: false,
    });
    expect(forgot.stoppedJobs).toBe(1);
    const rows = await database
      .select({
        id: backgroundTasks.id,
        status: backgroundTasks.status,
        label: backgroundTasks.label,
        stop: backgroundTasks.stopReason,
      })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, person.conversationId));
    expect(rows.find(({ id }) => id === goa.root.id)).toMatchObject({
      status: "cancelled",
      stop: "erased",
    });
    expect(rows.find(({ id }) => id === goa.root.id)?.label).not.toMatch(
      /goa/iu
    );
    expect(rows.find(({ id }) => id === other.root.id)?.status).toBe("queued");
    const labels = await database
      .select({ label: errands.label })
      .from(errands)
      .where(eq(errands.userId, person.userId));
    expect(labels.some(({ label }) => /goa/iu.test(label))).toBe(false);
    expect(
      await database
        .select()
        .from(resultSets)
        .where(eq(resultSets.userId, person.userId))
    ).toEqual([]);
    expect(
      await database
        .select()
        .from(offers)
        .where(eq(offers.userId, person.userId))
    ).toEqual([]);
  });
});

describe("what retention takes", () => {
  it("takes ended errands with what they kept, and leaves open ones", async () => {
    await job("old research");
    const open = await job("open research");
    const old = await errandByHandle(database, {
      userId: person.userId,
      handle: 1,
    });
    await database
      .update(errands)
      .set({
        endedAt: new Date(Date.now() - 100 * 86_400_000),
        outcome: "done",
        plan: null,
      })
      .where(eq(errands.id, old?.id ?? ""));
    await purgeEndedErrands(database, {
      market: "dev",
      before: new Date(Date.now() - 90 * 86_400_000),
      heldUsers: [],
      now: new Date(),
    });
    const left = await database
      .select({ sourceId: errands.sourceId })
      .from(errands)
      .where(and(eq(errands.userId, person.userId)));
    expect(left).toEqual([{ sourceId: open.root.id }]);
  });
});
