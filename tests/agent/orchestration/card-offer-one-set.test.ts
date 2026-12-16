/**
 * The card of options that goes with a shopping result and the offer under it number one set of
 * options, by construction (decisions OFC1 to OFC4), on real SQL through the job's real hand-back.
 * Live on main before this: a worker kept its card of set A as its file, its browser then reported
 * set B with no file, and the result went with A's picture under B's offer, so "number 1", a bare
 * yes or [Take #1] started a job on B's first, a pick the picture never showed first. The worker's
 * own tools run for real against a fake stack; the composer and the decision layer are scripted.
 * Made-up people and stores.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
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
import { offerJob, readOfferReply } from "@core/turn/offer";
import type { OpenOffer } from "@core/turn/offer";
import { madeFiles } from "@db/schema/files";
import { backgroundTasks, taskEvidence } from "@db/schema/tasks";
import { unsentFilesOfTasks } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveEvidence } from "@db/services/tasks";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import type { SessionContext } from "eve/context";
import { z } from "zod";
import type { ReadRequest } from "@core/research/read-set";
import type { ReportOptionsInput } from "@agent/lib/cards/report";
import type * as Worker from "@agent/lib/orchestration/worker";
import type * as Errands from "@db/services/errands";
import type * as Files from "@db/services/files";
import type * as Proof from "@agent/subagents/browser-agent/lib/proof";
import type * as Delivery from "@agent/lib/messaging/delivery";

type SessionAuth = SessionContext["session"]["auth"];

interface Delivered {
  readonly text: string;
  readonly bubbles?: readonly string[] | undefined;
  readonly offer?: OpenOffer | undefined;
}

const out = vi.hoisted(() => ({
  results: new Array<Delivered>(),
  order: new Array<string>(),
  /** The kept file each picture that went with the result was, by id, in order. */
  sentIds: new Array<string>(),
  /**
   * Any live send of the browser's: its key and the kept file it was handed. Since PCM25 its card of
   * options never goes live, on any path, so a test that reports options expects none here.
   */
  pictures: new Array<{ key: string; keptId: string | undefined }>(),
  /** Cards drawn: every render and every plain picture drawn, so a test can say none was spent. */
  drawn: 0,
  /** Those live sends still under way, awaited before the result is read. */
  sending: new Array<Promise<void>>(),
  /** The job's root keeps a plan of parts (`planKindsOfJob`), so its worker is a plan's part. */
  planned: false,
  /** The card's drawing fails: the renderer and the plain card both throw. */
  drawFails: false,
  /** The renderer alone fails, so the card is drawn as the plain picture with no rows. */
  renderFails: false,
  /** The blob store refuses a write, so no file can be kept. */
  keepFails: false,
  /** The job's record refuses an `options` item, as for a left-out site or a fenced try. */
  optionsRefused: false,
  /** The read of the job's unsent cards fails, inside `goingCardsOf` alone. */
  cardsUnread: false,
}));
const blobs = vi.hoisted(() => new Map<string, Uint8Array>());

const stores = [
  {
    url: "https://cots.example/fernline-cot",
    name: "Fernline Wooden Cot",
    store: "cots.example",
    price: "₹12,999",
    amount: 12_999,
  },
  {
    url: "https://babies.example/oakridge-crib",
    name: "Oakridge Swing Crib",
    store: "babies.example",
    price: "₹14,499",
    amount: 14_499,
  },
  {
    url: "https://babies.example/bramble-cradle",
    name: "Bramble Cradle",
    store: "babies.example",
    price: "₹9,999",
    amount: 9999,
  },
] as const;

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
vi.mock("@agent/lib/orchestration/worker", async (original) => {
  const real = await original<typeof Worker>();
  return {
    ...real,
    workerReadTarget: async (_auth: SessionAuth, request: ReadRequest) => ({
      go: true,
      url: request.url,
      depth: 0,
    }),
    recordEvidence: async (...args: Parameters<typeof Worker.recordEvidence>) =>
      out.optionsRefused && args[1].kind === "options"
        ? undefined
        : real.recordEvidence(...args),
  };
});
vi.mock("@db/services/files", async (original) => {
  const real = await original<typeof Files>();
  return {
    ...real,
    unsentFilesOfTasks: async (
      ...args: Parameters<typeof Files.unsentFilesOfTasks>
    ) => {
      if (out.cardsUnread && (new Error().stack ?? "").includes("goingCard")) {
        throw new Error("connection reset");
      }
      return real.unsentFilesOfTasks(...args);
    },
  };
});
vi.mock("@db/services/errands", async (original) => {
  const real = await original<typeof Errands>();
  return {
    ...real,
    // A plan's parts as its errand keeps them (SXS2-P3b-1), for a test that is one plan's part.
    planKindsOfJob: async (
      ...args: Parameters<typeof Errands.planKindsOfJob>
    ) => (out.planned ? ["flight", "stay"] : real.planKindsOfJob(...args)),
  };
});
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: async () => ({
    userId: "user-1",
    workspaceId: "workspace-1",
  }),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", async (original) => ({
  ...(await original<object>()),
  // As the real one does (BR8): once the send claims its place, the kept copy is marked sent.
  sendPicture: (...args: Parameters<typeof Proof.sendPicture>) => {
    const [, , key, , keptId] = args;
    out.pictures.push({ key, keptId });
    if (keptId === undefined) return;
    out.sending.push(
      (async () => {
        const { db } = await import("@db");
        const { markMadeFileSent } = await import("@db/services/files");
        await markMadeFileSent(db, keptId, new Date());
      })()
    );
  },
}));
// Any other live send, a coordinator's picture's included (`deliverPicture`'s `sendOwed`): a test
// that says nothing went live hears every sender a card could take, not one import alone.
vi.mock("@agent/lib/messaging/delivery", async (original) => ({
  ...(await original<object>()),
  sendOwed: async (...args: Parameters<typeof Delivery.sendOwed>) => {
    out.pictures.push({ key: args[0].key, keptId: undefined });
    return "landed";
  },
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
    carrier?: {
      readonly mediaType: string;
      readonly send: (
        words: string,
        conversation: ConversationRef
      ) => Promise<Outcome>;
    };
  }) => {
    out.results.push({
      text: input.text,
      bubbles: input.bubbles,
      offer: input.offer,
    });
    if (input.beforeText) await input.beforeText();
    if (input.carrier?.mediaType.startsWith("image/") === true) {
      await input.carrier.send(input.text, {
        channel: "telegram",
        conversationId: "card-offer-thread",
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
    out.order.push(input.file.name);
    if (input.kept) {
      out.sentIds.push(input.kept.row.id);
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
            answers: request.questions.map(({ id }) => ({
              id,
              value: false,
              probability: 0.04,
            })),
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
          media: { kind: "page", url, images: [], logos: [] },
        }),
      },
      media: {
        rasterizeSvg: async () => {
          out.drawn += 1;
          if (out.drawFails) throw new Error("no drawing");
          return { bytes: new Uint8Array([7]), mediaType: "image/png" };
        },
      },
      browser: {
        renderCard: async () => {
          out.drawn += 1;
          if (out.drawFails || out.renderFails) {
            throw new Error("no drawing");
          }
          return { bytes: new Uint8Array([5, 5, 5]), mediaType: "image/png" };
        },
      },
      blob: {
        put: async (key: string, bytes: Uint8Array) => {
          if (out.keepFails) throw new Error("store down");
          blobs.set(key, bytes);
        },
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
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const { default: browserReportOptions } =
  await import("@agent/subagents/browser-agent/tools/report_options");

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
  out.order.length = 0;
  out.sentIds.length = 0;
  out.pictures.length = 0;
  out.sending.length = 0;
  out.drawn = 0;
  out.planned = false;
  out.drawFails = false;
  out.renderFails = false;
  out.keepFails = false;
  out.optionsRefused = false;
  out.cardsUnread = false;
});

/** A running shopping job for a made-up person, with the store pages it read on its record. */
async function shoppingJob(name: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `card-offer-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `card-offer-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-card-offer-${name}`,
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
    originTurnKey: `turn-card-offer-${name}`,
    kind: "shopping",
    status: "running",
    label: "a baby cot",
    request: "I want a baby cot",
    assignment: "find baby cots",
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

const answerSchema = z.looseObject({
  kept: z.number().optional(),
  card: z.string().optional(),
  evidence_id: z.string().optional(),
});

/** The worker's own `report_options`, as the model calls it, with these stores in this order. */
async function reportOptions(auth: Auth, order: readonly number[]) {
  const tools = await evaluateDynamic(cardTools, dynamicContextFor({ auth }));
  const input: ReportOptionsInput = {
    kind: "product",
    heading: "Baby cots",
    options: order.map((at) => {
      const page = stores[at];
      if (page === undefined) throw new Error("no store");
      return {
        evidence_id: `epage${String(at)}`,
        title: page.name,
        supplier: page.store,
        price_shown: page.price,
        currency: "INR",
        delivery_shown: "In stock",
      };
    }),
  };
  return answerSchema.parse(
    await dynamicTool(tools, "report_options").execute(
      input,
      toolContextFor({ auth, callId: `options-${randomUUID()}` })
    )
  );
}

/** Set B as the browser's `report_options` writes it on the same job, with no card kept. */
async function browserSetWithNoFile(taskId: string) {
  await saveEvidence(database, {
    taskId,
    items: [
      {
        id: "ebrowser-options",
        kind: "options",
        source: "report_options",
        url: stores[0].url,
        text: JSON.stringify({
          heading: "Baby cots",
          vertical: "product",
          offers: [0, 1].map((at) => {
            const page = stores[at];
            if (page === undefined) throw new Error("no store");
            return {
              id: `b:${String(at)}`,
              title: page.name,
              supplier: page.store,
              link: page.url,
              price: { amountMinor: page.amount * 100, currency: "INR" },
            };
          }),
        }),
      },
    ],
  });
}

async function finishAndDeliver(taskId: string) {
  const now = Date.now();
  await moveTask(database, { taskId, to: "judging", now });
  await moveTask(database, {
    taskId,
    to: "done",
    now,
    verdict: "pass",
    judged: {
      kept: [
        {
          text: "Oakridge Swing Crib swings and locks still.",
          evidence: ["epage1"],
        },
        {
          text: "Fernline Wooden Cot converts to a toddler bed.",
          evidence: ["epage0"],
        },
      ],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  });
  await deliverIfFinished(taskId);
  expect(out.results).toHaveLength(1);
  return out.results[0];
}

/** What each way of taking "the first" comes to, as the offer's own reader runs it in code. */
function firstTaken(offer: OpenOffer | undefined) {
  if (offer === undefined) throw new Error("no offer");
  return ["number 1", "the first one", "yes", "Take #1"].map((said) => {
    const reply = readOfferReply(said, offer);
    if (reply?.kind !== "run") throw new Error(`"${said}" ran nothing`);
    return offerJob(offer, reply.pick)?.pick.title;
  });
}

// Set A, the worker's own card: the crib first, then the cot, then the cradle.
const setA = [1, 0, 2];
const aTitles = [
  "Oakridge Swing Crib",
  "Fernline Wooden Cot",
  "Bramble Cradle",
];

describe("the card that goes and its offer are one set (OFC1)", () => {
  it("a later set with no card of its own never stands under the earlier card", async () => {
    const { row, auth } = await shoppingJob("later-set");
    const a = await reportOptions(auth, setA);
    expect(a.card).toBe("kept");
    await browserSetWithNoFile(row.id);
    const result = await finishAndDeliver(row.id);
    expect(out.order[0]).toBe("options.png");
    // The offer, its buttons and the set kept for "number 1" are the card's, in the card's order.
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(aTitles);
    expect(firstTaken(result?.offer)).toEqual(Array(4).fill(aTitles[0]));
    // The words number the picks by the card's rows (CC6).
    expect(result?.text).toMatch(/^1\. Oakridge Swing Crib/u);
  });

  it("a later set whose card could not be drawn leaves the drawn card's offer", async () => {
    const { row, auth } = await shoppingJob("draw-fails");
    await reportOptions(auth, setA);
    out.drawFails = true;
    const b = await reportOptions(auth, [0, 1]);
    expect(b.card).toBe("not_drawn");
    out.drawFails = false;
    const result = await finishAndDeliver(row.id);
    expect(out.order[0]).toBe("options.png");
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(aTitles);
    expect(firstTaken(result?.offer)).toEqual(Array(4).fill(aTitles[0]));
  });

  it("a later set whose card could not be kept leaves the kept card's offer", async () => {
    const { row, auth } = await shoppingJob("keep-fails");
    await reportOptions(auth, setA);
    out.keepFails = true;
    const b = await reportOptions(auth, [0, 1]);
    expect(b.card).toBe("not_drawn");
    out.keepFails = false;
    const result = await finishAndDeliver(row.id);
    expect(out.order[0]).toBe("options.png");
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(aTitles);
    expect(firstTaken(result?.offer)).toEqual(Array(4).fill(aTitles[0]));
  });

  it("the one card of one call goes with that call's offer, as it always did", async () => {
    const { row, auth } = await shoppingJob("one-call");
    const a = await reportOptions(auth, setA);
    const [file] = await unsentFilesOfTasks(database, [row.id]);
    expect(file?.page?.drawnFrom).toBe(a.evidence_id);
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    expect(result?.offer).toMatchObject({
      kind: "checkout",
      pick: 1,
      picks: aTitles.map((title, at) => ({ number: at + 1, title })),
    });
    expect(result?.text).toMatch(/^1\. Oakridge Swing Crib/u);
  });
});

describe("a card no record backs is held, and the words keep the offer (OFC2)", () => {
  it("its record gone: the picture is held and the offer stands on the set that is left", async () => {
    const { row, auth } = await shoppingJob("record-gone");
    const a = await reportOptions(auth, setA);
    await browserSetWithNoFile(row.id);
    await database
      .delete(taskEvidence)
      .where(
        and(
          eq(taskEvidence.taskId, row.id),
          eq(taskEvidence.id, a.evidence_id ?? "")
        )
      );
    const result = await finishAndDeliver(row.id);
    // No picture goes beside an offer it cannot be shown to match: the card is held.
    expect(out.order).toEqual(["words"]);
    expect(await unsentFilesOfTasks(database, [row.id])).toEqual([]);
    // The offer is the one set left on the record, and no word numbers a card's rows: the only
    // numbered lines are that set's own list, in the offer's order, as no card goes (PCM31).
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual([
      "Fernline Wooden Cot",
      "Oakridge Swing Crib",
    ]);
    expect(numberedIn(result?.text ?? "")).toEqual(titlesOf([0, 1]));
  });

  it("a card whose file names no record is held too", async () => {
    const { row, auth } = await shoppingJob("names-none");
    await reportOptions(auth, setA);
    await browserSetWithNoFile(row.id);
    const [file] = await unsentFilesOfTasks(database, [row.id]);
    if (file?.page === null || file?.page === undefined) {
      throw new Error("no page facts");
    }
    const { drawnFrom: _named, ...unnamed } = file.page;
    await database
      .update(madeFiles)
      .set({ page: unnamed })
      .where(eq(madeFiles.id, file.id));
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["words"]);
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual([
      "Fernline Wooden Cot",
      "Oakridge Swing Crib",
    ]);
  });
});

/** A set the browser wrote on the job with no file: these stores, in this order. */
async function browserSet(
  taskId: string,
  id: string,
  order: readonly number[]
) {
  await saveEvidence(database, {
    taskId,
    items: [
      {
        id,
        kind: "options",
        source: "report_options",
        url: stores[order[0] ?? 0]?.url,
        text: JSON.stringify({
          heading: "Baby cots",
          vertical: "product",
          offers: order.map((at) => {
            const page = stores[at];
            if (page === undefined) throw new Error("no store");
            return {
              id: `c:${String(at)}`,
              title: page.name,
              supplier: page.store,
              link: page.url,
              price: { amountMinor: page.amount * 100, currency: "INR" },
            };
          }),
        }),
      },
    ],
  });
}

/** Its cards as a card kept before this release was: naming no record. */
async function stripDrawnFrom(taskId: string) {
  for (const file of await unsentFilesOfTasks(database, [taskId])) {
    if (!file.page) continue;
    const { drawnFrom: _named, ...unnamed } = file.page;
    // oxlint-disable-next-line eslint/no-await-in-loop -- One file at a time, in order.
    await database
      .update(madeFiles)
      .set({ page: unnamed })
      .where(eq(madeFiles.id, file.id));
  }
}

async function deleteRecord(taskId: string, id: string | undefined) {
  await database
    .delete(taskEvidence)
    .where(and(eq(taskEvidence.taskId, taskId), eq(taskEvidence.id, id ?? "")));
}

/** The job finished with nothing the judge kept or hedged (SC12): what code checked still goes. */
async function finishUnbacked(taskId: string) {
  const now = Date.now();
  await moveTask(database, { taskId, to: "judging", now });
  await moveTask(database, {
    taskId,
    to: "done",
    now,
    verdict: "pass",
    judged: {
      kept: [],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  });
  await deliverIfFinished(taskId);
  expect(out.results).toHaveLength(1);
  return out.results[0];
}

/** Every card file of the job, by id: its rows' links and whether it is marked sent. */
async function cardFiles(taskId: string) {
  const rows = await database
    .select()
    .from(madeFiles)
    .where(eq(madeFiles.taskId, taskId));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        rows: (row.page?.sources ?? []).map(({ url }) => url),
        sent: row.sentAt !== null,
        drawnFrom: row.page?.drawnFrom,
      },
    ])
  );
}

const titlesOf = (order: readonly number[]) =>
  order.map((at) => stores[at]?.name);
const linksOf = (order: readonly number[]) =>
  order.map((at) => stores[at]?.url);

describe("holding a card never lets an older card stand in for it (OFC6)", () => {
  it("the card before a held one goes only with its own record's offer", async () => {
    const { row, auth } = await shoppingJob("older-own-record");
    // Card A: the crib, then the cot. Card B, widened: the cradle, the cot, the crib.
    await reportOptions(auth, [1, 0]);
    const b = await reportOptions(auth, [2, 0, 1]);
    // The browser's later set, no file: the cot first.
    await browserSet(row.id, "ebrowser-later", [0, 1]);
    // B's record gone: B cannot be shown to be any set, and is held.
    await deleteRecord(row.id, b.evidence_id);
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    const files = await cardFiles(row.id);
    const shown = files.get(out.sentIds[0] ?? "");
    // The picture that went is A, and the offer under it is A's, in A's order.
    expect(shown?.rows).toEqual(linksOf([1, 0]));
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(
      titlesOf([1, 0])
    );
    expect(firstTaken(result?.offer)).toEqual(Array(4).fill(stores[1].name));
    // B never went, and no send path carries it.
    expect([...files.values()].every(({ sent }) => sent)).toBe(true);
    expect(await unsentFilesOfTasks(database, [row.id])).toEqual([]);
  });

  it("two cards naming no record, then a set with no file: neither goes, the offer is the later set", async () => {
    const { row, auth } = await shoppingJob("two-unnamed");
    await reportOptions(auth, setA);
    await reportOptions(auth, [0, 2]);
    await stripDrawnFrom(row.id);
    // The browser's later set, no file: the cradle, then the crib.
    await browserSet(row.id, "ebrowser-later", [2, 1]);
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["words"]);
    expect(out.sentIds).toEqual([]);
    expect(await unsentFilesOfTasks(database, [row.id])).toEqual([]);
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(
      titlesOf([2, 1])
    );
    // No held card's rows number anything: the only numbered lines are the offer's set (PCM31).
    expect(numberedIn(result?.text ?? "")).toEqual(titlesOf([2, 1]));
  });

  it("an older card naming no record goes where its own rows are the later set's", async () => {
    const { row, auth } = await shoppingJob("older-rows-match");
    // Card A: the cot, then the crib. Card B: the cradle, the cot, the crib.
    await reportOptions(auth, [0, 1]);
    await reportOptions(auth, [2, 0, 1]);
    await stripDrawnFrom(row.id);
    await browserSet(row.id, "ebrowser-later", [0, 1]);
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    const files = await cardFiles(row.id);
    expect(files.get(out.sentIds[0] ?? "")?.rows).toEqual(linksOf([0, 1]));
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(
      titlesOf([0, 1])
    );
  });
});

describe("a held card is held before the words are planned (OFC7)", () => {
  it("nothing stood and the card is held: the words carry the numbered list the offer numbers", async () => {
    const { row, auth } = await shoppingJob("unbacked-held");
    await reportOptions(auth, setA);
    await stripDrawnFrom(row.id);
    // A card kept before this release, whose first row carries another link than the record's.
    for (const file of await unsentFilesOfTasks(database, [row.id])) {
      if (!file.page) continue;
      const [first, ...rest] = file.page.sources;
      if (first === undefined) continue;
      const sources = [
        { title: first.title, url: `${stores[1].url}?ref=theirs` },
        ...rest,
      ];
      // oxlint-disable-next-line eslint/no-await-in-loop -- One file.
      await database
        .update(madeFiles)
        .set({ page: { ...file.page, sources } })
        .where(eq(madeFiles.id, file.id));
    }
    const result = await finishUnbacked(row.id);
    expect(out.order).toEqual(["words"]);
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(aTitles);
    // The list goes in the words, since no card carries it.
    expect(result?.text).toMatch(/^1\. Oakridge Swing Crib/mu);
    expect(result?.text).toMatch(/^2\. Fernline Wooden Cot/mu);
  });
});

describe("the list in the words is the set the offer numbers (OFC10)", () => {
  it("nothing stood, a plain card of an earlier set, a later set with no file: the words' 1 is the offer's 1", async () => {
    const { row, auth } = await shoppingJob("plain-earlier");
    // The renderer fails, so the worker keeps the plain card of set A, which names its record.
    out.renderFails = true;
    const a = await reportOptions(auth, setA);
    out.renderFails = false;
    expect(a.card).toBe("kept");
    // The browser's later set B, the cot first, with no file.
    await browserSetWithNoFile(row.id);
    const result = await finishUnbacked(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(aTitles);
    expect(firstTaken(result?.offer)).toEqual(Array(4).fill(aTitles[0]));
    // The plain card carries no list, so the words do: the card's set, in the offer's order.
    expect(result?.text).toMatch(/^1\. Oakridge Swing Crib/mu);
    expect(result?.text).toMatch(/^2\. Fernline Wooden Cot/mu);
    expect(result?.text).toMatch(/^3\. Bramble Cradle/mu);
  });
});

describe("a card naming no record still goes where it is shown to be its set (OFC2)", () => {
  it("a card kept before this release, of the one set on the record, goes with that set's offer", async () => {
    const { row, auth } = await shoppingJob("pre-release-one");
    await reportOptions(auth, setA);
    await stripDrawnFrom(row.id);
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(aTitles);
    expect(result?.text).toMatch(/^1\. Oakridge Swing Crib/u);
  });

  it("a card on a job with no set of options goes, with no offer for a number to take", async () => {
    const { row, auth } = await shoppingJob("no-set");
    const a = await reportOptions(auth, setA);
    await deleteRecord(row.id, a.evidence_id);
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    expect(result?.offer).toBeUndefined();
  });
});

describe("cards that cannot be read make no offer (OFC8)", () => {
  it("the read of the unsent cards fails: no number takes anything", async () => {
    const { row, auth } = await shoppingJob("cards-unread");
    await reportOptions(auth, [1, 0]);
    await browserSet(row.id, "ebrowser-later", [0, 1]);
    out.cardsUnread = true;
    const result = await finishAndDeliver(row.id);
    expect(result?.offer).toBeUndefined();
  });
});

/** The browser's own `report_options`, with these stores in this order. */
async function browserReport(auth: Auth, order: readonly number[]) {
  const reported = answerSchema.parse(
    await browserReportOptions.execute(
      {
        kind: "product",
        heading: "Baby cots",
        options: order.map((at) => {
          const page = stores[at];
          if (page === undefined) throw new Error("no store");
          return {
            evidence_id: `epage${String(at)}`,
            title: page.name,
            supplier: page.store,
            price_shown: page.price,
            currency: "INR",
            delivery_shown: "In stock",
          };
        }),
      },
      {
        ...toolContextFor({ auth, callId: `browser-${randomUUID()}` }),
        abortSignal: new AbortController().signal,
      }
    )
  );
  await Promise.all(out.sending);
  return reported;
}

/** The job's card files still to go, by name, with the record each names and its rows' links. */
async function cardsToGo(taskId: string) {
  return (await unsentFilesOfTasks(database, [taskId]))
    .filter((file) => file.name.startsWith("options."))
    .map((file) => ({
      id: file.id,
      name: file.name,
      drawnFrom: file.page?.drawnFrom,
      rows: (file.page?.sources ?? []).map(({ url }) => url),
    }));
}

/** The job ended short of an answer for this reason, its worker never judged. */
async function endShort(
  taskId: string,
  stopReason: "steps" | "stopped" | "asked"
) {
  await moveTask(database, {
    taskId,
    to: stopReason === "steps" ? "failed" : "cancelled",
    now: Date.now(),
    stopReason,
  });
  await deliverIfFinished(taskId);
}

/**
 * One part of a plan of two (SXS2-P3b-1): a worker of its own under the shopping job's root, with
 * the store pages read on its own record.
 */
async function planPart(name: string) {
  const { row: root } = await shoppingJob(name);
  const id = randomUUID();
  await database.insert(backgroundTasks).values({
    ...root,
    id,
    parentId: root.id,
    rootId: root.id,
    originTurnKey: `turn-card-offer-${name}-part`,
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
  const part = await readTask(database, id);
  if (!part) throw new Error("no part");
  out.planned = true;
  return {
    root,
    part,
    auth: { current: taskWorkerAuth(part), initiator: null },
  };
}

// The cofounder's one-reply rule (22 November, amended 27 November): one short "On it", then the
// result. The browser's card went live as it was drawn, a message between the two (PCM5).
describe("the browser's card goes with the answer, never before it (PCM25 to PCM28)", () => {
  it("a lone job: nothing goes live, and the result carries the card its offer numbers", async () => {
    const { row, auth } = await shoppingJob("browser-with-answer");
    const reported = await browserReport(auth, [0, 1]);
    // No picture between the "On it" line and the result.
    expect(out.pictures).toEqual([]);
    // The card is kept with the job, naming the record it was drawn from (OFC1), still to go.
    const [kept] = await cardsToGo(row.id);
    expect(kept).toMatchObject({
      name: "options.png",
      drawnFrom: reported.evidence_id,
      rows: linksOf([0, 1]),
    });
    const result = await finishAndDeliver(row.id);
    // It arrives with the result, ahead of its words, and is the same card.
    expect(out.order).toEqual(["options.png", "words"]);
    expect(out.sentIds).toEqual([kept?.id]);
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(
      titlesOf([0, 1])
    );
    expect(firstTaken(result?.offer)).toEqual(Array(4).fill(stores[0].name));
  });

  it("after the worker's own card: the browser's later card goes with the result, under its own record's offer", async () => {
    const { row, auth } = await shoppingJob("browser-later");
    // The worker's own card of an earlier set, then the browser's later set.
    await reportOptions(auth, setA);
    const reported = await browserReport(auth, [0, 1]);
    expect(out.pictures).toEqual([]);
    const later = (await cardsToGo(row.id)).at(-1);
    expect(later).toMatchObject({
      drawnFrom: reported.evidence_id,
      rows: linksOf([0, 1]),
    });
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    expect(out.sentIds).toEqual([later?.id]);
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(
      titlesOf([0, 1])
    );
  });

  it("two cards from the browser: only the last goes, with its own set's offer, as each plan part's last card does", async () => {
    const { row, auth } = await shoppingJob("browser-twice");
    await browserReport(auth, [0, 1]);
    const wider = await browserReport(auth, [2, 0, 1]);
    expect(out.pictures).toEqual([]);
    const last = (await cardsToGo(row.id)).at(-1);
    expect(last?.drawnFrom).toBe(wider.evidence_id);
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    expect(out.sentIds).toEqual([last?.id]);
    expect(result?.offer?.picks.map(({ title }) => title)).toEqual(
      titlesOf([2, 0, 1])
    );
  });

  it("its record refused: no card is kept and none goes live (OFC9)", async () => {
    const { row, auth } = await shoppingJob("browser-refused");
    out.optionsRefused = true;
    const reported = await browserReport(auth, [0, 1]);
    expect(reported.evidence_id).toBeUndefined();
    expect(out.pictures).toEqual([]);
    expect(await unsentFilesOfTasks(database, [row.id])).toEqual([]);
    // No browser render and no plain picture is spent on a card nothing keeps (PCM28).
    expect(out.drawn).toBe(0);
  });

  it("stopped at a limit: the card goes with what it found, ahead of the words", async () => {
    const { row, auth } = await shoppingJob("browser-limit");
    const reported = await browserReport(auth, [0, 1]);
    expect(out.pictures).toEqual([]);
    const [kept] = await cardsToGo(row.id);
    expect(kept?.drawnFrom).toBe(reported.evidence_id);
    await endShort(row.id, "steps");
    expect(out.results).toHaveLength(1);
    expect(out.order).toEqual(["options.png", "words"]);
    expect(out.sentIds).toEqual([kept?.id]);
    expect(out.results[0]?.offer?.picks.map(({ title }) => title)).toEqual(
      titlesOf([0, 1])
    );
  });

  it.each(["stopped", "asked"] as const)(
    "ended with no answer (%s): nothing goes, and the card stays on the job's record naming its record, as a plan part's does",
    async (reason) => {
      const { row, auth } = await shoppingJob(`browser-${reason}`);
      const reported = await browserReport(auth, [0, 1]);
      await endShort(row.id, reason);
      // No picture went at any point, and none rides on words that never went.
      expect(out.pictures).toEqual([]);
      expect(out.order).not.toContain("options.png");
      // Not lost: the card is a file of the job's, unsent, naming the record it was drawn from.
      expect(await cardsToGo(row.id)).toEqual([
        expect.objectContaining({
          name: "options.png",
          drawnFrom: reported.evidence_id,
          rows: linksOf([0, 1]),
        }),
      ]);
    }
  );
});

describe("a plan's part keeps its browser card for the plan's one answer, as before (SXS2-P3b-1)", () => {
  it("named for its part, naming its record, nothing sent live", async () => {
    const { root, part, auth } = await planPart("plan-part");
    const reported = await browserReport(auth, [0, 1]);
    expect(out.pictures).toEqual([]);
    expect(await cardsToGo(root.id)).toEqual([
      expect.objectContaining({
        name: `options.${part.id.replaceAll("-", "").slice(0, 8)}.png`,
        drawnFrom: reported.evidence_id,
        rows: linksOf([0, 1]),
      }),
    ]);
  });

  it("its record refused: still kept for the plan's answer, naming none, as before", async () => {
    const { root, part, auth } = await planPart("plan-part-refused");
    out.optionsRefused = true;
    const reported = await browserReport(auth, [0, 1]);
    expect(reported.evidence_id).toBeUndefined();
    expect(out.pictures).toEqual([]);
    // Kept, as the part's own card, of these rows, naming no record: an empty list fails here.
    expect(await cardsToGo(root.id)).toEqual([
      expect.objectContaining({
        name: `options.${part.id.replaceAll("-", "").slice(0, 8)}.png`,
        drawnFrom: undefined,
        rows: linksOf([0, 1]),
      }),
    ]);
  });
});

describe("the worker keeps no card where its record was refused (OFC3)", () => {
  it("no record written: no card drawn, no file kept", async () => {
    const { row, auth } = await shoppingJob("worker-refused");
    out.optionsRefused = true;
    const reported = await reportOptions(auth, setA);
    expect(reported.evidence_id).toBeUndefined();
    expect(reported.card).toBe("not_drawn");
    expect(await unsentFilesOfTasks(database, [row.id])).toEqual([]);
  });
});

/** A lone job of this kind, its worker's own record the shopping job's pages (browser, flight). */
async function kindJob(name: string, kind: "browser" | "flight" | "shopping") {
  const { row } = await shoppingJob(name);
  await database
    .update(backgroundTasks)
    .set({ kind })
    .where(eq(backgroundTasks.id, row.id));
  const again = await readTask(database, row.id);
  if (!again) throw new Error("no task");
  return {
    row: again,
    auth: { current: taskWorkerAuth(again), initiator: null },
  };
}

/** The titles of every numbered line in the words, in order. */
function numberedIn(text: string) {
  return [...text.matchAll(/^\d+\. (.+?)(?: · |$)/gmu)].map(
    ([, title]) => title
  );
}

/** Each option of the set, numbered as the offer numbers it, one line each in the words. */
function listedIn(text: string, order: readonly number[]) {
  return order.map((at, index) =>
    text.includes(`${String(index + 1)}. ${stores[at]?.name ?? ""}`)
  );
}

// The live send covered a card whose keep failed: since PCM25 nothing does, so what goes must not
// lean on a card that never went (the cold check's C1, F1, F2, PCM5-C1, PCM5-C2, L1).
describe("a browser card that could not be kept: the words carry the list, never a card that never went (PCM30, PCM31)", () => {
  it.each(["browser", "flight", "shopping"] as const)(
    "%s job stopped at a limit: no card goes, the numbered list does, and nothing says 'on the card'",
    async (kind) => {
      const { row, auth } = await kindJob(`keep-fails-limit-${kind}`, kind);
      out.keepFails = true;
      const reported = await browserReport(auth, [0, 1]);
      out.keepFails = false;
      // The record was written; only the card could not be kept.
      expect(reported.evidence_id).toBeDefined();
      expect(await cardsToGo(row.id)).toEqual([]);
      await endShort(row.id, "steps");
      expect(out.results).toHaveLength(1);
      const text = out.results[0]?.text ?? "";
      expect(out.order).toEqual(["words"]);
      expect(out.pictures).toEqual([]);
      expect(listedIn(text, [0, 1])).toEqual([true, true]);
      expect(text).not.toContain("on the card");
      // A card kind's offer numbers the list the words carry; a browser job makes none, as before.
      expect(out.results[0]?.offer?.picks.map(({ title }) => title)).toEqual(
        kind === "browser" ? undefined : titlesOf([0, 1])
      );
    }
  );

  it.each(["flight", "shopping"] as const)(
    "%s job that finished: no card goes, the words carry the list its offer numbers, and nothing says 'on the card'",
    async (kind) => {
      const { row, auth } = await kindJob(`keep-fails-done-${kind}`, kind);
      out.keepFails = true;
      await browserReport(auth, [0, 1]);
      out.keepFails = false;
      const result = await finishAndDeliver(row.id);
      const text = result?.text ?? "";
      expect(out.order).toEqual(["words"]);
      expect(text).not.toContain("on the card");
      expect(listedIn(text, [0, 1])).toEqual([true, true]);
      expect(result?.offer?.picks.map(({ title }) => title)).toEqual(
        titlesOf([0, 1])
      );
    }
  );

  it.each(["browser", "flight"] as const)(
    "%s job stopped at a limit with its card kept: the card goes, and the list is not said again",
    async (kind) => {
      const { row, auth } = await kindJob(`keep-ok-limit-${kind}`, kind);
      await browserReport(auth, [0, 1]);
      await endShort(row.id, "steps");
      const text = out.results[0]?.text ?? "";
      expect(out.order).toEqual(["options.png", "words"]);
      expect(listedIn(text, [0, 1])).toEqual([false, false]);
    }
  );

  it("a flight job whose card goes still leads with its number on the card", async () => {
    const { row, auth } = await kindJob("keep-ok-done-flight", "flight");
    await browserReport(auth, [0, 1]);
    const result = await finishAndDeliver(row.id);
    expect(out.order).toEqual(["options.png", "words"]);
    expect((result?.text ?? "").split("\n")[0]).toBe(
      "Number 1 on the card is Fernline Wooden Cot at ₹12,999, from cots.example."
    );
  });
});
