/**
 * One message that still says what matters, for a code job whose only made thing is its "How I got
 * this" page (decisions MW3 and MW4), on real SQL (PGlite with the tree's schema), the real fan-in,
 * result delivery and senders, to a fake channel that counts each separate message a person sees
 * (`tests/helpers/outbound-count.ts`):
 * - the page's link rides on the words, as a button where the channel draws one and as their last
 *   line where it does not, and its card never follows them;
 * - every item of a list they asked for, and a total they asked, is in the words, whatever the
 *   shape beside a page, unless the decision layer reads the rest as extra detail.
 * The proof page is stood in for at its own boundary (it renders through the code machine's
 * record), as the judge's verdict is written straight onto the job. Made-up people and figures only.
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
import { seedRegistry } from "@tests/helpers/prompts";
import type * as settings from "@config/settings";
import controlPlane from "@config/control-plane";
import type { ChannelId } from "@core/control-plane/types";
import { workerKinds } from "@core/orchestration/kinds";
import type { ConversationPolicy, ConversationRef } from "@core/ports/channel";
import { channelIdentities } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile, unsentFilesOfTasks } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, saveTaskReport } from "@db/services/tasks";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { messageCount } from "@tests/helpers/outbound-count";
import type { MessageCount } from "@tests/helpers/outbound-count";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  /** Their own store is connected for files (DFO1): each made document goes there (RLN2). */
  store?: boolean;
  /** The store's provider, Google's where unset (PBU12). */
  provider?: string;
  /** The title of each file put in their store. */
  filed: string[];
}

const state = vi.hoisted((): State => ({ filed: [] }));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
// Their files go to the chat, unless a case connects their store, where each is filed as asked.
vi.mock("@agent/lib/documents/stores", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  destinationOf: async () =>
    state.store === true
      ? {
          to: "store",
          provider: state.provider ?? "google",
          folder: { kind: "app", name: "UltraAgent" },
        }
      : { to: "phone", offer: false },
  storeMadeFile: async (input: { readonly title: string }) => {
    state.filed.push(input.title);
    return {
      provider: state.provider ?? "google",
      url: `https://drive.example/file/d/${String(state.filed.length)}`,
      fileId: `drive-${String(state.filed.length)}`,
    };
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
// The job's page as the code machine's record keeps it: the page already made for this job.
vi.mock("@agent/lib/compute/proof-page", () => ({
  keepProofPage: async (input: { readonly root: { readonly id: string } }) => {
    const { unsentFilesOfTasks: unsent } = await import("@db/services/files");
    if (state.database === undefined) return undefined;
    const [page] = await unsent(state.database, [input.root.id]);
    return page?.kind === "page" ? { row: page, url: "" } : undefined;
  },
}));
vi.mock("@agent/lib/compute/trust-line", () => ({
  trustLineFor: async () => undefined,
}));

const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);

let counted: MessageCount = messageCount();
/** Each text send's buttons, by label, and each file or picture that went. */
let buttons: string[] = [];
let files: string[] = [];
/** Whether the channel draws a link's button itself (Telegram) or not (iMessage). */
let urlButtons = true;
/** What the composer writes, or nothing for a composer that does not answer. */
let composed: string | undefined;
/** The decision layer's chance that the findings past the words were asked for; none: no answer. */
let askedChance: number | undefined;

const policies: Record<"telegram" | "imessage", ConversationPolicy> = {
  telegram: {
    canSendFreeform: true,
    canInitiate: "yes",
    budget: { minGapMs: 1000 },
  },
  imessage: {
    canSendFreeform: true,
    canInitiate: "no",
    budget: { minGapMs: 800, consecutiveOutboundLeft: 4 },
  },
};
let policy: ConversationPolicy = policies.telegram;

const channel = {
  policy: async () => policy,
  capabilities: async () => ({
    thumbnail: "none",
    buttons: {
      url: urlButtons ? "native" : "none",
      app: "none",
      copy: urlButtons ? "native" : "none",
      callback: urlButtons ? "native" : "none",
    },
    media: { image: { out: "native", in: "native" } },
  }),
  acknowledge: async () => ({ mode: "native" as const }),
  showWorking: async () => ({ mode: "native" as const }),
  stopWorking: async () => ({ mode: "native" as const }),
  say: async (
    _conversation: ConversationRef,
    bubbles: readonly { readonly text: string }[],
    options: {
      readonly idempotencyKey: string;
      readonly buttons?:
        | readonly (readonly { readonly label: string }[])[]
        | undefined;
    }
  ) => {
    counted.bubbles(bubbles.map(({ text }) => text));
    buttons.push(...(options.buttons ?? []).flat().map(({ label }) => label));
    return bubbles.map((_, index) => ({
      mode: "native" as const,
      id: `${options.idempotencyKey}:${String(index)}`,
    }));
  },
  askChoice: async (_conversation: ConversationRef, prompt: string) => {
    counted.one("ask", prompt);
    return { mode: "native" as const, id: "ask" };
  },
  sendFile: async (
    _conversation: ConversationRef,
    file: { readonly name: string },
    options: { readonly caption?: string | undefined }
  ) => {
    counted.one("file", options.caption ?? "");
    files.push(file.name);
    return { mode: "native" as const, id: file.name };
  },
  handoff: async (
    _conversation: ConversationRef,
    _purpose: string,
    url: string
  ) => {
    counted.one("link", url);
    return { mode: "native" as const, id: url };
  },
};

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: async () => ({ plane: controlPlane }) },
    stackFor: () => ({
      channel,
      blob: { get: async () => new Uint8Array([1, 2, 3]) },
      connectorFor: () => ({ unaskable: async () => [] }),
      llm: {
        complete: async () => {
          if (composed === undefined) throw new Error("No composer here.");
          // As the port ends a call that finished: a cut one's words never go (SXS4-7).
          return { text: composed, finishReason: "stop" };
        },
        decide: async (request: {
          readonly questions: readonly { readonly id: string }[];
        }) => {
          if (askedChance === undefined) throw new Error("Late.");
          return {
            answers: request.questions.map(({ id }) => ({
              id,
              value: askedChance !== undefined && askedChance >= 0.5,
              probability: askedChance,
            })),
          };
        },
      },
    }),
    ledger: { require: async () => undefined, record: async () => undefined },
    meter: { flush: async () => undefined },
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(() => {
  counted = messageCount();
  buttons = [];
  files = [];
  urlButtons = true;
  composed = undefined;
  askedChance = undefined;
  policy = policies.telegram;
  state.store = false;
  state.provider = undefined;
  state.filed = [];
});

let people = 0;

async function aPerson(on: ChannelId = "telegram") {
  people += 1;
  const externalId = `page-words-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: on,
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageMethod: "self_declare",
    })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: on,
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, conversationId, channel: on };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

/** A code job whose findings stood, with nothing made but its "How I got this" page. */
async function pageOnlyJob(
  who: Person,
  input: {
    readonly label: string;
    readonly request: string;
    readonly claims: readonly string[];
    /** Another kind of job, with the PDF it made beside its page (RLN2). */
    readonly research?: { readonly pdf: string; readonly sheet?: string };
    /** The page's own title, where not the code job's "How I got this" (PBU12). */
    readonly pageTitle?: string;
  }
) {
  const id = randomUUID();
  const spec = workerKinds[input.research === undefined ? "code" : "research"];
  const at = Date.now();
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    channel: who.channel,
    subjectHash: "h",
    originTurnKey: `turn-${id}`,
    kind: input.research === undefined ? "code" : "research",
    label: input.label,
    request: input.request,
    assignment: `${input.request} From their file.`,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(at + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    createdAt: new Date(at - 60_000),
  });
  await moveTask(database, { taskId: id, to: "running", now: at });
  const pageId = randomUUID();
  await createMadeFile(database, {
    id: pageId,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "us",
    taskId: id,
    kind: "page",
    format: "pdf",
    title: input.pageTitle ?? `How I got this: ${input.label}`,
    name: "how-i-got-this.json",
    mediaType: "application/pdf",
    bytes: 3,
    blobKey: `made/${pageId}`,
    expiresAt: new Date(at + 86_400_000),
  });
  if (input.research !== undefined) {
    const pdfId = randomUUID();
    await createMadeFile(database, {
      id: pdfId,
      conversationId: who.conversationId,
      userId: who.userId,
      market: "us",
      taskId: id,
      kind: "document",
      format: "pdf",
      title: input.research.pdf,
      name: "comparison.pdf",
      mediaType: "application/pdf",
      bytes: 3,
      blobKey: `made/${pdfId}`,
      expiresAt: new Date(at + 86_400_000),
    });
    // A second document beside it, a spreadsheet of the same comparison (PBU12).
    if (input.research.sheet !== undefined) {
      const sheetId = randomUUID();
      await createMadeFile(database, {
        id: sheetId,
        conversationId: who.conversationId,
        userId: who.userId,
        market: "us",
        taskId: id,
        kind: "document",
        format: "xlsx",
        title: input.research.sheet,
        name: "comparison.xlsx",
        mediaType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        bytes: 3,
        blobKey: `made/${sheetId}`,
        expiresAt: new Date(at + 86_400_000),
      });
    }
  }
  const claims = input.claims.map((text) => ({ text, evidence: [] }));
  await saveTaskReport(database, {
    taskId: id,
    report: { claims, could_not_check: [] },
  });
  await moveTask(database, { taskId: id, to: "judging", now: at });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now: at,
    verdict: "pass",
    judged: {
      kept: claims,
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  });
  return id;
}

/** Nine repeated charges, each its own row with its own amount, and the total they asked. */
const nineRows = [
  ...[
    ["Orchard Lane Grocer", "18.40"],
    ["Bluefin Fuel", "52.10"],
    ["Tallow & Wick", "9.99"],
    ["Northgate Pharmacy", "14.25"],
    ["Copperline Transit", "3.50"],
    ["Mossbank Books", "22.00"],
    ["Juniper Hall Cinema", "31.80"],
    ["Pebble Street Bakery", "6.75"],
    ["Harbourview Parking", "12.00"],
  ].map(
    ([merchant = "", amount = ""]) =>
      `${merchant}, ${amount}, was charged twice on the same day.`
  ),
  "Eating out came to 486.30 in October.",
];

const rowsAsk =
  "List each charge that went through twice, with its amount, and how much I spent eating out.";

describe("a code job with only its page sends one message, its link on the words (MW3)", () => {
  it("on Telegram: one message, the page's link a button on it, no card after it", async () => {
    const who = await aPerson();
    const id = await pageOnlyJob(who, {
      label: "Repeated charges",
      request: rowsAsk,
      claims: nineRows,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("text");
    expect(buttons).toContain("How I got this: Repeated charges");
    expect(files).toEqual([]);
    // The page went with the words, so nothing of the job is left to send.
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("on iMessage, which draws no buttons: one message, the link its last line", async () => {
    policy = policies.imessage;
    urlButtons = false;
    const who = await aPerson("imessage");
    const id = await pageOnlyJob(who, {
      label: "Loan repayments",
      request: "What is my monthly repayment over 20 years?",
      claims: ["The monthly repayment works out to 1,240 over 20 years."],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    const words = counted.arrived[0]?.words ?? "";
    expect(words).toContain("1,240");
    expect(words.split("\n").at(-1)).toMatch(/^https:\/\/\S+\/files\/\S+$/u);
    expect(buttons).toEqual([]);
  });

  it("where one reply is off, the page goes as its card after the words, as before", async () => {
    oneReplyOffForThisTest();
    const who = await aPerson();
    const id = await pageOnlyJob(who, {
      label: "Fuel spend",
      request: "How much did I spend on fuel?",
      claims: ["Fuel came to 212.40 in October."],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(buttons).not.toContain("How I got this: Fuel spend");
  });
});

/**
 * The live comparison asked as a PDF on 2026-12-10: the answer, its page's button, then a second
 * message, the PDF's title and its link in their own store. A PDF filed in their store now rides on
 * the answer as a button beside the page's, so one message goes; with no store, the PDF follows the
 * words as itself, as before (RLN2).
 */
describe("a job's PDF filed in their own store rides on its words (RLN2)", () => {
  const comparison = {
    label: "Notion vs Coda",
    request: "Compare Notion and Coda for a small team, as a one-page PDF.",
    claims: [
      "Notion's Plus plan is 10 a seat each month.",
      "Coda's Pro plan is 12 a doc maker each month.",
    ],
    research: { pdf: "Notion vs Coda one-page PDF" },
  };

  it("on Telegram, with their store: one message, the PDF's link a button beside the page's, no file after it", async () => {
    state.store = true;
    const who = await aPerson();
    const id = await pageOnlyJob(who, comparison);
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.as).toBe("text");
    expect(state.filed).toEqual(["Notion vs Coda one-page PDF"]);
    // Each button says what it opens (PBU12).
    expect(buttons).toEqual(["Open the page", "Open in your Google Drive"]);
    expect(files).toEqual([]);
    expect(counted.arrived.map(({ words }) => words).join("\n")).not.toContain(
      "https://drive.example/"
    );
    await expect(unsentFilesOfTasks(database, [id])).resolves.toEqual([]);
  });

  it("on iMessage, which draws no buttons, with their store: one message, the PDF's link a last line", async () => {
    state.store = true;
    policy = policies.imessage;
    urlButtons = false;
    const who = await aPerson("imessage");
    const id = await pageOnlyJob(who, comparison);
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(counted.arrived[0]?.words).toContain(
      "https://drive.example/file/d/1"
    );
    expect(files).toEqual([]);
  });

  // Live on v0.33.41: the page's button and the PDF's both read "Asana vs Trello one-page PDF", the
  // job's title, so nobody could tell which opened what (PBU12).
  it("two buttons, two labels: the page's and the drive's each say what it opens, whatever the job's title", async () => {
    state.store = true;
    const who = await aPerson();
    const id = await pageOnlyJob(who, {
      ...comparison,
      pageTitle: "Notion vs Coda one-page PDF",
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    expect(buttons).toEqual(["Open the page", "Open in your Google Drive"]);
    expect(new Set(buttons).size).toBe(buttons.length);
  });

  it("names their OneDrive where the PDF went there", async () => {
    state.store = true;
    state.provider = "microsoft";
    const who = await aPerson();
    const id = await pageOnlyJob(who, {
      ...comparison,
      pageTitle: "Notion vs Coda one-page PDF",
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(buttons).toEqual(["Open the page", "Open in your OneDrive"]);
  });

  it("says their drive without a name where code does not know which it is", async () => {
    state.store = true;
    state.provider = "another-store";
    const who = await aPerson();
    const id = await pageOnlyJob(who, {
      ...comparison,
      research: { pdf: "Notion vs Coda spreadsheet" },
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(buttons).toEqual(["Open the page", "Open in your drive"]);
  });

  // Two documents filed beside the page: "Open in your Google Drive" twice would not tell the PDF
  // from the spreadsheet, so each keeps its own title; the page's still says what it opens (PBU12).
  it("two documents filed beside the page: no two buttons share a label", async () => {
    state.store = true;
    const who = await aPerson();
    const id = await pageOnlyJob(who, {
      ...comparison,
      pageTitle: "Notion vs Coda one-page PDF",
      research: {
        pdf: "Notion vs Coda one-page PDF",
        sheet: "Notion vs Coda spreadsheet",
      },
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(state.filed).toHaveLength(2);
    expect(buttons).toHaveLength(3);
    expect(buttons[0]).toBe("Open the page");
    expect(new Set(buttons).size).toBe(buttons.length);
    expect(buttons.slice(1).toSorted()).toEqual([
      "Notion vs Coda one-page PDF",
      "Notion vs Coda spreadsheet",
    ]);
  });

  it("with no store of theirs, the PDF follows the words as itself, as before", async () => {
    const who = await aPerson();
    const id = await pageOnlyJob(who, comparison);
    counted.from("ask");
    await deliverIfFinished(id);
    expect(state.filed).toEqual([]);
    expect(buttons).not.toContain("Notion vs Coda one-page PDF");
    // One button only, the page's: it keeps its own title (PBU12).
    expect(buttons).toEqual(["How I got this: Notion vs Coda"]);
    expect(files).toEqual(["comparison.pdf"]);
    expect(counted.perMessage()).toEqual({ ask: 2 });
  });
});

describe("every row they asked for is in the words, beside a page too (MW4)", () => {
  it("nine asked rows and a total, with no composer and no reading: every row, each with its amount", async () => {
    const who = await aPerson();
    const id = await pageOnlyJob(who, {
      label: "Repeated charges",
      request: rowsAsk,
      claims: nineRows,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    const words = counted.arrived[0]?.words ?? "";
    for (const amount of [
      "18.40",
      "52.10",
      "9.99",
      "14.25",
      "3.50",
      "22.00",
      "31.80",
      "6.75",
      "12.00",
      "486.30",
    ]) {
      expect(words).toContain(amount);
    }
  });

  it("a composer that sums the rows the person asked to see: the rows go instead, in another language too", async () => {
    composed = "Neun Abbuchungen erscheinen doppelt. Essen: 486,30.";
    askedChance = 0.9;
    const who = await aPerson();
    const rows = [
      "Bäckerei Lindenhof, 4,20, wurde am selben Tag zweimal abgebucht.",
      "Tankstelle Ostring, 61,00, wurde am selben Tag zweimal abgebucht.",
      "Stadtwerke Kiel, 38,15, wurde am selben Tag zweimal abgebucht.",
      "Essen außer Haus kam im Oktober auf 486,30.",
    ];
    const id = await pageOnlyJob(who, {
      label: "Doppelte Abbuchungen",
      request:
        "Welche Abbuchungen gingen doppelt durch, mit Betrag, und was habe ich fürs Essen ausgegeben?",
      claims: rows,
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    const words = counted.arrived[0]?.words ?? "";
    expect(words).toContain("4,20");
    expect(words).toContain("61,00");
    expect(words).toContain("38,15");
    expect(words).toContain("486,30");
  });

  it("where the reading finds the findings past a short answer are extra detail, the short answer stands", async () => {
    composed = "Fuel came to 212.40 in October.";
    askedChance = 0.05;
    const who = await aPerson();
    const id = await pageOnlyJob(who, {
      label: "Fuel spend",
      request: "How much did I spend on fuel?",
      claims: [
        "Fuel came to 212.40 in October.",
        "The largest fuel charge was 61.00 at a station on the ring road.",
      ],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    const words = counted.arrived[0]?.words ?? "";
    expect(words).toContain("212.40");
    expect(words).not.toContain("61.00");
  });
});

// JC9: with the daily notice due, it was folded on a line of its own after the link (DN2's line
// after an address), so the link was no longer the last line (MW3). Told two days ago here, so the
// notice is due whatever the hour.
describe("a notice due beside a page's link on the words (JC9)", () => {
  it("on iMessage: the notice is said at the end of the words, and the link stays the last line", async () => {
    policy = policies.imessage;
    urlButtons = false;
    const who = await aPerson("imessage");
    await database
      .update(channelIdentities)
      .set({ disclosedAt: new Date(Date.now() - 2 * 86_400_000) })
      .where(eq(channelIdentities.userId, who.userId));
    const id = await pageOnlyJob(who, {
      label: "Loan repayments",
      request: "What is my monthly repayment over 20 years?",
      claims: ["The monthly repayment works out to 1,240 over 20 years."],
    });
    counted.from("ask");
    await deliverIfFinished(id);
    expect(counted.perMessage()).toEqual({ ask: 1 });
    const lines = (counted.arrived[0]?.words ?? "").split("\n");
    expect(lines.at(-1)).toMatch(/^https:\/\/\S+\/files\/\S+$/u);
    expect(lines.at(-2)).toMatch(/your AI agent\.\)$/u);
    expect(lines.join("\n").match(/your AI agent\.\)/gu)).toHaveLength(1);
  });
});
