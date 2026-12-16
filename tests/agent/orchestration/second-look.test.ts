/**
 * A second look on real SQL (decisions SLK1 to SLK14), through the job's real delivery, the sweep's
 * start and the look's own ending: it queues once for an answer with open points and never for one
 * without, waits behind the person's real work, speaks once when it corrects what we said (leading
 * with the correction, its source as the one preview, threaded to their ask), parks silently when it
 * agrees, holds in quiet hours, and ends on stop, forget and the job's errand closing. Made-up people,
 * pages and addresses only; the Delhi bag case is the fixture.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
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
import { seedRegistry } from "@tests/helpers/prompts";
import { jobWords } from "@tests/helpers/job-words";
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import type { JudgedResult } from "@db/schema/tasks";
import { createJobErrandIn } from "@db/services/errands";
import {
  ensureConversation,
  finishOutboundMessage,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { openOfferBefore } from "@db/services/offers";
import { openIncognito } from "@db/services/incognito";
import {
  queuedSecondLooks,
  readSecondLook,
  stopSecondLooks,
} from "@db/services/second-looks";
import {
  claimTask,
  listQueuedTasks,
  moveTask,
  saveEvidence,
} from "@db/services/tasks";
import {
  airlinePage,
  airportPage,
  besideTheCorrection,
  delhiLabel,
  delhiRequest,
  lookEvidence,
  lookKept,
  sourceEvidence,
  sourceJudged,
} from "../../fixtures/second-look/delhi-bag";
import type * as Delivery from "@agent/lib/messaging/delivery";
import type * as Trace from "@agent/lib/messaging/trace";
import type * as Tasks from "@db/services/tasks";
import type * as JudgeRun from "@core/judge/run";
import type { ClaimJudgment } from "@core/judge/verdict";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import type { TaskLimits } from "@core/orchestration/limits";
import type { MetricLabels } from "@core/ports/telemetry";
import { applyTreeSchema } from "../../helpers/living-world";
import type { RegisteredText } from "@core/ports/registered-text";
import { plantedWords } from "@tests/helpers/kept-words";

interface Sent {
  readonly body: string;
  readonly linkPreview: string | undefined;
  readonly threadTo: string | undefined;
  readonly key: string;
}
interface Seen {
  readonly sent: Sent[];
  readonly metrics: { readonly name: string; readonly labels: MetricLabels }[];
  on: boolean;
  /** The judge's state for what we said, against the look's pages. */
  said: ClaimJudgment["state"];
  bearing: { readonly value: string; readonly probability: number };
  /** The next typed question fails at once, as one past its limit does (C10). */
  lateOnce: boolean;
  /** Every claim the judge was handed, and whether its run throws. */
  readonly judgedClaims: string[];
  /** The version set each judge run's calls were labelled with (design 7). */
  readonly judgedSets: (string | undefined)[];
  judgeThrows: boolean;
  /** Every typed question asked, by its id and prompt, and the `call` its data showed it. */
  readonly asked: {
    readonly id: string;
    readonly prompt: string;
    readonly call: readonly string[] | undefined;
  }[];
  /** How the question that picks the message's claim is answered, from the `found` it was shown. */
  pick: (found: readonly { readonly id: string; readonly text: string }[]) => {
    readonly value: string;
    readonly probability: number;
  };
  /** Runs right after a task is written, before the look that wrote it moves on. */
  afterCreate: ((conversationId: string) => Promise<void>) | undefined;
  /** Runs inside the send itself, before it lands (SLK26's one window). */
  duringSend: (() => Promise<void>) | undefined;
  /** The channel's service window is shut, so a free-form line could only wait for their next. */
  windowShut: boolean;
}
const seen = vi.hoisted((): Seen => ({
  sent: [],
  metrics: [],
  on: true,
  said: "contradicted",
  bearing: { value: "corrects", probability: 0.9 },
  lateOnce: false,
  judgedClaims: [],
  judgedSets: [],
  judgeThrows: false,
  asked: [],
  pick: () => ({ value: "none", probability: 0.9 }),
  afterCreate: undefined,
  duringSend: undefined,
  windowShut: false,
}));

/** A model that reads the claims: the first that says to collect the bag. */
const picksTheCorrection: Seen["pick"] = (found) => ({
  value: found.find(({ text }) => /collect/iu.test(text))?.id ?? "none",
  probability: 0.9,
});

vi.mock("@compose/production", async () => {
  const { default: base } = await import("@config/control-plane");
  const planeNow = () => {
    const dev = base.markets.dev;
    if (!dev) throw new Error("No dev market.");
    return {
      ...base,
      markets: {
        ...base.markets,
        dev: { ...dev, features: { ...dev.features, jobSecondLook: seen.on } },
      },
    };
  };
  return {
    ledgerKeyring: () => undefined,
    productionComposition: {
      // The day a person spends within, as the meter holds them (PRG212): the market's here, which
      // `planeNow` leaves as the file has it.
      spendFor: (market: string) => base.markets[market]?.spend,
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      ledger: { require: async () => undefined, append: async () => undefined },
      source: {
        effective: async () => ({ plane: planeNow(), signoffs: [] }),
      },
      meter: { flush: async () => undefined },
      telemetry: {
        metric: () => undefined,
        newTraceId: () => crypto.randomUUID().replaceAll("-", ""),
      },
      stackFor: () => ({
        blob: { get: async () => undefined },
        authorize: async () => ({ outcome: "allow" }),
        available: async () => true,
        channel: {
          policy: async () =>
            seen.windowShut
              ? {
                  canSendFreeform: false,
                  canInitiate: "template_only",
                  budget: { mostSendsPerTurn: 1 },
                }
              : { canSendFreeform: true, canInitiate: "yes", budget: {} },
          capabilities: async () => ({ buttons: { url: "native" } }),
          acknowledge: async () => undefined,
        },
        llm: {
          decide: async (request: {
            readonly input: readonly {
              readonly content: readonly { readonly text?: string }[];
            }[];
            readonly questions: readonly {
              readonly id: string;
              readonly prompt: RegisteredText;
            }[];
          }) => {
            const { z } = await import("zod");
            const data = z
              .object({
                found: z.array(z.object({ id: z.string(), text: z.string() })),
                call: z.array(z.string()).optional(),
              })
              .safeParse(
                JSON.parse(request.input[0]?.content[0]?.text ?? "{}")
              );
            seen.asked.push(
              ...request.questions.map(({ id, prompt }) => ({
                id,
                prompt: prompt.text,
                call: data.success ? data.data.call : undefined,
              }))
            );
            if (seen.lateOnce) {
              seen.lateOnce = false;
              throw new Error("The question's limit passed.");
            }
            const found = data.success ? data.data.found : [];
            return {
              answers: request.questions.map((question) =>
                question.id === "second_look_bearing"
                  ? { id: question.id, ...seen.bearing }
                  : question.id === "second_look_which"
                    ? { id: question.id, ...seen.pick(found) }
                    : { id: question.id, value: false, probability: 0.1 }
              ),
            };
          },
        },
      }),
    },
  };
});
// The judge's run, at its own boundary: what we said comes back in the state the test sets.
vi.mock("@core/judge/run", async (original) => ({
  ...(await original<object>()),
  judgeClaims: async (
    ...[, ctl, input]: Parameters<typeof JudgeRun.judgeClaims>
  ) => {
    seen.judgedClaims.push(...input.claims.map(({ text }) => text));
    seen.judgedSets.push(ctl.trace?.artifactSet);
    if (seen.judgeThrows) throw new Error("The judge's run broke.");
    return {
      outcome: { action: "honest", verdict: "unsupported" },
      judgments: input.claims.map((claim) => ({ claim, state: seen.said })),
      coverage: {},
      models: [],
    };
  },
}));
vi.mock("@agent/lib/messaging/delivery", async (original) => {
  const actual = await original<typeof Delivery>();
  return {
    ...actual,
    sendOwed: async (
      input: Parameters<typeof Delivery.sendOwed>[0] & {
        readonly reserved: bigint;
      }
    ) => {
      // A line held to ride goes the real way: a row kept in outbound, to go with their next
      // message whatever happens meanwhile (RBC6).
      if (input.ride !== undefined) return actual.sendOwed(input);
      await seen.duringSend?.();
      seen.sent.push({
        body: input.body,
        linkPreview: input.linkPreview,
        threadTo: input.threadTo,
        key: input.key,
      });
      await finishOutboundMessage(Database.db, input.reserved, "sent");
      // What landed is what this fake sent, as the real send tells it (SXR3I-92).
      input.onWordsLanded?.(input.bubbles);
      return "landed" as const;
    },
  };
});
vi.mock("@agent/lib/messaging/trace", async (original) => {
  const actual = await original<typeof Trace>();
  return {
    ...actual,
    traceMetric: (...args: Parameters<typeof Trace.traceMetric>) => {
      seen.metrics.push({ name: args[0], labels: args[2] ?? {} });
      actual.traceMetric(...args);
    },
  };
});
// The task's own start, at its owning boundary: what lands between it and the look's move (SLK23).
vi.mock("@db/services/tasks", async (original) => {
  const actual = await original<typeof Tasks>();
  return {
    ...actual,
    createTask: async (...args: Parameters<typeof actual.createTask>) => {
      const made = await actual.createTask(...args);
      await seen.afterCreate?.(args[1].conversationId);
      return made;
    },
  };
});
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const {
  queueSecondLook,
  startSecondLooks,
  deliverSecondLooks,
  endStuckSecondLooks,
  stopSecondLooksFor,
} = await import("@agent/lib/orchestration/second-look");
const { forgetInErrands } = await import("@agent/lib/errands/forget");
const { controlErrand } = await import("@agent/lib/errands/control");
const { default: controlPlane } = await import("@config/control-plane");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

// Noon in UTC, which is where a person with no zone or country is kept quiet.
const noon = Date.parse("2026-11-14T12:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(noon);
  seen.sent.length = 0;
  seen.metrics.length = 0;
  seen.on = true;
  seen.said = "contradicted";
  seen.bearing = { value: "corrects", probability: 0.9 };
  seen.lateOnce = false;
  seen.judgedClaims.length = 0;
  seen.judgedSets.length = 0;
  seen.judgeThrows = false;
  seen.asked.length = 0;
  seen.pick = picksTheCorrection;
  seen.afterCreate = undefined;
  seen.duringSend = undefined;
  seen.windowShut = false;
});
afterEach(() => {
  vi.useRealTimers();
});

let count = 0;

async function person() {
  count += 1;
  const telegramId = String(81_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: telegramId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `second-look-${String(count)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date() })
    .where(eq(channelIdentities.externalId, telegramId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: telegramId,
    userId: identity.userId,
    market: "dev",
  });
  return {
    userId: identity.userId,
    conversationId,
    subjectHash: `${"ab".repeat(7)}${String(count).padStart(2, "0")}`,
  };
}

type Person = Awaited<ReturnType<typeof person>>;

/** A running task judged and done, as the worker's end moves it. */
async function finish(taskId: string) {
  await moveTask(database, { taskId, to: "judging", now: Date.now() });
  await moveTask(database, { taskId, to: "done", now: Date.now() });
}

const asJudged = (judged: typeof sourceJudged): JudgedResult => ({
  ...judged,
  marked: false,
  incomplete: false,
});

/** A finished research job of theirs: the Delhi answer, or one where everything stood. */
async function sourceJob(
  who: Person,
  input: {
    readonly judged?: JudgedResult;
    readonly kind?: string;
    readonly status?: "done" | "running";
    readonly label?: string;
  } = {}
) {
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: "dev",
    channel: "telegram",
    subjectHash: who.subjectHash,
    originTurnKey: `turn-${id}`,
    originMessageId: "4242",
    kind: input.kind ?? "research",
    label: input.label ?? delhiLabel,
    request: delhiRequest,
    assignment: "find out whether the bag is checked through Delhi",
    // Its words by their pieces, as a job written now keeps them (registry batch 7b, PRG238).
    asked: plantedWords([{ framed: "person", words: delhiRequest }]),
    told: plantedWords([
      {
        framed: "model",
        words: "find out whether the bag is checked through Delhi",
      },
    ]),
    grantedTools: [...spec.tools],
    readOnly: true,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    judged: input.judged ?? asJudged(sourceJudged),
  });
  await saveEvidence(database, { taskId: id, items: [...sourceEvidence] });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  if (input.status !== "running") await finish(id);
  const [row] = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, id));
  if (!row) throw new Error("no job");
  return row;
}

async function stateOf(rootId: string) {
  const [row] = await database
    .select({ secondLook: backgroundTasks.secondLook })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, rootId));
  return readSecondLook(row?.secondLook);
}

async function looksOf(sourceId: string) {
  return database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.originTurnKey, `second-look:${sourceId}`));
}

/** The look's worker, as the real one would end: its pages read, its claims judged, done. */
async function lookEnds(
  lookId: string,
  kept = lookKept,
  evidence: readonly EvidenceItem[] = lookEvidence
) {
  await saveEvidence(database, { taskId: lookId, items: [...evidence] });
  await database
    .update(backgroundTasks)
    .set({
      judged: {
        kept,
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: kept.length === 0,
      },
    })
    .where(eq(backgroundTasks.id, lookId));
  await moveTask(database, { taskId: lookId, to: "running", now: Date.now() });
  await finish(lookId);
  await deliverIfFinished(lookId);
}

/** Every word of the answer reached them, as each case here takes it (SXR3I-92). */
const heardWhole = { told: () => true, names: () => true, uncut: true };

const later = (minutes: number) => {
  vi.setSystemTime(Date.now() + minutes * 60_000);
};

const named = (name: string) =>
  seen.metrics.filter((metric) => metric.name === name);

describe("a second look queues once, for an answer with open points (SLK1 to SLK3)", () => {
  it("the Delhi answer, landed, queues one typed look before its words are wiped", async () => {
    const who = await person();
    const job = await sourceJob(who);
    await deliverIfFinished(job.id);
    expect(seen.sent).toHaveLength(1);
    const state = await stateOf(job.id);
    expect(state?.state).toBe("queued");
    expect(state?.points).toHaveLength(1);
    expect(state?.points[0]?.kind).toBe("lead_rests");
    expect(state?.points[0]?.actsBy).toBe("2026-11-16");
    expect(state?.points[0]?.sources).toContain(airlinePage);
    // Its words were kept on the look while the job's own were wiped by the delivery.
    expect(state?.request).toBe(delhiRequest);
    const [after] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, job.id));
    expect(after?.request).toBe("");
    expect(after?.judged).toBeNull();
    // A second delivery of the same job writes nothing twice.
    const first = after?.secondLook;
    await queueSecondLook(job, [job], heardWhole);
    expect((await stateOf(job.id))?.queuedAt).toBe(
      readSecondLook(first)?.queuedAt
    );
    expect(named("second_look.queued")).toHaveLength(1);
  });

  it("an answer where everything stood queues nothing", async () => {
    const who = await person();
    const job = await sourceJob(who, {
      judged: {
        kept: [{ text: "The flight connects in Delhi.", evidence: ["epage1"] }],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: [],
        honest: false,
      },
    });
    await queueSecondLook(job, [job], heardWhole);
    expect(await stateOf(job.id)).toBeUndefined();
    expect(named("second_look.skipped").at(-1)?.labels.reason).toBe(
      "no_points"
    );
  });

  it("with the switch off nothing queues, and mail work never does", async () => {
    const who = await person();
    seen.on = false;
    const off = await sourceJob(who);
    await queueSecondLook(off, [off], heardWhole);
    expect(await stateOf(off.id)).toBeUndefined();
    seen.on = true;
    const mail = await sourceJob(who, { kind: "connector" });
    await queueSecondLook(mail, [mail], heardWhole);
    expect(await stateOf(mail.id)).toBeUndefined();
    expect(
      named("second_look.skipped").map(({ labels }) => labels.reason)
    ).toEqual(["feature_off", "kind"]);
  });
});

describe("second looks wait behind their real work, oldest first, one at a time (SLK4)", () => {
  it("nothing starts while they have a job open or before the answer settles; then the oldest", async () => {
    const who = await person();
    const older = await sourceJob(who, { label: "your Delhi flight" });
    await queueSecondLook(older, [older], heardWhole);
    later(1);
    const newer = await sourceJob(who, { label: "the Goa ferry" });
    await queueSecondLook(newer, [newer], heardWhole);
    // Not yet: they have had no time to reply to the answer.
    await startSecondLooks();
    expect(await looksOf(older.id)).toHaveLength(0);
    later(31);
    // A real job of theirs is open: nothing of ours goes ahead of it.
    const real = await sourceJob(who, { status: "running", label: "a hotel" });
    await startSecondLooks();
    expect(await looksOf(older.id)).toHaveLength(0);
    await finish(real.id);
    await startSecondLooks();
    expect(await looksOf(older.id)).toHaveLength(1);
    expect(await looksOf(newer.id)).toHaveLength(0);
    expect((await stateOf(older.id))?.state).toBe("running");
    // Never two of theirs at once, and never two for one job.
    await startSecondLooks();
    expect(await looksOf(newer.id)).toHaveLength(0);
    expect(await looksOf(older.id)).toHaveLength(1);
    const [look] = await looksOf(older.id);
    expect(look?.retryUsed).toBe(true);
    expect(look?.grantedTools).not.toContain("make_document");
  });
});

/** A queued look, started: the Delhi job's, after its answer settled. */
async function started(who: Person) {
  const job = await sourceJob(who);
  await queueSecondLook(job, [job], heardWhole);
  later(31);
  await startSecondLooks();
  const [look] = await looksOf(job.id);
  if (!look) throw new Error("no look started");
  return { job, look };
}

describe("what the look found (SLK7 to SLK10)", () => {
  it("a correction goes as one message, leading with it, its source the one preview, threaded", async () => {
    const who = await person();
    const { job, look } = await started(who);
    await lookEnds(look.id);
    // The judge's calls carry the version set they were worded from, as every model call does.
    const { set } = await seedRegistry.forTurn(undefined, { market: "dev" });
    expect(seen.judgedSets.length).toBeGreaterThan(0);
    expect(seen.judgedSets.every((judged) => judged === set)).toBe(true);
    expect(seen.sent).toHaveLength(1);
    const [message] = seen.sent;
    expect(
      message?.body.startsWith("One correction on your Delhi flight.")
    ).toBe(true);
    expect(message?.body).toContain(
      "collecting your bag at the first Indian airport"
    );
    expect(message?.body.split("\n").at(-1)).toBe(airlinePage);
    expect(message?.linkPreview).toBe(airlinePage);
    expect(message?.threadTo).toBe("4242");
    expect((await stateOf(job.id))?.state).toBe("sent");
    expect((await stateOf(job.id))?.request).toBe("");
    expect(named("second_look.changed").at(-1)?.labels).toMatchObject({
      outcome: "corrects",
      state: "soon",
      result: "sent",
    });
    // Its own ending queued no look of its own.
    expect(await stateOf(look.id)).toBeUndefined();
    // It offers nothing, so a bare yes after it starts nothing (SLK13's loop guard).
    const yes = await storeInboundMessage(database, {
      conversationId: who.conversationId,
      channel: "telegram",
      providerEventId: `telegram:yes-${look.id}`,
      providerMessageId: `yes-${look.id}`,
      body: "yes",
    });
    expect(
      await openOfferBefore(database, {
        conversationId: who.conversationId,
        beforeId: yes.id,
        now: Date.now(),
      })
    ).toBeUndefined();
  });

  it("a look that only agrees with what we said parks silently", async () => {
    const who = await person();
    seen.said = "supported";
    const { job, look } = await started(who);
    await lookEnds(look.id);
    expect(seen.sent).toHaveLength(0);
    expect((await stateOf(job.id))?.state).toBe("parked");
    expect((await stateOf(job.id))?.outcome).toBe("confirmed");
    expect(named("second_look.parked").at(-1)?.labels.reason).toBe("confirmed");
  });

  it("an unsure answer to the one question parks too", async () => {
    const who = await person();
    seen.said = "silent";
    seen.bearing = { value: "changes_plan", probability: 0.6 };
    const { job, look } = await started(who);
    await lookEnds(look.id);
    expect(seen.sent).toHaveLength(0);
    expect((await stateOf(job.id))?.outcome).toBe("unsure");
  });

  it("quiet hours hold it, and its stored words go once they end", async () => {
    const who = await person();
    const { job, look } = await started(who);
    vi.setSystemTime(Date.parse("2026-11-14T23:00:00Z"));
    await lookEnds(look.id);
    expect(seen.sent).toHaveLength(0);
    expect((await stateOf(job.id))?.state).toBe("decided");
    vi.setSystemTime(Date.parse("2026-11-15T08:10:00Z"));
    await deliverSecondLooks();
    expect(seen.sent).toHaveLength(1);
    expect(seen.sent[0]?.body.startsWith("One correction")).toBe(true);
    // The same key: it goes once whoever tries again.
    await deliverSecondLooks();
    expect(seen.sent).toHaveLength(1);
  });
});

describe("stopped by them (SLK12)", () => {
  it("stop ends a queued look and cancels a running one", async () => {
    const who = await person();
    const { job, look } = await started(who);
    await stopSecondLooksFor({
      conversationIds: [who.conversationId],
      by: "stop",
    });
    expect((await stateOf(job.id))?.state).toBe("stopped");
    const [after] = await looksOf(job.id);
    expect(after?.status).toBe("cancelled");
    expect(look.id).toBe(after?.id);
    await lookEnds(look.id).catch(() => undefined);
    expect(seen.sent).toHaveLength(0);
  });

  it("forget X ends a look whose words hold X, words cleared", async () => {
    const who = await person();
    const job = await sourceJob(who);
    await queueSecondLook(job, [job], heardWhole);
    await forgetInErrands({
      userId: who.userId,
      terms: ["Delhi"],
      held: false,
    });
    const state = await stateOf(job.id);
    expect(state?.state).toBe("stopped");
    expect(state?.outcome).toBe("forget");
    expect(JSON.stringify(state)).not.toContain("Delhi");
  });

  it("an incognito window ends a queued look at its start, unsaid", async () => {
    const who = await person();
    const job = await sourceJob(who);
    await queueSecondLook(job, [job], heardWhole);
    await openIncognito(database, {
      conversationId: who.conversationId,
      userId: who.userId,
      subjectHash: who.subjectHash,
    });
    later(31);
    await startSecondLooks();
    expect(await looksOf(job.id)).toHaveLength(0);
    expect((await stateOf(job.id))?.outcome).toBe("incognito");
  });

  it("acting on the job's errand after it ended ends its look", async () => {
    const who = await person();
    const job = await sourceJob(who);
    await database.transaction((transaction) =>
      createJobErrandIn(transaction, {
        conversationId: who.conversationId,
        userId: who.userId,
        market: "dev",
        channel: "telegram",
        subjectHash: who.subjectHash,
        sourceId: job.id,
        label: delhiLabel,
        // Its plan as a job's own writer keeps it, its words by their pieces (R1).
        plan: {
          kind: "research",
          label: delhiLabel,
          vouchedHosts: [],
          ...jobWords({
            request: delhiRequest,
            assignment: "find out",
          }),
        },
        now: Date.now(),
      })
    );
    await queueSecondLook(job, [job], heardWhole);
    const outcome = await controlErrand({
      owner: {
        conversationId: who.conversationId,
        userId: who.userId,
        channel: "telegram",
        market: "dev",
        subjectHash: who.subjectHash,
      },
      conversation: {
        channel: "telegram",
        conversationId: who.conversationId,
      },
      errand: {
        id: randomUUID(),
        handle: 1,
        kind: "job",
        label: delhiLabel,
        state: "done",
        createdAt: Date.now(),
        sourceId: job.id,
      },
      action: "cancel",
      copy: controlPlane.copy.errands,
      key: "k",
    });
    expect(outcome.done).toBe(false);
    expect((await stateOf(job.id))?.outcome).toBe("errand");
  });
});

describe("hidden from what they see (SLK11)", () => {
  it("a running look is not one of their jobs under way, and says no status line", async () => {
    const who = await person();
    const { look } = await started(who);
    const { jobUnderWay, listSilentTasks, openTasksOfConversation } =
      await import("@db/services/tasks");
    expect(await jobUnderWay(database, who.conversationId)).toBe(false);
    expect(
      await openTasksOfConversation(database, who.conversationId, {
        shown: true,
      })
    ).toEqual([]);
    later(5);
    const silent = await listSilentTasks(database, {
      before: new Date(Date.now() - 60_000),
      mostLines: 5,
      limit: 50,
    });
    expect(silent.some(({ id }) => id === look.id)).toBe(false);
    // Readers that stop work still see it.
    expect(
      (await openTasksOfConversation(database, who.conversationId)).map(
        ({ id }) => id
      )
    ).toContain(look.id);
  });
});

describe("a message goes only with a page our code read in this look (C1, SLK16)", () => {
  it("a correction whose claims rest on no page a search of ours listed parks as no_source, unsaid", async () => {
    const who = await person();
    const { job, look } = await started(who);
    // The same pages read, but no search listed them: no address our code found behind its words.
    await lookEnds(
      look.id,
      lookKept,
      lookEvidence.filter((item) => item.kind !== "search")
    );
    expect(seen.sent).toHaveLength(0);
    const state = await stateOf(job.id);
    expect(state?.state).toBe("parked");
    expect(state?.outcome).toBe("no_source");
    expect(state?.message).toBeUndefined();
    expect(state?.request).toBe("");
    expect(named("second_look.parked").at(-1)?.labels.reason).toBe("no_source");
  });
});

/** A finished job whose only open point is a gap we told them of: nothing said as a fact. */
const gapOnly: JudgedResult = {
  kept: [{ text: "The flight connects in Delhi.", evidence: ["epage1"] }],
  hedged: [],
  marked: false,
  incomplete: false,
  couldNotCheck: [
    "We couldn't check whether your bag is checked through in Delhi on 16 Nov.",
  ],
  honest: false,
};

async function startedFrom(who: Person, judged: JudgedResult) {
  const job = await sourceJob(who, { judged });
  await queueSecondLook(job, [job], heardWhole);
  later(31);
  await startSecondLooks();
  const [look] = await looksOf(job.id);
  if (!look) throw new Error("no look started");
  return { job, look };
}

describe("a gap the look settles is never a correction (C2, SLK15)", () => {
  it("the judge never reads a gap as something we said, and a 'corrects' answer parks unsaid", async () => {
    const who = await person();
    const { job, look } = await startedFrom(who, gapOnly);
    expect((await stateOf(job.id))?.points[0]?.kind).toBe("could_not_check");
    await lookEnds(look.id);
    expect(seen.judgedClaims.join(" ")).not.toContain("couldn't check");
    expect(seen.sent).toHaveLength(0);
    expect((await stateOf(job.id))?.outcome).toBe("unsure");
  });

  it("a question that was late once is asked again, and what it found is told (C10)", async () => {
    const who = await person();
    seen.bearing = { value: "changes_plan", probability: 0.9 };
    const { job, look } = await startedFrom(who, gapOnly);
    seen.lateOnce = true;
    await lookEnds(look.id);
    // Failed before: the one late answer parked the look, unsaid.
    expect(seen.lateOnce).toBe(false);
    expect(seen.sent).toHaveLength(1);
    expect(
      seen.sent[0]?.body.startsWith("One more thing on your Delhi flight.")
    ).toBe(true);
    expect((await stateOf(job.id))?.state).toBe("sent");
  });

  it("one that changes what they should do is told as more to know, never as a correction", async () => {
    const who = await person();
    seen.bearing = { value: "changes_plan", probability: 0.9 };
    const { job, look } = await startedFrom(who, gapOnly);
    await lookEnds(look.id);
    expect(seen.sent).toHaveLength(1);
    const body = seen.sent[0]?.body ?? "";
    expect(body.startsWith("One more thing on your Delhi flight.")).toBe(true);
    expect(body).not.toMatch(/correction|wrong/iu);
    expect(seen.sent[0]?.linkPreview).toBe(airlinePage);
    expect((await stateOf(job.id))?.state).toBe("sent");
  });
});

/**
 * A research answer that ranked options, every fact under it standing (OWN4): nothing hedged, no
 * gap and no question, so before SLK31 it queued nothing. Made-up options and pages.
 */
const rankedOnly: JudgedResult = {
  kept: [
    { text: "Option A's registry lists 40 sites.", evidence: ["epage1"] },
    { text: "Option B opened in March.", evidence: ["esearch1"] },
  ],
  hedged: [],
  marked: false,
  incomplete: false,
  couldNotCheck: [],
  honest: false,
  lead: {
    ranking: {
      items: [
        {
          option: "Option A",
          reason: "it is the largest",
          facts: ["Option A's registry lists 40 sites."],
        },
        {
          option: "Option B",
          reason: "it is the newest",
          facts: ["Option B opened in March."],
        },
      ],
    },
  },
};

describe("a ranked or picked answer gets its second look on our call (SLK31 to SLK35)", () => {
  it("a ranked research answer that landed queues one look, its one point our call, counted apart", async () => {
    const who = await person();
    const job = await sourceJob(who, { judged: rankedOnly });
    await deliverIfFinished(job.id);
    expect(seen.sent).toHaveLength(1);
    const state = await stateOf(job.id);
    expect(state?.state).toBe("queued");
    expect(state?.points).toHaveLength(1);
    expect(state?.points[0]?.kind).toBe("call");
    expect(state?.points[0]?.said).toContain("Option A");
    expect(state?.points[0]?.said).toContain("Option B");
    expect(named("second_look.queued").at(-1)?.labels.class).toBe("call");
  });

  it("a plan with a part that read their accounts, or a job that read their records, still queues nothing", async () => {
    const who = await person();
    const root = await sourceJob(who, { judged: rankedOnly });
    const part = await sourceJob(who, {
      judged: rankedOnly,
      kind: "connector",
    });
    await queueSecondLook(root, [root, part], heardWhole);
    expect(await stateOf(root.id)).toBeUndefined();
    const records = await sourceJob(who, { judged: rankedOnly });
    await saveEvidence(database, {
      taskId: records.id,
      items: [
        {
          id: "erecords1",
          kind: "connector",
          source: "tally",
          text: "Their rows, as our code counted them.",
        },
      ],
    });
    await queueSecondLook(records, [records], heardWhole);
    expect(await stateOf(records.id)).toBeUndefined();
    expect(
      named("second_look.skipped").map(({ labels }) => labels.reason)
    ).toEqual(["no_points", "no_points"]);
  });

  it("a look at our call that changes what they should do is told as more to know, with its page last", async () => {
    const who = await person();
    seen.bearing = { value: "changes_plan", probability: 0.9 };
    const { job, look } = await startedFrom(who, rankedOnly);
    await lookEnds(look.id);
    // Nothing we told them as a fact was judged, and the question it was asked offered no correction.
    expect(seen.judgedClaims).toEqual([]);
    const bearing = seen.asked.find(({ id }) => id === "second_look_bearing");
    expect(bearing?.prompt).toContain("`call`");
    expect(seen.sent).toHaveLength(1);
    const body = seen.sent[0]?.body ?? "";
    expect(body.startsWith("One more thing on your Delhi flight.")).toBe(true);
    expect(body.split("\n").at(-1)).toBe(airlinePage);
    expect(body).not.toMatch(/correction|wrong/iu);
    expect((await stateOf(job.id))?.state).toBe("sent");
  });

  it("one that only agrees, or that the question is unsure of, parks unsaid", async () => {
    const who = await person();
    seen.bearing = { value: "same", probability: 0.95 };
    const agrees = await startedFrom(who, rankedOnly);
    await lookEnds(agrees.look.id);
    expect((await stateOf(agrees.job.id))?.outcome).toBe("same");
    seen.bearing = { value: "changes_plan", probability: 0.6 };
    const unsure = await startedFrom(await person(), rankedOnly);
    await lookEnds(unsure.look.id);
    expect((await stateOf(unsure.job.id))?.outcome).toBe("unsure");
    // And "corrects", which the question never offered it, parks too.
    seen.bearing = { value: "corrects", probability: 0.99 };
    const corrects = await startedFrom(await person(), rankedOnly);
    await lookEnds(corrects.look.id);
    expect((await stateOf(corrects.job.id))?.outcome).toBe("unsure");
    expect(seen.sent).toHaveLength(0);
  });
});

describe("a look on our call alone never crowds out one that may correct (SLK38, SLK39)", () => {
  it("the queue offers a person's look that may correct before their earlier looks on our call", async () => {
    const who = await person();
    const first = await sourceJob(who, {
      judged: rankedOnly,
      label: "the first ranking",
    });
    await queueSecondLook(first, [first], heardWhole);
    later(1);
    const second = await sourceJob(who, {
      judged: rankedOnly,
      label: "the second ranking",
    });
    await queueSecondLook(second, [second], heardWhole);
    later(1);
    const claim = await sourceJob(who);
    await queueSecondLook(claim, [claim], heardWhole);
    const queue = await queuedSecondLooks(database, 50);
    expect(
      queue
        .filter(({ subjectHash }) => subjectHash === who.subjectHash)
        .map(({ id }) => id)
    ).toEqual([claim.id]);
  });

  it("a look on our call alone never takes their last look of the day; one that may correct still can", async () => {
    const who = await person();
    seen.bearing = { value: "same", probability: 0.95 };
    const first = await startedFrom(who, rankedOnly);
    await lookEnds(first.look.id);
    expect((await stateOf(first.job.id))?.outcome).toBe("same");
    const second = await sourceJob(who, {
      judged: rankedOnly,
      label: "the second ranking",
    });
    await queueSecondLook(second, [second], heardWhole);
    later(31);
    await startSecondLooks();
    expect(await looksOf(second.id)).toHaveLength(0);
    expect((await stateOf(second.id))?.state).toBe("queued");
    const claim = await sourceJob(who);
    await queueSecondLook(claim, [claim], heardWhole);
    later(31);
    await startSecondLooks();
    expect(await looksOf(claim.id)).toHaveLength(1);
    expect(await looksOf(second.id)).toHaveLength(0);
  });

  it("a question that may answer 'corrects' is never shown our call, beside a fact we said", async () => {
    const who = await person();
    const both: JudgedResult = {
      ...asJudged(sourceJudged),
      kept: [...sourceJudged.kept, ...rankedOnly.kept],
      lead: { ...sourceJudged.lead, ranking: rankedOnly.lead?.ranking },
    };
    // What we said is left unsettled by the look's pages, so the question may answer 'corrects'.
    seen.said = "silent";
    const { job, look } = await startedFrom(who, both);
    expect((await stateOf(job.id))?.points.map(({ kind }) => kind)).toContain(
      "call"
    );
    await lookEnds(look.id);
    const bearing = seen.asked.find(({ id }) => id === "second_look_bearing");
    // The question with 'corrects' (its open-only wording says nothing in `said` is in doubt).
    expect(bearing?.prompt).not.toContain("Nothing in `said` is in doubt");
    expect(bearing?.call).toEqual([]);
    const which = seen.asked.filter(({ id }) => id === "second_look_which");
    expect(which.length).toBeGreaterThan(0);
    expect(which.every(({ call }) => call?.length === 0)).toBe(true);
  });
});

const roomy: TaskLimits = {
  workersPerPerson: 1,
  workersPerMarket: 2,
  openPerPerson: 10,
  chatHeadroom: 0,
  minBudgetMicros: 1,
  stepMarginMicros: 1,
};

/** A task row of its own market, so no other test's work takes its places. */
async function rowIn(
  who: Person,
  input: {
    readonly market: string;
    readonly look?: boolean;
    readonly status: "queued" | "running";
    readonly createdAt: number;
  }
) {
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: input.market,
    channel: "telegram",
    subjectHash: who.subjectHash,
    originTurnKey: input.look === true ? `second-look:${randomUUID()}` : null,
    kind: "research",
    label: "a job",
    request: "a job",
    assignment: "a job",
    asked: plantedWords([{ framed: "person", words: "a job" }]),
    told: plantedWords([{ framed: "model", words: "a job" }]),
    grantedTools: [...spec.tools],
    readOnly: true,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(input.createdAt + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    createdAt: new Date(input.createdAt),
  });
  if (input.status === "running") {
    await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  }
  return id;
}

describe("a second look never takes a real job's place (C3, SLK18)", () => {
  it("a running look leaves the person's and the market's places to their real work", async () => {
    const who = await person();
    const other = await person();
    const market = `c3-${randomUUID().slice(0, 8)}`;
    await rowIn(who, {
      market,
      look: true,
      status: "running",
      createdAt: Date.now() - 60_000,
    });
    await rowIn(other, { market, status: "running", createdAt: Date.now() });
    const theirs = await rowIn(who, {
      market,
      status: "queued",
      createdAt: Date.now(),
    });
    const claimed = await claimTask(database, {
      taskId: theirs,
      limits: roomy,
      now: Date.now(),
    });
    expect(claimed?.id).toBe(theirs);
  });

  it("a look waits while a real job of the market waits, and the queue serves real jobs first", async () => {
    const who = await person();
    const other = await person();
    const market = `c3-${randomUUID().slice(0, 8)}`;
    await rowIn(other, {
      market,
      status: "running",
      createdAt: Date.now() - 120_000,
    });
    const look = await rowIn(who, {
      market,
      look: true,
      status: "queued",
      createdAt: Date.now() - 60_000,
    });
    const real = await rowIn(other, {
      market,
      status: "queued",
      createdAt: Date.now(),
    });
    const order = (await listQueuedTasks(database, 10_000))
      .map(({ id }) => id)
      .filter((id) => id === look || id === real);
    expect(order).toEqual([real, look]);
    // The market has one place left, and the real job waiting could use it.
    expect(
      await claimTask(database, {
        taskId: look,
        limits: roomy,
        now: Date.now(),
      })
    ).toBeUndefined();
    const wide = { ...roomy, workersPerPerson: 2 };
    expect(
      (
        await claimTask(database, {
          taskId: real,
          limits: wide,
          now: Date.now(),
        })
      )?.id
    ).toBe(real);
    // With the real job running and the market full, the look still waits.
    expect(
      await claimTask(database, {
        taskId: look,
        limits: roomy,
        now: Date.now(),
      })
    ).toBeUndefined();
  });

  it("a look waits while its own person has a real job waiting", async () => {
    const who = await person();
    const market = `c3-${randomUUID().slice(0, 8)}`;
    const look = await rowIn(who, {
      market,
      look: true,
      status: "queued",
      createdAt: Date.now() - 60_000,
    });
    await rowIn(who, { market, status: "queued", createdAt: Date.now() });
    expect(
      await claimTask(database, {
        taskId: look,
        limits: { ...roomy, workersPerMarket: 10 },
        now: Date.now(),
      })
    ).toBeUndefined();
  });
});

describe("a look that fails ends as failed, never running for good (C4, SLK17)", () => {
  it("a throw while it decides parks it failed, words cleared and counted, unsaid", async () => {
    const who = await person();
    seen.judgeThrows = true;
    const { job, look } = await started(who);
    await lookEnds(look.id);
    expect(seen.sent).toHaveLength(0);
    const state = await stateOf(job.id);
    expect(state?.state).toBe("parked");
    expect(state?.outcome).toBe("failed");
    expect(state?.request).toBe("");
    expect(state?.points).toEqual([]);
    expect(state?.label).toBe("");
    expect(named("second_look.parked").at(-1)?.labels.reason).toBe("failed");
  });

  it("the sweep ends a look still running past its whole time as failed, and cancels its task", async () => {
    const who = await person();
    const { job, look } = await started(who);
    later(10);
    await endStuckSecondLooks();
    expect((await stateOf(job.id))?.state).toBe("running");
    later(25);
    await endStuckSecondLooks();
    const state = await stateOf(job.id);
    expect(state?.state).toBe("parked");
    expect(state?.outcome).toBe("failed");
    expect(state?.request).toBe("");
    expect(state?.points).toEqual([]);
    const [after] = await looksOf(job.id);
    expect(after?.id).toBe(look.id);
    expect(after?.status).toBe("cancelled");
    expect(seen.sent).toHaveLength(0);
  });
});

describe("the one message is built from the claim that corrects it, with that claim's own page (C5, SLK19)", () => {
  it("two unrelated claims that stood first: the correction leads, its own page is the source, and nothing else is said", async () => {
    const who = await person();
    const { job, look } = await started(who);
    await lookEnds(look.id, besideTheCorrection);
    expect(seen.sent).toHaveLength(1);
    const body = seen.sent[0]?.body ?? "";
    expect(
      body.startsWith(
        "One correction on your Delhi flight. The airline's own baggage policy says"
      )
    ).toBe(true);
    expect(body).toContain("collecting your bag at the first Indian airport");
    expect(body).not.toMatch(/Wi-Fi|lounges/u);
    expect(body.split("\n").at(-1)).toBe(airlinePage);
    expect(body).not.toContain(airportPage);
    expect(seen.sent[0]?.linkPreview).toBe(airlinePage);
    expect((await stateOf(job.id))?.state).toBe("sent");
    // The pick was asked as a correction's, over every claim that stood, each by its id.
    const which = seen.asked.find(({ id }) => id === "second_look_which");
    expect(which?.prompt).toMatch(/shows that a fact in `said` is wrong/u);
  });

  it("what changes their plan is built the same way, from the claim that settles it", async () => {
    const who = await person();
    seen.bearing = { value: "changes_plan", probability: 0.9 };
    const { job, look } = await startedFrom(who, gapOnly);
    await lookEnds(look.id, besideTheCorrection);
    expect(seen.sent).toHaveLength(1);
    const body = seen.sent[0]?.body ?? "";
    expect(
      body.startsWith(
        "One more thing on your Delhi flight. The airline's own baggage policy says"
      )
    ).toBe(true);
    expect(body).not.toMatch(/Wi-Fi|lounges/u);
    expect(body.split("\n").at(-1)).toBe(airlinePage);
    expect((await stateOf(job.id))?.state).toBe("sent");
  });

  it("no single claim that corrects it, or an unsure pick, parks as no_claim, unsaid", async () => {
    for (const pick of [
      { value: "none", probability: 0.95 },
      { value: "f3", probability: 0.6 },
      { value: "f9", probability: 0.95 },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person after another.
      const who = await person();
      seen.pick = () => pick;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person after another.
      const { job, look } = await started(who);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person after another.
      await lookEnds(look.id, besideTheCorrection);
      expect(seen.sent).toHaveLength(0);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person after another.
      const state = await stateOf(job.id);
      expect(state?.state).toBe("parked");
      expect(state?.outcome).toBe("no_claim");
      expect(state?.message).toBeUndefined();
      expect(named("second_look.parked").at(-1)?.labels.reason).toBe(
        "no_claim"
      );
    }
  });

  it("a correction whose own page no search of ours listed parks no_source, never citing another claim's page", async () => {
    const who = await person();
    const { job, look } = await started(who);
    await lookEnds(
      look.id,
      [
        besideTheCorrection[0] ?? { text: "", evidence: [] },
        { text: lookKept[0]?.text ?? "", evidence: ["elook1"] },
      ],
      [
        {
          id: "elooksearch",
          kind: "search",
          source: "web_search",
          text: "airline baggage international to domestic connection India",
          listed: [airportPage],
        },
        ...lookEvidence.filter((item) => item.kind !== "search"),
      ]
    );
    expect(seen.sent).toHaveLength(0);
    const state = await stateOf(job.id);
    expect(state?.state).toBe("parked");
    expect(state?.outcome).toBe("no_source");
  });
});

/** The look's correction, with a fact about their health beside it: the third cold check's shape. */
const healthKept: readonly WorkerClaim[] = [
  {
    text: `${lookKept[0]?.text ?? ""} Keep any prescription medication in your hand luggage for the change.`,
    evidence: lookKept[0]?.evidence ?? [],
  },
];

describe("a look whose words read as a health fact parks, never rewritten (the third cold check, SLK21)", () => {
  it("a correction that names a health fact parks as health_word when it decides, unsaid and counted", async () => {
    const who = await person();
    const { job, look } = await started(who);
    await lookEnds(look.id, healthKept);
    expect(seen.sent).toHaveLength(0);
    const state = await stateOf(job.id);
    expect(state?.state).toBe("parked");
    expect(state?.outcome).toBe("health_word");
    expect(state?.message).toBeUndefined();
    expect(state?.request).toBe("");
    expect(named("second_look.decided").at(-1)?.labels.outcome).toBe(
      "health_word"
    );
    expect(named("second_look.parked").at(-1)?.labels.reason).toBe(
      "health_word"
    );
  });

  it("stored words that read as one when they fall due park too: the report's stand-in line never goes", async () => {
    const who = await person();
    const { job, look } = await started(who);
    vi.setSystemTime(Date.parse("2026-11-14T23:00:00Z"));
    await lookEnds(look.id);
    const decided = await stateOf(job.id);
    expect(decided?.state).toBe("decided");
    if (!decided?.message) throw new Error("no stored message");
    // Words decided before this check existed, as a row may still hold them.
    await database
      .update(backgroundTasks)
      .set({
        secondLook: {
          ...decided,
          message: {
            ...decided.message,
            text: `One correction on your Delhi flight. Keep your prescription medication in your hand luggage.\n${airlinePage}`,
          },
        },
      })
      .where(eq(backgroundTasks.id, job.id));
    vi.setSystemTime(Date.parse("2026-11-15T08:10:00Z"));
    await deliverSecondLooks();
    expect(seen.sent).toHaveLength(0);
    expect(seen.sent.map(({ body }) => body).join(" ")).not.toContain(
      "keep an eye on"
    );
    const state = await stateOf(job.id);
    expect(state?.state).toBe("parked");
    expect(state?.outcome).toBe("health_word");
    expect(state?.message).toBeUndefined();
  });
});

describe("a stop that lands while a look starts (the third cold check, SLK23; SLK28)", () => {
  it("a stop that arrives once its task is written waits for the start, and cancels the task it made", async () => {
    const who = await person();
    const job = await sourceJob(who);
    await queueSecondLook(job, [job], heardWhole);
    later(31);
    // The stop arrives between the task's write and the look's move. The start's writes are one
    // transaction, which this one-connection database runs alone, so the stop lands once it ends,
    // as another replica's stop waits for the row the start's move holds.
    let stopping: Promise<unknown> | undefined;
    seen.afterCreate = async (conversationId) => {
      if (conversationId !== who.conversationId) return;
      seen.afterCreate = undefined;
      stopping = stopSecondLooksFor({
        conversationIds: [who.conversationId],
        by: "stop",
      });
    };
    await startSecondLooks();
    await stopping;
    expect((await stateOf(job.id))?.state).toBe("stopped");
    const looks = await looksOf(job.id);
    expect(looks).toHaveLength(1);
    expect(looks[0]?.status).toBe("cancelled");
    expect(seen.sent).toHaveLength(0);
  });

  it("a stop committed after the sweep read the look, before its start, means no task is ever written", async () => {
    const who = await person();
    const job = await sourceJob(who);
    await queueSecondLook(job, [job], heardWhole);
    later(31);
    // The sweep has read it queued; the stop commits before the start's first write.
    const transaction = client.transaction.bind(client);
    const spy = vi
      .spyOn(client, "transaction")
      .mockImplementation(async (...args) => {
        spy.mockRestore();
        await stopSecondLooks(database, {
          conversationIds: [who.conversationId],
          by: "stop",
        });
        return transaction(...args);
      });
    await startSecondLooks();
    spy.mockRestore();
    expect((await stateOf(job.id))?.state).toBe("stopped");
    expect(await looksOf(job.id)).toHaveLength(0);
    expect(seen.sent).toHaveLength(0);
  });

  it("a crash between the task's write and the look's move leaves no task, and the look queued to start again", async () => {
    const who = await person();
    const job = await sourceJob(who);
    await queueSecondLook(job, [job], heardWhole);
    later(31);
    seen.afterCreate = async (conversationId) => {
      if (conversationId !== who.conversationId) return;
      seen.afterCreate = undefined;
      throw new Error("The process was lost here.");
    };
    await startSecondLooks();
    // No orphan: nothing runs for a look that never moved, and nothing a stop could not reach.
    expect(await looksOf(job.id)).toHaveLength(0);
    const waiting = await stateOf(job.id);
    expect(waiting?.state).toBe("queued");
    expect(waiting?.taskId).toBeUndefined();
    // The next sweep starts it whole: the task and the move together.
    await startSecondLooks();
    const looks = await looksOf(job.id);
    expect(looks).toHaveLength(1);
    const running = await stateOf(job.id);
    expect(running?.state).toBe("running");
    expect(running?.taskId).toBe(looks[0]?.id);
  });
});

describe("a look's worker holds no card tool (the third cold check, SLK25)", () => {
  it("never show_photo or report_options, nor make_document", async () => {
    const who = await person();
    const { look } = await started(who);
    expect(look.grantedTools).not.toContain("show_photo");
    expect(look.grantedTools).not.toContain("report_options");
    expect(look.grantedTools).not.toContain("make_document");
    expect(look.grantedTools).toContain("web_search");
  });
});

// Last in the file: it starts every person's oldest queued look the earlier cases left.
describe("one person's backlog never starves another's look (the third cold check, SLK22)", () => {
  it("the queue itself returns each person's oldest queued look, oldest first across people", async () => {
    const busy = await person();
    const waiting = await person();
    const first = await sourceJob(busy, { label: "the first of many" });
    await queueSecondLook(first, [first], heardWhole);
    const [row] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, first.id));
    const queued = row?.secondLook;
    if (!row || !queued) throw new Error("no queued look");
    // A hundred more of theirs, each queued after their first and before the other person's.
    await database.insert(backgroundTasks).values(
      Array.from({ length: 100 }, (_, at) => {
        const id = randomUUID();
        return {
          ...row,
          id,
          rootId: id,
          originTurnKey: `turn-${id}`,
          traceId: randomUUID().replaceAll("-", ""),
          secondLook: {
            ...queued,
            queuedAt: new Date(noon + (at + 1) * 1000).toISOString(),
          },
        };
      })
    );
    later(1);
    const theirs = await sourceJob(waiting, { label: "the Goa ferry" });
    await queueSecondLook(theirs, [theirs], heardWhole);
    const queue = await queuedSecondLooks(database, 50);
    const subjects = queue.map(({ subjectHash }) => subjectHash);
    expect(new Set(subjects).size).toBe(subjects.length);
    expect(
      queue.find(({ subjectHash }) => subjectHash === busy.subjectHash)?.id
    ).toBe(first.id);
    expect(queue.map(({ id }) => id)).toContain(theirs.id);
    const at = (id: string) => queue.findIndex((one) => one.id === id);
    expect(at(first.id)).toBeLessThan(at(theirs.id));
    expect(await queuedSecondLooks(database, 1)).toHaveLength(1);
    later(31);
    await startSecondLooks();
    expect(await looksOf(theirs.id)).toHaveLength(1);
    expect(await looksOf(first.id)).toHaveLength(1);
  });
});

describe("the send never rewrites a look's words (the third cold check, SLK21)", () => {
  it("a second look whose words read as a health fact is refused at the send, never swapped for the report's line", async () => {
    const { reachPerson } = await import("@agent/lib/messaging/proactive");
    const who = await person();
    const reached = await reachPerson({
      kind: "second_look",
      conversationId: who.conversationId,
      key: `second-look:${randomUUID()}`,
      text: `One correction on your Delhi flight. Keep your prescription medication in your hand luggage.\n${airlinePage}`,
      askedForThisTime: false,
      whole: true,
      preview: { listed: [airlinePage], main: airlinePage },
    });
    expect(reached).toEqual({ outcome: "refused" });
    expect(seen.sent).toHaveLength(0);
  });
});

/**
 * Another replica's write, landing between what this call read and its own next write of a look's
 * state (SLK26): the next UPDATE of `second_look` that names this person or their job waits for
 * `racing` first, as a write committed in that gap would. Only that one write waits, and it then
 * runs unchanged; other people's looks the same sweep reaches pass by.
 */
function landsBeforeNextWrite(
  who: Person,
  sourceId: string,
  racing: () => Promise<void>
) {
  const ours = new Set<unknown>([sourceId, who.userId, who.conversationId]);
  const query = client.query.bind(client);
  const spy = vi
    .spyOn(client, "query")
    .mockImplementation(async (...args: Parameters<typeof client.query>) => {
      if (
        /^update "background_tasks" set "second_look"/iu.test(args[0]) &&
        (args[1] ?? []).some((value) => ours.has(value))
      ) {
        spy.mockRestore();
        await racing();
      }
      return query(...args);
    });
}

/** A stop by their word, or a forget of the trip, each reaching the look (SLK12). */
const stops = [
  {
    by: "stop",
    of: (who: Person) => ({ conversationIds: [who.conversationId] }),
  },
  {
    by: "forget",
    of: (who: Person) => ({ userIds: [who.userId], terms: ["Delhi"] }),
  },
] as const;

/** What the look sent, by its own key, whatever other people's looks the sweep reached. */
const sentFor = (sourceId: string) =>
  seen.sent.filter(({ key }) => key.endsWith(`second-look:${sourceId}`));

/** A stopped look: by whom, its words and its message gone. */
async function expectStopped(sourceId: string, by: string) {
  const state = await stateOf(sourceId);
  expect(state?.state).toBe("stopped");
  expect(state?.outcome).toBe(by);
  expect(state?.message).toBeUndefined();
  expect(state?.request).toBe("");
  expect(state?.points).toEqual([]);
  expect(state?.label).toBe("");
  expect(JSON.stringify(state)).not.toContain("Delhi");
}

describe("a stop is one write, from any live state, and wins every race (the fourth cold check, SLK26)", () => {
  for (const stop of stops) {
    it(`a ${stop.by} that lands while the sweep starts the look ends it, and cancels the task the start made`, async () => {
      const who = await person();
      const job = await sourceJob(who);
      await queueSecondLook(job, [job], heardWhole);
      later(31);
      // The stop read it queued; the start moves it to running before the stop's own write.
      landsBeforeNextWrite(who, job.id, async () => {
        await startSecondLooks();
      });
      await stopSecondLooksFor({ ...stop.of(who), by: stop.by });
      await expectStopped(job.id, stop.by);
      const looks = await looksOf(job.id);
      expect(looks).toHaveLength(1);
      expect(looks[0]?.status).toBe("cancelled");
      expect(sentFor(job.id)).toHaveLength(0);
    });

    it(`a ${stop.by} that lands while the look decides ends it, and its held message never goes`, async () => {
      const who = await person();
      const { job, look } = await started(who);
      // Quiet hours, so the look's own end stores its message for the morning.
      vi.setSystemTime(Date.parse("2026-11-14T23:00:00Z"));
      // The stop read it running; its ending moves it to decided before the stop's own write.
      landsBeforeNextWrite(who, job.id, async () => lookEnds(look.id));
      await stopSecondLooksFor({ ...stop.of(who), by: stop.by });
      await expectStopped(job.id, stop.by);
      vi.setSystemTime(Date.parse("2026-11-15T08:10:00Z"));
      await deliverSecondLooks();
      expect(sentFor(job.id)).toHaveLength(0);
      await expectStopped(job.id, stop.by);
    });

    it(`a ${stop.by} that lands while the sweep readies the message wins its claim, and nothing goes`, async () => {
      const who = await person();
      const { job, look } = await started(who);
      vi.setSystemTime(Date.parse("2026-11-14T23:00:00Z"));
      await lookEnds(look.id);
      expect((await stateOf(job.id))?.state).toBe("decided");
      vi.setSystemTime(Date.parse("2026-11-15T08:10:00Z"));
      // The delivery read it decided; the stop lands before the delivery's next write.
      landsBeforeNextWrite(who, job.id, async () => {
        await stopSecondLooksFor({ ...stop.of(who), by: stop.by });
      });
      await deliverSecondLooks();
      expect(sentFor(job.id)).toHaveLength(0);
      await expectStopped(job.id, stop.by);
    });
  }

  it("a stop inside the send itself cannot call it back, but the look still ends stopped, its words gone", async () => {
    const who = await person();
    const { job, look } = await started(who);
    vi.setSystemTime(Date.parse("2026-11-14T23:00:00Z"));
    await lookEnds(look.id);
    vi.setSystemTime(Date.parse("2026-11-15T08:10:00Z"));
    seen.duringSend = async () => {
      seen.duringSend = undefined;
      await stopSecondLooksFor({
        conversationIds: [who.conversationId],
        by: "stop",
      });
    };
    await deliverSecondLooks();
    // The one window a claim cannot close (an open issue): the send was already under way.
    expect(sentFor(job.id)).toHaveLength(1);
    await expectStopped(job.id, "stop");
  });

  it("a look left claimed for its send by a lost process is ended by the sweep, its words cleared", async () => {
    const who = await person();
    const { job, look } = await started(who);
    vi.setSystemTime(Date.parse("2026-11-14T23:00:00Z"));
    await lookEnds(look.id);
    const decided = await stateOf(job.id);
    if (decided?.state !== "decided") throw new Error("not decided");
    // What a process that died inside the send leaves: the claim, and nothing after it.
    await database
      .update(backgroundTasks)
      .set({
        secondLook: {
          ...decided,
          state: "sending",
          sendingAt: new Date().toISOString(),
        },
      })
      .where(eq(backgroundTasks.id, job.id));
    vi.setSystemTime(Date.parse("2026-11-15T08:10:00Z"));
    await deliverSecondLooks();
    expect(sentFor(job.id)).toHaveLength(0);
    await endStuckSecondLooks();
    const state = await stateOf(job.id);
    expect(state?.state).toBe("parked");
    expect(state?.outcome).toBe("failed");
    expect(state?.message).toBeUndefined();
    expect(JSON.stringify(state)).not.toContain("Delhi");
  });
});

/** The look's rows in outbound, by its own key, whatever state each is in. */
async function outboundOf(sourceId: string) {
  return database
    .select({ status: conversationMessages.status })
    .from(conversationMessages)
    .where(
      eq(
        conversationMessages.idempotencyKey,
        `proactive:second-look:${sourceId}`
      )
    );
}

describe("a look's message never waits in outbound, and forget matches it at every state (sl-simplify, SLK27 to SLK29)", () => {
  it("a send that cannot go now writes nothing and stays decided; a stop then ends it, and nothing ever goes", async () => {
    const who = await person();
    const { job, look } = await started(who);
    // The channel's window is shut: a line would only wait in outbound for their next message.
    seen.windowShut = true;
    await lookEnds(look.id);
    expect(seen.sent).toHaveLength(0);
    expect(await outboundOf(job.id)).toEqual([]);
    const decided = await stateOf(job.id);
    expect(decided?.state).toBe("decided");
    expect(Date.parse(decided?.deliverAt ?? "")).toBeGreaterThanOrEqual(
      Date.now() + 15 * 60_000
    );
    // They say stop; then their window opens and the sweep comes round.
    await stopSecondLooksFor({
      conversationIds: [who.conversationId],
      by: "stop",
    });
    seen.windowShut = false;
    later(20);
    await deliverSecondLooks();
    expect(sentFor(job.id)).toHaveLength(0);
    expect(await outboundOf(job.id)).toEqual([]);
    await expectStopped(job.id, "stop");
  });

  it("once the window opens, the sweep's next try sends it once", async () => {
    const who = await person();
    const { job, look } = await started(who);
    seen.windowShut = true;
    await lookEnds(look.id);
    expect(await outboundOf(job.id)).toEqual([]);
    seen.windowShut = false;
    later(20);
    await deliverSecondLooks();
    expect(sentFor(job.id)).toHaveLength(1);
    expect((await outboundOf(job.id)).map(({ status }) => status)).toEqual([
      "sent",
    ]);
    expect((await stateOf(job.id))?.state).toBe("sent");
    await deliverSecondLooks();
    expect(sentFor(job.id)).toHaveLength(1);
  });

  it("forget 'Melbourne', a word only their ask held, stops a look that has decided, and nothing goes", async () => {
    const who = await person();
    const { job, look } = await started(who);
    // Quiet hours, so its message is stored for the morning.
    vi.setSystemTime(Date.parse("2026-11-14T23:00:00Z"));
    await lookEnds(look.id);
    const decided = await stateOf(job.id);
    expect(decided?.state).toBe("decided");
    // Only their ask holds the word; the label, the points and the message do not.
    expect(JSON.stringify({ ...decided, request: "" })).not.toContain(
      "Melbourne"
    );
    await forgetInErrands({
      userId: who.userId,
      terms: ["Melbourne"],
      held: false,
    });
    const state = await stateOf(job.id);
    expect(state?.state).toBe("stopped");
    expect(state?.outcome).toBe("forget");
    expect(JSON.stringify(state)).not.toContain("Melbourne");
    expect(state?.message).toBeUndefined();
    vi.setSystemTime(Date.parse("2026-11-15T08:10:00Z"));
    await deliverSecondLooks();
    expect(sentFor(job.id)).toHaveLength(0);
  });
});
