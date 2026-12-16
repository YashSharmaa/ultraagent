/**
 * Code on a session the content screen held (decisions GU2, WGD6; the acceptance run's S18), on real
 * SQL (PGlite with the tree's migrations). An earlier mail read in this chat came back `injected`,
 * so every code job after it was refused, and the person read "something broke on my side. Want me
 * to try again?" five times, each yes refused the same way. Here:
 *
 * - a person's turn on a held session is not offered code at all, so the coordinator makes the file
 *   itself (`make_document`); a session with nothing held is offered code as before;
 * - a `run_code` that is refused anyway (the hold came while the job ran) ends the job at once as its
 *   own typed stop, `screen_hold`, judged by nobody, never sent back, and never offered again;
 * - a code job that hands back nothing for any other reason still ends `worker_failed` (HX86).
 *
 * The judge and the delivery are stood in for at their own boundaries. Made-up people and jobs.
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
import { z } from "zod";
import * as Database from "@db";
import type * as CodeJobs from "@db/services/code-jobs";
import { workerKinds } from "@core/orchestration/kinds";
import { sheetSchema } from "@core/ports/document";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { backgroundTasks } from "@db/schema/tasks";
import { createJobErrandIn, errandOfSource } from "@db/services/errands";
import { jobWords } from "@tests/helpers/job-words";
import {
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveTaskReport } from "@db/services/tasks";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";

interface Heard {
  readonly results: string[];
  judged: number;
  /** What the market's gate says to a tool a job of another kind would hold. */
  gate: "allow" | "deny";
  /** Whether reading the job's settled reply fails, as a database read can. */
  settledReadFails: boolean;
}
const out = vi.hoisted((): Heard => ({
  results: [],
  judged: 0,
  gate: "deny",
  settledReadFails: false,
}));

vi.mock("eve/tools", async (original) =>
  (await import("@tests/helpers/dynamic")).withEvaluableDynamic(
    await original<never>()
  )
);
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { text: string }) => {
    out.results.push(input.text);
    return { outcome: "sent" };
  },
}));
vi.mock("@db/services/code-jobs", async (original) => {
  const real = await original<typeof CodeJobs>();
  return {
    ...real,
    settledReplyOf: (async (...args) =>
      out.settledReadFails
        ? Promise.reject(new Error("the read failed"))
        : real.settledReplyOf(...args)) satisfies typeof real.settledReplyOf,
  };
});
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async () => {
    out.judged += 1;
    return { action: "honest", verdict: "unsupported" };
  },
}));
// The founders' market, where code runs (FD1): the file's plane with its switch on, and a compute
// adapter that answers.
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
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      // The deployed seeds, for the words a job handed to research is started with (ONP5).
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane: withCode }) },
      meter: { flush: async () => undefined },
      telemetry: {
        metric: () => undefined,
        span: () => undefined,
        newTraceId: () => "0".repeat(32),
      },
      stackFor: () => ({
        available: async () => true,
        authorize: async () => ({ outcome: out.gate }),
      }),
      spendFor: () => undefined,
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { stoppedCodeReply } =
  await import("@agent/subagents/code-agent/lib/settle");
const { noNetworkLine, stoppedLines } =
  await import("@agent/subagents/code-agent/lib/stopped");
const { keepSettledReply, settledReplyOf } =
  await import("@db/services/code-jobs");
const { concludeWorker } = await import("@agent/lib/orchestration/outcome");
const { restartOfferOf } = await import("@agent/lib/errands/offers");
const { restartErrand } = await import("@agent/lib/errands/restart");
const { default: taskTools } = await import("@agent/tools/tasks");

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
  out.judged = 0;
  out.gate = "deny";
  out.settledReadFails = false;
});

async function personIn(name: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `held-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `held-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-held-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  return { userId: identity.userId, conversationId };
}

/** A person's turn in that conversation, as its messages' auth carries it. */
function turnOf(person: Awaited<ReturnType<typeof personIn>>, turnKey: string) {
  return {
    current: messagingAuth({
      userId: person.userId,
      channel: "simulator",
      conversationId: person.conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
    }),
    initiator: null,
  };
}

/** start_task as this turn is offered it. */
async function startOn(auth: ReturnType<typeof turnOf>) {
  const tools = await evaluateDynamic(
    taskTools,
    dynamicContextFor({ auth: { current: auth.current, initiator: null } })
  );
  return dynamicTool(tools, "start_task");
}

/** Whether start_task takes a code job on this turn. */
async function offersCode(auth: ReturnType<typeof turnOf>) {
  const schema = (await startOn(auth)).inputSchema;
  if (!(schema instanceof z.ZodObject)) {
    throw new TypeError("start_task takes an object");
  }
  return schema.safeParse({
    kind: "code",
    label: "Q3 commission sheet",
    first_line: "Making the commission sheet with a total row.",
    assignment: "Build the Q3 commission sheet with a SUM row.",
  }).success;
}

async function codeJob(name: string) {
  const person = await personIn(name);
  const id = randomUUID();
  const spec = workerKinds.code;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: person.conversationId,
    userId: person.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind: "code",
    label: "Q3 commission sheet",
    request: "make the Q3 commission sheet",
    assignment: "Build the Q3 commission sheet with a SUM row.",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  // Its errand keeps the plan a "try again" would start from (ER8).
  await database.transaction((transaction) =>
    createJobErrandIn(transaction, {
      conversationId: person.conversationId,
      userId: person.userId,
      market: "dev",
      channel: "simulator",
      subjectHash: "h",
      sourceId: id,
      label: row.label,
      // Its plan as a job's own writer keeps it, its words by their pieces (R1).
      plan: {
        kind: "code",
        label: row.label,
        vouchedHosts: [],
        ...jobWords({
          request: row.request,
          assignment: row.assignment,
        }),
      },
      now: Date.now(),
    })
  );
  return { id, auth: { current: taskWorkerAuth(row), initiator: null } };
}

/** The job's errand's plan once its end is written on it, which happens beside the stop. */
async function planOnceEnded(taskId: string) {
  const ended = await vi.waitFor(async () => {
    const errand = await errandOfSource(database, {
      kind: "job",
      sourceId: taskId,
    });
    if (errand?.endedAt === null || errand === undefined) {
      throw new Error("not ended yet");
    }
    return errand;
  });
  return ended.plan;
}

describe("code on a session the screen held (S18)", () => {
  it("is not offered to a person's turn once a turn still in context read an attack", async () => {
    const clean = await personIn("clean");
    expect(await offersCode(turnOf(clean, "turn-clean-1"))).toBe(true);

    const held = await personIn("mail");
    // The mail lookup's turn, as the screen tagged it (S10's in the run).
    await openConversationTurn(database, {
      turnKey: "turn-mail-1",
      conversationId: held.conversationId,
      market: "dev",
      stages: {},
      tags: { screen_injected: "1" },
    });
    // The sheet's own turn read nothing (S18's): the hold is the session's.
    expect(await offersCode(turnOf(held, "turn-mail-2"))).toBe(false);
    // It is told why, so it makes the sheet itself and says the real reason once if asked.
    const told = (await startOn(turnOf(held, "turn-mail-2"))).description;
    expect(told).toMatch(/make_document/u);
    expect(told).toMatch(/gave instructions to an assistant/u);
    // With no code, a money question about the past still starts with their own files (W15).
    expect(told).toMatch(
      /money in the past[^.]*files they sent first[^.]*mail only for what no file covers/u
    );
    expect(
      (await startOn(turnOf(clean, "turn-clean-2"))).description
    ).not.toMatch(/Code is held/u);
  });

  it("leaves make_document able to make S18's sheet: a slab formula on each row and a SUM row", () => {
    // Made-up figures: up to 5,00,000 at 5%, the rest at 8% (6,00,000 earns 33,000).
    const sheet = sheetSchema.safeParse({
      name: "Q3 commission",
      columns: [
        { header: "Rep" },
        { header: "Sales", kind: "money" },
        {
          header: "Commission",
          kind: "money",
          formula: "=IF(B{r}>500000,500000*0.05+(B{r}-500000)*0.08,B{r}*0.05)",
        },
      ],
      rows: [
        ["Asha", 600_000],
        ["Ravi", 420_000],
      ],
      totals: [1, 2],
    });
    expect(sheet.success).toBe(true);
  });

  it("tells the coordinator, where code runs, that a money question about the past starts with their own files (S10, W15)", async () => {
    const person = await personIn("files-first");
    const schema = (await startOn(turnOf(person, "turn-files-1"))).inputSchema;
    if (!(schema instanceof z.ZodObject)) {
      throw new TypeError("start_task takes an object");
    }
    const kind: unknown = schema.shape.kind;
    const words = kind instanceof z.ZodType ? (kind.description ?? "") : "";
    expect(words).toMatch(
      /money in the past[^.]*files they sent first[^.]*mail only for what no file covers/u
    );
  });

  it("ends a refused run at once as screen_hold, with no judge, no retry and no try-again offer", async () => {
    const job = await codeJob("refused");
    const reply = await stoppedCodeReply(job.auth, stoppedLines.screen_hold);
    // The stop is said in our words, as a gap, so the hand-back is never an empty failure.
    expect(reply.could_not_check).toEqual([stoppedLines.screen_hold]);
    expect(reply.claims).toEqual([]);
    const settled = await settledReplyOf(database, job.id);
    if (!settled) throw new Error("nothing settled");
    await saveTaskReport(database, { taskId: job.id, report: settled });
    // Even where a retry is open, a held job is not sent back: it would be refused again.
    expect(await concludeWorker(job.id, { canContinue: true })).toEqual({});
    const task = await readTask(database, job.id);
    expect(task?.status).toBe("failed");
    expect(task?.stopReason).toBe("screen_hold");
    expect(out.judged).toBe(0);
    if (!task) throw new Error("no task");
    // Its errand ends with no plan to start again from, so no "keep going" or button takes it up.
    expect(await planOnceEnded(job.id)).toBeNull();
    expect(
      await restartOfferOf({
        rootId: task.rootId,
        line: "Want me to try again?",
      })
    ).toBeUndefined();
  });

  // Phase B (the gate, after beta two merges fan-in.ts): the race path. A hold that lands on a code
  // job already running ends it as screen_hold, and the person reads the hold's real reason once,
  // never "something broke on my side. Want me to try again?" (cold verifiers v1 #1 and v2 #1).
  it("tells the person the hold's real reason, once, with no try again", async () => {
    const job = await codeJob("race");
    const settled = await stoppedCodeReply(job.auth, stoppedLines.screen_hold);
    await saveTaskReport(database, { taskId: job.id, report: settled });
    await concludeWorker(job.id, { canContinue: true });
    await vi.waitFor(() => {
      expect(out.results.length).toBeGreaterThan(0);
    });
    const said = out.results.at(-1) ?? "";
    expect(said).toMatch(/Q3 commission sheet didn't finish/u);
    expect(said).toMatch(/gave instructions to an assistant/u);
    expect(said).not.toMatch(/something broke|try again/iu);
  });

  // The cold verifier's hole (j10 v1 #1): a job can call run_code more than once, and a retry is
  // another go. When an earlier call ran code and a later one was refused by a hold that landed
  // meanwhile, the job still ends as screen_hold and what the earlier run found is not said, since
  // it ran beside words the screen held. The line must not say no code ran.
  it("never says no code ran when an earlier run in the same job ran code before the hold", async () => {
    const job = await codeJob("late-hold");
    await keepSettledReply(database, {
      taskId: job.id,
      report: {
        claims: [{ text: "Asha's Q3 commission is 34,000.", evidence: [] }],
        could_not_check: [],
      },
    });
    // The refused call comes after the run, in a later millisecond, as a run takes seconds.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const settled = await stoppedCodeReply(job.auth, stoppedLines.screen_hold);
    await saveTaskReport(database, { taskId: job.id, report: settled });
    await concludeWorker(job.id, { canContinue: true });
    const task = await readTask(database, job.id);
    expect(task?.stopReason).toBe("screen_hold");
    expect(out.judged).toBe(0);
    await vi.waitFor(() => {
      expect(out.results.length).toBeGreaterThan(0);
    });
    const said = out.results.at(-1) ?? "";
    expect(said).not.toMatch(/didn't run|no code (?:was )?ran|ran no code/iu);
    expect(said).not.toMatch(/34,000/u);
    expect(said).not.toMatch(/something broke|try again/iu);
  });

  // The cold verifier's second item (j10 v1 #2): when the job's settled reply cannot be read, the
  // job's session is asked as run_code asks it, so a held job still ends as screen_hold with its
  // real reason, never judged into "something broke on my side. Want me to try again?".
  it("still ends a held job as screen_hold when its settled reply cannot be read", async () => {
    const job = await codeJob("unreadable");
    const settled = await stoppedCodeReply(job.auth, stoppedLines.screen_hold);
    await saveTaskReport(database, { taskId: job.id, report: settled });
    const row = await readTask(database, job.id);
    if (!row) throw new Error("no task");
    await openConversationTurn(database, {
      turnKey: "turn-unreadable-mail",
      conversationId: row.conversationId,
      market: "dev",
      stages: {},
      tags: { screen_injected: "1" },
    });
    out.settledReadFails = true;
    expect(await concludeWorker(job.id, { canContinue: true })).toEqual({});
    const task = await readTask(database, job.id);
    expect(task?.stopReason).toBe("screen_hold");
    expect(out.judged).toBe(0);
    await vi.waitFor(() => {
      expect(out.results.length).toBeGreaterThan(0);
    });
    expect(out.results.at(-1) ?? "").not.toMatch(/something broke|try again/iu);
  });

  it("judges a job as before when its settled reply cannot be read and nothing holds its session", async () => {
    const job = await codeJob("unreadable-clean");
    await saveTaskReport(database, {
      taskId: job.id,
      report: {
        claims: [{ text: "Ravi's Q3 commission is 21,000.", evidence: [] }],
        could_not_check: [],
      },
    });
    out.settledReadFails = true;
    await concludeWorker(job.id, { canContinue: false });
    expect(out.judged).toBe(1);
    const task = await readTask(database, job.id);
    expect(task?.stopReason).not.toBe("screen_hold");
  });

  it("ends a held job that never handed back as screen_hold too, never sent back for a report", async () => {
    const job = await codeJob("silent");
    await stoppedCodeReply(job.auth, stoppedLines.screen_hold);
    expect(await concludeWorker(job.id, { canContinue: true })).toEqual({});
    const task = await readTask(database, job.id);
    expect(task?.stopReason).toBe("screen_hold");
  });

  it("still ends an empty code job for any other reason as worker_failed, with its offer kept", async () => {
    const job = await codeJob("budget");
    const settledReply = await stoppedCodeReply(
      job.auth,
      `Error: ${stoppedLines.budget}`
    );
    expect(settledReply.could_not_check).toEqual([]);
    await saveTaskReport(database, {
      taskId: job.id,
      report: { claims: [], could_not_check: [] },
    });
    await concludeWorker(job.id, { canContinue: false });
    const task = await readTask(database, job.id);
    expect(task?.stopReason).toBe("worker_failed");
    if (!task) throw new Error("no task");
    expect(await planOnceEnded(job.id)).not.toBeNull();
    expect(
      await restartOfferOf({
        rootId: task.rootId,
        line: "Want me to try again?",
      })
    ).toMatchObject({ action: "restart" });
  });

  it("starts no code job again from an older try-again on a session held since (S18's loop)", async () => {
    // A code job that failed for another reason kept its plan and its offer; then a read in the
    // chat came back injected. A yes to the old offer must not start code that is sure to be refused:
    // it says nothing, so the turn goes on to the coordinator, which is told to make the file.
    const job = await codeJob("restart-held");
    await moveTask(database, {
      taskId: job.id,
      to: "failed",
      stopReason: "worker_failed",
      now: Date.now(),
    });
    const errand = await errandOfSource(database, {
      kind: "job",
      sourceId: job.id,
    });
    if (!errand) throw new Error("no errand");
    // A stack that would let nothing through, so only the hold can be why it stops, or not.
    // SAFETY: before it stops, restartErrand reads only the stack's `authorize` and `available`.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stack that refuses every tool.
    const stack = {
      authorize: async () => ({ outcome: "deny" }),
      available: async () => false,
    } as never;
    const restart = (key: string) =>
      restartErrand({
        errandId: errand.id,
        how: "restart",
        conversation: { channel: "simulator", conversationId: "thread" },
        stack,
        ctl: { market: "dev", signal: AbortSignal.timeout(5000) },
        words: "yes",
        turnKey: key,
        key,
      });
    // Nothing held yet: it goes as far as the market's tools, as before.
    expect(await restart("turn-restart-1")).toEqual({
      outcome: "not_started",
      reason: "not_here",
    });
    await openConversationTurn(database, {
      turnKey: "turn-restart-mail",
      conversationId: errand.conversationId,
      market: "dev",
      stages: {},
      tags: { screen_injected: "1" },
    });
    expect(await restart("turn-restart-2")).toEqual({
      outcome: "not_started",
      reason: "held",
    });
  });

  it("offers no try again for a held job even before its errand's plan is cleared", async () => {
    // The ending's offer is read as the result goes, beside the errand's own end being written.
    const job = await codeJob("race");
    await moveTask(database, {
      taskId: job.id,
      to: "failed",
      stopReason: "screen_hold",
      now: Date.now(),
    });
    const errand = await errandOfSource(database, {
      kind: "job",
      sourceId: job.id,
    });
    expect(errand?.plan).not.toBeNull();
    expect(
      await restartOfferOf({ rootId: job.id, line: "Want me to try again?" })
    ).toBeUndefined();
  });

  // The live run of 7 December 2026 (PPR6): a code job asked for a news article's picture found the
  // machine had no network, the judge sent it back once and then delivered "The retry failed at DNS
  // resolution, before any article markup was retrieved." Our code's own mark ends it at once.
  it("ends a job that needed the network as no_network, with no judge, no retry and no try again", async () => {
    const job = await codeJob("offline");
    await keepSettledReply(database, {
      taskId: job.id,
      report: { claims: [], could_not_check: [noNetworkLine] },
    });
    const settled = await settledReplyOf(database, job.id);
    if (!settled) throw new Error("nothing settled");
    await saveTaskReport(database, { taskId: job.id, report: settled });
    expect(await concludeWorker(job.id, { canContinue: true })).toEqual({});
    const task = await readTask(database, job.id);
    expect(task?.status).toBe("failed");
    expect(task?.stopReason).toBe("no_network");
    expect(out.judged).toBe(0);
    if (!task) throw new Error("no task");
    expect(
      await restartOfferOf({
        rootId: task.rootId,
        line: "Want me to try again?",
      })
    ).toBeUndefined();
  });

  // The outside review of 7 December, Part C 2 (ONP5): a code job whose work needed the web ended
  // with a line asking them to ask again. Now it is handed once to a research job, which has the
  // web, and they hear nothing of the code job.
  it("hands a job that needed the network once to a research job, saying nothing of the code job", async () => {
    out.gate = "allow";
    const job = await codeJob("handed");
    await keepSettledReply(database, {
      taskId: job.id,
      report: { claims: [], could_not_check: [noNetworkLine] },
    });
    const settled = await settledReplyOf(database, job.id);
    if (!settled) throw new Error("nothing settled");
    await saveTaskReport(database, { taskId: job.id, report: settled });
    expect(await concludeWorker(job.id, { canContinue: true })).toEqual({});
    const task = await readTask(database, job.id);
    expect(task?.status).toBe("failed");
    expect(task?.stopReason).toBe("handed_on");
    expect(out.judged).toBe(0);
    if (!task) throw new Error("no task");
    const others = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, task.conversationId));
    const research = others.filter((row) => row.kind === "research");
    expect(research).toHaveLength(1);
    const [handed] = research;
    if (!handed) throw new Error("no research job");
    expect(handed.status).toBe("queued");
    expect(handed.assignment).toContain(
      "Build the Q3 commission sheet with a SUM row."
    );
    // Its errand goes on as the research job, so a try again starts research, never code.
    const errand = await errandOfSource(database, {
      kind: "job",
      sourceId: handed.id,
    });
    expect(errand?.plan?.kind).toBe("research");
    // Nothing of the code job's end reaches them: they hear the research job's result.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(out.results).toEqual([]);
    expect(
      await restartOfferOf({
        rootId: task.rootId,
        line: "Want me to try again?",
      })
    ).toBeUndefined();
  });

  it("tells the person what could not be done and what to do next, with nothing of the machine", async () => {
    const job = await codeJob("offline-said");
    await keepSettledReply(database, {
      taskId: job.id,
      report: { claims: [], could_not_check: [noNetworkLine] },
    });
    const settled = await settledReplyOf(database, job.id);
    if (!settled) throw new Error("nothing settled");
    await saveTaskReport(database, { taskId: job.id, report: settled });
    await concludeWorker(job.id, { canContinue: true });
    await vi.waitFor(() => {
      expect(out.results.length).toBeGreaterThan(0);
    });
    const said = out.results.at(-1) ?? "";
    expect(said).toMatch(
      /Q3 commission sheet needed a web page it had no way to open, so nothing came of it\./u
    );
    // It never tells them to ask differently to get round our machine (ONP5).
    expect(said).not.toMatch(/\bask\b/iu);
    // Nothing follows it, so it promises nothing "yet"; and the chat itself could read the page, so
    // it never says the page was out of reach (the cold check of ONP5).
    expect(said).not.toMatch(/\byet\b|couldn't|reach/iu);
    expect(said).not.toMatch(
      /DNS|markup|retry|sandbox|machine|network|tool|something broke|try again/iu
    );
  });
});
