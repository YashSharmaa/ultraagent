/**
 * A comparison of options they named starts as one worker an option (decisions SXSY2-1, SXSY2-2,
 * SXSY2-9, SXSY2-10), on real SQL with the decision layer and the planner scripted: the acceptance
 * run's research ask (06, 2026-11-26) went to one worker with eight searches and a plan left to
 * it, and Otter and the integrations never came back. Now each of Granola, Otter and Fireflies is a
 * part with its own brief and our mark of its cells, the job is put aside what its nine cells need,
 * and where their words leave out what the pick turns on, the plan goes to them first and nothing
 * starts until they answer. The ask is the run's own words; no worker ever starts. The decision
 * layer's answers name the arm that gave them, Jev, whose reading of a plan alone counts (RTD3).
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { ScheduleToFn } from "eve/schedules";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import { offers } from "@db/schema/errands";
import { backgroundTasks } from "@db/schema/tasks";
import { takeOffer } from "@db/services/offers";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { gridOfAssignment, ownOption } from "@core/research/grid/plan";
import type { GridPlan } from "@core/research/grid/plan";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

interface Scripted {
  /** What the planner hands back, or a failed call. */
  plan: GridPlan | undefined;
  /** How many times the planner was asked. */
  planned: number;
  /** Each scoping question's chance of yes, by its id. */
  scope: Readonly<Record<string, number>>;
  readonly said: { readonly body: string; readonly buttons?: unknown }[];
}
const scripted = vi.hoisted((): Scripted => ({
  plan: undefined,
  planned: 0,
  scope: {},
  said: [],
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The day a person spends within, as the meter holds them (PRG212): the market's here. Without
    // it every start threw on the registry side's ceiling and no worker was ever written (PRG307).
    spendFor: (market: string) => controlPlane.markets[market]?.spend,
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    stackFor: () => ({
      llm: {
        // No kind moves, each scoping question as the test says, and the plan's check reads that
        // it leaves nothing out (each of its questions under its line) and that each thing it
        // covers is a thing to measure (DDD1).
        decide: (request: {
          readonly questions: readonly { readonly id: string }[];
        }) =>
          Promise.resolve({
            // Every thing these plans cover is one an option is measured on (DDD1), as a careful
            // reader reads "Pricing per seat" and "Integrations".
            answers: request.questions.map(({ id }) => {
              const chance =
                scripted.scope[id] ??
                (id.startsWith("is_dimension_") ? 0.95 : 0.03);
              return { id, value: chance >= 0.5, probability: chance };
            }),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            // The arm of the chain that answered, as the gate's port always names it (ARM1): Jev,
            // first in production. Since RTD3 only Jev's reading of a plan's items counts, and an
            // arm-less answer is no plan (tests/agent/research/plan.test.ts pins that side).
            answeredBy: "typesafe",
          }),
        complete: () => {
          scripted.planned += 1;
          return scripted.plan === undefined
            ? Promise.reject(new Error("No planner here."))
            : Promise.resolve({
                text: "",
                toolCalls: [
                  { id: "c1", name: "plan_comparison", input: scripted.plan },
                ],
                finishReason: "tool_calls",
                usage: {
                  inputTokens: 0,
                  cachedInputTokens: 0,
                  outputTokens: 0,
                },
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
  // What goes is on the record under its key, as the real send keeps it, so the offer it carries
  // is the last thing said when their answer comes (CC1).
  sendOwed: async (input: {
    readonly conversationId: string;
    readonly key: string;
    readonly turnKey?: string;
    readonly body: string;
    readonly buttons?: unknown;
  }) => {
    scripted.said.push({ body: input.body, buttons: input.buttons });
    const { db } = await import("@db");
    const { reserveOutboundMessage } = await import("@db/services/messaging");
    await reserveOutboundMessage(db, {
      conversationId: input.conversationId,
      channel: "simulator",
      idempotencyKey: input.key,
      turnKey: input.turnKey,
      body: input.body,
    });
    return "landed";
  },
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

/** The planner's reading of the run's ask: its three options and three things asked. */
const runsPlan = (): GridPlan => ({
  options: ["Granola", "Otter", "Fireflies"],
  items: [
    { name: "Pricing per seat" },
    {
      name: "Recordings and transcripts",
      columns: ["Retention", "Trains on our data"],
    },
    {
      name: "Integrations",
      columns: ["Google Calendar", "Slack", "HubSpot"],
    },
  ],
});

beforeEach(() => {
  scripted.plan = runsPlan();
  scripted.scope = {};
  scripted.said.length = 0;
});

/** Scenario 06's message, as the tester sent it. */
const ask =
  "I need a proper deep dive, not a quick answer: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Cover current pricing per seat, what each does with our recordings and transcripts (retention, and whether they train on our data), and integrations with Google Calendar, Slack and HubSpot. Give me sources and a clear recommendation. Take the time you need and tell me when you're done.";

let count = 0;

/** start_task as the coordinator called it on the run's ask, and as told to again on a Start. */
const notetakers = {
  kind: "research" as const,
  label: "Notetaker deep dive",
  firstLine: "Comparing Granola, Otter and Fireflies on price, data and apps.",
  assignment:
    "Compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup.",
};

interface Turns {
  /** What they sent on each turn after the first. */
  readonly words?: string;
  /** start_task on each turn after the first; the first is always the run's own. */
  readonly start?: typeof notetakers;
  /** What happens before each turn after the first: a planner that reads otherwise, time passing. */
  readonly between?: (conversationId: string) => Promise<void>;
}

/** A chat with their ask in it, and start_task as the coordinator called it, once or twice. */
async function startedFor(times = 1, turns: Turns = {}) {
  count += 1;
  // Each chat's first turn reads the run's ask as the planner does, whatever a last chat left.
  if (turns.between !== undefined) scripted.plan = runsPlan();
  const externalId = `plan-${String(count)}`;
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
  const answers = [];
  /* oxlint-disable eslint/no-await-in-loop -- Each turn after the last, as they came. */
  for (let at = 0; at < times; at += 1) {
    if (at > 0) await turns.between?.(conversationId);
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `event-${externalId}-${String(at)}`,
      providerMessageId: `message-${externalId}-${String(at)}`,
      body: at === 0 ? ask : (turns.words ?? "Start"),
    });
    const turnKey = `turn-${externalId}-${String(at)}`;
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
        route: "work",
        turnKey,
        inboundId: stored.id,
        subjectHash: "abcdefabcdefabcd",
      }),
      initiator: null,
    };
    const turn = turnAttributes(auth);
    if (!turn) throw new Error("No turn.");
    answers.push(
      await startTaskFromTurn(
        { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
        turn,
        at === 0 ? notetakers : (turns.start ?? notetakers)
      )
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const rows = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.conversationId, conversationId));
  const kept = await database
    .select()
    .from(offers)
    .where(eq(offers.conversationId, conversationId));
  return { answers, rows, kept };
}

describe("a comparison of options they named (SXSY2-1, SXSY2-2, SXSY2-9)", () => {
  it("starts one worker for each option, each with its own brief and its cells, put aside about 90 cents", async () => {
    const { answers, rows } = await startedFor();
    expect(answers[0]?.started).toBe(true);
    const parts = rows.filter(({ parentId }) => parentId !== null);
    expect(parts).toHaveLength(3);
    const shares = parts.map(({ assignment }) => gridOfAssignment(assignment));
    expect(
      shares
        .map((share) => (share === undefined ? "" : ownOption(share)))
        .toSorted((a = "", b = "") => a.localeCompare(b))
    ).toEqual(["Fireflies", "Granola", "Otter"]);
    for (const share of shares) {
      expect(share?.options).toEqual(["Granola", "Otter", "Fireflies"]);
    }
    for (const part of parts) {
      expect(part.assignment).toContain("<cover>");
      expect(part.assignment).toContain(
        "3. Integrations: Google Calendar | Slack | HubSpot"
      );
      expect(part.assignment).toContain("Cover the option in option alone");
      expect(part.budgetMicros).toBe(300_000);
    }
  }, 30_000);

  it("starts as one worker's job, as before, where the plan names an option they never named", async () => {
    scripted.plan = {
      options: ["Granola", "Fathom"],
      items: [{ name: "Pricing per seat" }],
    };
    const { answers, rows } = await startedFor();
    expect(answers[0]?.started).toBe(true);
    expect(rows.filter(({ parentId }) => parentId !== null)).toEqual([]);
    expect(rows[0]?.budgetMicros).toBe(420_000);
    expect(gridOfAssignment(rows[0]?.assignment ?? "")).toBe(undefined);
  }, 30_000);

  it("starts as one worker's job where the planner could not be read", async () => {
    scripted.plan = undefined;
    const { answers, rows } = await startedFor();
    expect(answers[0]?.started).toBe(true);
    expect(rows).toHaveLength(1);
  }, 30_000);
});

describe("the plan put to them first, before a deep dive (SXSY2-10)", () => {
  it("sends the plan and what matters most, starts nothing, and starts the job on the next start_task", async () => {
    scripted.scope = { asks_priority: 0.92 };
    const { answers, rows, kept } = await startedFor(2);
    expect(answers[0]).toMatchObject({ started: false, asked: true });
    expect(scripted.said[0]?.body).toContain(
      "Here's my plan: Granola, Otter and Fireflies, each checked for"
    );
    expect(scripted.said[0]?.body).toContain("What matters most to you?");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      source: "help",
      action: "tool",
      tool: "start_task",
    });
    expect(kept[0]?.slots.scope).toBe("plan");
    // Their Start, or their answer, reaches start_task again, and the job starts with no second plan.
    expect(answers[1]?.started).toBe(true);
    expect(rows.filter(({ parentId }) => parentId !== null)).toHaveLength(3);
    expect(
      scripted.said.filter(({ body }) => body.startsWith("Here's my plan"))
    ).toHaveLength(1);
  }, 30_000);
});

/** The run's three options, each its own part's, sorted. */
function optionsOfParts(
  rows: readonly {
    readonly parentId: string | null;
    readonly assignment: string;
  }[]
) {
  return rows
    .filter(({ parentId }) => parentId !== null)
    .map(({ assignment }) => {
      const share = gridOfAssignment(assignment);
      return share === undefined ? "" : (ownOption(share) ?? "");
    })
    .toSorted((a, b) => a.localeCompare(b));
}

describe("their Start starts the plan they were shown (SXSY2-15)", () => {
  it("starts the shown plan, not a second reading of their words, where that reading differs or fails", async () => {
    // The cold check: the Start turn ran the planner again, so a late or failed second reading
    // started one worker, and a different one ran a plan nobody saw.
    scripted.scope = { asks_priority: 0.92 };
    /* oxlint-disable eslint/no-await-in-loop -- Each chat after the last, as the planner reads it. */
    for (const second of [
      {
        options: ["Granola", "Fireflies"],
        items: [{ name: "Pricing per seat" }],
      },
      undefined,
    ]) {
      const planned = scripted.planned;
      const { answers, rows } = await startedFor(2, {
        between: async () => {
          scripted.plan = second;
        },
      });
      expect(answers[0]).toMatchObject({ started: false, asked: true });
      expect(answers[1]?.started).toBe(true);
      expect(optionsOfParts(rows)).toEqual(["Fireflies", "Granola", "Otter"]);
      // The planner was asked once, for the plan they saw, and never on their Start.
      expect(scripted.planned - planned).toBe(1);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }, 30_000);

  it("starts the shown plan on a Start their yes took, or an answer to its question", async () => {
    scripted.scope = { asks_priority: 0.92 };
    // A tap on Start or a typed yes takes the offer in code before the model starts the job.
    const tapped = await startedFor(2, {
      between: async (conversationId) => {
        const [offer] = await database
          .select({ id: offers.id })
          .from(offers)
          .where(eq(offers.conversationId, conversationId));
        await takeOffer(database, {
          offerId: offer?.id ?? "",
          now: Date.now(),
        });
        scripted.plan = undefined;
      },
    });
    expect(tapped.answers[1]?.started).toBe(true);
    expect(optionsOfParts(tapped.rows)).toEqual([
      "Fireflies",
      "Granola",
      "Otter",
    ]);
    // Their answer to what matters most is a change the model folds in: the plan stands.
    const answered = await startedFor(2, {
      words: "Price matters most",
      start: {
        ...notetakers,
        assignment: `${notetakers.assignment} Price matters most to them.`,
      },
      between: async () => {
        scripted.plan = undefined;
      },
    });
    expect(answered.answers[1]?.started).toBe(true);
    expect(optionsOfParts(answered.rows)).toEqual([
      "Fireflies",
      "Granola",
      "Otter",
    ]);
    expect(answered.kept[0]?.state).toBe("taken");
  }, 30_000);

  it("starts the shown plan on a Start 31 minutes on, never the plan and its question again", async () => {
    // The cold check: a plan offer stands 12 hours, but a plan put to them counted for 30 minutes
    // only, so a Start after that got the same plan and question again, and nothing started.
    scripted.scope = { asks_priority: 0.92 };
    const { answers, rows } = await startedFor(2, {
      between: async (conversationId) => {
        await database
          .update(offers)
          .set({ createdAt: new Date(Date.now() - 31 * 60_000) })
          .where(eq(offers.conversationId, conversationId));
      },
    });
    expect(answers[1]?.started).toBe(true);
    expect(optionsOfParts(rows)).toEqual(["Fireflies", "Granola", "Otter"]);
    expect(
      scripted.said.filter(({ body }) => body.startsWith("Here's my plan"))
    ).toHaveLength(1);
  }, 30_000);

  it("plans afresh a new ask right after the plan, under another label, and asks nothing again while it stands", async () => {
    scripted.scope = { asks_priority: 0.92 };
    const { answers, rows } = await startedFor(2, {
      words:
        "Actually compare Notion and Coda for our docs, on price and offline use",
      start: {
        kind: "research",
        label: "Notion or Coda",
        firstLine: "Comparing Notion and Coda on price and offline use.",
        assignment:
          "Compare Notion and Coda for a team's docs: price and offline use.",
      },
      between: async () => {
        scripted.plan = {
          options: ["Notion", "Coda"],
          items: [{ name: "Price" }, { name: "Offline use" }],
        };
      },
    });
    // Nothing started on the plan they were shown, so every part is the new ask's.
    expect(answers[1]?.started).toBe(true);
    expect(optionsOfParts(rows)).toEqual(["Coda", "Notion"]);
    expect(
      scripted.said.filter(({ body }) => body.startsWith("Here's my plan"))
    ).toHaveLength(1);
  }, 30_000);
});
