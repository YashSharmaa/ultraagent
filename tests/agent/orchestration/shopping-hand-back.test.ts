/**
 * A shopping answer always carries a store's photo, and a shopping job stopped on a limit still
 * sends what it found, on real SQL (decisions SC10 to SC12). The worker's own tools run for real
 * against a fake stack: made-up store pages, made-up picture bytes, a fake card renderer and an
 * in-memory blob store. Made-up people and stores.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import { seedRegistry } from "@tests/helpers/prompts";
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import type { ConversationRef, Outcome } from "@core/ports/channel";
import type { PageMedia } from "@core/ports/page-media";
import { costLedger } from "@db/schema/audit";
import { backgroundTasks, taskEvidence } from "@db/schema/tasks";
import { unsentFilesOfTasks } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  evidenceOfTask,
  moveTask,
  readTask,
  saveEvidence,
} from "@db/services/tasks";
import {
  taskWorkerAuth,
  taskWorkerIdentity,
} from "@agent/lib/orchestration/identity";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";
import { wordsShownIn } from "@core/turn/style-guard";
import { toolContextFor } from "@tests/helpers/tool-context";
import type { SessionContext } from "eve/context";
import { z } from "zod";
import type { ReadRequest } from "@core/research/read-set";
import type { workerReportSchema } from "@core/orchestration/report";
import type { ReportOptionsInput } from "@agent/lib/cards/report";
import type { OpenOffer } from "@core/turn/offer";

type SessionAuth = SessionContext["session"]["auth"];

interface Delivered {
  readonly text: string;
  readonly picturesFirst: boolean;
  /** The bubbles, when code settled them (SH1). */
  readonly bubbles?: readonly string[] | undefined;
  /** What the last bubble offers, kept as data so a yes runs it (CC1). */
  readonly offer?: OpenOffer | undefined;
  /** What the founders' shape left for the card or "the rest" (FRS1). */
  readonly overflow?: string | undefined;
}

const out = vi.hoisted(() => {
  const results: Delivered[] = [];
  const files: string[] = [];
  const order: string[] = [];
  return {
    results,
    files,
    order,
    photoPages: new Set<string>(),
    // The decision layer's chance that the part "Want the rest?" would hold back was asked for
    // (QY4): fine print and gaps are extra detail unless a case says otherwise.
    restAsked: 0.1,
  };
});
const blobs = vi.hoisted(() => new Map<string, Uint8Array>());

const stores = [
  {
    url: "https://cots.example/wooden-cot",
    name: "Cuddle Up Wooden Cot",
    store: "cots.example",
    price: "₹12,999",
    amount: 12_999,
  },
  {
    url: "https://babies.example/comfy-crib",
    name: "Comfy Baby Crib",
    store: "babies.example",
    price: "₹8,999",
    amount: 8999,
  },
  {
    url: "https://babies.example/wooden-cradle",
    name: "Wooden Cradle",
    store: "babies.example",
    price: "₹14,500",
    amount: 14_500,
  },
] as const;

function mediaOf(url: string): PageMedia | undefined {
  const page = stores.find((item) => item.url === url);
  if (!page) return undefined;
  // Only a page this test says has a photo is about one product with its own picture.
  return out.photoPages.has(url)
    ? {
        kind: "product",
        url,
        name: page.name,
        about: "one",
        store: page.store,
        price: { amount: page.amount, currency: "INR" },
        images: [`https://img.${page.store}/photo.jpg`],
        logos: [],
      }
    : { kind: "page", url, images: [], logos: [] };
}

vi.mock("eve/tools", async (original) =>
  (await import("@tests/helpers/dynamic")).withEvaluableDynamic(
    await original<never>()
  )
);
vi.mock("@agent/lib/messaging/taint", async (original) => ({
  ...(await original<object>()),
  mayFollowRedirect: () => true,
  notePageRead: async () => undefined,
}));
vi.mock("@agent/lib/orchestration/worker", async (original) => ({
  ...(await original<object>()),
  workerReadTarget: async (_auth: SessionAuth, request: ReadRequest) => ({
    go: true,
    url: request.url,
    depth: 0,
  }),
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    text: string;
    beforeText?: () => Promise<void>;
    bubbles?: readonly string[];
    offer?: OpenOffer;
    overflow?: string;
    carrier?: {
      readonly mediaType: string;
      readonly send: (
        words: string,
        conversation: ConversationRef
      ) => Promise<Outcome>;
    };
  }) => {
    // Where one reply holds, the card carries the words as its caption (CBK3): the pictures still
    // lead them, in that one message, as `deliver` sends it.
    const carried = input.carrier?.mediaType.startsWith("image/") === true;
    out.results.push({
      text: input.text,
      picturesFirst: input.beforeText !== undefined || carried,
      bubbles: input.bubbles,
      offer: input.offer,
      overflow: input.overflow,
    });
    if (input.beforeText) await input.beforeText();
    if (carried) {
      await input.carrier?.send(input.text, {
        channel: "telegram",
        conversationId: "shopping-thread",
      });
    }
    out.order.push("words");
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/files", async (original) => ({
  ...(await original<object>()),
  // As the real one does once a file lands: it is marked sent, so it never goes twice.
  sendMadeFile: async (input: {
    file: { name: string };
    kept?: { row: { id: string } };
  }) => {
    out.files.push(input.file.name);
    out.order.push(input.file.name);
    if (input.kept) {
      const { db } = await import("@db");
      const { markMadeFileSent } = await import("@db/services/files");
      await markMadeFileSent(db, input.kept.row.id, new Date());
    }
    return { mode: "native" as const, id: input.file.name };
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async (key: string) => blobs.get(key) },
        llm: {
          decide: async (request: {
            readonly questions: readonly { readonly id: string }[];
          }) => ({
            answers: request.questions.some(
              ({ id }) => id === "cut_part_was_asked_for"
            )
              ? [
                  {
                    id: "cut_part_was_asked_for",
                    value: out.restAsked >= 0.5,
                    probability: out.restAsked,
                  },
                ]
              : [],
          }),
        },
      }),
    },
  };
});
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({
    stack: {
      pageRead: {
        read: async ({ url }: { url: string }) => ({
          url,
          title: "A store page",
          text: "",
          media: mediaOf(url),
        }),
        fetchPicture: async ({ url }: { url: string }) => ({
          url,
          mediaType: "image/png",
          bytes: new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
          ]),
        }),
      },
      media: {
        normalizeImage: async () => ({
          bytes: new Uint8Array([9, 9, 9]),
          mediaType: "image/png",
          width: 640,
          height: 640,
          droppedFrames: 0,
        }),
        rasterizeSvg: async () => ({
          bytes: new Uint8Array([7]),
          mediaType: "image/png",
        }),
      },
      browser: {
        renderCard: async () => ({
          bytes: new Uint8Array([5, 5, 5]),
          mediaType: "image/png",
        }),
      },
      blob: {
        put: async (key: string, bytes: Uint8Array) =>
          void blobs.set(key, bytes),
        get: async (key: string) => blobs.get(key),
        delete: async (key: string) => void blobs.delete(key),
      },
    },
    ctl: () => ({ market: "dev", signal: new AbortController().signal }),
    routing: { market: "dev" },
  }),
}));

const client = new PGlite();
const database = drizzle(client);

const { default: cardTools } = await import("@agent/tools/cards");
const { default: taskTools } = await import("@agent/tools/tasks");
const { stopWorker } = await import("@agent/lib/orchestration/outcome");
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const { beforeWorkerStep } = await import("@agent/lib/orchestration/worker");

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
  out.files.length = 0;
  out.order.length = 0;
  out.photoPages = new Set(stores.map(({ url }) => url));
  out.restAsked = 0.1;
});

/** A shopping job for a made-up person, with the store pages it read written down as web_fetch does. */
async function shoppingJob(name: string, budgetMicros?: number) {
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
  const spec = workerKinds.shopping;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind: "shopping",
    // Its worker is running: a worker's writes land only while its try holds the task (PJ).
    status: "running",
    label: "a baby cot",
    request: "I want a baby cot",
    assignment: "find baby cots",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: budgetMicros ?? spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, {
    taskId: id,
    items: stores.map((page, at) => ({
      id: `epage${String(at)}`,
      kind: "page" as const,
      source: "web_fetch",
      url: page.url,
      text: `${page.name} | Buy online\n${page.price}\nIn stock`,
    })),
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  return { row, auth: { current: taskWorkerAuth(row), initiator: null } };
}

type Auth = Awaited<ReturnType<typeof shoppingJob>>["auth"];

/** What the tools here answer, read as the model would read it. */
const answerSchema = z.looseObject({
  received: z.boolean().optional(),
  note: z.string().optional(),
  kept: z.union([z.number(), z.boolean()]).optional(),
  card: z.string().optional(),
});

/** The input of each tool used here, as its own schema has it. */
type ToolInput =
  | ReportOptionsInput
  | { readonly url: string }
  | z.input<typeof workerReportSchema>;

async function runTool(
  auth: Auth,
  name: "report_options" | "show_photo" | "finish_task",
  input: ToolInput,
  callId: string
) {
  const set = name === "finish_task" ? taskTools : cardTools;
  const tools = await evaluateDynamic(set, dynamicContextFor({ auth }));
  return answerSchema.parse(
    await dynamicTool(tools, name).execute(
      input,
      toolContextFor({ auth, callId })
    )
  );
}

async function makeCard(auth: Auth) {
  const reported = await runTool(
    auth,
    "report_options",
    {
      kind: "product",
      heading: "Baby cots",
      // Best first: the crib is the pick.
      options: [stores[1], stores[0], stores[2]].map((page) => ({
        evidence_id: `epage${String(stores.indexOf(page))}`,
        title: page.name,
        supplier: page.store,
        price_shown: page.price,
        currency: "INR",
        delivery_shown: "In stock",
      })),
    },
    `card-${randomUUID()}`
  );
  expect(reported.kept).toBe(3);
  expect(reported.card).toBe("kept");
}

const report = {
  claims: [{ text: "Three cots compared across two stores.", evidence: [] }],
};

describe("a shopping hand-back carries a store's photo (SC10)", () => {
  it("a card and no photo: finish_task makes the top pick's photo itself and takes the hand-back", async () => {
    const { row, auth } = await shoppingJob("photo-made");
    await makeCard(auth);
    const done = await runTool(auth, "finish_task", report, "f1");
    expect(done.received).toBe(true);
    const files = await unsentFilesOfTasks(database, [row.id]);
    // The store's photo is our link card now (CD1), with where it opens kept beside it (CD5).
    expect(files.map((file) => file.name)).toEqual(["options.png", "card.png"]);
    // The photo is the top pick's, captioned from its own page.
    expect(files[1]?.title).toContain("Comfy Baby Crib");
    expect(files[1]?.page?.sources[0]?.title).toMatch(/^Open on \S+$/u);
    const evidence = await evidenceOfTask(database, row.id);
    expect(
      evidence.filter(({ source }) => source === "show_photo")
    ).toHaveLength(1);
  });

  it("with no photo to be had, it is sent back once for one, and the second hand-back is taken", async () => {
    const { row, auth } = await shoppingJob("photo-asked");
    out.photoPages = new Set();
    await makeCard(auth);
    const first = await runTool(auth, "finish_task", report, "f1");
    expect(first.received).toBe(false);
    expect(first.note).toMatch(/show_photo/u);
    const second = await runTool(auth, "finish_task", report, "f2");
    expect(second.received).toBe(true);
    expect((await readTask(database, row.id))?.report).toBeTruthy();
  });

  it("a worker sent back for its card is never sent back again for the photo", async () => {
    const { auth } = await shoppingJob("card-asked");
    out.photoPages = new Set();
    const first = await runTool(auth, "finish_task", report, "f1");
    expect(first.received).toBe(false);
    expect(first.note).toMatch(/report_options/u);
    await makeCard(auth);
    const second = await runTool(auth, "finish_task", report, "f2");
    expect(second.received).toBe(true);
  });
});

describe("a worker near its budget is left its whole hand-back, as its record says (SC11)", () => {
  async function stepAfterOne(name: string, withCard: boolean) {
    const { row, auth } = await shoppingJob(name, 100_000);
    if (withCard) await makeCard(auth);
    // One call made already, at 25k with its searches, by a worker that holds the job: a job
    // back in the queue stops its worker at the next step (decision ER5).
    await database
      .update(backgroundTasks)
      .set({ stepsUsed: 1, status: "running" })
      .where(eq(backgroundTasks.id, row.id));
    await database.insert(costLedger).values({
      at: new Date(),
      traceId: row.traceId,
      market: "dev",
      port: "llm",
      adapter: "fake",
      kind: "completion",
      costMicros: 25_000,
    });
    const identity = taskWorkerIdentity(auth);
    if (!identity) throw new Error("no worker");
    return beforeWorkerStep(identity);
  }

  it("with nothing handed back, 25k spent and 25k a step reaches 100k in three: the hand-back tools alone", async () => {
    const step = await stepAfterOne("near-nothing", false);
    expect(step.stepTools?.toSorted()).toEqual([
      "finish_task",
      "report_options",
      "show_photo",
    ]);
    // Every tool stays on the wire, so the step's cached prefix holds (LQC4).
    expect(step.onlyTools).toEqual(
      expect.arrayContaining(["web_search", "web_fetch", "finish_task"])
    );
  });

  it("with the card made, two calls are owed, so it works on", async () => {
    const step = await stepAfterOne("near-carded", true);
    expect(step.onlyTools).toEqual(
      expect.arrayContaining(["web_search", "web_fetch", "finish_task"])
    );
    expect(step.stepTools).toBeUndefined();
  });
});

describe("a shopping job stopped on a limit sends what it found (SC12)", () => {
  it("its card and photo go first, then a line that says it stopped, and the offer", async () => {
    const { row, auth } = await shoppingJob("stopped-carded");
    await makeCard(auth);
    await runTool(auth, "show_photo", { url: stores[1].url }, "p1");
    await stopWorker(row, "failed", "budget");
    expect(out.results).toHaveLength(1);
    const [result] = out.results;
    expect(result?.picturesFirst).toBe(true);
    // One reply holds: the card shows the store's photo on its row, so the photo is no message
    // of its own (CBK3).
    expect(out.order).toEqual(["options.png", "words"]);
    expect(result?.text).toMatch(
      /^I hit my limit on a baby cot before I could check it all/u
    );
    expect(result?.text).not.toMatch(/nothing I can stand behind/u);
    // The card's caption is its numbered list, so the words do not say it again.
    expect(result?.text).not.toContain("₹8,999");
    expect(result?.text).toContain("step before payment");
  });

  it("with options kept and no card picture, the words list the picks as each page wrote them", async () => {
    const { row } = await shoppingJob("stopped-listed");
    await saveEvidence(database, {
      taskId: row.id,
      items: [
        {
          id: "eopts",
          kind: "options" as const,
          source: "report_options",
          url: stores[1].url,
          text: JSON.stringify({
            heading: "Baby cots",
            vertical: "product",
            offers: [stores[1], stores[0]].map((page, at) => ({
              id: String(at + 1),
              title: page.name,
              supplier: page.store,
              price: { amountMinor: page.amount * 100, currency: "INR" },
              link: page.url,
            })),
          }),
        },
      ],
    });
    await stopWorker(row, "failed", "deadline");
    const text = out.results[0]?.text ?? "";
    expect(text).toMatch(
      /^a baby cot ran out of time before I could check it all/iu
    );
    expect(text).toContain("1. Comfy Baby Crib · ₹8,999 · babies.example");
    expect(text).toContain("2. Cuddle Up Wooden Cot · ₹12,999 · cots.example");
    expect(out.files).toEqual([]);
  });

  it("with pages read and nothing kept, it says it stopped and names the closest two sites by their links, never their titles (K12)", async () => {
    const { row } = await shoppingJob("stopped-read");
    await stopWorker(row, "failed", "budget");
    const text = out.results[0]?.text ?? "";
    expect(text).toContain("I hit my limit on a baby cot, so I stopped there");
    expect(text).toMatch(
      /\nThe closest pages were cots\.example \(https:\/\/[^)\s]*cots\.example[^)\s]*\) and babies\.example \(https:\/\/[^)\s]*babies\.example[^)\s]*\)\.$/u
    );
    expect(text).not.toMatch(
      /Pages I'd read|Cuddle Up Wooden Cot|Comfy Baby Crib|Want the rest\?/u
    );
    expect(out.results[0]?.picturesFirst).toBe(false);
  });

  it("a job stopped for any other reason is said as before", async () => {
    const { row, auth } = await shoppingJob("stopped-broke");
    await makeCard(auth);
    await stopWorker(row, "failed", "worker_failed");
    expect(out.results[0]?.text).toMatch(/something broke on my side/u);
    expect(out.files).toEqual([]);
  });
});

describe("a shopping job the judge kept none of still sends its card and photo (SC12)", () => {
  /** The job ends done, with every claim of its held back, as the live run of 2026-11-08 did. */
  async function endUnbacked(taskId: string) {
    const now = Date.now();
    await moveTask(database, { taskId, to: "running", now });
    await moveTask(database, { taskId, to: "judging", now });
    await moveTask(database, {
      taskId,
      to: "done",
      now,
      verdict: "fail",
      judged: {
        kept: [],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: true,
      },
    });
  }

  it("the card and photo go first, then a line that says they are only as each page showed them", async () => {
    const { row, auth } = await shoppingJob("unbacked-carded");
    await makeCard(auth);
    await runTool(auth, "show_photo", { url: stores[1].url }, "p1");
    await endUnbacked(row.id);
    await deliverIfFinished(row.rootId);
    // One reply holds: the card shows the store's photo on its row, so the photo is no message
    // of its own (CBK3).
    expect(out.order).toEqual(["options.png", "words"]);
    const text = out.results[0]?.text ?? "";
    expect(text).toMatch(
      /^I couldn't back up everything I found on a baby cot, so here's what I'd found only as each page showed it\./u
    );
    // Row ANA1's wording of the line for a job that produced nothing at all.
    expect(text).not.toMatch(/so I won't guess/u);
    expect(text).toContain("step before payment");
  });

  it("with no card or photo made, it is said as before, and no page is named", async () => {
    const { row } = await shoppingJob("unbacked-bare");
    await endUnbacked(row.id);
    await deliverIfFinished(row.rootId);
    const text = out.results[0]?.text ?? "";
    expect(text).toMatch(
      /couldn't back up anything I found, so I won't guess/u
    );
    expect(text).not.toContain("Pages I'd read");
    expect(out.files).toEqual([]);
  });
});

/** A product page whose returns line the store's own refund policy contradicts (SH5). */
const returnsConflict = (site: string, url: string) => ({
  site,
  page: "product" as const,
  page_url: url,
  read: [],
  unread: [],
  flags: [
    {
      topic: "returns" as const,
      verdict: "conflict" as const,
      by: "code" as const,
      page_says: "30-day returns",
      policy_says: "7-day returns",
      policy: "refund policy",
      policy_url: `https://${site}/policies/refund-policy`,
    },
  ],
  consistent: [],
  shipping: "unbacked" as const,
});

describe("a shopping answer is one bubble of why and one of the offer (SH1, SH4)", () => {
  /** The job ends done with what stood, as the judge would leave it. */
  async function endJudged(
    taskId: string,
    judged: { incomplete: boolean; couldNotCheck: readonly string[] }
  ) {
    const now = Date.now();
    await moveTask(database, { taskId, to: "running", now });
    await moveTask(database, { taskId, to: "judging", now });
    await moveTask(database, {
      taskId,
      to: "done",
      now,
      verdict: "partial",
      judged: {
        kept: [
          {
            text: "1. Comfy Baby Crib: solid pine with three height levels.",
            evidence: ["epage1"],
          },
          {
            text: "2. Cuddle Up Wooden Cot: converts to a toddler bed.",
            evidence: ["epage0"],
          },
        ],
        hedged: [],
        marked: false,
        incomplete: judged.incomplete,
        couldNotCheck: [...judged.couldNotCheck],
        honest: false,
        finePrint: [
          {
            site: "babies.example",
            page: "product",
            page_url: stores[1].url,
            read: [],
            unread: [
              {
                about: "shipping",
                name: "shipping policy",
                url: "https://babies.example/policies/shipping-policy",
              },
            ],
            flags: [
              {
                topic: "shipping",
                verdict: "unverified",
                by: "unread",
                page_says: "free shipping",
                policy: "shipping policy",
                policy_url: "https://babies.example/policies/shipping-policy",
              },
            ],
            consistent: [],
            shipping: "unbacked",
            refused: "rate_limited",
          },
        ],
      },
    });
  }

  it("folds the fine print, a refused store and one gap into the why, and ends on the offer", async () => {
    const { row, auth } = await shoppingJob("two-bubbles");
    await makeCard(auth);
    await runTool(auth, "show_photo", { url: stores[1].url }, "p1");
    await saveEvidence(database, {
      taskId: row.id,
      items: [
        {
          id: "erefused",
          kind: "refused",
          source: "web_fetch",
          url: "https://www.toys.example/cots/hamilton",
          text: JSON.stringify({ site: "toys.example", why: "rate_limited" }),
        },
      ],
    });
    // The judge read the claims alone as partial; the card carries the figures, so that is no gap.
    await endJudged(row.id, {
      incomplete: true,
      couldNotCheck: ["delivery to Bangalore"],
    });
    await deliverIfFinished(row.rootId);
    // One reply holds: the card shows the store's photo on its row, so the photo is no message
    // of its own (CBK3).
    expect(out.order).toEqual(["options.png", "words"]);
    const bubbles = out.results[0]?.bubbles ?? [];
    // Held to the founders' shape (FRS1): two bubbles of 30 words at most, then the offer. The
    // notes come ahead of the gap, which waits on the row behind the card (the rest).
    expect(bubbles).toHaveLength(3);
    const [why = "", notes = "", offer = ""] = bubbles;
    for (const bubble of [why, notes]) {
      expect(wordsShownIn(bubble)).toBeLessThanOrEqual(30);
    }
    expect(why).toMatch(/^1\. Comfy Baby Crib/u);
    expect(notes).toContain(
      // In their words since PW3, no longer than before, so it still fits this bubble.
      "toys.example was too busy to open, so it isn't in this: https://www.toys.example/cots/hamilton"
    );
    expect(notes).toContain(
      "I couldn't check babies.example's policy pages just now"
    );
    expect(out.results[0]?.overflow).toContain(
      // Row AZ10 (under ANA1): the worker's first gap, said as what it couldn't find out.
      "I couldn't find out: delivery to Bangalore"
    );
    expect(bubbles.join("\n")).not.toMatch(/doesn't cover everything/u);
    // One clause for the stopped check, not one per policy page it left unread.
    expect(bubbles.join("\n")).not.toMatch(
      /against the store's own policy pages/u
    );
    // The offer names the store of the card's first pick and the number a plain yes takes, and it
    // goes on the message as data: each pick with the page it was read on (CC1).
    expect(offer).toBe(
      "Want me to open babies.example and take number 1 to the step before payment? Or say another number."
    );
    expect(out.results[0]?.offer).toMatchObject({
      kind: "checkout",
      pick: 1,
      picks: [
        { number: 1, title: "Comfy Baby Crib", link: stores[1].url },
        { number: 2, title: "Cuddle Up Wooden Cot", link: stores[0].url },
        { number: 3, title: "Wooden Cradle", link: stores[2].url },
      ],
    });
    expect(out.results[0]?.text).toBe(bubbles.join("\n"));
  });

  it("numbers the picks by the card, never by the worker's claims (CC6)", async () => {
    const { row, auth } = await shoppingJob("card-numbers");
    await makeCard(auth);
    await runTool(auth, "show_photo", { url: stores[1].url }, "p1");
    const now = Date.now();
    await moveTask(database, { taskId: row.id, to: "running", now });
    await moveTask(database, { taskId: row.id, to: "judging", now });
    await moveTask(database, {
      taskId: row.id,
      to: "done",
      now,
      verdict: "pass",
      judged: {
        // The worker counted its own way: the cot first. The card has the crib first.
        kept: [
          {
            text: "Pick 1: Cuddle Up Wooden Cot converts to a toddler bed.",
            evidence: ["epage0"],
          },
          {
            text: "#2 Comfy Baby Crib, solid pine with three height levels.",
            evidence: ["epage1"],
          },
        ],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: false,
      },
    });
    await deliverIfFinished(row.rootId);
    const [why = ""] = out.results[0]?.bubbles ?? [];
    expect(why.split("\n")).toEqual([
      "1. Comfy Baby Crib, solid pine with three height levels.",
      "2. Cuddle Up Wooden Cot converts to a toddler bed.",
    ]);
  });

  it("says a bare EMI figure is unverified, the stores it couldn't use and the two notices (F69, SH-13)", async () => {
    const { row, auth } = await shoppingJob("money-lines");
    await makeCard(auth);
    await runTool(auth, "show_photo", { url: stores[1].url }, "p1");
    await saveEvidence(database, {
      taskId: row.id,
      items: [
        {
          id: "esoldout",
          kind: "page",
          source: "web_fetch",
          url: "https://cribs.example/swing-cot",
          text: "Swing Cot | Buy online\n₹6,499\nSold out\nNotify me",
        },
      ],
    });
    const now = Date.now();
    await moveTask(database, { taskId: row.id, to: "running", now });
    await moveTask(database, { taskId: row.id, to: "judging", now });
    await moveTask(database, {
      taskId: row.id,
      to: "done",
      now,
      verdict: "pass",
      judged: {
        kept: [
          {
            text: "Comfy Baby Crib: solid pine, no-cost EMI from ₹750 a month.",
            evidence: ["epage1"],
          },
          {
            text: "Cuddle Up Wooden Cot converts to a toddler bed.",
            evidence: ["epage0"],
          },
        ],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: false,
        finePrint: [
          {
            site: "babies.example",
            page: "product",
            page_url: stores[1].url,
            read: [
              {
                about: "terms",
                name: "terms",
                url: "https://babies.example/pages/terms",
              },
            ],
            unread: [],
            flags: [],
            consistent: [],
            shipping: "unbacked",
            notices: [
              {
                kind: "price_at_delivery",
                quote:
                  "The price charged is the price on the date of delivery.",
                where: "terms",
              },
              {
                kind: "cod_fee",
                quote: "A COD fee of ₹80 applies.",
                amount: "₹80",
                where: "product page",
              },
            ],
          },
        ],
      },
    });
    await deliverIfFinished(row.rootId);
    const bubbles = out.results[0]?.bubbles ?? [];
    // Two bubbles of 30 words at most and the offer (FRS1). The EMI figure never goes without its
    // clause (F69), which comes first of the notes; what does not fit waits on the row.
    expect(bubbles).toHaveLength(3);
    const said = bubbles.slice(0, -1).join("\n");
    for (const bubble of bubbles.slice(0, -1)) {
      expect(wordsShownIn(bubble)).toBeLessThanOrEqual(30);
    }
    const all = `${said}\n${out.results[0]?.overflow ?? ""}`;
    expect(said).toContain("no-cost EMI from ₹750 a month");
    expect(said).toContain(
      "Bank offers and EMI plans come on top of the price, and the cost after them isn't checked."
    );
    expect(all).toContain(
      "Of the stores I checked, cribs.example was out of stock."
    );
    expect(all).toContain(
      "Heads up: by babies.example's terms, the price charged is the one on the day it's delivered, so the total could change."
    );
    expect(all).toContain(
      "babies.example adds a ₹80 fee if you pay cash on delivery."
    );
    // The stores on the card are never said as ones it couldn't use.
    expect(all).not.toMatch(/babies\.example (?:was|does|couldn't)/u);
  });

  it("a card drawn again to be wider goes once, the last one", async () => {
    const { row, auth } = await shoppingJob("widened");
    await makeCard(auth);
    await makeCard(auth);
    await runTool(auth, "show_photo", { url: stores[1].url }, "p1");
    await endJudged(row.id, { incomplete: false, couldNotCheck: [] });
    await deliverIfFinished(row.rootId);
    // One reply holds: the card shows the store's photo on its row, so the photo is no message
    // of its own (CBK3).
    expect(out.order).toEqual(["options.png", "words"]);
  });

  it("never says it doesn't cover everything, even with no card and no gap named (CC3)", async () => {
    const { row } = await shoppingJob("uncovered");
    await endJudged(row.id, { incomplete: true, couldNotCheck: [] });
    await deliverIfFinished(row.rootId);
    const bubbles = out.results[0]?.bubbles ?? [];
    expect(bubbles.join("\n")).not.toMatch(/doesn't cover everything/u);
    // With no card there is no pick to take, so no offer: the live flight run with no card still
    // ended on "Want me to take number 1...". The picks and the note are two bubbles of 30 words
    // at most (FRS1), and nothing is left over.
    expect(bubbles).toHaveLength(2);
    expect(out.results[0]?.overflow).toBeUndefined();
    expect(out.results[0]?.offer).toBeUndefined();
    expect(bubbles.join("\n")).not.toContain("step before payment");
  });

  /**
   * A shopping job that kept nothing, with fine print from three stores, delivered (SH5). `hedged`
   * is what nothing read could confirm, said with its marker, whose pages the answer then names.
   */
  const finePrintJob = async (
    name: string,
    hedged: readonly {
      readonly text: string;
      readonly evidence: string[];
    }[] = []
  ) => {
    const { row } = await shoppingJob(name);
    const now = Date.now();
    await moveTask(database, { taskId: row.id, to: "running", now });
    await moveTask(database, { taskId: row.id, to: "judging", now });
    await moveTask(database, {
      taskId: row.id,
      to: "done",
      now,
      verdict: "fail",
      judged: {
        kept: [],
        hedged: [...hedged],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: true,
        // As the check of 2026-11-08 found: the same heads-up from two stores, a store whose
        // policy pages answered 429, and returns nobody could confirm.
        finePrint: [
          returnsConflict("babies.example", stores[1].url),
          returnsConflict("cribs.example", "https://cribs.example/crib"),
          {
            site: "cots.example",
            page: "product",
            page_url: stores[0].url,
            read: [],
            unread: [],
            flags: [
              {
                topic: "returns",
                verdict: "unverified",
                by: "decision",
                page_says: "easy returns",
                policy: "refund policy",
                policy_url: "https://cots.example/policies/refund-policy",
              },
            ],
            consistent: [],
            shipping: "unbacked",
            refused: "rate_limited",
          },
        ],
      },
    });
    await deliverIfFinished(row.rootId);
  };

  // The round-2 diagnosis's y3 fold-in (SXSF-10): fine print is said only for a site the answer
  // names. The acceptance run's 37 said a store's fine print beside an answer that named no store.
  it("with nothing kept and no card, says no fine print of a store the answer never names (SXSF-10)", async () => {
    await finePrintJob("nothing-kept-fine-print");
    expect(out.files).toEqual([]);
    const [result] = out.results;
    expect(result?.text).toMatch(
      /^I looked into a baby cot but couldn't back up anything I found/u
    );
    const all = `${result?.text ?? ""}\n${result?.overflow ?? ""}`;
    expect(all).not.toMatch(/Heads up|policy pages|refund policy/u);
    // Nothing kept and no card: no offer to take a store to the step before payment.
    expect(result?.text).not.toContain("step before payment");
  });

  /** What nothing read could confirm of two stores' pages: the answer names those two stores. */
  const unconfirmedOfTwo = [
    {
      text: "Comfy Baby Crib at babies.example may come in pine or white.",
      evidence: ["epage1"],
    },
    {
      text: "Cuddle Up Wooden Cot at cots.example may convert to a toddler bed.",
      evidence: ["epage0"],
    },
  ];

  it("with nothing that stood, the fine print of the stores it names and a refused one still fit in two bubbles (SH5)", async () => {
    await finePrintJob("unconfirmed-fine-print", unconfirmedOfTwo);
    expect(out.files).toEqual([]);
    const bubbles = out.results[0]?.bubbles ?? [];
    // Two bubbles of 30 words at most (FRS1), and with no page or card to hold the rest, the one
    // offer is "Want the rest?", which a yes answers from the row.
    expect(bubbles).toHaveLength(3);
    expect(bubbles.at(-1)).toBe("Want the rest?");
    for (const bubble of bubbles.slice(0, -1)) {
      expect(wordsShownIn(bubble)).toBeLessThanOrEqual(30);
    }
    // Each line names its store (FP7), said once: in the bubbles or in what waits for "the rest".
    // A store the answer never names says none (SXSF-10).
    const all = `${bubbles.join("\n")}\n${out.results[0]?.overflow ?? ""}`;
    expect(
      all.match(/Heads up: babies\.example's refund policy/gu)
    ).toHaveLength(1);
    expect(all).not.toContain("cribs.example");
    expect(all).toContain("I couldn't check cots.example's policy pages");
    expect(out.results[0]?.text).not.toContain("step before payment");
    expect(out.results[0]?.text).toBe(bubbles.join("\n"));
  });

  it('goes whole, with no "Want the rest?", where the part it would hold back was asked for (QY4)', async () => {
    out.restAsked = 0.9;
    await finePrintJob("fine-print-asked", unconfirmedOfTwo);
    const [result] = out.results;
    expect(result?.bubbles).toBeUndefined();
    expect(result?.overflow).toBeUndefined();
    expect(result?.text).not.toContain("Want the rest?");
    for (const line of [
      "Heads up: babies.example's refund policy",
      "I couldn't check cots.example's policy pages",
    ]) {
      expect(result?.text.split(line)).toHaveLength(2);
    }
    expect(result?.text).not.toContain("cribs.example");
  });

  it("with nothing kept and nothing to say beside it, the honest line is one bubble", async () => {
    const { row } = await shoppingJob("nothing-kept-bare");
    const now = Date.now();
    await moveTask(database, { taskId: row.id, to: "running", now });
    await moveTask(database, { taskId: row.id, to: "judging", now });
    await moveTask(database, {
      taskId: row.id,
      to: "done",
      now,
      verdict: "fail",
      judged: {
        kept: [],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: true,
      },
    });
    await deliverIfFinished(row.rootId);
    // Row ANA1: the line for a job that produced nothing at all says one way forward too.
    expect(out.results[0]?.bubbles).toEqual([
      "I looked into a baby cot but couldn't back up anything I found, so I won't guess. A link or file to work from would help.",
    ]);
  });
});

describe("every store they named is said, Amazon too (SXSY3-4, the acceptance run 12)", () => {
  const run12 =
    "I want to buy the Sony WH-1000XM5 headphones in black. What's the price right now on Amazon India, Flipkart and Croma, which is cheapest, and is it in stock there? Links please.";
  const flipkart =
    "https://www.flipkart.com/sony-wh-1000xm5-best-noise-cancelling-wireless-over-ear-headphones-8-mics-comfortable-bluetooth-wired/p/itm9ee097bc0ae76";
  const croma =
    "https://www.croma.com/sony-wh-1000xm5-bluetooth-headphone-with-mic-auto-noise-cancellation-optimizer-over-ear-black-/p/262565";

  it("says the two that would not be read with their links, and Amazon India, which the job never got to", async () => {
    const { row } = await shoppingJob("run-12");
    // Run 12's record: their words, its search's listings, no page read, Flipkart's 429 and
    // Croma's refusal, no Amazon.
    await database
      .update(backgroundTasks)
      .set({ request: run12, label: "Sony WH-1000XM5 black price comparison" })
      .where(eq(backgroundTasks.id, row.id));
    await database.delete(taskEvidence).where(eq(taskEvidence.taskId, row.id));
    await saveEvidence(database, {
      taskId: row.id,
      items: [
        {
          // What a search for their words lists, as step y3's cold check had it: the maker's
          // own page, a site named for the product, a news page and a site named for a word of
          // theirs, beside the three stores (SXSY3-9).
          id: "esearch-run-12",
          kind: "search",
          source: "web_search",
          text: "Searched for: Sony WH-1000XM5 black price Amazon India Flipkart Croma",
          listed: [
            "https://www.sony.co.in/electronics/headband-headphones/wh-1000xm5",
            "https://www.headphones.com/products/sony-wh-1000xm5",
            "https://www.amazon.in/Sony-WH-1000XM5-Cancelling-Headphones-Hands-Free/dp/B09XS7JWHH",
            "https://www.india.com/technology/sony-wh-1000xm5-price-in-india-6123456/",
            flipkart,
            croma,
            "https://www.stock.com/sony-wh-1000xm5",
          ],
        },
        {
          id: "erefused-flipkart",
          kind: "refused",
          source: "web_fetch",
          url: flipkart,
          text: JSON.stringify({ site: "flipkart.com", why: "rate_limited" }),
        },
        {
          id: "erefused-croma",
          kind: "refused",
          source: "web_fetch",
          url: croma,
          text: JSON.stringify({ site: "croma.com", why: "turned_away" }),
        },
      ],
    });
    const now = Date.now();
    await moveTask(database, { taskId: row.id, to: "running", now });
    await moveTask(database, { taskId: row.id, to: "judging", now });
    await moveTask(database, {
      taskId: row.id,
      to: "done",
      now,
      verdict: "fail",
      judged: {
        kept: [],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: true,
      },
    });
    await deliverIfFinished(row.rootId);
    const text = out.results[0]?.text ?? "";
    // Run 12's answer: "... A link or file to work from would help. flipkart.com was too busy to
    // open, so it isn't in this: [link] I couldn't get into croma.com, so it isn't in this: [link]",
    // and Amazon India nowhere.
    expect(text).toMatch(
      /^I couldn't confirm a price I can stand behind, so I won't guess\./u
    );
    expect(text).not.toContain("A link or file");
    expect(text).toContain(
      `flipkart.com was too busy to open, so it isn't in this: ${flipkart}`
    );
    expect(text).toContain(
      `I couldn't get into croma.com, so it isn't in this: ${croma}`
    );
    expect(text).toContain("I couldn't check amazon.in this time.");
    // Before (SXSY3-9): "I couldn't check sony.co.in, headphones.com, amazon.in, india.com and
    // stock.com this time.", sites of its search's whose names are words of theirs.
    expect(text).not.toMatch(
      /sony\.co\.in|headphones\.com|india\.com|stock\.com/u
    );
  });

  // The round-2 diagnosis's y3 fold-in (SXSF-9): with nothing it could stand behind, the honest
  // line says store by store where it looked. The acceptance run's 37 asked for "a link or file to
  // work from" instead, and never said which stores it had read.
  it("names the stores whose pages it read where nothing it found stood, and the maker's page never as one", async () => {
    const { row } = await shoppingJob("read-stores");
    await database
      .update(backgroundTasks)
      .set({ request: run12, label: "Sony WH-1000XM5 black price comparison" })
      .where(eq(backgroundTasks.id, row.id));
    await database.delete(taskEvidence).where(eq(taskEvidence.taskId, row.id));
    await saveEvidence(database, {
      taskId: row.id,
      items: [
        flipkart,
        croma,
        "https://www.sony.co.in/electronics/wh-1000xm5",
      ].map((url, at) => ({
        id: `eread-${String(at)}`,
        kind: "page" as const,
        source: "web_fetch",
        url,
        text: "Sony WH-1000XM5 | Buy online\nPrice on request",
      })),
    });
    const now = Date.now();
    await moveTask(database, { taskId: row.id, to: "running", now });
    await moveTask(database, { taskId: row.id, to: "judging", now });
    await moveTask(database, {
      taskId: row.id,
      to: "done",
      now,
      verdict: "fail",
      judged: {
        kept: [],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: true,
      },
    });
    await deliverIfFinished(row.rootId);
    const text = out.results[0]?.text ?? "";
    expect(text).toMatch(
      /^I checked flipkart\.com and croma\.com, but couldn't confirm a price I can stand behind, so I won't guess\./u
    );
    expect(text).not.toContain("A link or file");
    expect(text).not.toContain("sony.co.in");
    // The one store they named that no page of which was read is said as before.
    expect(text).toContain("I couldn't check amazon.in this time.");
  });
});
