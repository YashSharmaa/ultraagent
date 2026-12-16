/**
 * A routine's run on its person's money (ROUTINE-CEILING, decision CS3), on real SQL and the
 * production branch of routing: the real dispatcher, routing, gate, meter and cost ledger, the
 * agent's own model selection, and the real OpenAI adapter against a fake. A person in India at
 * an India-sized ceiling (250,000 µ$), a routine every 15 minutes, and 4 calls of 10,000 µ$ a run.
 * Before this, a run's calls carried no person: its window counted 0 and the 7th run still ran.
 * What decides a crisis pause or a stop is `mayWorkFor`'s, tested where it lives; this is money.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq, sum } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type * as Eve from "eve";
import type { Delivery } from "eve/sessions";
import type { EveTargetSinks } from "eve/channels";
import type { ScheduleToFn } from "eve/schedules";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { targetSink } from "@tests/helpers/eve-sinks";
import { seedPrompts } from "@tests/helpers/prompts";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { costLimits } from "@config/settings";
import { workerKinds } from "@core/orchestration/kinds";
import type { JsonValue } from "@core/control-plane/types";
import type { MetricPoint } from "@core/ports/telemetry";
import * as schema from "@db/schema";
import { costLedger, costSpendWindows } from "@db/schema/audit";
import { user } from "@db/schema/auth";
import { channelIdentities, conversations } from "@db/schema/messaging";
import { scheduledAgentJobs, scheduledAgentRuns } from "@db/schema/schedules";
import { readSpendWindow, recordCost } from "@db/services/cost";
import { readEverySignoff } from "@tests/helpers/compliance";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { responseJson, startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { applyTreeSchema } from "@tests/helpers/living-world";

const pglite = new PGlite();
const testDb = drizzle(pglite, { schema });

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
}

const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("eve", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof Eve>())
);
vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
// A crisis pause and a stop hold a run in their own module (NL11); this is about the ceiling.
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayWorkFor: () => Promise.resolve({ action: "send" }),
  reachPerson: () => Promise.reject(new Error("No reminder here.")),
}));
// The dispatcher's neighbours: an outage's recovery, exact reminders and the operators' lines.
vi.mock("@agent/lib/orchestration/recovery", () => ({
  recoverIfDown: () => Promise.resolve({ noted: true, recovered: 0, told: 0 }),
}));
vi.mock("@agent/lib/schedules/exact", () => ({
  armRemindersDueSoon: () => Promise.resolve(0),
  noteDispatcher: () => undefined,
}));
vi.mock("@agent/lib/proactive/operators", () => ({
  tellOperators: () => Promise.resolve(),
}));
vi.mock("@agent/channels/scheduled-run", () => ({
  default: { channel: "scheduled-run" },
}));

const { default: agent } = await import("@agent/agent");
const { dispatchDueWork } = await import("@agent/lib/schedules/dispatch");
const { subjectHash } = await import("@agent/lib/messaging/subject");
const { ensureScope } = await import("@db/services/scope");
const jobs = await import("@db/services/scheduled-agent-jobs");
const { beforeRoutineStep } = await import("@agent/lib/schedules/limits");
const { routineTraceId } = await import("@agent/lib/schedules/trace");

/** India's closed beta, at `internal` with its own ceiling held by a row, as a tester's day is. */
const overrides = {
  "markets.in.status": "internal",
  "markets.in.spend.ceilingMicros": 250_000,
};
const ceilingMicros = 250_000;
const callMicros = 10_000;
const callsARun = 4;
const everyMinutes = 15;
/** 08:00 UTC, so a dozen runs fit inside India's day window, which turns over at midnight UTC. */
const start = Date.parse("2026-11-12T08:00:00.000Z");
const person = { userId: "routine-person", externalId: "919820000000" };

let ai: FakeOpenai;
let points: MetricPoint[] = [];

/** Each call priced at exactly 10,000 µ$ on the model it ran on, input only. */
function pricedReply() {
  return {
    kind: "from_request" as const,
    reply: (request: {
      readonly body: Readonly<Record<string, JsonValue>>;
    }) => {
      const model = z.string().parse(request.body.model);
      const input = model === "gpt-6-luna" ? 100_000 : 10_000;
      return {
        kind: "json" as const,
        body: {
          ...responseJson(model, "Checked it."),
          usage: {
            input_tokens: input,
            input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
            output_tokens: 0,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: input,
          },
        },
      };
    },
  };
}

function buildComposition(): Composition {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    readSignoffs: readEverySignoff,
    now: Date.now,
    readEnv: (name) => {
      if (name === "CONTROL_PLANE_OVERRIDES") return JSON.stringify(overrides);
      return name === "OPENAI_API_KEY" ? "test-key" : undefined;
    },
    fetch: (input, init) => ai.fetch(input, init),
    telemetrySink: {
      writeSpans: () => Promise.resolve(),
      writeMetrics: (written) => {
        points.push(...written);
        return Promise.resolve();
      },
    },
    writeCost: (row) => recordCost(testDb, row),
    readSpend: (input) => readSpendWindow(testDb, input),
  });
}

let conversationId = "";
let subject = "";

async function aPersonWithARoutine(input: { readonly conversation: boolean }) {
  await testDb.insert(user).values({
    id: person.userId,
    name: "Routine Person",
    email: "routine@example.com",
  });
  await testDb.insert(channelIdentities).values({
    channel: "telegram",
    externalId: person.externalId,
    userId: person.userId,
    market: "in",
    country: "IN",
    phoneE164: "+919820000000",
    method: "channel_sender",
  });
  const [conversation] = await testDb
    .insert(conversations)
    .values({
      channel: "telegram",
      providerConversationId: person.externalId,
      userId: person.userId,
      market: "in",
    })
    .returning();
  conversationId = conversation?.id ?? "";
  subject = subjectHash("telegram", person.externalId);
  const scope = {
    userId: person.userId,
    workspaceId: `workspace:${person.userId}`,
  };
  await ensureScope(scope);
  await jobs.createScheduledAgentJob(
    scope,
    {
      // A schedule on the older web surface names no conversation of ours.
      conversationChannel: input.conversation ? "telegram" : "eve",
      conversationId: input.conversation ? conversationId : "web-session-1",
      market: "in",
      missedRunPolicy: "run_latest",
      // Their words, worded from the deployed seeds (registry batch 7b, PRG238).
      prompt: {
        framed: framedFromPerson("Check the fare and tell me if it drops."),
      },
      prompts: seedPrompts,
      timing: {
        kind: "interval",
        everyMinutes,
        anchoredAt: new Date(start).toISOString(),
      },
    },
    new Date(start)
  );
}

/** How the dispatcher hands a run to its worker, read at that boundary. */
const workerAuthSchema = z.object({
  attributes: z.record(z.string(), z.string()),
  authenticator: z.literal("scheduled-worker"),
  principalId: z.string(),
  principalType: z.literal("user"),
});
type WorkerAuth = z.infer<typeof workerAuthSchema>;

/** A routine's call in the framework's shape, whose type is opaque to an app (`never`). */
const routineCall = (): never =>
  // SAFETY: the fields of a real call, and every layer below parses what it reads.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's call type is opaque to an app.
  ({
    prompt: [
      { role: "system", content: "You run a person's routine." },
      { role: "user", content: [{ type: "text", text: "Check the fare." }] },
    ],
  }) as never;

/** The routine's worker: the agent's own model, asked for once a call, as the framework asks. */
async function work(auth: WorkerAuth, calls: number) {
  const refused: unknown[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A worker's calls run one after another, as its steps do. */
  for (let call = 0; call < calls; call += 1) {
    const selection = await evaluateDynamic(
      agent.model,
      dynamicContextFor({ auth: { current: auth, initiator: null } })
    );
    try {
      await selection.model.doGenerate(routineCall());
    } catch (cause) {
      refused.push(cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return refused;
}

/** One minute past the n-th run's time, the dispatcher ticks, and each run it started is done. */
async function tick(n: number, calls = callsARun) {
  vi.setSystemTime(start + n * everyMinutes * 60_000 + 60_000);
  const started: { runId: string; leaseToken: string; refused: unknown[] }[] =
    [];
  const send = vi.fn<EveTargetSinks["send"]>(async (_message, options) => {
    const auth = workerAuthSchema.parse(options.auth);
    const refused = await work(auth, calls);
    started.push({
      runId: auth.attributes.scheduledRunId ?? "",
      leaseToken: auth.attributes.scheduledRunLeaseToken ?? "",
      refused,
    });
    return {
      deliveryId: `delivery-${String(n)}`,
      result: vi.fn<Delivery["result"]>(),
      sessionId: `worker-${String(n)}`,
      stream: vi.fn<Delivery["stream"]>(),
    };
  });
  await dispatchDueWork(
    vi.fn<ScheduleToFn>(() => ({ send: targetSink(send) }))
  );
  /* oxlint-disable eslint/no-await-in-loop -- Each run is done as its worker would end it. */
  for (const run of started) {
    await jobs.completeScheduledAgentRun(run.runId, run.leaseToken, {
      kind: "nothing_to_report",
      reason: "Checked.",
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return started;
}

async function windowNow() {
  const [row] = await testDb
    .select()
    .from(costSpendWindows)
    .where(
      and(
        eq(costSpendWindows.subjectRef, subject),
        eq(costSpendWindows.market, "in")
      )
    );
  return row?.knownMicros ?? 0;
}

async function rowsSum() {
  const [row] = await testDb
    .select({ total: sum(costLedger.costMicros) })
    .from(costLedger)
    .where(eq(costLedger.subjectRef, subject));
  return Number(row?.total ?? 0);
}

async function routineHeld() {
  await state.composition?.telemetry.flush();
  return points
    .filter((point) => point.name === "routine.held")
    .map((point) => point.labels.outcome);
}

function modelsAsked() {
  return ai.requests
    .filter((request) => request.path.endsWith("/responses"))
    .map((request) => z.string().parse(request.body.model));
}

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SUBJECT_HASH_KEY", "routine-ceiling-test-subject-key");
  // The ledger at the model's door's own key, which production asks for (H7).
  vi.stubEnv(
    "SESSION_WORDS_KEY",
    "5b0e9c27d4a1f86e3c7b29d0a4e8f51c6d93b27e0a1f4c85d6e2b97a3c0f18d4"
  );
  await applyTreeSchema(pglite, testDb);
  state.database = testDb;
  ai = await startFakeOpenai();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await ai.close();
  await pglite.close();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  await testDb.delete(costLedger);
  await testDb.delete(costSpendWindows);
  await testDb.delete(scheduledAgentRuns);
  await testDb.delete(scheduledAgentJobs);
  await testDb.delete(conversations);
  await testDb.delete(channelIdentities);
  await testDb.delete(user);
  points = [];
  ai.requests.length = 0;
  ai.script(pricedReply());
  state.composition = buildComposition();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a routine every 15 minutes, at an India-sized ceiling (CS3)", () => {
  it("counts every call on its person's window, steps down at 0.8, and is held at the line", async () => {
    await aPersonWithARoutine({ conversation: true });
    const asked: string[][] = [];
    /* oxlint-disable eslint/no-await-in-loop -- The routine's runs come one after another. */
    for (let n = 1; n <= 8; n += 1) {
      const before = modelsAsked().length;
      const started = await tick(n);
      asked.push(modelsAsked().slice(before));
      // Every run that started made its four calls and had none refused.
      for (const run of started) expect(run.refused).toEqual([]);
    }
    /* oxlint-enable eslint/no-await-in-loop */

    // The counted window is the cost rows' sum, to the micro, and both are what was spent.
    const spent = await rowsSum();
    expect(await windowNow()).toBe(spent);
    expect(spent).toBe(6 * callsARun * callMicros);
    const rows = await testDb
      .select()
      .from(costLedger)
      .where(eq(costLedger.subjectRef, subject));
    expect(rows).toHaveLength(6 * callsARun);
    expect(new Set(rows.map((row) => row.work))).toEqual(new Set(["routine"]));

    // Five runs on the route it thinks on, the sixth from 0.8 of the ceiling on the cheaper one.
    for (const models of asked.slice(0, 5)) {
      expect(models).toEqual(
        Array.from({ length: callsARun }, () => "gpt-6.1-terra")
      );
    }
    expect(asked[5]).toEqual(
      Array.from({ length: callsARun }, () => "gpt-6-luna")
    );
    expect(rows.filter((row) => row.route === "memory")).toHaveLength(
      callsARun
    );

    // The seventh and eighth find too little left for a job's minimum, with chat's share kept,
    // and make no call at all: nothing past the ceiling, and the window stays under it.
    expect(asked[6]).toEqual([]);
    expect(asked[7]).toEqual([]);
    expect(await windowNow()).toBeLessThan(ceilingMicros);
    expect(await routineHeld()).toEqual(["degrade", "ceiling", "ceiling"]);

    // A routine that comes round again lets a held run go, silently, rather than pile them up.
    const held = await testDb
      .select()
      .from(scheduledAgentRuns)
      .where(eq(scheduledAgentRuns.reportStatus, "not_needed"));
    expect(held.filter((run) => run.status === "completed")).toHaveLength(8);
  });

  it("stops a run's calls at the ceiling itself, with only one already in flight past it", async () => {
    await aPersonWithARoutine({ conversation: true });
    await tick(1);
    // Spent to just under the ceiling since then, by their own chat, on another process.
    await testDb
      .update(costSpendWindows)
      .set({ knownMicros: ceilingMicros - 5000 })
      .where(eq(costSpendWindows.subjectRef, subject));
    state.composition = buildComposition();
    // A run already under way when the window filled: claimed before, so no dispatch holds it.
    const at = new Date(start + 2 * everyMinutes * 60_000 + 60_000);
    vi.setSystemTime(at);
    await jobs.materializeDueScheduledAgentRuns({ limit: 5, now: at });
    const [running] = await jobs.claimReadyScheduledAgentRuns({
      leaseForMs: 5 * 60_000,
      limit: 5,
      now: at,
    });
    expect(running).toBeDefined();
    const before = modelsAsked().length;
    const refused = await work(
      {
        attributes: {
          conversationChannel: "telegram",
          conversationId,
          market: "in",
          scheduleId: running?.job.id ?? "",
          scheduledRunLeaseToken: running?.run.leaseToken ?? "",
          scheduledRunId: running?.run.id ?? "",
          workspaceId: `workspace:${person.userId}`,
        },
        authenticator: "scheduled-worker",
        principalId: person.userId,
        principalType: "user",
      },
      3
    );
    // The first call starts under the ceiling and lands past it; the next two never leave.
    expect(modelsAsked().length - before).toBe(1);
    expect(refused).toHaveLength(2);
    expect(refused).toMatchObject([
      { reason: "spend_ceiling" },
      { reason: "spend_ceiling" },
    ]);
  });

  // An unknown call is never free (limits-env-7): with no spend block to name its price, it counts
  // as the settings' `unknownCallMicros`, not 0, so a run that spent to just under its budget and
  // then made one call nobody could price stops.
  it("counts a call nobody could price at the settings' price where no market says one", async () => {
    expect(costLimits.unknownCallMicros).toBe(5000);
    await aPersonWithARoutine({ conversation: true });
    const at = new Date(start + everyMinutes * 60_000 + 60_000);
    vi.setSystemTime(at);
    await jobs.materializeDueScheduledAgentRuns({ limit: 5, now: at });
    const [running] = await jobs.claimReadyScheduledAgentRuns({
      leaseForMs: 5 * 60_000,
      limit: 5,
      now: at,
    });
    if (!running) throw new Error("No run was claimed.");
    const traceId = routineTraceId(running.run.id);
    // A routine run gets a browser job's money (NL11).
    const budget = workerKinds.browser.budgetMicros;
    const row = {
      at,
      traceId,
      market: "in",
      port: "llm",
      adapter: "openai",
      kind: "model",
      work: "routine",
    };
    await testDb.insert(costLedger).values([
      { ...row, costMicros: budget - 4000 },
      { ...row, unknownReason: "unpriced" },
    ]);
    // No market, so no spend block: 4,000 under the budget known, and one unknown goes past it.
    await expect(
      beforeRoutineStep({
        runId: running.run.id,
        leaseToken: running.run.leaseToken,
        market: undefined,
      })
    ).rejects.toThrow(/budget/u);
  });

  it("runs as it always has for a schedule with no conversation of ours: nobody's window", async () => {
    await aPersonWithARoutine({ conversation: false });
    await tick(1);
    expect(modelsAsked()).toHaveLength(callsARun);
    expect(await windowNow()).toBe(0);
    const rows = await testDb.select().from(costLedger);
    expect(rows.map((row) => row.subjectRef)).toEqual(
      Array.from({ length: callsARun }, () => null)
    );
  });
});
