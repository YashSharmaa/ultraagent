/**
 * An option's worker of a planned comparison owes a row for each item it found before its
 * hand-back is taken (decision SXSY2-14), on real SQL through `finish_task`'s own execute: the cold
 * check of step y2 found the tables rested on a field a worker may leave out, so Otter's facts
 * stood while its tables said not found. Sent back once, naming each item owed; the second
 * hand-back is taken whatever it holds, and a hand-back with every row is taken at once. The
 * options are the acceptance run's (06, 2026-11-26); every fact, figure and page is made up.
 */
import { piecesText } from "@core/orchestration/job-words";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import type { workerReportSchema } from "@core/orchestration/report";
import { partsOfGrid } from "@core/research/grid/plan";
import type { ResearchGrid } from "@core/research/grid/plan";
import { costLedger } from "@db/schema/audit";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { evidenceOfTask, readTask, saveEvidence } from "@db/services/tasks";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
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
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the notes are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({ llm: {} }),
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { default: taskTools } = await import("@agent/tools/tasks");
const { partBriefs } = await import("@agent/lib/research/comparison");

/** Each option's brief as its worker reads it: the pieces worded from the deployed seeds (PRG297). */
const briefsOf = (grid: Parameters<typeof partBriefs>[0], assignment: string) =>
  partBriefs(grid, [
    { framed: framedFromModel(assignment), read: "start_task" },
  ]).map((brief) => piecesText(seedPrompts, brief));

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

const ask =
  "compare Granola, Otter and Fireflies for a 10-person startup: pricing per seat, and integrations with Slack and HubSpot";
const grid: ResearchGrid = {
  options: ["Granola", "Otter", "Fireflies"],
  items: [
    { name: "Pricing per seat", columns: [] },
    { name: "Integrations", columns: ["Slack", "HubSpot"] },
  ],
};

/**
 * Otter's worker, running, its brief carrying our mark of its share, with the pages it read; or,
 * `turnedAway`, with a search and every page it opened turned away (DDD8).
 */
async function otterWorker(
  name: string,
  stepsUsed = 0,
  turnedAway = false,
  /** How long it has before its deadline; its kind's whole time by default. */
  leftMs = workerKinds.research.deadlineMs
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `rows-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `rows-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-rows-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const spec = workerKinds.research;
  const rootId = randomUUID();
  const id = randomUUID();
  const shared = {
    rootId,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-rows-${name}`,
    kind: "research",
    label: "Notetaker deep dive",
    request: ask,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + leftMs),
    budgetMicros: 300_000,
  };
  await database.insert(backgroundTasks).values({
    ...shared,
    id: rootId,
    assignment: "Compare the three notetakers.",
    traceId: randomUUID().replaceAll("-", ""),
  });
  const [, brief = ""] = briefsOf(grid, "Compare the three notetakers.");
  await database.insert(backgroundTasks).values({
    ...shared,
    id,
    parentId: rootId,
    assignment: brief,
    status: "running",
    stepsUsed,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, {
    taskId: id,
    items: turnedAway
      ? [
          {
            id: "o-search",
            kind: "search" as const,
            source: "web_search",
            text: "Otter pricing: Otter Pro costs $16.99 per user per month.",
          },
          ...["o-price", "o-apps"].map((page) => ({
            id: `${page}-refused`,
            kind: "refused" as const,
            source: "web_fetch",
            url: `https://${page}.example/`,
            text: JSON.stringify({ site: page, why: "turned_away" }),
          })),
        ]
      : [
          ["o-price", "Otter Pro costs $16.99 per user per month."],
          ["o-apps", "Otter connects to Slack and HubSpot on Business."],
        ].map(([page = "", text = ""]) => ({
          id: page,
          kind: "page" as const,
          source: "web_fetch",
          url: `https://${page}.example/`,
          text,
        })),
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  return { row, auth: { current: taskWorkerAuth(row), initiator: null } };
}

const answerSchema = z.looseObject({
  received: z.boolean().optional(),
  note: z.string().optional(),
});

async function handBack(
  auth: Awaited<ReturnType<typeof otterWorker>>["auth"],
  report: z.input<typeof workerReportSchema>,
  callId: string
) {
  const tools = await evaluateDynamic(taskTools, dynamicContextFor({ auth }));
  return answerSchema.parse(
    await dynamicTool(tools, "finish_task").execute(
      report,
      toolContextFor({ auth, callId })
    )
  );
}

const claims = [
  { text: "Otter Pro costs $16.99 per user per month.", evidence: ["o-price"] },
  {
    text: "Otter connects to Slack and HubSpot on Business.",
    evidence: ["o-apps"],
  },
];

describe("an option's rows, owed before its hand-back is taken (SXSY2-14)", () => {
  it("sends a hand-back with no rows back once, naming each item, and takes the second", async () => {
    const { row, auth } = await otterWorker("none");
    expect(partsOfGrid(grid)[1]?.part).toBe(1);
    const first = await handBack(auth, { claims }, "f1");
    expect(first.received).toBe(false);
    expect(first.note).toContain(
      seedPrompts.text("note/research.rows-owed").text
    );
    expect(first.note).toContain("Item 1 of cover has no row that holds.");
    expect(first.note).toContain("Item 2 of cover has no row that holds.");
    expect((await readTask(database, row.id))?.report).toBe(null);
    // Once, never again: its second hand-back is taken whatever it holds.
    const second = await handBack(auth, { claims }, "f2");
    expect(second.received).toBe(true);
    expect((await readTask(database, row.id))?.report?.claims).toHaveLength(2);
    const asked = (await evidenceOfTask(database, row.id)).filter(
      ({ id }) => id === "finish-rows-asked"
    );
    expect(asked).toHaveLength(1);
  });

  it("sends back a row written rounded, which no page it read states", async () => {
    const { auth } = await otterWorker("rounded");
    const first = await handBack(
      auth,
      {
        claims,
        grid: [
          { item: 1, cells: ["About $17 a seat"], rests_on: [0] },
          { item: 2, cells: ["Yes", "Yes"], rests_on: [1] },
        ],
      },
      "f1"
    );
    expect(first.received).toBe(false);
    expect(first.note).toContain("Item 1 of cover has no row that holds.");
    expect(first.note).not.toContain("Item 2 of cover");
  });

  it("takes the hand-back as it is on the worker's last step, so a send-back never leaves it none", async () => {
    const { row, auth } = await otterWorker(
      "last-step",
      workerKinds.research.stepLimit - 1
    );
    const done = await handBack(auth, { claims }, "f1");
    expect(done.received).toBe(true);
    expect((await readTask(database, row.id))?.report?.claims).toHaveLength(2);
  });

  it("takes the hand-back as it is where the ledger, its last call included, leaves no room (LQC1)", async () => {
    // By its row, counted at its last step's gate, it has room for the send-back and its next
    // hand-back; by the cost ledger, which holds the call that made this hand-back and is what the
    // next step's gate reads, it is past its budget. Sent back, it would stop with nothing.
    const { row, auth } = await otterWorker("ledger-spent");
    await database.insert(costLedger).values({
      at: new Date(),
      traceId: row.traceId,
      market: "dev",
      port: "llm",
      adapter: "openai",
      kind: "model",
      costMicros: row.budgetMicros + 1,
    });
    const done = await handBack(auth, { claims }, "f1");
    expect(done.received).toBe(true);
    expect((await readTask(database, row.id))?.report?.claims).toHaveLength(2);
  });

  it("takes a hand-back with a row for each item that holds at once", async () => {
    const { row, auth } = await otterWorker("whole");
    const done = await handBack(
      auth,
      {
        claims,
        grid: [
          { item: 1, cells: ["$16.99 a user a month"], rests_on: [0] },
          { item: 2, cells: ["Yes", "Yes, on Business"], rests_on: [1] },
        ],
      },
      "f1"
    );
    expect(done.received).toBe(true);
    expect((await readTask(database, row.id))?.report?.grid).toHaveLength(2);
  });
});

describe("a worker every page of which turned the reader away (DDD8)", () => {
  const listed = [
    {
      text: "Otter Pro costs $16.99 per user per month.",
      evidence: ["o-search"],
    },
  ];

  it("is sent back once to read the same question elsewhere, before anything else is asked of it", async () => {
    const { row, auth } = await otterWorker("turned-away", 8, true);
    const first = await handBack(auth, { claims: listed }, "f1");
    expect(first.received).toBe(false);
    expect(first.note).toBe(
      seedPrompts.text("note/research.read-elsewhere").text
    );
    expect(first.note).toContain("Do not open those sites again.");
    // Once, never again: what it hands back next goes on as any hand-back does.
    const asked = (await evidenceOfTask(database, row.id)).filter(
      ({ id }) => id === "finish-elsewhere-asked"
    );
    expect(asked).toHaveLength(1);
    const second = await handBack(auth, { claims: listed }, "f2");
    expect(second.note ?? "").not.toBe(
      seedPrompts.text("note/research.read-elsewhere").text
    );
  });

  it("is taken as it is where the ledger, its hand-back's own call included, leaves no room to read elsewhere (LQC1)", async () => {
    const { row, auth } = await otterWorker("turned-away-ledger", 8, true);
    await database.insert(costLedger).values({
      at: new Date(),
      traceId: row.traceId,
      market: "dev",
      port: "llm",
      adapter: "openai",
      kind: "model",
      costMicros: row.budgetMicros + 1,
    });
    const done = await handBack(auth, { claims: listed }, "f1");
    expect(done.note ?? "").not.toBe(
      seedPrompts.text("note/research.read-elsewhere").text
    );
  });

  it("is taken as it is with no room left to read elsewhere, so a send-back never leaves it none", async () => {
    const { auth } = await otterWorker(
      "turned-away-late",
      workerKinds.research.stepLimit - 2,
      true
    );
    const done = await handBack(auth, { claims: listed }, "f1");
    expect(done.note ?? "").not.toBe(
      seedPrompts.text("note/research.read-elsewhere").text
    );
  });
});

describe("every send-back reads the deadline as the retry does (JN4)", () => {
  // A minute left: past the wrap-up and one step on the research route (20 s and 120 s), so the
  // next step could not run and end before the job's deadline, and its hand-back would be lost.
  const late = 60_000;

  it("takes an option's hand-back with no rows as it is", async () => {
    const { row, auth } = await otterWorker("rows-deadline", 0, false, late);
    const done = await handBack(auth, { claims }, "f1");
    expect(done.received).toBe(true);
    expect((await readTask(database, row.id))?.report?.claims).toHaveLength(2);
  });

  it("takes a hand-back turned away everywhere as it is, never sent to read elsewhere", async () => {
    const { auth } = await otterWorker("elsewhere-deadline", 8, true, late);
    const done = await handBack(
      auth,
      {
        claims: [
          {
            text: "Otter Pro costs $16.99 per user per month.",
            evidence: ["o-search"],
          },
        ],
      },
      "f1"
    );
    expect(done.note ?? "").not.toBe(
      seedPrompts.text("note/research.read-elsewhere").text
    );
  });

  it("still sends back with time for a step and its wrap-up", async () => {
    const { auth } = await otterWorker("rows-in-time", 0, false, 150_000);
    const first = await handBack(auth, { claims }, "f1");
    expect(first.received).toBe(false);
  });
});
