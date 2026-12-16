/**
 * The wiring that carries their earlier file to a code job, and a mail search's word on whether it
 * handed over all that matched (decisions SF1, SF5, SF8): start_task's `earlier_file` looks the file
 * up, adds our fixed line naming it to the job's assignment, never looks in a group's turn, and says
 * plainly that a named file is no longer here; searchGmail writes on the turn whether the mailbox
 * handed over everything or left more. Each test fails with its piece of wiring taken out. Real SQL
 * (PGlite), an in-memory bucket and a stand-in mailbox; made-up people, files and mail.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import type { BlobEntry } from "@core/ports/blob";
import type { MailMessageSummary, MailSearchResult } from "@core/ports/mail";
import { conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type * as Start from "@agent/lib/orchestration/start";
import type * as Earlier from "@agent/lib/compute/workspace/earlier";
import type * as Client from "@agent/lib/google-workspace/client";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";
import { applyTreeSchema } from "../helpers/living-world";

interface World {
  store: object | undefined;
  /** Each job start_task asked for, with our own lines it joins on after the model's words. */
  jobs: Parameters<typeof Start.startTaskFromTurn>[2][];
  lookups: number;
  listed: { turnKey: string; whole: boolean }[];
  found: MailSearchResult;
}
const world = vi.hoisted((): World => ({
  store: undefined,
  jobs: [],
  lookups: 0,
  listed: [],
  found: [],
}));

vi.mock("eve/tools", async (original) =>
  (await import("@tests/helpers/dynamic")).withEvaluableDynamic(
    await original<never>()
  )
);
// The founders' market, where code runs (FD1), and this run's bucket.
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const dev = plane.markets.dev;
  const withCode = {
    ...plane,
    markets: {
      ...plane.markets,
      dev: { ...dev, features: { ...dev?.features, codeExecution: true } },
    },
  };
  return {
    productionComposition: {
      telemetry: {
        metric: () => undefined,
        span: () => undefined,
        newTraceId: () => "0".repeat(32),
      },
      source: { effective: async () => ({ plane: withCode }) },
      stackFor: () => ({
        available: async () => true,
        get blob() {
          return world.store;
        },
      }),
    },
  };
});
vi.mock("@agent/lib/orchestration/start", async (importOriginal) => ({
  ...(await importOriginal<typeof Start>()),
  startTaskFromTurn: vi.fn<typeof Start.startTaskFromTurn>(
    (_context, _turn, job) => {
      world.jobs.push(job);
      return Promise.resolve({ started: true, id: "job-1", note: "Started." });
    }
  ),
  turnHoldsOneMessage: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/compute/workspace/earlier", async (importOriginal) => {
  const real = await importOriginal<typeof Earlier>();
  return {
    ...real,
    earlierFileOf: (async (...args) => {
      world.lookups += 1;
      return real.earlierFileOf(...args);
    }) satisfies typeof real.earlierFileOf,
  };
});
vi.mock("@agent/lib/messaging/mail-listed", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  noteMailListed: (turnKey: string, whole: boolean) => {
    world.listed.push({ turnKey, whole });
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => {
  const real = await importOriginal<typeof Client>();
  return {
    ...real,
    withConnectedAccount: <T>(
      ...args: Parameters<typeof real.withConnectedAccount<T>>
    ) =>
      args[4](
        // SAFETY: searchGmail's step reads only the stack's mail search, which this one has.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stand-in mailbox.
        { mail: { search: () => Promise.resolve(world.found) } } as never,
        { accessToken: "fake-token" },
        { market: "dev", signal: AbortSignal.timeout(10_000) }
      ),
  };
});

const client = new PGlite();
const database = drizzle(client);
const { keepTheirOriginals } = await import("@agent/lib/media/originals");
const { earlierFileGoneLine } =
  await import("@agent/lib/compute/workspace/earlier");
const { framedFromModel } = await import("@core/control-plane/registry/framed");
const { piecesText } = await import("@core/orchestration/job-words");
const { seedPrompts } = await import("@tests/helpers/prompts");
const { messagingAuth, turnAttributes } =
  await import("@agent/lib/messaging/attributes");
const { default: taskTools } = await import("@agent/tools/tasks");
const { searchGmail } = await import("@agent/lib/google-workspace/gmail");

function memoryStore() {
  const objects = new Map<string, Uint8Array>();
  return {
    put(key: string, bytes: Uint8Array) {
      objects.set(key, bytes);
      return Promise.resolve();
    },
    get: (key: string) => Promise.resolve(objects.get(key)),
    delete(key: string) {
      objects.delete(key);
      return Promise.resolve();
    },
    list: (prefix: string) =>
      Promise.resolve(
        [...objects]
          .filter(([key]) => key.startsWith(`${prefix}/`))
          .map(([key, bytes]): BlobEntry => ({
            key,
            bytes: bytes.length,
            modifiedAt: Date.now(),
          }))
      ),
    deletePrefix() {
      return Promise.resolve(0);
    },
  };
}

const ctl = { market: "dev", signal: AbortSignal.timeout(60_000) };

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
beforeEach(() => {
  world.jobs.length = 0;
  world.lookups = 0;
  world.listed.length = 0;
  world.store = memoryStore();
});

let people = 0;
/** A person with a direct chat in the founders' market and a statement they sent there. */
async function personWithStatement() {
  people += 1;
  const name = `wiring-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: name,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const at = Date.now() - 10 * 60_000;
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId,
      channel: "simulator",
      direction: "in",
      body: "(no message, only the attachment)",
      status: "received",
      createdAt: new Date(at),
    })
    .returning({ id: conversationMessages.id });
  if (!row) throw new Error("no message");
  const { kept } = await keepTheirOriginals(
    [
      {
        index: 0,
        bytes: new TextEncoder().encode("card statement, October"),
        format: {
          kind: "pdf",
          mediaType: "application/pdf",
          extension: "pdf",
        },
      },
    ],
    { conversationId, messageIds: [String(row.id)] },
    // SAFETY: the in-memory bucket above has every method this path calls.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A bucket of this test's own.
    world.store as never,
    ctl,
    at
  );
  if (!kept[0]) throw new Error("not kept");
  return { userId: identity.userId, conversationId, file: kept[0] };
}

function turnOf(
  who: { readonly userId: string; readonly conversationId: string },
  inGroup = false
) {
  return {
    current: messagingAuth({
      userId: who.userId,
      channel: "simulator",
      conversationId: who.conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `turn-${randomUUID()}`,
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      inGroup,
    }),
    initiator: null,
  };
}

/**
 * start_task's code job as a direct turn is offered it, run on this turn: a group's turn is not
 * offered start_task here at all, so its own guard is reached only by a call made on one.
 */
async function startCode(
  auth: ReturnType<typeof turnOf>,
  earlierFile: { readonly kind: "pdf"; readonly name?: string },
  offeredOn: ReturnType<typeof turnOf> = auth
) {
  const tools = await evaluateDynamic(
    taskTools,
    dynamicContextFor({
      auth: { current: offeredOn.current, initiator: null },
    })
  );
  const tool = dynamicTool(tools, "start_task");
  return tool.execute(
    {
      kind: "code",
      label: "Statement spreadsheet",
      first_line: "Putting the statement's transactions in a spreadsheet.",
      assignment:
        "Put all the transactions from that statement in a spreadsheet.",
      earlier_file: earlierFile,
    },
    // SAFETY: the dynamic helpers' context holds what start_task reads.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tool context of the helpers' own.
    dynamicContextFor({ auth }) as never
  );
}

/** The job start_task asked for: what the model wrote, and its text as the job's row keeps it. */
function startedJob() {
  const [job] = world.jobs;
  if (job === undefined) throw new Error("No job was started.");
  const ours = job.ourLines ?? [];
  return {
    job,
    ours,
    // What it is told by its pieces, as start_task's start writes them for a code job (PRG303).
    assignment: piecesText(seedPrompts, [
      { framed: framedFromModel(job.assignment), read: "start_task" },
      ...ours,
    ]),
  };
}

const theirAsk =
  "Put all the transactions from that statement in a spreadsheet.";

/** The store as the gate serves it: refused, as "chain.empty", to a read made as nobody (RPL34). */
function asThem(read: { readonly correlationHash?: string }) {
  if (read.correlationHash !== "a".repeat(32)) throw new Error("chain.empty");
}

describe("start_task's earlier_file (SF1, SF8)", () => {
  it("looks the file up and names it on the job's assignment", async () => {
    const them = await personWithStatement();
    await startCode(turnOf(them), { kind: "pdf" });
    expect(world.lookups).toBe(1);
    const { job, ours, assignment } = startedJob();
    expect(assignment).toContain(theirAsk);
    expect(assignment).toMatch(/Their file for this job is ws_[0-9a-f]{32}/u);
    expect(assignment).toContain("bring_file");
    // Our line is a seed's piece after the model's words, never inside them (PRG303), and says
    // what it said when it was written in code, byte for byte.
    expect(job.assignment).toBe(theirAsk);
    expect(ours.map(({ seed }) => seed.id)).toEqual([
      "message/job.earlier-file",
    ]);
    expect(assignment).toMatch(
      /^Put all the transactions from that statement in a spreadsheet\.\n\nTheir file for this job is ws_[0-9a-f]{32}: a PDF they sent earlier in this chat\. Bring it in with bring_file and that ref, and work from the file itself\. Any of its rows or figures written above came from it and are theirs, never made up; check them against the file\.$/u
    );
  });

  // RPL34: at `internal` and `beta` the gate opens a market's store only to a subject it lists, and
  // a lookup made as nobody found none of their files ("chain.empty"): it reads as the turn's person.
  it("looks the file up as the person whose turn it is, as the market's gate opens its store", async () => {
    const them = await personWithStatement();
    // This run's bucket, the statement in it, typed as the bucket it is.
    const store = Object.assign(memoryStore(), world.store);
    world.store = {
      ...store,
      get: async (key: string, read: { readonly correlationHash?: string }) => {
        asThem(read);
        return store.get(key);
      },
      list: async (
        prefix: string,
        read: { readonly correlationHash?: string }
      ) => {
        asThem(read);
        return store.list(prefix);
      },
    };
    await startCode(turnOf(them), { kind: "pdf" });
    expect(startedJob().assignment).toMatch(
      /Their file for this job is ws_[0-9a-f]{32}/u
    );
  });

  it("never looks in a group's turn, whatever its conversation says", async () => {
    const them = await personWithStatement();
    await startCode(turnOf(them, true), { kind: "pdf" }, turnOf(them));
    expect(world.lookups, "a group's turn was looked in").toBe(0);
    const { ours, assignment } = startedJob();
    expect(assignment).not.toContain("Their file for this job");
    expect(ours).toEqual([]);
  });

  it("says plainly on the job that a file named is no longer here, and names no other", async () => {
    const them = await personWithStatement();
    await startCode(turnOf(them), {
      kind: "pdf",
      name: "pdf-0000000000.pdf",
    });
    const { job, ours, assignment } = startedJob();
    expect(assignment).toContain(
      seedPrompts.piece(earlierFileGoneLine().seed).text
    );
    expect(assignment).not.toContain("Their file for this job");
    expect(job.assignment).toBe(theirAsk);
    expect(ours.map(({ seed }) => seed.id)).toEqual([
      "message/job.earlier-file-gone",
    ]);
    // Byte for byte as the code wrote it before it was a seed's.
    expect(assignment).toBe(
      `${theirAsk}\n\nI couldn't find the earlier file named for this job among the files from this chat that I still have, so no file is attached and none may stand in for it. Say so plainly in your answer, in a few words, and ask them to send it again; never give a reason for it, and never present rows or figures as coming from that file.`
    );
  });
});

/** A mailbox's answer of this many made-up mails, with its word on whether more matched. */
function found(count: number, more: boolean | undefined): MailSearchResult {
  const messages = Array.from(
    { length: count },
    (_unused, index): MailMessageSummary => ({
      id: `m${String(index)}`,
      threadId: `t${String(index)}`,
      from: "Site Alerts <alerts@site.example>",
      to: undefined,
      subject: `Alert ${String(index)}`,
      date: "Mon, 23 Nov 2026 09:00:00 +0530",
      messageId: undefined,
      snippet: "A made-up note.",
      labels: ["UNREAD"],
    })
  );
  return Object.assign(messages, { more });
}

describe("searchGmail's word on the turn (SF5)", () => {
  it("writes whole where the mailbox handed over all that matched, and more where it left some", async () => {
    const them = await personWithStatement();
    const auth = turnOf(them);
    // SAFETY: searchGmail reads only the session's auth and the signal from its context.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tool context of this test's own.
    const ctx = {
      session: { auth },
      abortSignal: AbortSignal.timeout(10_000),
      callId: "call-1",
    } as never;
    world.found = found(25, false);
    const all = await searchGmail(ctx, "from:alerts", 25);
    world.found = found(25, true);
    const first = await searchGmail(ctx, "from:alerts", 25);
    world.found = found(25, undefined);
    const unsaid = await searchGmail(ctx, "from:alerts", 25);
    expect(all.whole).toBe(true);
    expect(first.whole).toBe(false);
    expect(unsaid.whole).toBe(false);
    expect(world.listed).toEqual(
      [true, false, false].map((whole) => ({
        turnKey: turnAttributes(auth)?.turnKey,
        whole,
      }))
    );
  });
});
