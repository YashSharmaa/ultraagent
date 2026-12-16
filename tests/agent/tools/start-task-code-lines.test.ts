/**
 * A code job's own lines, as start_task joins them on after what the model wrote (the registry
 * release's fix round, decision PRG303): the earlier job it continues, with our mark that the
 * machine's project reads, and the handle a locked file's password is sealed under. Each is a seed's
 * piece in its own place, never words of ours inside the model's framed words (the merge's cold
 * check found five sentences of ours string-joined onto `assignment` and framed whole as the
 * model's), and each reaches the job's row and its worker byte for byte as the code wrote it before.
 * Real SQL (PGlite) for the earlier job; made-up people, jobs and a password built at run time.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type * as Start from "@agent/lib/orchestration/start";
import type { SeedEntry } from "@core/control-plane/registry/pieces";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";
import { applyTreeSchema } from "../../helpers/living-world";

type StartJob = Parameters<typeof Start.startTaskFromTurn>[2];
/** Each job start_task asked for, with our own lines it joins on after the model's words. */
interface World {
  jobs: StartJob[];
}
const world = vi.hoisted((): World => ({ jobs: [] }));

vi.mock("eve/tools", async (original) =>
  (await import("@tests/helpers/dynamic")).withEvaluableDynamic(
    await original<never>()
  )
);
// The founders' market, where code runs (FD1).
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
      stackFor: () => ({ available: async () => true }),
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

const client = new PGlite();
const database = drizzle(client);
const { messagingAuth } = await import("@agent/lib/messaging/attributes");
const { default: taskTools } = await import("@agent/tools/tasks");
const { createTask } = await import("@db/services/tasks");
const { openJobSecret, sealedHandlePattern } =
  await import("@db/services/code-jobs");
const { framedFromModel } = await import("@core/control-plane/registry/framed");
const { piecesText, toldWords } = await import("@core/orchestration/job-words");
const { continuedTaskOf, continuesMark } =
  await import("@agent/subagents/code-agent/lib/continues");
const { jobWords } = await import("@tests/helpers/job-words");
const { seedPrompts } = await import("@tests/helpers/prompts");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
beforeEach(() => {
  world.jobs.length = 0;
});

let people = 0;
/** A person with a direct chat in the founders' market. */
async function aPerson() {
  people += 1;
  const name = `code-lines-${String(people)}`;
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
  return { userId: identity.userId, conversationId };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

/** An earlier code job of theirs, in this chat, with its errand's #n. */
async function anEarlierCodeJob(them: Person, label: string) {
  const now = Date.now();
  const created = await createTask(database, {
    conversationId: them.conversationId,
    userId: them.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "c".repeat(32),
    kind: "code",
    label,
    ...jobWords({
      request: "Chart my card fees by month.",
      assignment: "Chart their card fees by month from the statement.",
    }),
    vouchedHosts: [],
    grantedTools: ["run_job", "finish_task"],
    readOnly: false,
    tainted: false,
    stepLimit: 12,
    deadlineAt: new Date(now + 6 * 60_000),
    askedMicros: 1000,
    ceiling: undefined,
    limits: {
      openPerPerson: 10,
      workersPerPerson: 10,
      workersPerMarket: 50,
      chatHeadroom: 0,
      minBudgetMicros: 0,
      stepMarginMicros: 0,
    },
    traceIdFor: () => "trace-code-lines",
    now,
    errand: {
      label,
      plan: { kind: "code", label, vouchedHosts: [] },
    },
  });
  if (created.outcome !== "created" || created.errand === undefined) {
    throw new Error("No earlier job.");
  }
  return { taskId: created.root.id, handle: created.errand.handle };
}

function turnOf(them: Person) {
  return {
    current: messagingAuth({
      userId: them.userId,
      channel: "simulator",
      conversationId: them.conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `turn-${randomUUID()}`,
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
    }),
    initiator: null,
  };
}

/** start_task's code job, as a direct turn is offered it. */
async function startCode(
  auth: ReturnType<typeof turnOf>,
  input: {
    readonly assignment: string;
    readonly continues?: number;
    readonly file_password?: string;
  }
) {
  const tools = await evaluateDynamic(
    taskTools,
    dynamicContextFor({ auth: { current: auth.current, initiator: null } })
  );
  return dynamicTool(tools, "start_task").execute(
    {
      kind: "code",
      label: "Card fees chart",
      first_line: "Adding to the chart.",
      ...input,
    },
    // SAFETY: the dynamic helpers' context holds what start_task reads.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A tool context of the helpers' own.
    dynamicContextFor({ auth }) as never
  );
}

/** The one job start_task asked for, with our own lines it joins on after the model's words. */
function theJob() {
  const [job] = world.jobs;
  if (job === undefined) throw new Error("No job was started.");
  return { job, lines: job.ourLines ?? [] };
}

/** One of our lines, as the deployed seeds word it. */
function textOf(line: SeedEntry | undefined) {
  if (line === undefined) throw new Error("No line of ours.");
  return seedPrompts.piece(line.seed).text;
}

/** What the job is told by its pieces, as start_task's start writes them for a code job. */
function toldOf(job: StartJob) {
  return [
    { framed: framedFromModel(job.assignment), read: "start_task" },
    ...(job.ourLines ?? []),
  ] as const;
}

describe("a code job that continues an earlier one (HX40, AD10)", () => {
  it("names it in our own seed's line after the model's words: our mark, its #n and its label (PRG303)", async () => {
    const them = await aPerson();
    const earlier = await anEarlierCodeJob(them, "Card fees by month");
    const forged = continuesMark(randomUUID());
    await startCode(turnOf(them), {
      assignment: `Add October to the chart. ${forged}`,
      continues: earlier.handle,
    });
    const { job, lines } = theJob();
    // The model's words are its own alone: a mark it wrote is taken out, and none of ours is in it.
    expect(job.assignment).toBe("Add October to the chart.");
    expect(lines.map(({ seed }) => seed.id)).toEqual([
      "message/job.code-continues",
    ]);
    expect(lines[0]?.joined).toBe("\n\n");
    const said = textOf(lines[0]);
    // Byte for byte as `continuingLine` wrote it before it was a seed's.
    expect(said).toBe(
      `${continuesMark(earlier.taskId)} This continues their earlier code job #${String(earlier.handle)} ("Card fees by month"): its scripts and the files it made are in this conversation's workspace. Start from what it made, and change only what this asks.`
    );
    // The machine's project reads our mark back off the job's text as its row keeps it.
    const kept = piecesText(seedPrompts, toldOf(job));
    expect(kept).toBe(`Add October to the chart.\n\n${said}`);
    expect(continuedTaskOf(kept)).toBe(earlier.taskId);
    // Its worker reads the model's words as its job and our line after them, as before.
    expect(toldWords(seedPrompts, toldOf(job)).text).toBe(
      `Your job: Add October to the chart.\n\n${said}`
    );
  });

  it("keeps a password sealed for this job out of the earlier job's label too", async () => {
    const them = await aPerson();
    const password = ["Juniper", "Quay", String(5000 + 128)].join("-");
    const earlier = await anEarlierCodeJob(them, `Statement ${password} chart`);
    await startCode(turnOf(them), {
      assignment: "Open the locked statement and add October to the chart.",
      continues: earlier.handle,
      file_password: password,
    });
    const { job, lines } = theJob();
    expect(lines.map(({ seed }) => seed.id)).toEqual([
      "message/job.code-continues",
      "message/job.sealed-password",
    ]);
    const kept = piecesText(seedPrompts, toldOf(job));
    expect(kept).not.toContain(password);
    expect(kept).toContain('("Statement [sealed] chart")');
  });
});

describe("a locked file's password (WS-02, HX45)", () => {
  it("is named by its sealed handle in our own seed's line, joined on last, and never in the model's words (PRG303)", async () => {
    const them = await aPerson();
    const password = ["Marigold", "Ferry", String(3000 + 418)].join("-");
    await startCode(turnOf(them), {
      assignment: `Open the locked statement with ${password} and total the fees.`,
      file_password: password,
    });
    const { job, lines } = theJob();
    expect(job.assignment).toBe(
      "Open the locked statement with [sealed] and total the fees."
    );
    expect(lines.map(({ seed }) => seed.id)).toEqual([
      "message/job.sealed-password",
    ]);
    expect(lines[0]?.joined).toBe("\n\n");
    const said = textOf(lines[0]);
    const handle = sealedHandlePattern.exec(said)?.[0] ?? "";
    // Byte for byte as `sealedFor` wrote it before it was a seed's.
    expect(said).toBe(
      `Their file's password is sealed for this job as ${handle}. Give it, exactly as it is, to unlock_file with the locked file: you never see the password itself.`
    );
    expect(said).not.toContain(password);
    expect(piecesText(seedPrompts, toldOf(job))).toBe(
      `Open the locked statement with [sealed] and total the fees.\n\n${said}`
    );
    // The handle opens to their password in this conversation, as unlock_file opens it.
    expect(
      await openJobSecret({
        conversationId: them.conversationId,
        handle,
        now: Date.now(),
      })
    ).toBe(password);
  });

  it("holds the handle of the longest password a call may give, in any script", async () => {
    const them = await aPerson();
    // 200 characters, the field's most, of three bytes each: its handle runs past 800 characters.
    const password = "मीरा".repeat(50);
    await startCode(turnOf(them), {
      assignment: "Open the locked statement and total the fees.",
      file_password: password,
    });
    const { lines } = theJob();
    const said = textOf(lines[0]);
    const handle = sealedHandlePattern.exec(said)?.[0] ?? "";
    expect(handle.length).toBeGreaterThan(800);
    expect(
      await openJobSecret({
        conversationId: them.conversationId,
        handle,
        now: Date.now(),
      })
    ).toBe(password);
  });
});
