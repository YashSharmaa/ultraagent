/**
 * "What was asked" in a page or a file a job makes holds the message that started the job, never
 * the wider window its judge reads (decision SXS1-1). On the acceptance run of 2026-11-26 the
 * research PDF (scenario 06) opened with the person's diet, their sister's birthday and two
 * reminders, and the email job's Google Doc (scenario 16) with earlier asks and two link codes,
 * "Yes/start LINK-062530/start LINK-823574Go through my unread email...". Anyone they forward it
 * to reads that line. Through the real `prepareResultFile`, the real research page and the real
 * local documents adapter, on real SQL; the stores, a page reader that reads nothing and the
 * blob store are stood in for. The run's own words; the codes and findings made up.
 *
 * Since round 2 (SXS2-P1-1 to SXS2-P1-6) the job's own messages are a record fixed as it starts,
 * through the real `startTaskFromTurn`: a job started under a message that steered the turn (42's
 * "what's 17% of 2,340?", 43's "cancel the Tokyo one") answers the message it is for, its page says
 * that one, and its answer is quoted under it; a change's words are theirs, never the coordinator's
 * rewrite; and a made thing that would carry another message of theirs is held back.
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
import { eq } from "drizzle-orm";
import type { ScheduleToFn } from "eve/schedules";
import * as Database from "@db";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import { spendCapIn } from "@core/browser/spend-cap";
import { wordsOfMessage } from "@core/documents/report";
import type { OriginalFormat } from "@core/media/originals";
import { workerKinds } from "@core/orchestration/kinds";
import type { WorkerClaim } from "@core/orchestration/report";
import { ownMessagesOf, shortTaskId } from "@core/orchestration/task";
import { storedPageMediaType } from "@core/pages/model";
import type { MetricLabels } from "@core/ports/telemetry";
import { conversationMessages } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  openConversationTurn,
  providerIdsOfTurn,
  provisionChannelIdentity,
  settleConversationTurn,
} from "@db/services/messaging";
import { readTask, saveEvidence } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import type * as Trace from "@agent/lib/messaging/trace";
import { seedRegistry } from "@tests/helpers/prompts";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Kept {
  readonly blobs: Map<string, { bytes: Uint8Array; mediaType: string }>;
  /** No page can be kept, so the file stands in for it. */
  noPage: boolean;
  /** Each metric counted, by name and labels. */
  readonly metrics: { name: string; labels: MetricLabels }[];
}
const kept = vi.hoisted((): Kept => ({
  blobs: new Map(),
  noPage: false,
  metrics: [],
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
        // The kind reader is a model call; with none here a job keeps the coordinator's kind.
        llm: { decide: () => Promise.reject(new Error("No model here.")) },
        document: documents,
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
const { prepareResultFile } = await import("@agent/lib/documents/results");
const { adjustTaskFromTool: adjustTask, startTaskFromTurn } =
  await import("@agent/lib/orchestration/start");
const { keepTheirOriginals } = await import("@agent/lib/media/originals");
const { workspaceBriefOf } = await import("@agent/lib/compute/workspace/brief");
const { readWorkspace } = await import("@agent/lib/compute/workspace/places");
const { taskWorkerAuth } = await import("@agent/lib/orchestration/identity");
const { productionComposition } = await import("@compose/production");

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
});

/** The acceptance run's own messages, in the order the person sent them. */
const earlier = [
  "Quick one: if it's 4:30pm this Friday in Sydney, what time is that in Bengaluru and in New York? Also roughly how much is 250 AUD in rupees today?",
  "By the way, a few things about me so you can keep them in mind: I'm vegetarian, my sister Meera's birthday is 14 December, and I'm training for a 10K run in January.",
  "Remind me in 20 minutes to call the plumber. And every Monday at 9am, remind me to send the weekly update to the team.",
];
const research =
  "I need a proper deep dive, not a quick answer: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Give me sources and a clear recommendation.";
const email =
  "Go through my unread email from the last 3 days and tell me only what actually needs me. Then draft a reply to the most urgent one, but don't send it.";

let people = 0;

/** Findings as a worker typed them, made up. */
const plainFindings: readonly WorkerClaim[] = [
  { text: "Granola Business is $14 a seat a month.", evidence: [] },
  { text: "Fireflies Pro is $18 a seat a month.", evidence: [] },
  { text: "Otter Business is $20 a seat a month.", evidence: [] },
];

/** A worker of the job that handed back these findings, as the judge left them. */
function handedBack(root: TaskRow, findings: readonly WorkerClaim[]) {
  return {
    ...root,
    id: randomUUID(),
    judged: {
      kept: findings,
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  };
}

/**
 * A finished job and its one worker: the earlier messages on turns of their own, the job's own
 * turn holding `own`, and the job's request the wider window its judge reads, as `askedInTurn`
 * builds it. Its record holds the messages of its own turn it answers, as `jobRecordOf` fixes
 * them at its start (SXS2-P1-1): the one of them that is an ask, or the one its label names.
 */
async function finishedJob(
  own: readonly string[],
  label: string,
  findings: readonly WorkerClaim[] = plainFindings,
  kind: "research" | "connector" = "research"
) {
  people += 1;
  const externalId = `asked-${String(people)}`;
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
  await database.insert(conversationMessages).values(
    earlier.map((body, at) => ({
      conversationId,
      channel: "telegram",
      direction: "in" as const,
      body,
      status: "received" as const,
      claimKey: `earlier-${externalId}-${String(at)}`,
    }))
  );
  const ids = (
    await database
      .insert(conversationMessages)
      .values(
        own.map((body) => ({
          conversationId,
          channel: "telegram",
          direction: "in" as const,
          body,
          status: "received" as const,
          claimKey: turnKey,
        }))
      )
      .returning({ id: conversationMessages.id })
  ).map(({ id }) => String(id));
  const record = ownMessagesOf(
    own.map((body) => ({
      words: wordsOfMessage(body),
      hasFiles: false,
      thisTurn: true,
    })),
    { label }
  ).flatMap((at) => ids[at] ?? []);
  const id = randomUUID();
  const spec = workerKinds[kind];
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "us",
    channel: "telegram",
    subjectHash: "h",
    originTurnKey: turnKey,
    ownMessageIds: record,
    kind,
    label,
    // What its judge reads: the whole window, as before.
    request: [...earlier, ...own].join("\n"),
    assignment: own.join("\n"),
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
  return { root, worker: handedBack(root, findings) };
}

/** What `prepareResultFile` kept, by its kind, or that it held it back (SXS2-P1-6). */
function keptKind(file: Awaited<ReturnType<typeof prepareResultFile>>) {
  if (file === undefined) return undefined;
  return "held" in file ? "held" : file.row.kind;
}

/** The words of what was kept for the job: the page's JSON, or the file read back. */
async function keptWords() {
  const [made] = [...kept.blobs.values()];
  if (!made) throw new Error("nothing was kept");
  if (made.mediaType === storedPageMediaType) {
    return new TextDecoder().decode(made.bytes);
  }
  const back = await documents.readBack(
    { format: "pdf", bytes: made.bytes },
    { market: "us", signal: new AbortController().signal }
  );
  return back.text;
}

describe("what a job's page or file says was asked (SXS1-1)", () => {
  it("holds the research ask alone on its page, never the earlier messages (06)", async () => {
    const { root, worker } = await finishedJob([research], "Notetakers");
    // The judge's window still holds everything before it.
    expect(root.request).toContain("Meera");
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("page");
    const words = await keptWords();
    expect(words).toContain(research);
    expect(words).not.toMatch(/Meera|vegetarian|plumber|Sydney/u);
  });

  it("holds the email ask alone in the file, with no link codes and no earlier asks (16)", async () => {
    kept.noPage = true;
    const { root, worker } = await finishedJob(
      ["Yes", "/start LINK-062530", "/start LINK-823574", email],
      "Unread email from the last 3 days"
    );
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("document");
    const words = (await keptWords()).replaceAll(/\s+/gu, " ");
    // Its record is the message that asked, so the bare "Yes" before it is no longer run into it.
    expect(words).toContain("What was asked: Go through my unread email");
    expect(words).not.toMatch(/LINK-|\/start|Meera|plumber|Sydney|Yes Go/u);
  });
});

/**
 * Why the acceptance run's research (06) went as a PDF and not its hosted page: every finding opened
 * with a link written as markup, "[Granola pricing](https://www.granola.ai/pricing): Basic $0 ...",
 * and the page's check looked for it as typed, while the page shows a link's label and keeps its
 * address with the sources. The run's own first words of each finding; the rest made up.
 */
describe("the hosted page is the research hand-back (SXS1-6)", () => {
  const linked: readonly WorkerClaim[] = [
    {
      text: "[Granola pricing](https://www.granola.ai/pricing): Basic $0, Business $14/seat monthly, Enterprise from $35/seat/month.",
      evidence: [],
    },
    {
      text: "[Fireflies auto-delete](https://guide.fireflies.ai/articles/7870593373-learn-about-the-auto-delete-meeting-feature) is Enterprise-only, for future meetings only.",
      evidence: [],
    },
    {
      text: "[Fireflies billing guide](https://guide.fireflies.ai/articles/9606045468-fireflies-billing-terms): Pro $18 monthly or $10 on annual billing per seat.",
      evidence: [],
    },
  ];

  it("keeps the page for findings that open with a link, as the run's did", async () => {
    const { root, worker } = await finishedJob(
      [research],
      "Notetakers",
      linked
    );
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("page");
    const words = await keptWords();
    expect(words).toContain("Granola pricing: Basic $0");
    expect(words).not.toContain("](https://");
  });

  it("where no page can be kept, keeps a PDF that shows each link as its label", async () => {
    kept.noPage = true;
    const { root, worker } = await finishedJob(
      [research],
      "Notetakers",
      linked
    );
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("document");
    const words = (await keptWords()).replaceAll(/\s+/gu, " ");
    expect(words).toContain("Granola pricing: Basic $0");
    expect(words).not.toContain("](https://");
  });
});

/**
 * A job that read their own mail, events or contacts hands back in the chat, never as a file of
 * its own (decision SXS3-14). The acceptance run's inbox job (16) answered four lines' worth in a
 * Google Doc it made in their Drive unasked, "Unread email from the last 3 days", which kept what
 * it read of their mail there. The run's own ask and label; the findings made up.
 */
describe("a connector job makes no report file (SXS3-14)", () => {
  const fromTheirMail: readonly WorkerClaim[] = [
    {
      text: "Cloudly renews your plan on 3 Dec for $236, and your bank will send an approval link.",
      evidence: [],
    },
    {
      text: "Your card ending 8005 had a purchase of ₹10,828 on 25 Nov converted to EMI.",
      evidence: [],
    },
    {
      text: "The Security scans check failed on a pull request in your code host.",
      evidence: [],
    },
    {
      text: "Your VPS provider's support line is down until tomorrow morning.",
      evidence: [],
    },
  ];

  it("keeps no page and no file for a connector job, where the same findings in research would get one", async () => {
    const asResearch = await finishedJob(
      [email],
      "Unread email from the last 3 days",
      fromTheirMail
    );
    expect(
      await prepareResultFile(asResearch.root, [asResearch.worker])
    ).toBeDefined();
    kept.blobs.clear();
    const { root, worker } = await finishedJob(
      [email],
      "Unread email from the last 3 days",
      fromTheirMail,
      "connector"
    );
    expect(root.kind).toBe("connector");
    expect(await prepareResultFile(root, [worker])).toBeUndefined();
    expect(kept.blobs.size).toBe(0);
  });
});

let chats = 0;

/** A person's own chat, as `answer-quoted-under.test.ts` makes one, with a subject of its own. */
async function aChat() {
  chats += 1;
  const externalId = `record-${String(chats)}`;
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
  return {
    userId: identity.userId,
    conversationId,
    externalId,
    subjectHash: `abcdef${String(chats).padStart(10, "0")}`,
  };
}

type Chat = Awaited<ReturnType<typeof aChat>>;

/** One message of theirs on a turn of its own, left open, as a message that steers one leaves it. */
async function theirTurn(chat: Chat, turnKey: string, body: string) {
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId: chat.conversationId,
      channel: "simulator",
      direction: "in",
      body,
      status: "received",
      claimKey: turnKey,
      providerMessageId: `message-${turnKey}`,
    })
    .returning({ id: conversationMessages.id });
  if (!row) throw new Error("no message");
  await openConversationTurn(database, {
    turnKey,
    conversationId: chat.conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  return { id: row.id, providerMessageId: `message-${turnKey}` };
}

/**
 * Several messages of theirs that one turn claimed together, left open, in the order they came: a
 * file's body is the note intake writes for it, and its row names the file as the adapter did.
 */
async function theirMessages(
  chat: Chat,
  turnKey: string,
  messages: readonly (
    | { readonly body: string }
    | { readonly file: string; readonly body?: undefined }
  )[]
) {
  const rows = await database
    .insert(conversationMessages)
    .values(
      messages.map((message, at) => ({
        conversationId: chat.conversationId,
        channel: "simulator",
        direction: "in" as const,
        body:
          message.body ??
          ("file" in message ? `[sent a file: ${message.file}]` : ""),
        attachments:
          "file" in message
            ? [
                {
                  kind: "document" as const,
                  mediaType: "application/pdf",
                  reference: `file-${turnKey}-${String(at)}`,
                  name: message.file,
                },
              ]
            : [],
        status: "received" as const,
        claimKey: turnKey,
        providerMessageId: `message-${turnKey}-${String(at)}`,
      }))
    )
    .returning({
      id: conversationMessages.id,
      providerMessageId: conversationMessages.providerMessageId,
    });
  await openConversationTurn(database, {
    turnKey,
    conversationId: chat.conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  return rows.map((row) => ({
    id: row.id,
    providerMessageId: row.providerMessageId ?? "",
  }));
}

/** A reply of ours in their chat, as delivery keeps one. */
async function ourReply(chat: Chat, body: string) {
  await database.insert(conversationMessages).values({
    conversationId: chat.conversationId,
    channel: "simulator",
    direction: "out",
    body,
    status: "sent",
  });
}

/** That turn answered and over: no later turn folds it in. */
async function settled(chat: Chat, turnKey: string) {
  await settleConversationTurn(database, {
    turnKey,
    conversationId: chat.conversationId,
    outcome: "replied",
    settledAt: Date.now(),
    alone: true,
  });
}

/** That turn, as a tool on it reads it. */
function onTurn(chat: Chat, turnKey: string, inboundId: bigint) {
  const auth = {
    current: messagingAuth({
      userId: chat.userId,
      channel: "simulator",
      conversationId: chat.conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId,
      subjectHash: chat.subjectHash,
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  return { auth, turn };
}

/** One start_task on that turn, through the real start, and the job it wrote. */
async function startedOn(
  chat: Chat,
  at: ReturnType<typeof onTurn>,
  input: {
    readonly label: string;
    readonly aboutMessage?: number;
    readonly kind?: "research" | "code";
  }
) {
  const answer = await startTaskFromTurn(
    { ...toolContextFor({ auth: at.auth }), to: vi.fn<ScheduleToFn>() },
    at.turn,
    {
      kind: input.kind ?? "research",
      label: input.label,
      firstLine: `Checking ${input.label} now.`,
      assignment: `Find ${input.label}.`,
      aboutMessage: input.aboutMessage,
    }
  );
  expect(answer.started).toBe(true);
  const [root] = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.conversationId, chat.conversationId));
  if (!root) throw new Error("no job");
  return root;
}

const comparison =
  "Compare Wise, Payoneer and a regular bank transfer for sending 5,000 USD to India every month: the fees, the rate they give and how long it takes.";
const twoAsks =
  "Two things: plan a 5-day trip to Tokyo in March, and find me the cheapest US state to form an LLC as a non-resident.";

describe("what a job answers, fixed by code as it starts (SXS2-P1-1)", () => {
  it("answers the comparison that a sum steered: its page says the comparison, and its answer goes under it (42)", async () => {
    const chat = await aChat();
    const asked = await theirTurn(chat, `${chat.externalId}-a`, comparison);
    const sum = await theirTurn(
      chat,
      `${chat.externalId}-b`,
      "what's 17% of 2,340?"
    );
    // The job starts under the sum's turn, which the comparison's open turn folded into.
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-b`, sum.id),
      { label: "Wise, Payoneer and bank transfer fees" }
    );
    expect(root.originMessageId).toBe(asked.providerMessageId);
    expect(root.ownMessageIds).toEqual([String(asked.id)]);
    const file = await prepareResultFile(root, [
      handedBack(root, plainFindings),
    ]);
    expect(keptKind(file)).toBe("page");
    const words = await keptWords();
    expect(words).toContain(comparison);
    expect(words).not.toContain("2,340");
  });

  it("takes the message the coordinator named by the number its list gave it, the turn's own, never one it folded in (SXS2-P1-10)", async () => {
    // The cold check's case: "weather in Delhi" is running, and two messages that came together
    // steer it. `burstNote` listed them as (1) and (2), and a thread mark counts them the same.
    const chat = await aChat();
    await theirTurn(
      chat,
      `${chat.externalId}-a`,
      "what's the weather in Delhi this weekend?"
    );
    const [flights, fees] = await theirMessages(chat, `${chat.externalId}-b`, [
      { body: "find me the cheapest flights to Goa next Friday" },
      { body: comparison },
    ]);
    if (!flights || !fees) throw new Error("no messages");
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-b`, fees.id),
      { label: "Wise, Payoneer and bank transfer fees", aboutMessage: 2 }
    );
    expect(root.ownMessageIds).toEqual([String(fees.id)]);
    expect(root.originMessageId).toBe(fees.providerMessageId);
    // The same message `[[to:2]]` threads to.
    expect((await providerIdsOfTurn(database, `${chat.externalId}-b`))[1]).toBe(
      fees.providerMessageId
    );
    const file = await prepareResultFile(root, [
      handedBack(root, plainFindings),
    ]);
    expect(keptKind(file)).toBe("page");
    const words = await keptWords();
    expect(words).toContain(comparison);
    expect(words).not.toMatch(/flights to Goa|Delhi/u);
  });

  it("names no message by a number where the turn was shown no list: 42's sum, a turn of one message (SXS2-P1-10)", async () => {
    // A 1 or a 2 there is a count no prompt gave, so code goes on as if unnamed, by the job's words.
    const started = await Promise.all(
      [1, 2].map(async (aboutMessage) => {
        const chat = await aChat();
        const asked = await theirTurn(chat, `${chat.externalId}-a`, comparison);
        const sum = await theirTurn(
          chat,
          `${chat.externalId}-b`,
          "what's 17% of 2,340?"
        );
        const root = await startedOn(
          chat,
          onTurn(chat, `${chat.externalId}-b`, sum.id),
          { label: "Wise, Payoneer and bank transfer fees", aboutMessage }
        );
        return { asked, root };
      })
    );
    for (const { asked, root } of started) {
      expect(root.ownMessageIds).toEqual([String(asked.id)]);
      expect(root.originMessageId).toBe(asked.providerMessageId);
    }
  });

  it("answers the two asks' message, never the 'cancel the Tokyo one' folded in after it (43)", async () => {
    const chat = await aChat();
    const asked = await theirTurn(chat, `${chat.externalId}-a`, twoAsks);
    const cancel = await theirTurn(
      chat,
      `${chat.externalId}-b`,
      "cancel the Tokyo one"
    );
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-b`, cancel.id),
      { label: "Cheapest US state for an LLC" }
    );
    expect(root.originMessageId).toBe(asked.providerMessageId);
    const file = await prepareResultFile(root, [
      handedBack(root, plainFindings),
    ]);
    expect(keptKind(file)).toBe("page");
    const words = await keptWords();
    expect(words).toContain(twoAsks);
    expect(words).not.toContain("cancel the Tokyo one");
  });

  it("keeps a change in their own words: the coordinator's rewrite reaches only the worker, and the page names the job (42's change)", async () => {
    const chat = await aChat();
    const asked = await theirTurn(chat, `${chat.externalId}-a`, comparison);
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-a`, asked.id),
      { label: "Wise, Payoneer and bank transfer fees" }
    );
    await settleConversationTurn(database, {
      turnKey: `${chat.externalId}-a`,
      conversationId: chat.conversationId,
      outcome: "replied",
      settledAt: Date.now(),
      alone: true,
    });
    const theirWords = "actually leave the bank out and add Remitly instead";
    const change = await theirTurn(chat, `${chat.externalId}-c`, theirWords);
    const rewrite =
      "Drop the regular bank transfer and compare Remitly alongside Wise and Payoneer.";
    const changed = await adjustTask(
      vi.fn<ScheduleToFn>(),
      onTurn(chat, `${chat.externalId}-c`, change.id).turn,
      { shortId: shortTaskId(root.id), change: rewrite }
    );
    expect(changed.adjusted).toBe(true);
    const after = await readTask(database, root.id);
    if (!after) throw new Error("no job");
    // The judge reads what they said; the worker still has what it was told to change.
    expect(after.request).toContain(theirWords);
    expect(after.request).not.toContain(rewrite);
    // Kept by its pieces, as a model's words (PRG238).
    expect(after.changes).toEqual([{ framed: "model", words: rewrite }]);
    expect(after.ownMessageIds).toEqual([String(asked.id), String(change.id)]);
    const file = await prepareResultFile(after, [
      handedBack(after, plainFindings),
    ]);
    expect(keptKind(file)).toBe("page");
    const words = await keptWords();
    // Two messages of theirs: its own few words, never one of them alone, never the rewrite.
    expect(words).toContain("Wise, Payoneer and bank transfer fees");
    expect(words).not.toContain(comparison);
    expect(words).not.toContain("Remitly alongside");
  });

  it("keeps a change that steers the job's own open turn: its words reach the request, its id the record, and a lower cap in it is read (42's change, SXS2-P1-13)", async () => {
    const chat = await aChat();
    const asked = await theirTurn(chat, `${chat.externalId}-a`, comparison);
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-a`, asked.id),
      { label: "Wise, Payoneer and bank transfer fees" }
    );
    // The comparison's turn still runs, so the change folds it in: by the job's own words the
    // comparison is the message of that burst it answers, and the change was lost.
    const theirWords =
      "actually just 3 banks, and add Wise and Payoneer; at most $300 a month";
    const change = await theirTurn(chat, `${chat.externalId}-b`, theirWords);
    const changed = await adjustTask(
      vi.fn<ScheduleToFn>(),
      onTurn(chat, `${chat.externalId}-b`, change.id).turn,
      {
        shortId: shortTaskId(root.id),
        change: "Cut it to three banks and add two more providers.",
      }
    );
    expect(changed.adjusted).toBe(true);
    const after = await readTask(database, root.id);
    if (!after) throw new Error("no job");
    expect(after.request).toContain(theirWords);
    // The ask it changes is in the request once, as it was.
    expect(after.request.split(comparison)).toHaveLength(2);
    expect(after.ownMessageIds).toEqual([String(asked.id), String(change.id)]);
    // What reads the request reads the change: the cap that goes with an offer is theirs now.
    expect(spendCapIn(after.request)?.written).toBe("$300");
  });
});

describe("what a job answers before its own turn is its own, and what it read is not another's (SXS2-P1-11, SXS2-P1-14)", () => {
  /** Findings of a fees comparison, made up. */
  const feeFindings: readonly WorkerClaim[] = [
    { text: "Wise charges 0.57% to send 5,000 USD to India.", evidence: [] },
    { text: "Payoneer charges about 2% on the same transfer.", evidence: [] },
    { text: "A bank wire costs 25 USD plus the rate margin.", evidence: [] },
  ];

  it("keeps the page where a question of ours carried the ask on to their answer: the ask is the job's context (SXS2-P1-11)", async () => {
    // The cold check's case: the ask, our question, their answer; the job's label is the ask, which
    // the guard took for another turn's words, so the page and its asked line were held back.
    const chat = await aChat();
    const ask = "Compare Wise and Payoneer fees for sending money abroad";
    const first = await theirTurn(chat, `${chat.externalId}-a`, ask);
    await ourReply(chat, "Happy to. To which country, and from where?");
    await settled(chat, `${chat.externalId}-a`);
    const answer = await theirTurn(
      chat,
      `${chat.externalId}-b`,
      "yes, for India"
    );
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-b`, answer.id),
      { label: ask }
    );
    expect(root.ownMessageIds).toEqual([String(answer.id)]);
    expect(root.contextMessageIds).toEqual([String(first.id)]);
    // Quoted under what asked for it now, as before.
    expect(root.originMessageId).toBe(answer.providerMessageId);
    const file = await prepareResultFile(root, [handedBack(root, feeFindings)]);
    expect(keptKind(file)).toBe("page");
    // A bare answer says nothing on its own, so the asked line is the job's own few words: the ask.
    const words = await keptWords();
    expect(words).toContain(ask);
    expect(words).not.toContain("yes, for India");
    expect(kept.metrics.map(({ name }) => name)).not.toContain(
      "made.other_turn"
    );
  });

  it("keeps a fresh ask its own words where a question of ours came before it: a 'hi' a chain runs back to is context, never the ask", async () => {
    const chat = await aChat();
    const hello = await theirTurn(chat, `${chat.externalId}-a`, "hi");
    await ourReply(chat, "Hi! Want me to help with something today?");
    await settled(chat, `${chat.externalId}-a`);
    const asked = await theirTurn(chat, `${chat.externalId}-b`, comparison);
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-b`, asked.id),
      { label: "Wise, Payoneer and bank transfer fees" }
    );
    expect(root.ownMessageIds).toEqual([String(asked.id)]);
    expect(root.contextMessageIds).toEqual([String(hello.id)]);
    const file = await prepareResultFile(root, [handedBack(root, feeFindings)]);
    expect(keptKind(file)).toBe("page");
    // Its asked line is the ask, whole: the label is other words.
    expect(await keptWords()).toContain(comparison);
  });

  it("keeps the page for 'make that a page' after an answer in the chat: what they told us before it is the job's context (SXS2-P1-11)", async () => {
    const chat = await aChat();
    const ask =
      "Compare the fees Wise and Payoneer charge to send money to India";
    const first = await theirTurn(chat, `${chat.externalId}-a`, ask);
    await ourReply(
      chat,
      "Wise charges about 0.57% and Payoneer about 2%, so Wise is cheaper."
    );
    await settled(chat, `${chat.externalId}-a`);
    const make = await theirTurn(
      chat,
      `${chat.externalId}-b`,
      "make that a page"
    );
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-b`, make.id),
      { label: "Wise and Payoneer fees to India" }
    );
    expect(root.ownMessageIds).toEqual([String(make.id)]);
    expect(root.contextMessageIds).toEqual([String(first.id)]);
    // A finding that says the ask again, whole, is the job's own words.
    const file = await prepareResultFile(root, [
      handedBack(root, [
        { text: `${ask}: Wise is cheaper, at 0.57%.`, evidence: [] },
        ...feeFindings,
      ]),
    ]);
    expect(keptKind(file)).toBe("page");
    expect(kept.metrics.map(({ name }) => name)).not.toContain(
      "made.other_turn"
    );
  });

  it("still holds back a page that carries another ask of the burst whole, which steered the turn and is no part of the job", async () => {
    const chat = await aChat();
    const asked = await theirTurn(chat, `${chat.externalId}-a`, comparison);
    const other =
      "also remind me to call the plumber about the kitchen sink tomorrow morning";
    const steer = await theirTurn(chat, `${chat.externalId}-b`, other);
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-b`, steer.id),
      { label: "Wise, Payoneer and bank transfer fees" }
    );
    expect(root.ownMessageIds).toEqual([String(asked.id)]);
    expect(root.contextMessageIds).toEqual([]);
    const file = await prepareResultFile(root, [
      handedBack(root, [
        ...feeFindings,
        { text: `They also said: ${other}`, evidence: [] },
      ]),
    ]);
    expect(keptKind(file)).toBe("held");
  });

  it("keeps a page that quotes a page the job read, though an older message of theirs said the same words (SXS2-P1-14)", async () => {
    // Last week they sent the product's name on its own; this job read the store's page for it.
    const product =
      "Sony WH-1000XM5 Wireless Industry Leading Noise Canceling Headphones, Midnight Blue";
    const findings: readonly WorkerClaim[] = [
      { text: `${product} is $348 at the store.`, evidence: [] },
      { text: "Bose QuietComfort Ultra is $379.", evidence: [] },
      { text: "The Acme Audio Wave 4 is $299.", evidence: [] },
    ];
    const withPage = await finishedJob(
      ["which noise cancelling headphones under $400 are best for flights?"],
      "Noise cancelling headphones under $400",
      findings
    );
    const withoutPage = await finishedJob(
      ["which noise cancelling headphones under $400 are best for flights?"],
      "Noise cancelling headphones under $400",
      findings
    );
    for (const { root } of [withPage, withoutPage]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each chat's own older message.
      await database.insert(conversationMessages).values({
        conversationId: root.conversationId,
        channel: "telegram",
        direction: "in",
        body: product,
        status: "received",
        claimKey: `last-week-${root.id}`,
      });
    }
    await saveEvidence(database, {
      taskId: withPage.root.id,
      items: [
        {
          id: "estorepage",
          kind: "page",
          source: "web_fetch",
          url: "https://store.example/sony-wh-1000xm5",
          text: `${product}. Price $348. In stock, ships tomorrow.`,
        },
      ],
    });
    // Its worker is the job itself here, so the page it read is the job's evidence.
    const read = await prepareResultFile(withPage.root, [
      { ...handedBack(withPage.root, findings), id: withPage.root.id },
    ]);
    expect(keptKind(read)).toBe("page");
    // With no page that holds them, the same words are still another message of theirs.
    const unread = await prepareResultFile(withoutPage.root, [
      { ...handedBack(withoutPage.root, findings), id: withoutPage.root.id },
    ]);
    expect(keptKind(unread)).toBe("held");
  });

  it("keeps a page whose label is an older short ask of theirs, word for word: under eight words is a coincidence (SXS2-P1-14)", async () => {
    const { root, worker } = await finishedJob(
      [
        "find me coworking spaces in Bandra with day passes and fast wifi for next week",
      ],
      "Best coworking spaces in Bandra"
    );
    await database.insert(conversationMessages).values({
      conversationId: root.conversationId,
      channel: "telegram",
      direction: "in",
      body: "best coworking spaces in Bandra",
      status: "received",
      claimKey: "last-month",
    });
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("page");
  });
});

describe("a code job is told the files of the messages it answers and was told (39, SXS2-P1-12)", () => {
  const pdf: OriginalFormat = {
    kind: "pdf",
    mediaType: "application/pdf",
    extension: "pdf",
  };

  it("names 39's papers to its machine: the agreement on its own and answered, then the PO and the question together", async () => {
    // As on the acceptance run: the agreement got a worded answer, so its turn was over before the
    // PO came, and the PO came with the question, with no words of its own.
    const chat = await aChat();
    const [agreement] = await theirMessages(chat, `${chat.externalId}-a`, [
      { file: "agreement-northwind.pdf" },
    ]);
    await ourReply(
      chat,
      "The signed amendment prevails: the landing page is $1,650.00, not $1,800.00."
    );
    await settled(chat, `${chat.externalId}-a`);
    const [order, question] = await theirMessages(
      chat,
      `${chat.externalId}-b`,
      [
        { file: "purchase-order-8832.pdf" },
        {
          body: "Here's the signed agreement and purchase order for that invoice. What should I actually pay, by when, and what do I need to sort out first?",
        },
      ]
    );
    if (!agreement || !order || !question) throw new Error("no messages");
    const root = await startedOn(
      chat,
      onTurn(chat, `${chat.externalId}-b`, question.id),
      { label: "What to pay on the Northwind invoice", kind: "code" }
    );
    expect(root.ownMessageIds).toEqual([String(order.id), String(question.id)]);
    expect(root.contextMessageIds).toEqual([String(agreement.id)]);
    // Quoted under the question, never the PO's file alone.
    expect(root.originMessageId).toBe(question.providerMessageId);
    // Their originals, kept as intake keeps them, each with the message that carried it (SF7).
    const store = productionComposition.stackFor("dev").blob;
    const ctl = { market: "dev", signal: AbortSignal.timeout(30_000) };
    const papers = await Promise.all(
      [
        { message: agreement, text: "services agreement, Northwind" },
        { message: order, text: "purchase order 8832" },
      ].map(async ({ message, text }) => {
        const { kept: originals } = await keepTheirOriginals(
          [{ index: 0, bytes: new TextEncoder().encode(text), format: pdf }],
          {
            conversationId: chat.conversationId,
            messageIds: [String(message.id)],
          },
          store,
          ctl
        );
        const [one] = originals;
        if (!one) throw new Error("not kept");
        return one;
      })
    );
    const brief = await workspaceBriefOf(
      { current: taskWorkerAuth(root), initiator: null },
      "Work out what they owe and by when.",
      []
    );
    const { entries } = await readWorkspace({
      owner: { userId: chat.userId, market: "dev" },
      store,
      ctl,
    });
    for (const paper of papers) {
      const ref = entries.find(
        (entry) =>
          entry.place === "in" && entry.original.folder === paper.folder
      )?.ref;
      expect(ref).toBeDefined();
      expect(brief).toContain(`- ${ref ?? "none"}: `);
    }
  });
});

describe("another message of theirs never rides on what a job makes (SXS2-P1-6)", () => {
  it("holds the file back where a finding carries an earlier message whole, and counts it", async () => {
    const leaked: readonly WorkerClaim[] = [
      ...plainFindings,
      { text: `They also asked me this: ${earlier[2] ?? ""}`, evidence: [] },
    ];
    const { root, worker } = await finishedJob(
      [research],
      "Notetakers",
      leaked
    );
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("held");
    expect(kept.blobs.size).toBe(0);
    expect(kept.metrics).toContainEqual({
      name: "made.other_turn",
      labels: { market: "us", where: "body", kind: "findings" },
    });
  });

  it("leaves the asked line off where it would carry another message, and counts it, and then holds the page its title is on", async () => {
    // A job that answers two messages of theirs, neither standing out, has its label for its asked
    // line, and this label is another message of theirs, word for word: a sentence of theirs, long
    // enough to be no coincidence (SXS2-P1-14).
    const other = "book the dentist for thursday afternoon near my office";
    const { root, worker } = await finishedJob(
      ["what time does the pharmacy open", "and is it far from home"],
      "Book the dentist for Thursday afternoon near my office"
    );
    await database.insert(conversationMessages).values({
      conversationId: root.conversationId,
      channel: "telegram",
      direction: "in",
      body: other,
      status: "received",
      claimKey: "another-turn",
    });
    expect(root.ownMessageIds).toHaveLength(2);
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("held");
    expect(kept.blobs.size).toBe(0);
    expect(
      kept.metrics
        .filter(({ name }) => name === "made.other_turn")
        .map(({ labels }) => labels)
    ).toEqual([
      { market: "us", where: "asked", kind: "findings" },
      { market: "us", where: "body", kind: "findings" },
    ]);
  });

  it("holds nothing back for a job with no record, whose own messages cannot be told from others", async () => {
    // A job started before the record, or by another road: a finding quoting a message is said as
    // before, since nothing can say that message is not the job's own.
    const leaked: readonly WorkerClaim[] = [
      ...plainFindings,
      { text: `They also asked me this: ${earlier[2] ?? ""}`, evidence: [] },
    ];
    const { root, worker } = await finishedJob(
      ["/start LINK-447120"],
      "Notetakers",
      leaked
    );
    expect(root.ownMessageIds).toEqual([]);
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("page");
    expect(await keptWords()).not.toContain("What was asked: /start");
  });

  it("keeps a message they said again in the job's own words: their ask is never another turn's", async () => {
    // They sent the ask twice: the first copy is a message of its own, and the job's is the second.
    const { root, worker } = await finishedJob([research], "Notetakers");
    await database.insert(conversationMessages).values({
      conversationId: root.conversationId,
      channel: "telegram",
      direction: "in",
      body: research,
      status: "received",
      claimKey: "the-first-copy",
    });
    const file = await prepareResultFile(root, [worker]);
    expect(keptKind(file)).toBe("page");
    expect(await keptWords()).toContain(research);
    expect(kept.metrics.map(({ name }) => name)).not.toContain(
      "made.other_turn"
    );
  });
});
