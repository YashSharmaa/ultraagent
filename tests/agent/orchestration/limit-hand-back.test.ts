/**
 * A stop on a limit still answers from what it read (OJ-3), on real SQL through the job's real
 * delivery. Two research jobs once read pages, spent past their budget and said only "I hit my
 * limit ... nothing I can stand behind" (S06, S19), where a best sourced line was owed. A research or browse worker that stopped on a limit with pages read and
 * nothing handed back gets one hand-back call on the coordinator route over its own pages; the judge
 * reads its claims like any report, and what it keeps leads the answer. With nothing kept, or no
 * page read, the ending is the K12 line as before. The models and the judge are scripted. Made-up
 * subjects, another script than the scenarios'.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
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
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import type { CompleteRequest, DecideRequest } from "@core/ports/llm";
import { workerKinds } from "@core/orchestration/kinds";
import { spendWindowStart } from "@core/telemetry/spend";
import * as Database from "@db";
import { costSpendWindows } from "@db/schema/audit";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveEvidence } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";

/** What the run hears and does, and the plane it reads. */
interface Heard {
  readonly results: string[];
  readonly calls: { readonly route: string; readonly tools: number }[];
  keeps: number[];
  hold: boolean;
  plane: ControlPlane | undefined;
  /** The hand-back's first claim opens with a tag the worker put on it (DDD4, CNX9). */
  tagged: boolean;
  /** The decision layer answers nothing: no read of the job gets a steering verdict (RSA91). */
  layerDown: boolean;
}

const out = vi.hoisted((): Heard => ({
  results: new Array<string>(),
  calls: new Array<{ readonly route: string; readonly tools: number }>(),
  /** What the judge keeps of the hand-back's claims, by their place. */
  keeps: new Array<number>(),
  /** A person's quiet holds the next send, as it does at night: nothing goes, it is tried later. */
  hold: false,
  /** The plane the run reads, where a test gives the market a limit of its own. */
  plane: undefined,
  tagged: false,
  layerDown: false,
}));
// The decision layer's reading of a worker's tags, as `tagReading` gives it: a claim that opens
// with "Decision input (inference):" read clearly as the worker's own judgement (DDD4).
vi.mock("@agent/lib/orchestration/lead-readings", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tagReading: async (
    _task: TaskRow,
    claims: readonly { readonly text: string }[]
  ) =>
    new Map(
      claims.flatMap(({ text }, at) =>
        text.startsWith("Decision input (inference):")
          ? [[at, "own_read" as const]]
          : []
      )
    ),
}));

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { text: string }) => {
    if (out.hold) return { action: "hold", until: Date.now() - 1 };
    out.results.push(input.text);
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/results", () => ({
  prepareResultFile: async () => undefined,
  resultFileLine: () => undefined,
  // No file carries the words here (OF1).
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  resultFileCarrier: async () => undefined,
  // No picture is left to go, and nothing was listed to preview (CBK12).
  picturesToGo: async () => false,
  stillToGo: async () => [],
  previewOfJob: async () => ({ listed: [], main: undefined }),
  sendResultFiles: async () => undefined,
}));
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: {
    readonly claims: readonly { text: string; evidence: string[] }[];
  }) => {
    const kept = input.claims.filter((_, at) => out.keeps.includes(at));
    return kept.length === 0
      ? { action: "honest", verdict: "fail" }
      : {
          action: "deliver",
          verdict: "partial",
          kept,
          hedged: [],
          droppedCount: input.claims.length - kept.length,
          marked: false,
          incomplete: false,
        };
  },
}));
vi.mock("@compose/production", async () => ({
  productionComposition: {
    // The registry the exit check words its questions from, and a decision layer that answers
    // (RSA91): with neither, every read has no steering verdict and the closed side holds the gap,
    // which is not what these cases are about.
    prompts: (await import("@tests/helpers/prompts")).seedRegistry,
    // The day a person spends within, as the meter holds them (PRG212): the market's here.
    spendFor: (market: string) =>
      (out.plane ?? controlPlane).markets[market]?.spend,
    source: {
      effective: async () => ({ plane: out.plane ?? controlPlane }),
    },
    meter: { flush: async () => undefined },
    stackFor: () => ({
      blob: { get: async () => undefined },
      llm: {
        // Each read's steering question, as a careful reader answers these ordinary pages: no.
        decide: async (request: DecideRequest) => {
          if (out.layerDown) throw new Error("the decision layer is down");
          return {
            answers: request.questions.map((question) => ({
              id: question.id,
              value: false,
              probability: 0.03,
            })),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          };
        },
        complete: async (request: CompleteRequest) => {
          out.calls.push({
            route: request.route,
            tools: request.tools?.length ?? 0,
          });
          if (request.route === "coordinator") {
            return {
              text: "",
              finishReason: "tool_calls",
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
              toolCalls: [
                {
                  id: "call-1",
                  name: "finish_task",
                  input: {
                    claims: [
                      {
                        text: `${out.tagged ? "Decision input (inference): " : ""}The Portland permit office charges a $120 filing fee for a home-studio permit.`,
                        evidence: ["epage1"],
                      },
                      {
                        text: "Approval usually takes 10 working days.",
                        evidence: ["epage2"],
                      },
                    ],
                    could_not_check: ["Whether a zoning letter is needed"],
                  },
                },
              ],
            };
          }
          return {
            text: "",
            finishReason: "stop",
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            toolCalls: [],
          };
        },
      },
    }),
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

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
  out.results.length = 0;
  out.calls.length = 0;
  out.keeps = [0, 1];
  out.hold = false;
  out.tagged = false;
  out.layerDown = false;
});

type Item = Parameters<typeof saveEvidence>[1]["items"][number];

const page = (id: string, url: string, text: string): Item => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text,
});

const pages = [
  page(
    "epage1",
    "https://www.cityhall.example/permits/home-studio",
    "Home studio permits. Filing fee: $120. Apply online with a floor plan."
  ),
  page(
    "epage2",
    "https://www.cityhall.example/permits/timelines",
    "Most home occupation permits are approved within 10 working days."
  ),
  page(
    "epage3",
    "https://www.makersguild.example/blog/permits",
    "Our members share what the permit process was like for them."
  ),
];

/** A worker of this kind that stopped on its budget, having read these pages, and its answer. */
async function stoppedOnBudget(
  name: string,
  kind: "research" | "browser",
  request: string,
  items: readonly Item[],
  sourcesRead: number,
  /** What the current tree had already done to the row before this run, if anything. */
  before?: (id: string) => Promise<void>
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `limit-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `limit-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-limit-${name}`,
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
    originTurnKey: `turn-limit-${name}`,
    kind,
    label: "Home studio permit",
    request,
    assignment: request,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    sourcesRead,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, { taskId: id, items: [...items] });
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  await moveTask(database, {
    taskId: id,
    to: "failed",
    now,
    stopReason: "budget",
  });
  await before?.(id);
  await deliverIfFinished(id);
  return { said: out.results.at(-1) ?? "", row: await readTask(database, id) };
}

const coordinatorCalls = () =>
  out.calls.filter(({ route }) => route === "coordinator");

describe("a worker stopped on its limit with pages read (OJ-3)", () => {
  it("answers from them: one hand-back call, and what the judge kept leads", async () => {
    const { said, row } = await stoppedOnBudget(
      "english",
      "research",
      "What does a home-studio permit cost in Portland and how long does it take?",
      pages,
      3
    );
    expect(coordinatorCalls()).toHaveLength(1);
    expect(coordinatorCalls()[0]?.tools).toBe(1);
    expect(said).toContain("$120 filing fee");
    expect(said).toContain("10 working days");
    expect(said).not.toContain("nothing I can stand behind");
    // Row ANA1: what it had so far is said, with one clause that it stopped early.
    expect(said.match(/I had to stop early/gu) ?? []).toHaveLength(1);
    // Every read has a clean verdict: its gap is said as before (RSA91, verify, don't cut).
    expect(said).toMatch(/zoning letter/iu);
    expect(row?.status).toBe("failed");
    // A model wrote these at the limit, past the figure rule: none is kept plainly, each is said
    // with its marker (sc-fix, live on main before).
    expect(said).toContain(
      "I couldn't double-check this a second way, so take it as my best reading."
    );
  }, 30_000);

  // RSA91: no verdict is never a clean verdict. With the decision layer down no read has one, so
  // the worker's gap, which no read supports by code, is held, and the person hears that the
  // checking could not be done.
  it("with the decision layer down, holds its gap and says the checking could not be done", async () => {
    out.layerDown = true;
    const { said } = await stoppedOnBudget(
      "layer-down",
      "research",
      "What does a home-studio permit cost in Portland and how long does it take?",
      pages,
      3
    );
    expect(said).toContain("$120 filing fee");
    expect(said).not.toMatch(/zoning/iu);
    expect(said).toContain(
      "I couldn't double-check this against its sources, so treat it as unverified."
    );
  }, 30_000);

  it("does the same for a browse job, asked in Hindi in Devanagari", async () => {
    out.keeps = [0];
    const { said } = await stoppedOnBudget(
      "hindi",
      "browser",
      "पोर्टलैंड में होम-स्टूडियो परमिट की फ़ीस कितनी है?",
      pages,
      2
    );
    expect(coordinatorCalls()).toHaveLength(1);
    expect(said).toContain("$120 filing fee");
  }, 30_000);

  it("keeps today's line when the judge keeps none of it", async () => {
    out.keeps = [];
    const { said, row } = await stoppedOnBudget(
      "none-kept",
      "research",
      "What does a home-studio permit cost in Portland?",
      pages,
      3
    );
    expect(coordinatorCalls()).toHaveLength(1);
    expect(row?.status).toBe("failed");
    expect(said).not.toContain("$120 filing fee");
    expect(said).toContain("nothing I can stand behind");
  }, 30_000);

  it("never says a tag the worker put on its own claim: said as ours, as a finished worker's is (DDD4, CNX9)", async () => {
    out.tagged = true;
    const { said } = await stoppedOnBudget(
      "tagged",
      "research",
      "What does a home-studio permit cost in Portland?",
      pages,
      3
    );
    expect(said).not.toContain("Decision input");
    expect(said).toContain(
      "My read: The Portland permit office charges a $120 filing fee"
    );
  }, 30_000);

  it("makes no call when it read no page", async () => {
    await stoppedOnBudget(
      "nothing-read",
      "research",
      "What does a home-studio permit cost in Portland?",
      [],
      0
    );
    expect(coordinatorCalls()).toHaveLength(0);
  }, 30_000);
});

describe("rows already kept (OJ-3's first run)", () => {
  it("leaves a stopped job the current tree already delivered as it was: no call, nothing written", async () => {
    // Planted as the current tree leaves it: failed on its budget, pages read, nothing judged,
    // and its K12 line already sent, so the tree carries its delivery time.
    const { row } = await stoppedOnBudget(
      "already-delivered",
      "research",
      "What does a home-studio permit cost in Portland?",
      pages,
      3,
      async (id) => {
        await database
          .update(backgroundTasks)
          .set({ deliveredAt: new Date() })
          .where(eq(backgroundTasks.id, id));
      }
    );
    // The first run's count on such a row: zero calls, zero sends, zero rows written.
    expect(coordinatorCalls()).toHaveLength(0);
    expect(out.results).toHaveLength(0);
    expect(row?.judged).toBeNull();
    expect(row?.status).toBe("failed");
  }, 30_000);

  it("makes its one call once: a send held for later answers from what it kept, with no second call", async () => {
    out.hold = true;
    const { said, row } = await stoppedOnBudget(
      "held-then-sent",
      "research",
      "How long does a home-studio permit take in Portland?",
      pages,
      3
    );
    expect(said).toBe("");
    expect(coordinatorCalls()).toHaveLength(1);
    expect(row?.deliveredAt).toBeNull();
    out.hold = false;
    await deliverIfFinished(row?.id ?? "");
    expect(coordinatorCalls()).toHaveLength(1);
    expect(out.results.at(-1)).toContain("10 working days");
  }, 30_000);
});

describe("the one hand-back stays one, and inside their limit (OX11)", () => {
  it("is made once even where the judge kept nothing and the send is tried again", async () => {
    out.keeps = [];
    out.hold = true;
    const { row } = await stoppedOnBudget(
      "none-kept-held",
      "research",
      "¿Cuánto cuesta el permiso de estudio en casa en Portland?",
      pages,
      3
    );
    expect(coordinatorCalls()).toHaveLength(1);
    out.hold = false;
    await deliverIfFinished(row?.id ?? "");
    expect(coordinatorCalls()).toHaveLength(1);
    expect(out.results.at(-1)).toContain("nothing I can stand behind");
  }, 30_000);

  it("is not made where their limit has no room left for it, and the ending is as before", async () => {
    const dev = controlPlane.markets.dev;
    if (!dev) throw new Error("No dev market.");
    out.plane = {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        dev: {
          ...dev,
          spend: {
            ceilingMicros: 1_000_000,
            window: "day",
            degradeAt: 0.8,
            degradeRoutes: {},
            unknownCallMicros: 1000,
            internalCeilingMicros: 1_000_000,
          },
        },
      },
    };
    const windowStart = new Date(spendWindowStart(Date.now(), "day"));
    await database
      .insert(costSpendWindows)
      .values({
        subjectRef: "h",
        market: "dev",
        windowStart,
        knownMicros: 990_000,
      })
      .onConflictDoUpdate({
        target: [
          costSpendWindows.subjectRef,
          costSpendWindows.market,
          costSpendWindows.windowStart,
        ],
        set: { knownMicros: 990_000 },
      });
    try {
      const { said } = await stoppedOnBudget(
        "at-their-limit",
        "browser",
        "नाशिक में घर से स्टूडियो चलाने का परमिट कितने का है?",
        pages,
        3
      );
      expect(coordinatorCalls()).toHaveLength(0);
      expect(said).toContain("nothing I can stand behind");
    } finally {
      out.plane = undefined;
      await database
        .delete(costSpendWindows)
        .where(eq(costSpendWindows.subjectRef, "h"));
    }
  }, 30_000);
});
