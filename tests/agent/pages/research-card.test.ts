/**
 * A research answer is its words first, then its page as one card with no pictures of its content
 * (W24, ruling R5): the founders' LLC research went as a card, three pictures of the page and then
 * the words. A code job's proof page now goes the same way (OS-2, ruling E3): after its words, as
 * its one card. Every other page keeps its pictures (PR2). Drawn by a stand-in renderer; the page's pieces, packing and sending are the
 * product's own, and the job's hand-back runs on real SQL. Made-up page and job.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import plane from "@config/control-plane";
import * as Database from "@db";
import { assemblePage } from "@core/pages/assemble";
import { pageInputSchema } from "@core/pages/model";
import { workerKinds } from "@core/orchestration/kinds";
import type { TaskKind } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveEvidence } from "@db/services/tasks";
import type { sendResultFiles } from "@agent/lib/documents/results";

const out = vi.hoisted(() => {
  const sent: string[] = [];
  const order: string[] = [];
  const pageSends: (boolean | undefined)[] = [];
  return { sent, order, pageSends };
});

vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { readonly body: string }) => {
    out.sent.push(input.body);
    return "landed";
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    readonly text: string;
    readonly beforeText?: () => Promise<void>;
  }) => {
    await input.beforeText?.();
    out.order.push("words");
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/results", () => ({
  prepareResultFile: async () => ({ row: { kind: "page" }, url: "" }),
  resultFileLine: () => undefined,
  // No file carries the words here (OF1).
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  resultFileCarrier: async () => undefined,
  // No picture is left to go, and nothing was listed to preview (CBK12).
  picturesToGo: async () => false,
  stillToGo: async () => [],
  previewOfJob: async () => ({ listed: [], main: undefined }),
  sendResultFiles: async (
    ...[, only, , options]: Parameters<typeof sendResultFiles>
  ) => {
    out.order.push(
      `files:${only ?? "all"}${options?.pages === undefined ? "" : `:${options.pages}`}`
    );
    if (options?.pages !== "skip" && only === "images") {
      out.pageSends.push(options?.contentPictures);
    }
  },
}));
vi.mock("@compose/production", async () => {
  const { default: control } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane: control }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async () => undefined },
        llm: { complete: async () => ({ text: "" }) },
      }),
    },
  };
});

const { sendPage } = await import("@agent/lib/pages/send");
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.sent.length = 0;
  out.order.length = 0;
  out.pageSends.length = 0;
});

const page = assemblePage(
  pageInputSchema.parse({
    kind: "report",
    title: "Cheapest way to set up a company",
    summary: "Three routes, compared on fees and filings.",
    sections: [
      {
        heading: "Routes",
        blocks: [
          {
            type: "list",
            items: [
              "Route one costs 50 to file.",
              "Route two costs 100 to file.",
              "Route three costs 300 to file.",
            ],
          },
        ],
      },
      {
        heading: "Filings",
        blocks: [{ type: "text", text: "Each files a yearly report." }],
      },
    ],
  }),
  {
    checkedAt: Date.parse("2026-11-15T09:00:00Z"),
    until: Date.parse("2026-11-22T09:00:00Z"),
    madeBy: "made by Testbot, an AI agent",
    seen: new Map(),
    leftOff: { email: "[email left off]", number: "[number left off]" },
  }
);

/** Every piece 600 CSS pixels tall, so the page takes more than one picture. */
const stack = {
  browser: {
    renderCard: async (request: { readonly html: string }) => {
      const pieces = Math.max(1, request.html.split('class="unit').length - 1);
      return {
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: "image/png" as const,
        width: 780,
        height: pieces * 600 * 2,
      };
    },
  },
  channel: {
    capabilities: async () => {
      throw new Error("unread");
    },
  },
};

const send = (contentPictures?: boolean) =>
  sendPage({
    // SAFETY: sending a page reaches only its renderer and the channel, the two ports given here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two ports a page uses.
    stack: stack as never,
    ctl: { market: "in", signal: AbortSignal.timeout(10_000) },
    plane,
    page,
    conversationId: "conversation-w24",
    conversation: { channel: "telegram", conversationId: "1" },
    market: "in",
    subjectHash: "subject-w24",
    key: `page-w24-${String(contentPictures)}`,
    contentPictures,
  });

describe("a page's send (W24)", () => {
  it("as a research answer's page: one card and no pictures of its content", async () => {
    const sent = await send(false);
    expect(sent.sent).toBe(true);
    expect(sent.pictures).toBe(0);
    expect(out.sent).toHaveLength(1);
    expect(out.sent[0]).toBe("[a page: Cheapest way to set up a company]");
  });

  it("any other page still goes with pictures of what is on it (PR2)", async () => {
    const sent = await send();
    expect(sent.sent).toBe(true);
    expect(sent.pictures).toBeGreaterThanOrEqual(1);
    expect(out.sent.length).toBeGreaterThanOrEqual(2);
  });
});

async function finishedJob(name: string, kind: TaskKind) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `person-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `person-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds[kind];
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind,
    label: "a company abroad",
    request: "What's the cheapest way to set up a company abroad?",
    assignment: "What's the cheapest way to set up a company abroad?",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, {
    taskId: id,
    items: [
      {
        id: "e1",
        kind: "page",
        source: "web_fetch",
        url: "https://filings.example/fees",
        text: "Fees\nRoute one costs 50 to file.",
      },
    ],
  });
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  await moveTask(database, { taskId: id, to: "judging", now });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now,
    verdict: "pass",
    judged: {
      kept: [{ text: "Route one costs 50 to file.", evidence: ["e1"] }],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  await deliverIfFinished(row.rootId);
}

describe("a research answer's order (W24)", () => {
  it("goes as its words first, then its page as one card with no content pictures; its photos still lead", async () => {
    await finishedJob("research-order", "research");
    expect(out.order).toEqual([
      "files:images:skip",
      "words",
      "files:images:only",
      "files:documents",
    ]);
    expect(out.pageSends).toEqual([false]);
  });

  it("a code job's proof page goes after its words too, as its one card (OS-2)", async () => {
    await finishedJob("code-order", "code");
    expect(out.order.indexOf("words")).toBeGreaterThanOrEqual(0);
    expect(out.order.indexOf("words")).toBeLessThan(
      out.order.indexOf("files:images:only")
    );
    expect(out.order).not.toContain("files:images");
    expect(out.pageSends).toEqual([false]);
  });

  // The round-2 diagnosis's x3 fold-in (SXSF-7): every other kind's page went ahead of its words as
  // its card and pictures of its content, and the acceptance run's meeting prep (58) said the same
  // text four ways. Each kind's page now goes after its words, as one card, its photos first.
  it.each(["browser", "connector", "shopping", "flight"] as const)(
    "a %s job's page goes after its words too, as one card with no content pictures",
    async (kind) => {
      await finishedJob(`${kind}-order`, kind);
      expect(out.order.indexOf("words")).toBeGreaterThanOrEqual(0);
      expect(out.order.slice(0, out.order.indexOf("words"))).toEqual([
        "files:images:skip",
      ]);
      expect(out.order.indexOf("words")).toBeLessThan(
        out.order.indexOf("files:images:only")
      );
      expect(out.order).not.toContain("files:images");
      expect(out.pageSends).toEqual([false]);
    }
  );
});
