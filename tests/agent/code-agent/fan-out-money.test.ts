/**
 * CH-FANOUT-MONEY on real SQL (coding-harness review area 4b; consolidated plan 3.4 BG3-X; decision
 * CJ1): `fan_out` checks the job's money before each batch and hands back what it read. The real
 * tool and its real steps run against a code job's own rows and its cost ledger on PGlite with the
 * tree's migrations; the machine is faked at eve's sandbox seam, the judge at its own boundary, and
 * each child at `ctx.agent`. A child is gated exactly as the code agent's model gates its every call
 * (`decideCodeCall` on what the ledger holds on the job's trace), and charges 11,500 µ$ when it
 * runs, as `deep` does for an item of about 3,500 tokens in and 450 out at list price.
 *
 * With a parent that has spent 50,000 µ$ and 100 items: before, children read on past the money,
 * the code agent's next call is refused and no reply can be written; after, "Read 24 of 100", the
 * job's spend stays at or under 434,000 µ$ (its 450,000 less the relay's reserve of 16,000) with the
 * code agent's own reply call made. Made-up applications only.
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
import { z } from "zod";
import type { AgentSession, WorkflowToolContext } from "eve/tools";
import * as Database from "@db";
import { decideCodeCall, relayReserveMicros } from "@core/compute/budget";
import { workerKinds } from "@core/orchestration/kinds";
import type { WorkerClaim } from "@core/orchestration/report";
import type { MetricLabels } from "@core/ports/telemetry";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { backgroundTasks } from "@db/schema/tasks";
import { codeJobStanding } from "@db/services/code-jobs";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { readTask } from "@db/services/tasks";
import { agentSend } from "@tests/helpers/eve-sinks";
import { fakeMachine, onMachine, textOn } from "@tests/helpers/fake-machine";
import { toolContextFor } from "@tests/helpers/tool-context";

const points = vi.hoisted((): { name: string; labels: MetricLabels }[] => []);

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      telemetry: {
        metric: (name: string, _value: number, labels: MetricLabels) => {
          points.push({ name, labels });
        },
        span: () => undefined,
        newTraceId: () => "0".repeat(32),
      },
      ledger: {
        require: async () => undefined,
        record: async () => undefined,
      },
    },
  };
});
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: { claims: readonly WorkerClaim[] }) => ({
    action: "deliver",
    verdict: "pass",
    kept: input.claims,
    hedged: [],
    droppedCount: 0,
    marked: false,
    incomplete: false,
  }),
}));

const client = new PGlite();
const database = drizzle(client);
const { default: fanOut } =
  await import("@agent/subagents/code-agent/tools/fan_out");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  points.length = 0;
});

async function codeJob(name: string) {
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
  const spec = workerKinds.code;
  const traceId = randomUUID().replaceAll("-", "");
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind: "code",
    status: "running",
    attempts: 1,
    label: "Score the applications",
    request: "Score each application on the rubric.",
    assignment: "Score each application on team and traction.",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId,
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  return {
    row,
    traceId,
    auth: { current: taskWorkerAuth(row), initiator: null },
  };
}

/** One model call on the job's trace, as the meter writes it. */
async function spend(traceId: string, micros: number) {
  await client.query(
    "INSERT INTO cost_ledger (at, trace_id, market, port, adapter, kind, cost_micros) VALUES (now(), $1, 'dev', 'llm', 'fake', 'model', $2)",
    [traceId, micros]
  );
}

/** The decision the code agent's model makes before its next call, on the ledger as it stands. */
async function nextCall(job: Awaited<ReturnType<typeof codeJob>>) {
  const standing = await codeJobStanding(database, {
    taskId: job.row.id,
    unknownCallMicros: 0,
  });
  if (!standing) throw new Error("no standing");
  return {
    spent: standing.spentMicros,
    decision: decideCodeCall({
      now: Date.now(),
      status: standing.status,
      attempt: 1,
      attempts: standing.attempts,
      spentMicros: standing.spentMicros,
      budgetMicros: standing.budgetMicros,
      deadlineAt: standing.deadlineAt,
    }),
  };
}

/** A hundred made-up applications, one file each, on the job's fake machine. */
function applications(count: number) {
  const machine = fakeMachine((command) => {
    if (!command.includes("for f in"))
      return { exitCode: 0, stdout: "", stderr: "" };
    const listed = [...machine.files.entries()]
      .filter(([path]) => path.startsWith("/workspace/work/apps/"))
      .map(([path, bytes]) => `${String(bytes.byteLength)}\t${path}`)
      .join("\n");
    return { exitCode: 0, stdout: `${listed}\n`, stderr: "" };
  });
  for (let index = 1; index <= count; index += 1) {
    const id = `APP-${String(index).padStart(3, "0")}`;
    machine.files.set(
      `/workspace/work/apps/${id}.txt`,
      new TextEncoder().encode(
        `Application ${id}.\nTeam: two founders who shipped a payments product before.\nTraction: ${String(10 * index)} paying customers in six months.\n`
      )
    );
  }
  return machine;
}

/**
 * The children, at `ctx.agent`: each asks for its first call as the code agent's model does, is
 * refused once the job's money is gone, and otherwise charges `childMicros` and answers its item,
 * quoting the item's own words.
 */
function children(
  job: Awaited<ReturnType<typeof codeJob>>,
  childMicros: number
) {
  const asked = { answered: 0, refused: 0 };
  const session: AgentSession = {
    // eve's own sink, which the door alone calls (PRG265).
    send: agentSend(async (message) => {
      const words = z.string().parse(message);
      const { decision } = await nextCall(job);
      if (decision.action === "stop") {
        asked.refused += 1;
        // SAFETY: a refused child's turn, as eve ends one whose model would not take its call.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A failed turn has no data.
        return {
          result: async () => ({
            status: "failed",
            error: { message: "budget" },
          }),
        } as never;
      }
      await spend(job.traceId, childMicros);
      asked.answered += 1;
      const answer = {
        answers: [
          {
            field: "team",
            value: "4",
            quote: /Team: [^\n]+/u.exec(words)?.[0] ?? "",
            why: "a team that has shipped before",
          },
        ],
        instruction_seen: "",
        could_not_read: false,
      };
      // SAFETY: the child's typed answer as the item agent's reply carries it; fan_out parses it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The data is the answer.
      return {
        result: async () => ({ status: "completed", data: answer }),
      } as never;
    }),
  };
  return { asked, agent: () => session };
}

/** What fan_out hands back at its end, read loosely so the same file reads today's shape too. */
const fanOutResultSchema = z.looseObject({
  status: z.string(),
  note: z.string().default(""),
  items: z.number().default(0),
  not_read: z.number().default(0),
  unread: z.string().optional(),
});

async function runFanOut(
  job: Awaited<ReturnType<typeof codeJob>>,
  machine: ReturnType<typeof fakeMachine>,
  agent: () => AgentSession
) {
  const ctx: WorkflowToolContext = {
    ...onMachine(
      toolContextFor({
        auth: job.auth,
        callId: `call-fan-out-${job.row.id}`,
        toolName: "fan_out",
      }),
      machine
    ),
    agent,
    agents: {},
    ask: () => {
      throw new Error("Nobody is asked anything in a fan-out.");
    },
  };
  const execution = fanOut.execute(
    {
      items: "/workspace/work/apps/*.txt",
      task: "Score the team from 0 to 5 on whether they have shipped before.",
      fields: [{ name: "team", kind: "score", min: 0, max: 5, quote: true }],
    },
    ctx
  );
  if (!(Symbol.asyncIterator in execution)) {
    return fanOutResultSchema.parse(await execution);
  }
  const steps = execution[Symbol.asyncIterator]();
  /* oxlint-disable eslint/no-await-in-loop -- A generator is read in order, to its end. */
  for (;;) {
    const step = await steps.next();
    if (step.done === true) return fanOutResultSchema.parse(step.value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

describe("CH-FANOUT-MONEY: a fan-out the money cannot finish", () => {
  it("reads 24 of 100, keeps the reserve and leaves the code agent its reply", async () => {
    const job = await codeJob("fan-out-short");
    await spend(job.traceId, 50_000);
    const machine = applications(100);
    const { asked, agent } = children(job, 11_500);

    const result = await runFanOut(job, machine, agent);

    expect(result.status).toBe("partial");
    expect(result.note.startsWith("Read 24 of 100:")).toBe(true);
    expect(result.items).toBe(24);
    expect(result.not_read).toBe(76);
    expect(asked).toEqual({ answered: 24, refused: 0 });
    // The table holds the 24 read; the 76 left are named on the machine for the code agent.
    const unread =
      textOn(machine, result.unread ?? "")
        ?.trim()
        .split("\n") ?? [];
    expect(unread).toHaveLength(76);
    expect(unread[0]).toBe("/workspace/work/apps/APP-025.txt");

    // The code agent's next call goes ahead, and its reply fits inside the money.
    const after = await nextCall(job);
    expect(after.spent).toBe(50_000 + 24 * 11_500);
    expect(after.decision.action).not.toBe("stop");
    await spend(job.traceId, 25_000);
    const end = await nextCall(job);
    expect(end.spent).toBeLessThanOrEqual(
      workerKinds.code.budgetMicros - relayReserveMicros
    );
    expect(points.filter(({ name }) => name === "fanout.read")).toEqual([
      { name: "fanout.read", labels: { market: "dev", outcome: "partial" } },
    ]);
  }, 60_000);

  it("reads every item when the money covers them all, and says so", async () => {
    const job = await codeJob("fan-out-whole");
    await spend(job.traceId, 50_000);
    const machine = applications(100);
    const { asked, agent } = children(job, 1_000);

    const result = await runFanOut(job, machine, agent);

    expect(result.status).toBe("done");
    expect(result.items).toBe(100);
    expect(result.not_read).toBe(0);
    expect(asked).toEqual({ answered: 100, refused: 0 });
    expect(points.filter(({ name }) => name === "fanout.read")).toEqual([
      { name: "fanout.read", labels: { market: "dev", outcome: "all" } },
    ]);
  }, 60_000);

  it("sends no batch for a job with no money left to read with", async () => {
    const job = await codeJob("fan-out-spent");
    await spend(job.traceId, 380_000);
    const machine = applications(20);
    const { asked, agent } = children(job, 11_500);

    const result = await runFanOut(job, machine, agent);

    expect(result.status).toBe("partial");
    expect(result.note.startsWith("Read 0 of 20:")).toBe(true);
    expect(asked).toEqual({ answered: 0, refused: 0 });
  }, 60_000);
});
