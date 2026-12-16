/**
 * A browser job the judge could not back still sends what code verified, on real SQL (decision
 * BR8, extending SC12 to the browser): the pictures it kept, a milestone the job's end overtook
 * among them, before the words; then how far the browser got, by the last page it read, and the
 * stage line. Never the honest line alone. A "Do it in a browser, dude" flight ask once got
 * "couldn't back up what I found" and nothing else. Made-up people and pages.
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
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveEvidence } from "@db/services/tasks";

const out = vi.hoisted(() => {
  const order: string[] = [];
  const results: { text: string; picturesFirst: boolean }[] = [];
  return { order, results };
});
const blobs = vi.hoisted(() => new Map<string, Uint8Array>());

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    text: string;
    beforeText?: () => Promise<void>;
  }) => {
    out.results.push({
      text: input.text,
      picturesFirst: input.beforeText !== undefined,
    });
    if (input.beforeText) await input.beforeText();
    out.order.push("words");
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/files", async (original) => ({
  ...(await original<object>()),
  sendMadeFile: async (input: { file: { name: string } }) => {
    out.order.push(input.file.name);
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async (key: string) => blobs.get(key) },
      }),
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const { stopWorker } = await import("@agent/lib/orchestration/outcome");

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
  out.order.length = 0;
  out.results.length = 0;
});

/** The pages a flight job's browser read, as `browser_snapshot` writes them: title first. */
const flightPages = [
  {
    url: "https://www.google.com/travel/flights/search?tfs=abc",
    text: "Delhi to Sydney | Google Flights\nTop departing flights\n₹43,279",
  },
  {
    url: "https://www.google.com/travel/flights/booking?tfs=abc",
    text: "Booking options | Google Flights\nBook with Cathay Pacific ₹43,279",
  },
];

async function browserJob(
  name: string,
  pages: readonly { url: string; text: string }[] = flightPages
) {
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
  const spec = workerKinds.browser;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind: "browser",
    label: "Delhi to Sydney flight",
    request: "Do it in a browser",
    assignment: "find a Delhi to Sydney flight on Google Flights",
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
    items: pages.map((page, at) => ({
      id: `epage${String(at)}`,
      kind: "page" as const,
      source: "browser_snapshot",
      url: page.url,
      text: page.text,
    })),
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  return { row, conversationId, userId: identity.userId };
}

/** A picture the job kept and has not sent, as a milestone the job's end overtook is kept. */
async function keptPicture(
  job: Awaited<ReturnType<typeof browserJob>>,
  name: string
) {
  const id = randomUUID();
  const blobKey = `made/${id}`;
  blobs.set(blobKey, new Uint8Array([255, 216, 255]));
  await createMadeFile(database, {
    id,
    conversationId: job.conversationId,
    userId: job.userId,
    market: "dev",
    taskId: job.row.rootId,
    kind: "image",
    format: "jpg",
    title: "On google.com, the fare page for Cathay Pacific.",
    name,
    mediaType: "image/jpeg",
    bytes: 3,
    blobKey,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
}

/** It ends done, with every claim held back by the judge: "done unsupported". */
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

describe("a browser job nothing it said could be backed (BR8)", () => {
  it("sends its kept pictures first, then how far it got, never the honest line alone", async () => {
    const job = await browserJob("unbacked");
    await keptPicture(job, "milestone-item.jpg");
    await endUnbacked(job.row.id);
    await deliverIfFinished(job.row.rootId);
    expect(out.order).toEqual(["milestone-item.jpg", "words"]);
    const text = out.results[0]?.text ?? "";
    expect(text).toMatch(
      /^I couldn't back up everything I found on Delhi to Sydney flight/u
    );
    expect(text).toContain(
      "My browser got as far as Booking options (google.com)."
    );
    // Row ANA1's wording of the line for a job that produced nothing at all.
    expect(text).not.toMatch(/so I won't guess/u);
  });

  it("broke off for another reason: says why, then how far it got", async () => {
    const job = await browserJob("died");
    await stopWorker(job.row, "failed", "worker_died");
    const text = out.results[0]?.text ?? "";
    expect(text).toMatch(/I lost Delhi to Sydney flight partway through/u);
    expect(text).toContain(
      "My browser got as far as Booking options (google.com)."
    );
  });

  it("with no page read at all, it is said as before", async () => {
    const job = await browserJob("nothing", []);
    await endUnbacked(job.row.id);
    await deliverIfFinished(job.row.rootId);
    const text = out.results[0]?.text ?? "";
    // Row ANA1's wording of the line for a job that produced nothing at all.
    expect(text).toMatch(/couldn't back up anything I found/u);
    expect(text).not.toContain("My browser got as far as");
    expect(out.order).toEqual(["words"]);
  });
});
