/**
 * A comparison asked for as a file comes as that file (decision CMD4): the founder's ask of
 * 2026-12-10, "make me a one-page PDF comparing HubSpot and Pipedrive for a 5-person sales team",
 * got its page alone, a button titled "HubSpot vs Pipedrive PDF", since a page made ended the
 * making before any file. Through the real `prepareResultFile`, the real research page and the real
 * local documents adapter, on real SQL; the stores, a page reader that reads nothing and the blob
 * store are stood in for, as `asked-in-file.test.ts` does. Other products than the finding's, and
 * every figure made up.
 */
import { randomUUID } from "node:crypto";
import { createMadeFile } from "@db/services/files";
import { madeFiles } from "@db/schema/files";
import type { SettledLead } from "@core/orchestration/pick";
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
import { eq } from "drizzle-orm";
import * as Database from "@db";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import { workerKinds } from "@core/orchestration/kinds";
import type { WorkerClaim } from "@core/orchestration/report";
import { storedPageMediaType } from "@core/pages/model";
import type { MetricLabels } from "@core/ports/telemetry";
import { conversationMessages } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { readTask } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import type * as Trace from "@agent/lib/messaging/trace";
import { seedRegistry } from "@tests/helpers/prompts";

interface Kept {
  readonly blobs: Map<string, { bytes: Uint8Array; mediaType: string }>;
  /** No page can be kept, so the file stands in for it. */
  noPage: boolean;
  /** Each metric counted, by name and labels. */
  readonly metrics: { name: string; labels: MetricLabels }[];
  /**
   * How the decision layer reads the form their words ask the result in (CMD7): its choice and
   * chance, or none, where no reading comes and their words' own form is taken.
   */
  form: { value: string; probability: number } | undefined;
  /** Each message the form was asked of. */
  readonly formAsked: string[];
  /** The document maker is down: every file it is asked for fails. */
  renderFails: boolean;
}
const kept = vi.hoisted((): Kept => ({
  blobs: new Map(),
  noPage: false,
  metrics: [],
  form: undefined,
  formAsked: [],
  renderFails: false,
}));

const documents = createLocalDocumentsPort();

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      // A job's day is the market's, as the meter holds the person to it (PRG212).
      spendFor: (market: string) => plane.markets[market]?.spend,
      // The real registry on its deployed seeds: what a job is told is worded as production words it.
      get prompts() {
        return seedRegistry;
      },
      meter: { flush: async () => undefined },
      telemetry: { newTraceId: () => "e".repeat(32) },
      stackFor: () => ({
        // The kind reader is a model call; with none here a job keeps the coordinator's kind. The
        // form their words ask the result in is read as a test sets it (CMD7).
        llm: {
          decide: (request: {
            readonly questions: readonly { readonly id: string }[];
            readonly input: readonly {
              readonly content: readonly { readonly text?: string }[];
            }[];
          }) => {
            const asked = request.questions.some(
              ({ id }) => id === "result_file_form"
            );
            if (!asked || kept.form === undefined) {
              return Promise.reject(new Error("No model here."));
            }
            kept.formAsked.push(request.input[0]?.content[0]?.text ?? "");
            return Promise.resolve({
              answers: [{ id: "result_file_form", ...kept.form }],
              answeredBy: "typesafe",
            });
          },
        },
        document: {
          ...documents,
          render: (...args: Parameters<typeof documents.render>) =>
            kept.renderFails
              ? Promise.reject(new Error("The document maker is down."))
              : documents.render(...args),
        },
        // Nothing is read again for the page's cards and pictures.
        pageRead: {
          read: async () => {
            throw new Error("Nothing is read here.");
          },
        },
        blob: {
          put: async (
            key: string,
            bytes: Uint8Array,
            meta: { readonly mediaType: string }
          ) => {
            if (kept.noPage && meta.mediaType === storedPageMediaType) {
              throw new Error("The page store is down.");
            }
            kept.blobs.set(key, { bytes, mediaType: meta.mediaType });
          },
          get: async (key: string) => kept.blobs.get(key)?.bytes,
          delete: async (key: string) => {
            kept.blobs.delete(key);
          },
          // Their kept originals are listed, as a code job's brief reads them (SXS2-P1-12).
          list: async (prefix: string) =>
            [...kept.blobs]
              .filter(([key]) => key.startsWith(`${prefix}/`))
              .map(([key, value]) => ({
                key,
                bytes: value.bytes.length,
                modifiedAt: Date.now(),
              })),
          deletePrefix: async () => 0,
        },
      }),
    },
  };
});
// Their files go to the chat: the report is a PDF, as the acceptance run's research one was.
vi.mock("@agent/lib/documents/stores", () => ({
  destinationOf: async () => ({ to: "phone" }),
}));
vi.mock("@agent/lib/teams/kits", () => ({
  brandLookFor: async () => undefined,
}));
// A job's start, as `answer-quoted-under.test.ts` runs it: no worker ever starts, and nothing is sent.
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
  sendOwed: () => Promise.resolve({ outcome: "sent", parts: [] }),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<typeof Trace>()),
  auditLater: () => undefined,
  traceMetric: (name: string, _value: number, labels: MetricLabels = {}) => {
    kept.metrics.push({ name, labels });
  },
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
vi.mock("@agent/lib/errands/siblings", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tellSiblingsOf: () => Promise.resolve(),
}));

const client = new PGlite();
const database = drizzle(client);
const { prepareResultFile, pageOnWords } =
  await import("@agent/lib/documents/results");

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
  kept.blobs.clear();
  kept.noPage = false;
  kept.metrics.length = 0;
  kept.form = undefined;
  kept.formAsked.length = 0;
  kept.renderFails = false;
});

let people = 0;

const findings: readonly WorkerClaim[] = [
  {
    text: "Zoho CRM Standard costs $14 a user a month billed annually.",
    evidence: [],
  },
  {
    text: "Freshsales Growth costs $9 a user a month billed annually.",
    evidence: [],
  },
];

/** The comparison's lead as code settled it: a pick and its table (`leadOfJob`'s shape). */
const lead: SettledLead = {
  pick: {
    choice: "Freshsales",
    reason: "Freshsales Growth costs $9 a user a month billed annually.",
    facts: ["Freshsales Growth costs $9 a user a month billed annually."],
    doubts: [],
  },
  compared: true,
  // A pick between options they named, each with its price line: owed its page (STY17).
  options: ["Zoho CRM", "Freshsales"],
  prices: [
    "Zoho CRM Standard: $14 a user a month",
    "Freshsales Growth: $9 a user a month",
  ],
  table: {
    caption: "Price per user",
    columns: ["Option", "Price per user"],
    rows: [
      ["Zoho CRM", "$14 a month"],
      ["Freshsales", "$9 a month"],
    ],
    pickRow: 1,
  },
};

/** A finished comparison job, its one message theirs, and its worker as the judge left it. */
async function comparisonJob(
  ask: string,
  judged: {
    readonly kept: readonly WorkerClaim[];
    readonly lead?: SettledLead | undefined;
  } = { kept: findings, lead },
  /** Started by a tap, as a plan's Start starts one: their ask is its context, not its own. */
  byTap = false
) {
  people += 1;
  const externalId = `cmd-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "us",
  });
  const turnKey = `turn-${externalId}`;
  const [message] = await database
    .insert(conversationMessages)
    .values({
      conversationId,
      channel: "telegram",
      direction: "in" as const,
      body: ask,
      status: "received" as const,
      claimKey: turnKey,
    })
    .returning({ id: conversationMessages.id });
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "us",
    channel: "telegram",
    subjectHash: "h",
    originTurnKey: turnKey,
    ownMessageIds: message === undefined || byTap ? [] : [String(message.id)],
    contextMessageIds:
      message === undefined || !byTap ? [] : [String(message.id)],
    kind: "research",
    label: "Zoho CRM vs Freshsales",
    request: ask,
    assignment: ask,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  const root = await readTask(database, id);
  if (!root) throw new Error("no job");
  const worker: TaskRow = {
    ...root,
    id: randomUUID(),
    judged: {
      kept: judged.kept,
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
      lead: judged.lead,
    },
  };
  return { root, worker };
}

/** What was kept for the job, by kind and media type, in the order it was kept. */
async function madeOf(root: TaskRow) {
  return (
    await database
      .select({
        kind: madeFiles.kind,
        name: madeFiles.name,
        mediaType: madeFiles.mediaType,
      })
      .from(madeFiles)
      .where(eq(madeFiles.taskId, root.id))
  ).map(
    ({ kind, name, mediaType }) =>
      `${kind} ${mediaType} ${name.split(".").at(-1) ?? ""}`
  );
}

/** A kept blob of this media type, read back with the product's own reader. */
async function readBack(format: "pdf" | "docx", mediaType: string) {
  const blob = [...kept.blobs.values()].find(
    (one) => one.mediaType === mediaType
  );
  if (!blob) throw new Error(`no ${format} was kept`);
  const back = await documents.readBack(
    { format, bytes: blob.bytes },
    { market: "us", signal: new AbortController().signal }
  );
  return back.text.replaceAll(/\s+/gu, " ");
}

const pdf = "application/pdf";
const docx =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("a comparison asked for as a file comes as that file (CMD4)", () => {
  it("keeps the PDF they asked for beside the page, both for the job, the PDF holding the findings", async () => {
    const { root, worker } = await comparisonJob(
      "make me a one-page PDF comparing Zoho CRM and Freshsales for a 5-person sales team"
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(file.beside?.row.kind).toBe("document");
    expect(file.beside?.row.mediaType).toBe(pdf);
    expect(file.besideMissing).toBe(undefined);
    expect(await madeOf(root)).toEqual([
      `page ${storedPageMediaType} json`,
      `document ${pdf} pdf`,
    ]);
    const words = await readBack("pdf", pdf);
    expect(words).toContain("Freshsales Growth costs $9 a user a month");
    expect(words).toContain("Zoho CRM Standard costs $14 a user a month");
    // The page's link rides on the words, and the PDF follows them as itself.
    const onWords = await pageOnWords(root, file);
    expect(onWords).toBeDefined();
  });

  it("makes a Word file where their words ask for one", async () => {
    const { root, worker } = await comparisonJob(
      "compare Zoho CRM and Freshsales for us and send it as a Word document"
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(docx);
    expect(await readBack("docx", docx)).toContain(
      "Freshsales Growth costs $9 a user a month"
    );
  });

  it("keeps the page alone where their words name no file, as before", async () => {
    const { root, worker } = await comparisonJob(
      "compare Zoho CRM and Freshsales for a 5-person sales team"
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(file.beside).toBe(undefined);
    expect(await madeOf(root)).toEqual([`page ${storedPageMediaType} json`]);
  });

  it("makes no second PDF where the job's own worker made one", async () => {
    const { root, worker } = await comparisonJob(
      "make me a one-page PDF comparing Zoho CRM and Freshsales"
    );
    await createMadeFile(database, {
      conversationId: root.conversationId,
      userId: root.userId,
      market: root.market,
      taskId: root.id,
      id: randomUUID(),
      kind: "document",
      format: "pdf",
      name: "zoho-crm-vs-freshsales.pdf",
      mediaType: pdf,
      bytes: 10,
      blobKey: `made/test/${randomUUID()}`,
      title: "Zoho CRM vs Freshsales",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(file.beside).toBe(undefined);
    expect(file.besideMissing).toBe(undefined);
    // Its page rides on the words beside the worker's PDF, never dropped: the private copy's run of
    // the same ask (10 December) sent the worker's PDF and no page at all, its answer a full one,
    // whose page goes only on the words.
    expect(await pageOnWords(root, file)).toBeDefined();
  });

  /** The worker's own PDF of the job, kept as `make_document` keeps one; its id. */
  async function workersPdf(root: TaskRow) {
    const id = randomUUID();
    await createMadeFile(database, {
      conversationId: root.conversationId,
      userId: root.userId,
      market: root.market,
      taskId: root.id,
      id,
      kind: "document",
      format: "pdf",
      name: "zoho-crm-vs-freshsales.pdf",
      mediaType: pdf,
      bytes: 10,
      blobKey: `made/test/${randomUUID()}`,
      title: "Zoho CRM vs Freshsales",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    return id;
  }

  it("makes ours where the worker's own PDF was held, standing in for it where it holds all of it that stood (CMD12)", async () => {
    const { root, worker } = await comparisonJob(
      "make me a PDF comparing Zoho CRM and Freshsales for a 5-person team"
    );
    const theirs = await workersPdf(root);
    const file = await prepareResultFile(root, [worker], undefined, [
      { files: [theirs], stood: [findings[0]?.text ?? "?"] },
    ]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(file.beside?.row.mediaType).toBe(pdf);
    expect(file.standsFor).toEqual([theirs]);
    expect(await readBack("pdf", pdf)).toContain(
      "Freshsales Growth costs $9 a user a month"
    );
  });

  it("makes ours where theirs was held, but stands in for none where a statement of theirs that stood is not in ours (CMD12)", async () => {
    const { root, worker } = await comparisonJob(
      "make me a PDF comparing Zoho CRM and Freshsales"
    );
    const theirs = await workersPdf(root);
    const file = await prepareResultFile(root, [worker], undefined, [
      {
        files: [theirs],
        stood: ["Zoho CRM's mobile app works offline on every plan."],
      },
    ]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(pdf);
    expect(file.standsFor).toBe(undefined);
  });

  it("makes ours where no check of theirs could be read, standing in for none (CMD12)", async () => {
    const { root, worker } = await comparisonJob(
      "make me a PDF comparing Zoho CRM and Freshsales"
    );
    await workersPdf(root);
    const file = await prepareResultFile(root, [worker], undefined, "every");
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(pdf);
    expect(file.standsFor).toBe(undefined);
  });

  it("says no 'couldn't make' where theirs was held and ours could not be made: the held line says it (CMD12)", async () => {
    const { root, worker } = await comparisonJob(
      "make me a PDF comparing Zoho CRM and Freshsales"
    );
    const theirs = await workersPdf(root);
    kept.renderFails = true;
    const file = await prepareResultFile(root, [worker], undefined, [
      { files: [theirs], stood: [] },
    ]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(file.beside).toBe(undefined);
    expect(file.besideMissing).toBe(undefined);
  });
});

/** Two short findings and no table or priced choice: owed nothing beside the words. */
const short = { kept: findings, lead: undefined };

describe("a file their words ask the result in is made, or one line says it was not (CMD7)", () => {
  it("makes the PDF of a short comparison owed no page, where the words name no page", async () => {
    const { root, worker } = await comparisonJob(
      "make me a PDF comparing Zoho CRM and Freshsales for my team",
      short
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("document");
    expect(file.row.mediaType).toBe(pdf);
    expect(await madeOf(root)).toEqual([`document ${pdf} pdf`]);
    expect(await readBack("pdf", pdf)).toContain(
      "Freshsales Growth costs $9 a user a month"
    );
  });

  it("says the PDF was not made where nothing was found to make it of", async () => {
    const { root, worker } = await comparisonJob(
      "make me a PDF comparing Zoho CRM and Freshsales for my team",
      { kept: [], lead: undefined }
    );
    expect(await prepareResultFile(root, [worker])).toEqual({
      held: "not_made",
      form: "pdf",
    });
    expect(await madeOf(root)).toEqual([]);
  });

  it("says a spreadsheet they asked for was not made, beside the page or alone", async () => {
    kept.form = { value: "sheet", probability: 0.93 };
    const paged = await comparisonJob(
      "put Zoho CRM against Freshsales in an excel sheet for my team"
    );
    const file = await prepareResultFile(paged.root, [paged.worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(file.besideMissing).toBe("sheet");
    expect(await madeOf(paged.root)).toEqual([
      `page ${storedPageMediaType} json`,
    ]);
    const alone = await comparisonJob(
      "put Zoho CRM against Freshsales in an excel sheet for my team",
      short
    );
    expect(await prepareResultFile(alone.root, [alone.worker])).toEqual({
      held: "not_made",
      form: "sheet",
    });
  });

  it("makes no PDF where the decision layer reads clearly that a PDF named is only a source", async () => {
    kept.form = { value: "none", probability: 0.95 };
    const { root, worker } = await comparisonJob(
      "compare the prices in this pdf with Freshsales and Zoho CRM"
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(file.beside).toBe(undefined);
    expect(file.besideMissing).toBe(undefined);
    expect(kept.formAsked).toHaveLength(1);
    expect(await madeOf(root)).toEqual([`page ${storedPageMediaType} json`]);
  });

  it("makes the Word file a message in another language asks for, on the reading", async () => {
    kept.form = { value: "word", probability: 0.9 };
    const { root, worker } = await comparisonJob(
      "compara Zoho CRM y Freshsales y mándamelo en un documento de Word"
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(docx);
  });

  it("asks nothing where their words name no file's form", async () => {
    kept.form = { value: "pdf", probability: 0.99 };
    const { root, worker } = await comparisonJob(
      "compare Zoho CRM and Freshsales for a 5-person sales team"
    );
    await prepareResultFile(root, [worker]);
    expect(kept.formAsked).toEqual([]);
  });
});

/**
 * The PDF writes "Rs" for "₹", which its font cannot draw, and the made copy must read back as
 * holding every finding: a private copy's run of a comparison asked as a PDF (2026-12-10) said "I
 * couldn't make the PDF this time" for a finding that opened "... starts at ₹585/mo/seat" (CMD8).
 */
describe("a PDF of findings in rupees reads back as holding them (CMD8)", () => {
  it("keeps the PDF beside the page where a finding's first words hold a rupee figure", async () => {
    const rupees: readonly WorkerClaim[] = [
      {
        text: "Zoho CRM Standard starts at ₹800/mo/seat at the displayed rate; taxes are extra.",
        evidence: [],
      },
      {
        text: "Freshsales Growth starts at ₹749/mo/seat billed annually.",
        evidence: [],
      },
    ];
    const { root, worker } = await comparisonJob(
      "make me a one-page PDF comparing Zoho CRM and Freshsales",
      { kept: rupees, lead }
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.besideMissing).toBe(undefined);
    expect(file.beside?.row.mediaType).toBe(pdf);
    expect(await readBack("pdf", pdf)).toContain("Rs 800/mo/seat");
  });
});

/**
 * A comparison started from its plan's Start has no message of its own: the ask is its context. A
 * private copy's run of 2026-12-10 ("make me a one-page PDF comparing Notion and Coda ...", its plan
 * shown and started) sent the page alone and no line, the form read off the job's label (CMD7).
 */
describe("a job started by a tap reads the ask it came from for the file's form (CMD7)", () => {
  it("makes the PDF the ask it came from asked for, beside the page", async () => {
    kept.form = { value: "pdf", probability: 0.99 };
    const { root, worker } = await comparisonJob(
      "make me a one-page PDF comparing Zoho CRM and Freshsales for a 5-person team",
      { kept: findings, lead },
      true
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(pdf);
    expect(kept.formAsked).toEqual([
      JSON.stringify({
        message:
          "make me a one-page PDF comparing Zoho CRM and Freshsales for a 5-person team",
      }),
    ]);
  });
});

/**
 * The cold check's own cases (2026-12-10): a file their words ask the result in is made of what the
 * job holds, or one true line says it was not, on every road through `prepareResultFile`, and a
 * file only named as a source is never made on a clear reading.
 */
describe("a file asked for, on every road (cold check, CMD7)", () => {
  it("reads the form from their own words where they wrote it in a second message", async () => {
    kept.form = { value: "pdf", probability: 0.97 };
    const { root, worker } = await comparisonJob(
      "compare Zoho CRM and Freshsales for a 5-person team\nas a pdf pls"
    );
    // Two messages of theirs: the asked line is the job's label, which names no file.
    const [second] = await database
      .insert(conversationMessages)
      .values({
        conversationId: root.conversationId,
        channel: "telegram",
        direction: "in" as const,
        body: "as a pdf pls",
        status: "received" as const,
        claimKey: `second-${root.id}`,
      })
      .returning({ id: conversationMessages.id });
    const both: TaskRow = {
      ...root,
      ownMessageIds: [...root.ownMessageIds, String(second?.id)],
    };
    const file = await prepareResultFile(both, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(pdf);
  });

  it("says the PDF was not made where the job is owed its document and the maker is down", async () => {
    kept.form = { value: "pdf", probability: 0.97 };
    kept.renderFails = true;
    const { root, worker } = await comparisonJob(
      "make me a PDF plan for moving our team from Zoho CRM to Freshsales",
      // A lead with a pick and no priced options: owed its document, never a page (OWN44).
      { kept: findings, lead: { pick: lead.pick } }
    );
    expect(
      await prepareResultFile(root, [worker], {
        mode: "full",
        assignment: "",
        brief: { answer: "plan", depth: "analysis" },
      })
    ).toEqual({ held: "not_made", form: "pdf" });
  });

  it("says the PDF was not made beside the page where the maker is down", async () => {
    kept.form = { value: "pdf", probability: 0.97 };
    kept.renderFails = true;
    const { root, worker } = await comparisonJob(
      "Zoho CRM aur Freshsales compare karo, ek PDF mein bhej do"
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(file.besideMissing).toBe("pdf");
  });

  it("says a deck they asked for was not made, beside the page", async () => {
    kept.form = { value: "deck", probability: 0.98 };
    const { root, worker } = await comparisonJob(
      "make slides comparing Zoho CRM and Freshsales for my team"
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.besideMissing).toBe("deck");
    expect(await madeOf(root)).toEqual([`page ${storedPageMediaType} json`]);
  });

  it("makes the PDF of a job that found one thing", async () => {
    kept.form = { value: "pdf", probability: 0.99 };
    const { root, worker } = await comparisonJob(
      "send me a pdf of what Freshsales costs for 5 people",
      { kept: findings.slice(1), lead: undefined }
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.mediaType).toBe(pdf);
    expect(await readBack("pdf", pdf)).toContain(
      "Freshsales Growth costs $9 a user a month"
    );
  });

  it("makes nothing where a short job's words only mention a PDF they sent, on a clear reading", async () => {
    kept.form = { value: "none", probability: 0.99 };
    const { root, worker } = await comparisonJob(
      "is the Freshsales price in the pdf I sent still right?",
      short
    );
    expect(await prepareResultFile(root, [worker])).toBe(undefined);
    expect(await madeOf(root)).toEqual([]);
  });

  it("makes the Word file a message names by its own name where no reading comes", async () => {
    const { root, worker } = await comparisonJob(
      "compare Zoho CRM and Freshsales and give it to me as a word doc"
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(docx);
  });
});

describe("a held worker document of other forms and roads (CMD12, cold check)", () => {
  async function workersDoc(root: TaskRow, form: "pdf" | "docx") {
    const id = randomUUID();
    await createMadeFile(database, {
      conversationId: root.conversationId,
      userId: root.userId,
      market: root.market,
      taskId: root.id,
      id,
      kind: "document",
      format: form,
      name: `worker-own.${form}`,
      mediaType: form === "pdf" ? pdf : docx,
      bytes: 10,
      blobKey: `made/test/${randomUUID()}`,
      title: "Worker's own",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    return id;
  }

  it("makes ours where a Word file their Spanish words ask for was held, standing in for it (CMD12, cold check)", async () => {
    kept.form = { value: "word", probability: 0.95 };
    const { root, worker } = await comparisonJob(
      "compara Zoho CRM y Freshsales y mándamelo en un documento de Word"
    );
    const theirs = await workersDoc(root, "docx");
    const file = await prepareResultFile(root, [worker], undefined, [
      { files: [theirs], stood: [findings[1]?.text ?? "?"] },
    ]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(docx);
    expect(file.standsFor).toEqual([theirs]);
  });

  it("makes no second PDF where the worker's PDF goes beside a held Word file of theirs (CMD12, cold check)", async () => {
    const { root, worker } = await comparisonJob(
      "make me a PDF comparing Zoho CRM and Freshsales"
    );
    await workersDoc(root, "pdf");
    const heldWord = await workersDoc(root, "docx");
    const file = await prepareResultFile(root, [worker], undefined, [
      { files: [heldWord], stood: [] },
    ]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside).toBe(undefined);
    expect(file.standsFor).toBe(undefined);
  });

  it("makes ours alone where a short job's worker PDF was held and no page is owed, standing in for it (CMD12, cold check)", async () => {
    kept.form = { value: "pdf", probability: 0.97 };
    const { root, worker } = await comparisonJob(
      "Freshsales aur Zoho ka price PDF mein bhejo",
      short
    );
    const theirs = await workersDoc(root, "pdf");
    const file = await prepareResultFile(root, [worker], undefined, [
      { files: [theirs], stood: [findings[0]?.text ?? "?"] },
    ]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.mediaType).toBe(pdf);
    expect(file.standsFor).toEqual([theirs]);
  });

  it("keeps theirs held unstood-in where a statement of theirs that stood is one ours does not hold (CMD12, cold check)", async () => {
    const { root, worker } = await comparisonJob(
      "make me a PDF comparing Zoho CRM and Freshsales"
    );
    const theirs = await workersDoc(root, "pdf");
    const file = await prepareResultFile(root, [worker], undefined, [
      {
        files: [theirs],
        stood: [findings[0]?.text ?? "?", "Zoho CRM has a 15-day free trial."],
      },
    ]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.beside?.row.mediaType).toBe(pdf);
    expect(file.standsFor).toBe(undefined);
  });
});

/**
 * The `planned` flag through its real caller (PBU9): `prepareResultFile` reads that a worker kept a
 * planned grid's share, and the page's line under its title is then the table's rows that say
 * something, never the first finding, which may answer nothing they asked. Before PBU9 the private
 * copy of 2026-12-10 led with "Pipedrive's billing currency table puts India under All other
 * locations, charged in USD". A job with no plan keeps its first finding as the lead.
 */
describe("a planned comparison's page leads with its table, through the real result file (PBU9)", () => {
  const unrelated: WorkerClaim = {
    text: "Zoho CRM bills in USD outside India.",
    evidence: [],
  };
  const tabled: SettledLead = {
    compared: true,
    table: {
      caption: "Price per user",
      columns: ["Option", "Price per user"],
      rows: [
        ["Zoho CRM", "$14 a month"],
        ["Freshsales", "Not found"],
      ],
      saysNothing: [1],
    },
    moreTables: [
      {
        caption: "Free trial",
        columns: ["Option", "Free trial"],
        rows: [
          ["Zoho CRM", "Not found"],
          ["Freshsales", "21 days"],
        ],
        saysNothing: [0],
      },
    ],
  };

  /** The line under the kept page's title, read back from what was stored. */
  function storedSummary() {
    const blob = [...kept.blobs.values()].find(
      (one) => one.mediaType === storedPageMediaType
    );
    if (!blob) throw new Error("no page was kept");
    // SAFETY: the page as the product stored it, read back as JSON.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The stored page's own shape.
    const page = JSON.parse(new TextDecoder().decode(blob.bytes)) as {
      readonly summary?: string;
    };
    return page.summary;
  }

  it("leads with the table's rows that say something where a worker kept a planned grid's share", async () => {
    const { root, worker } = await comparisonJob(
      "compare Zoho CRM and Freshsales for a 5-person sales team",
      { kept: [unrelated, ...findings], lead: tabled }
    );
    const planned: TaskRow = {
      ...worker,
      judged:
        worker.judged === null
          ? null
          : {
              ...worker.judged,
              grid: {
                options: ["Zoho CRM", "Freshsales"],
                items: [
                  { name: "Price per user", columns: [] },
                  { name: "Free trial", columns: [] },
                ],
                part: 0,
              },
            },
    };
    const file = await prepareResultFile(root, [planned]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(file.row.kind).toBe("page");
    expect(storedSummary()).toBe("• Zoho CRM · $14 a month");
  });

  it("keeps the first finding as the lead where no worker kept a planned grid's share", async () => {
    const { root, worker } = await comparisonJob(
      "compare Zoho CRM and Freshsales for a 5-person sales team",
      { kept: [unrelated, ...findings], lead: tabled }
    );
    const file = await prepareResultFile(root, [worker]);
    if (file === undefined || "held" in file) throw new Error("nothing kept");
    expect(storedSummary()).toBe(unrelated.text);
  });
});
