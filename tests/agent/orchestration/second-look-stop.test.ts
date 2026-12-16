/**
 * "Stop" reaches a second look in the very state a look exists (SLK12, SLK20), on real SQL with the
 * tree's schema. A look queues only once its job is done, so nothing they can see is open then: the
 * cold check's planted test sent "stop looking" and "cancel everything" through the door with a done
 * job and its queued look, and the look stayed queued, since the door gave up on "no open errands"
 * before it reached the look's stop, and the model was offered no cancel tool. Here both reach it,
 * the turn going on as it would have. Made-up people, pages and words.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import type { SecondLookState } from "@core/orchestration/second-look";
import type { InboundMessage } from "@core/ports/channel";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { queueSecondLookOn, readSecondLook } from "@db/services/second-looks";
import { moveTask } from "@db/services/tasks";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import {
  airlinePage,
  delhiLabel,
  delhiRequest,
  leadClaim,
} from "../../fixtures/second-look/delhi-bag";
import { applyTreeSchema } from "../../helpers/living-world";

/** What the door said to them, which a look's stop never adds to. */
interface Said {
  readonly said: string[];
}
const out = vi.hoisted((): Said => ({ said: [] }));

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
vi.mock("@agent/lib/messaging/delivery", async (original) => ({
  ...(await original<object>()),
  sendOwed: async (input: { body: string }) => {
    out.said.push(input.body);
    return "landed";
  },
}));
vi.mock("@agent/lib/channel-signals", () => ({
  senderMayAnswer: async () => true,
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  retireWorkers: async () => undefined,
  tickSoon: () => undefined,
  sendToWorker: async () => undefined,
  startWorker: async () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { passTaskWords } = await import("@agent/lib/orchestration/door");
const { default: taskTools } = await import("@agent/tools/tasks");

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
let person = { userId: "", conversationId: "", chat: "", subjectHash: "" };

beforeEach(async () => {
  out.said.length = 0;
  count += 1;
  const chat = `chat-look-stop-${String(count)}`;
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
  person = {
    userId: identity.userId,
    conversationId,
    chat,
    subjectHash: `${"cd".repeat(7)}${String(count).padStart(2, "0")}`,
  };
});

/** The Delhi job, done and answered, with its one look queued: the state a look exists in. */
async function doneJobWithItsLook() {
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: person.conversationId,
    userId: person.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: person.subjectHash,
    originTurnKey: `turn-${id}`,
    kind: "research",
    label: delhiLabel,
    request: "",
    assignment: "find out whether the bag is checked through Delhi",
    grantedTools: [...spec.tools],
    readOnly: true,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  for (const to of ["running", "judging", "done"] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A task's states, in order.
    await moveTask(database, { taskId: id, to, now: Date.now() });
  }
  const now = Date.now();
  const state: SecondLookState = {
    v: 1,
    state: "queued",
    points: [
      {
        id: "p1",
        kind: "lead_rests",
        said: leadClaim.text,
        sources: [airlinePage],
        actsBy: "2026-11-16",
      },
    ],
    request: delhiRequest,
    label: delhiLabel,
    sourceKind: "research",
    queuedAt: new Date(now).toISOString(),
    notBefore: new Date(now + 30 * 60_000).toISOString(),
    expiresAt: new Date(now + 24 * 3_600_000).toISOString(),
  };
  expect(await queueSecondLookOn(database, { rootId: id, state })).toBe(true);
  return id;
}

async function lookOf(rootId: string) {
  const [row] = await database
    .select({ secondLook: backgroundTasks.secondLook })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, rootId));
  return readSecondLook(row?.secondLook);
}

/**
 * The door and the handle a turn holds, which these paths pass on and never read: the one is only
 * asked who may answer, which is mocked, and the other only retires workers, which is mocked too.
 */
// SAFETY: neither value is read on any path under test here.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Opaque handles nothing here reads.
const unread = {} as never;

function said(text: string): InboundMessage {
  return {
    type: "message.in",
    conversation: { channel: "simulator", conversationId: person.chat },
    eventId: `event-${randomUUID()}`,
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

/** Whether the door answered it itself; undefined means the turn goes on to the model. */
async function door(text: string) {
  const answer = await passTaskWords({
    door: unread,
    event: said(text),
    to: unread,
  });
  await answer?.();
  return answer !== undefined;
}

describe("stop at the door reaches a look with nothing else open (SLK20)", () => {
  it("'stop looking' after the job is done stops its queued look, and the turn goes on as before", async () => {
    const root = await doneJobWithItsLook();
    expect(await door("stop looking")).toBe(false);
    const state = await lookOf(root);
    expect(state?.state).toBe("stopped");
    expect(state?.outcome).toBe("stop");
    expect(state?.request).toBe("");
    expect(out.said).toEqual([]);
  });

  it("'cancel everything' does the same", async () => {
    const root = await doneJobWithItsLook();
    expect(await door("cancel everything")).toBe(false);
    expect((await lookOf(root))?.state).toBe("stopped");
    expect(out.said).toEqual([]);
  });

  it("'nvm' could be about anything, and leaves the look as it was", async () => {
    const root = await doneJobWithItsLook();
    expect(await door("nvm")).toBe(false);
    expect((await lookOf(root))?.state).toBe("queued");
  });
});

/** This chat's turn, as the cancel tool reads it. */
function turnAuth() {
  return {
    current: messagingAuth({
      userId: person.userId,
      channel: "simulator",
      conversationId: person.conversationId,
      conversation: { channel: "simulator", conversationId: person.chat },
      market: "dev",
      route: "tools",
      turnKey: `turn-look-stop-${String(count)}`,
      inboundId: 1n,
      subjectHash: person.subjectHash,
      traceId: "b".repeat(32),
    }),
    initiator: null,
  };
}

async function offered() {
  const resolved = await evaluateDynamic(
    taskTools,
    dynamicContextFor({ auth: turnAuth() })
  );
  return resolved && !("inputSchema" in resolved) ? Object.keys(resolved) : [];
}

describe("the model's stop reaches a look with no job of theirs open (SLK20)", () => {
  it("with only a look live, the cancel tool alone rides beside start_task, and a stop ends the look", async () => {
    const root = await doneJobWithItsLook();
    const tools = await offered();
    expect(tools).toContain("cancel_task");
    expect(tools).not.toContain("adjust_task");
    expect(tools).not.toContain("answer_task");
    const tool = dynamicTool(
      await evaluateDynamic(taskTools, dynamicContextFor({ auth: turnAuth() })),
      "cancel_task"
    );
    const answer: unknown = await tool.execute(
      {},
      toolContextFor({ auth: turnAuth() })
    );
    expect(answer).toMatchObject({ stopped: [] });
    expect(JSON.stringify(answer)).not.toContain(delhiLabel);
    expect((await lookOf(root))?.state).toBe("stopped");
  });

  it("with no look and no job, no cancel tool is offered, as before", async () => {
    expect(await offered()).not.toContain("cancel_task");
  });
});
