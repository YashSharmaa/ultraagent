/**
 * The ledger, the trace and the cost ledger on the real messaging path: the real route
 * handler, gate, control plane and SQL, the real Telegram adapter against a fake Bot API, and
 * the real OpenAI adapter against a fake. The boundaries faked are the two vendors and Eve.
 * The planted words below go into everything a person and a model can write, and after every
 * test all the tables this workstream owns are searched for them.
 */
import { inspect } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { asc, eq } from "drizzle-orm";
import type * as EveChannels from "eve/channels";
import { emptySessionView, foldEvents } from "eve/events";
import type { Fact } from "eve/events";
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
import {
  approvalsStart,
  type ApprovalsKept,
} from "@agent/lib/messaging/approval-queue";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { logicalRouteId, parseLogicalRouteId } from "@core/ports/llm";
import type { RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { rootSpanIdOf } from "@core/telemetry/trace";
import { consentOptionId } from "@core/turn/onboarding";
import {
  auditChainHeads,
  auditEvents,
  auditSubjectKeys,
  auditSubjects,
  costLedger,
  costSpendWindows,
  crisisReferralCounts,
  deliveredMessages,
  messageSources,
  telemetryPoints,
  telemetrySpans,
} from "@db/schema/audit";
import { user } from "@db/schema/auth";
import { eqDayCounts } from "@db/schema/eq";
import {
  channelDeclines,
  channelDoorEvents,
  channelIdentities,
  channelOnboarding,
  conversationMessages,
  conversations,
  conversationTurns,
} from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { readAuditKeyring, rotatingRef } from "@db/services/audit/keys";
import {
  appendAuditEvent,
  listAuditEventsForSubject,
  scheduleSubjectKeyDestruction,
} from "@db/services/audit/ledger";
import { destroyDueSubjectKeys } from "@db/services/audit/retention";
import { verifyLedger } from "@db/services/audit/verify";
import { readSpendWindow, recordCost } from "@db/services/cost";
import {
  readConversationActivity,
  storeInboundMessage,
} from "@db/services/messaging";
import {
  recordDeliveredMessages,
  recordMessageSources,
  writeMetricPoints,
  writeSpans,
} from "@db/services/telemetry";
import type { TurnMessage } from "@agent/lib/messaging/inbound";
import { subjectHash } from "@agent/lib/messaging/subject";
import { sweepMessaging } from "@agent/lib/messaging/sweep";
import { PersonTurn } from "@agent/lib/registry/eve-words";
import { readEverySignoff } from "@tests/helpers/compliance";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import {
  contactUpdate,
  freshUpdateId,
  refusal,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { viewOf } from "@tests/helpers/session-view";
import { contextWords } from "@tests/helpers/turn-notes";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "987654:ledger-test-token";
const secret = "ledger-test-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
const person = 4242;
const usNumber = "+12025550123";
const indiaNumber = "+919820000000";
const { keyring } = readAuditKeyring(() => undefined, false);

/** Everything a person or a model writes in these tests has one of these in it. */
const planted = {
  said: "PLANTED-THEY-SAID-KAPPA",
  replied: "PLANTED-MODEL-WROTE-OMEGA",
  tool: "PLANTED-TOOL-ARGUMENT-SIGMA",
};

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
}

const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", async () => {
  // The tables a memory note is kept with (`ensureScope`), so the way in can keep their word (OB3).
  const schema = await import("@db/schema/workspaces");
  return {
    get db() {
      return state.database;
    },
    workspaces: schema.workspaces,
    workspaceMemberships: schema.workspaceMemberships,
  };
});
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { createMessagingChannel } = await import("@agent/lib/messaging/channel");
const { resolveTurnRouting } = await import("@agent/lib/turn-routing");
const { recordCrisisReferral } = await import("@agent/lib/audit/crisis");
const { guardedDefaultProvider } = await import("@agent/lib/default-provider");

interface SentTurn {
  readonly address: string;
  readonly message: TurnMessage;
  readonly options: {
    readonly auth: {
      readonly attributes: Record<string, string>;
      readonly authenticator: string;
      readonly principalId: string;
      readonly principalType: string;
    };
    readonly idempotencyKey: string;
    readonly title: string;
    readonly context: readonly string[];
  };
}

const sent: SentTurn[] = [];
const pending: Promise<void>[] = [];
const logged: string[] = [];

/** Who answered an open question, as the framework would be told. */
const responded: SentTurn["options"]["auth"][] = [];
/** What the session itself says it asked, as the framework's own stream would. */
const openRequests: {
  readonly interactionId: string;
  readonly kind: string;
  readonly prompt?: string;
}[] = [];

async function* sessionLines() {
  await Promise.resolve();
  for (const { interactionId, kind, prompt = "Okay?" } of openRequests) {
    yield {
      type: "interaction.opened",
      data: { interactionId, request: { kind, prompt } },
    };
  }
}

function routeArgs() {
  return {
    from: (address: string) => ({
      send: (message: TurnMessage, options: SentTurn["options"]) => {
        sent.push({ address, message, options });
        return Promise.resolve();
      },
      end: () => Promise.resolve(),
      compact: () => Promise.resolve(),
      respond: (
        _answers: JsonValue,
        options: { auth: SentTurn["options"]["auth"] }
      ) => {
        responded.push(options.auth);
        return Promise.resolve();
      },
    }),
    resolveSession: () => Promise.resolve({ stream: sessionLines }),
    waitUntil: (task: Promise<void>) => {
      pending.push(task);
    },
    params: {},
    requestIp: null,
  };
}

type RouteArgs = ReturnType<typeof routeArgs>;

interface FakeEvent {
  readonly type: string;
  readonly data: JsonObject;
}

interface FakeContext {
  readonly session: {
    readonly id: string;
    readonly auth: {
      readonly current: SentTurn["options"]["auth"] | null;
      readonly initiator: null;
    };
  };
  readonly view: ReturnType<typeof viewOf>;
  /** What the channel keeps for the session, as eve hands it to every handler (PRG286). */
  readonly channel: { readonly state: ApprovalsKept };
}

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    handler(request: Request, args: RouteArgs): Promise<Response>;
  }[];
  readonly events: Readonly<
    Record<string, (event: FakeEvent, ctx: FakeContext) => void | Promise<void>>
  >;
}

// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const channel = createMessagingChannel({
  channel: "telegram",
  path: "/webhooks/telegram",
}) as unknown as CapturedDefinition;

let bot: FakeTelegram;
let ai: FakeOpenai;

/**
 * Every composition a case built, and every ledger write any of them has started. A case that
 * swaps its composition (a new process, as `spendTo` says) leaves spans in the old one's buffer,
 * which its own timer wrote a second later, into the next case's emptied tables (decision DTS2).
 * So a case is over only once all of them have written out.
 */
const built: Composition[] = [];
const writing = new Set<Promise<unknown>>();

function tracked<T>(work: Promise<T>) {
  writing.add(work);
  work.then(
    () => writing.delete(work),
    () => writing.delete(work)
  );
  return work;
}

async function everyWriteLanded() {
  /* oxlint-disable eslint/no-await-in-loop -- A write can buffer more, for the next flush. */
  do {
    await Promise.all(built.map((each) => each.flushObservability()));
    await Promise.allSettled(writing);
  } while (writing.size > 0);
  /* oxlint-enable eslint/no-await-in-loop */
}

function buildComposition(
  options: {
    readonly overrides?: Readonly<Record<string, JsonValue>>;
    readonly internalSubjects?: string;
    readonly ledgerDown?: boolean;
    /** The two-step way in (FI4 off): a yes, then the number. The config asks both in one tap. */
    readonly twoStepDoor?: boolean;
  } = {}
): Composition {
  const composition = createComposition({
    file:
      options.twoStepDoor === true
        ? { ...controlPlane, door: { mergedConsent: false } }
        : controlPlane,
    registry: adapterRegistry,
    production: false,
    readSignoffs: readEverySignoff,
    now: Date.now,
    onObservabilityError: (line) => logged.push(line),
    conversationActivity: (conversation) =>
      readConversationActivity(testDb, {
        channel: conversation.channel,
        providerConversationId: conversation.conversationId,
        now: Date.now(),
      }),
    readEnv: (name) => {
      switch (name) {
        case "CONTROL_PLANE_OVERRIDES":
          return options.overrides
            ? JSON.stringify(options.overrides)
            : undefined;
        case "OPENAI_API_KEY":
          return "test-key";
        case "TELEGRAM_BOT_TOKEN":
          return token;
        case "TELEGRAM_WEBHOOK_SECRET_TOKEN":
          return secret;
        case "INTERNAL_SUBJECTS":
          return options.internalSubjects;
        default:
          return undefined;
      }
    },
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return url.host === "api.telegram.org"
        ? bot.fetch(input, init)
        : ai.fetch(input, init);
    },
    ledgerWriter: {
      append: async (event) => {
        if (options.ledgerDown) throw new Error("The ledger is down.");
        await tracked(
          appendAuditEvent(testDb, event, { keyring, now: Date.now })
        );
      },
      forgetSubject: async (subject, at) => {
        await tracked(
          scheduleSubjectKeyDestruction(testDb, {
            subjectHash: subject,
            destroyAt: at,
          })
        );
      },
      traceRef: (kind, value) =>
        keyring ? rotatingRef(keyring, kind, value, Date.now()) : undefined,
    },
    telemetrySink: {
      writeSpans: (spans) => tracked(writeSpans(testDb, spans)),
      writeMetrics: (points) => tracked(writeMetricPoints(testDb, points)),
    },
    writeCost: (row) => tracked(recordCost(testDb, row)),
    readSpend: (input) => readSpendWindow(testDb, input),
    writeDelivered: (rows) => tracked(recordDeliveredMessages(testDb, rows)),
    writeSources: (rows) => tracked(recordMessageSources(testDb, rows)),
  });
  built.push(composition);
  return composition;
}

const internalUs = {
  overrides: { "markets.us.status": "internal" },
  internalSubjects: `telegram:${String(person)}`,
};

function webhookRequest(
  update: JsonObject,
  headers: HeadersInit = { [secretHeader]: secret }
) {
  return new Request("http://127.0.0.1/webhooks/telegram", {
    method: "POST",
    headers,
    body: JSON.stringify(update),
  });
}

function webhookRoute() {
  const route = channel.routes[0];
  if (!route) throw new Error("The channel has no webhook route.");
  return route;
}

async function settled() {
  await Promise.all(pending.splice(0));
}

async function deliver(update: JsonObject) {
  const response = await webhookRoute().handler(
    webhookRequest(update),
    routeArgs()
  );
  await settled();
  return response;
}

async function admitPerson(number = usNumber) {
  await deliver(textUpdate("/start", { fromId: person, chatId: person }));
  await deliver(
    tapUpdate(`c:${consentOptionId}`, { fromId: person, chatId: person })
  );
  await deliver(
    contactUpdate(number, { fromId: person, chatId: person, userId: person })
  );
}

const chatTriage: FakeReply = {
  kind: "json",
  body: {
    answers: [
      { type: "choice", name: "route", choice: "chat", confidence: 1 },
      { type: "choice", name: "reaction", choice: "none", confidence: 1 },
    ],
    usage: {
      input_tokens: 40,
      input_tokens_details: { cached_tokens: 10 },
      output_tokens: 2,
    },
  },
};

function contextOf(turn: SentTurn | undefined): FakeContext {
  return {
    session: {
      id: "session-1",
      auth: { current: turn?.options.auth ?? null, initiator: null },
    },
    view: viewOf([]),
    channel: { state: approvalsStart() },
  };
}

async function fire(name: string, event: FakeEvent, ctx: FakeContext) {
  const handler = channel.events[name];
  if (!handler) throw new Error(`The channel does not handle ${name}.`);
  await handler(event, ctx);
}

function completed(text: string, partId = "part-1"): FakeEvent {
  return {
    type: "content.completed",
    data: { kind: "text", partId, phase: "reply", value: text, runId: "run-1" },
  };
}

function turnSettled(outcome = "completed"): FakeEvent {
  return {
    type: "turn.settled",
    data: { outcome, turnId: "turn-1", reply: [] },
  };
}

async function flushed() {
  await settled();
  await everyWriteLanded();
}

async function everyLedgerTable() {
  await flushed();
  return {
    audit: await testDb.select().from(auditEvents),
    spans: await testDb.select().from(telemetrySpans),
    points: await testDb.select().from(telemetryPoints),
    delivered: await testDb.select().from(deliveredMessages),
    sources: await testDb.select().from(messageSources),
    cost: await testDb.select().from(costLedger),
    windows: await testDb.select().from(costSpendWindows),
    crisis: await testDb.select().from(crisisReferralCounts),
  };
}

const verifyClean = async () => {
  await flushed();
  const { findings } = await verifyLedger(testDb, {
    keyring,
    anchor: undefined,
    cell: "test",
    now: Date.now(),
    ctl: { market: "deployment", signal: new AbortController().signal },
    production: false,
  });
  return findings;
};

const isError = (finding: { readonly severity: string }) =>
  finding.severity === "error";

const spansNamed = async (name: string) => {
  await flushed();
  return testDb
    .select()
    .from(telemetrySpans)
    .where(eq(telemetrySpans.name, name));
};

const auditOfType = async (type: string) => {
  await flushed();
  return testDb.select().from(auditEvents).where(eq(auditEvents.type, type));
};

const metricsNamed = async (name: string) => {
  await flushed();
  return testDb
    .select()
    .from(telemetryPoints)
    .where(eq(telemetryPoints.name, name));
};

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  bot = await startFakeTelegram(token);
  ai = await startFakeOpenai();
});

beforeEach(async () => {
  await settled();
  await everyWriteLanded();
  built.length = 0;
  await pglite.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    TRUNCATE audit_events, audit_chain_heads, audit_event_details, audit_subjects,
      audit_subject_keys, cost_ledger, cost_spend_windows, delivered_messages,
      message_sources, telemetry_spans, telemetry_points, crisis_referral_counts CASCADE;
    ALTER TABLE audit_events ENABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads ENABLE TRIGGER USER;
  `);
  await testDb.delete(conversationTurns);
  await testDb.delete(conversationMessages);
  await testDb.delete(conversations);
  await testDb.delete(channelIdentities);
  await testDb.delete(channelDeclines);
  await testDb.delete(channelOnboarding);
  await testDb.delete(channelDoorEvents);
  await testDb.delete(workspaceMemberships);
  await testDb.delete(workspaces);
  await testDb.delete(user);
  sent.length = 0;
  logged.length = 0;
  responded.length = 0;
  openRequests.length = 0;
  bot.reset();
  ai.requests.length = 0;
  ai.script(chatTriage);
  state.composition = buildComposition(internalUs);
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  const everything = inspect(await everyLedgerTable(), {
    depth: null,
    maxArrayLength: null,
    maxStringLength: null,
  });
  for (const words of Object.values(planted)) {
    if (everything.includes(words)) {
      throw new Error(`Someone's words reached a ledger table: ${words}`);
    }
  }
  for (const number of [usNumber, indiaNumber, `${String(person)}@`]) {
    if (everything.includes(number)) {
      throw new Error("A number or an address reached a ledger table.");
    }
  }
});

afterAll(async () => {
  await bot.close();
  await ai.close();
  await pglite.close();
});

// The first message through the whole stack in a file pays its cold start: 4.7 s alone on a Mac
// (4.0 s on v0.14.4) against the 5 s default, past it on CI's two cores (B3X7), so this states the
// time its siblings below state. No assertion changed.
describe("one trace per inbound message", { timeout: 15_000 }, () => {
  it("goes from the webhook through auth attributes to the framework, and onto the stored row", async () => {
    await admitPerson();
    await deliver(textUpdate(`hello ${planted.said}`));
    const [turn] = sent;
    const traceId = turn?.options.auth.attributes.traceId;
    expect(traceId).toMatch(/^[a-f0-9]{32}$/u);
    const rows = await testDb
      .select()
      .from(conversationMessages)
      .orderBy(asc(conversationMessages.id));
    expect(rows.findLast((row) => row.direction === "in")?.traceId).toBe(
      traceId
    );
    const routing = await resolveTurnRouting({
      current: turn?.options.auth ?? null,
      initiator: null,
    });
    expect(routing.traceId).toBe(traceId);
  });

  it("the framework is told nothing new by the trace id, and neither is a vendor", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    const traceId = sent[0]?.options.auth.attributes.traceId ?? "";
    expect(traceId).not.toBe("");
    const toVendors = inspect([ai.requests, bot.calls], {
      depth: null,
      maxArrayLength: null,
    });
    expect(toVendors).not.toContain(traceId);
  });

  it("each stage in section 6 before the model is a span on that trace", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    const traceId = sent[0]?.options.auth.attributes.traceId ?? "";
    await flushed();
    const spans = await testDb
      .select()
      .from(telemetrySpans)
      .where(eq(telemetrySpans.traceId, traceId));
    const names = new Set(spans.map((span) => span.name));
    for (const name of [
      "webhook.verify",
      "identity.resolve",
      "gate.evaluate",
      "webhook.dedupe",
      "presence.signal",
      "triage.decide",
      "model.call",
    ]) {
      expect(`${name}: ${String(names.has(name))}`).toBe(`${name}: true`);
    }
    // Nothing hangs off nothing: every parent is the root, or a span on this trace.
    const known = new Set([
      rootSpanIdOf(traceId),
      ...spans.map((span) => span.spanId),
    ]);
    const orphans = spans.filter(
      (span) => span.parentSpanId && !known.has(span.parentSpanId)
    );
    expect(orphans).toEqual([]);
  });

  it("counts a turn whose own words state something lasting once in the capture funnel (MF14, B2X2)", async () => {
    await admitPerson();
    await deliver(textUpdate("my sister lives in pune now"));
    const turn = sent[0];
    await fire("content.completed", completed("got it"), contextOf(turn));
    await fire("turn.settled", turnSettled(), contextOf(turn));
    // Nothing was saved on it, so it stated something and kept it nowhere: a day count, no words.
    await vi.waitFor(async () => {
      const rows = await testDb
        .select({ code: eqDayCounts.code, count: eqDayCounts.count })
        .from(eqDayCounts)
        .where(eq(eqDayCounts.name, "memory.capture"));
      expect(rows).toEqual([{ code: "stated_unsaved", count: 1 }]);
    });
  });

  it("a turn's end closes the trace, with its stages, and they are measured against section 6", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    const turn = sent[0];
    const traceId = turn?.options.auth.attributes.traceId ?? "";
    await fire(
      "content.completed",
      completed(`hi ${planted.replied}`),
      contextOf(turn)
    );
    await fire("turn.settled", turnSettled(), contextOf(turn));
    const roots = (await spansNamed("turn")).filter(
      (span) => span.traceId === traceId
    );
    expect(roots).toHaveLength(1);
    expect(roots[0]).toMatchObject({
      spanId: rootSpanIdOf(traceId),
      outcome: "ok",
    });
    expect(roots[0]?.parentSpanId).toBeNull();
    const stageNames = (await testDb.select().from(telemetrySpans))
      .filter((span) => span.traceId === traceId)
      .map((span) => span.attributes.stage);
    expect(stageNames).toContain("window");
    expect(stageNames).toContain("send");
    expect(stageNames).toContain("output_guard");
    const delivered = await metricsNamed("turn.delivered");
    expect(delivered[0]?.labels).toMatchObject({
      market: "us",
      channel: "telegram",
      kind: "tool_free",
    });
    expect(await metricsNamed("presence.latency")).toHaveLength(1);
    const stages = await metricsNamed("turn.stage.duration");
    expect(stages.map((point) => point.labels.stage)).toContain("burst_closed");
    // The first bubble, and how many that send held, from the first send to land (SPEED-CERT).
    const first = await metricsNamed("turn.first_bubble");
    expect(first).toHaveLength(1);
    expect(first[0]?.labels).toMatchObject({
      market: "us",
      channel: "telegram",
      kind: "tool_free",
    });
    // One bubble, so the first is the whole reply, timed as it landed.
    expect(first[0]?.value).toBe(delivered[0]?.value);
    const bubbles = await metricsNamed("turn.bubbles");
    expect(bubbles.map((point) => point.value)).toEqual([1]);
    // Settling waits for one more paced message: the first turn asks someone's age.
  }, 15_000);

  it("takes a tool's own time out of what its turn is measured against", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    const turn = sent[0];
    await fire("content.completed", completed("hi"), contextOf(turn));
    const scope = { runId: "run-1", turnId: "turn-1" };
    const facts: readonly (readonly [string, Fact])[] = [
      [
        "2026-11-05T10:00:00.000Z",
        {
          type: "turn.started",
          data: {
            turnId: "turn-1",
            cause: { deliveryId: "delivery-1" },
            follows: null,
          },
        },
      ],
      [
        "2026-11-05T10:00:00.000Z",
        {
          type: "model.requested",
          data: { runId: "run-1", owner: { turnId: "turn-1" } },
        },
      ],
      [
        "2026-11-05T10:00:00.000Z",
        {
          type: "call.requested",
          data: {
            callId: "call-1",
            capability: { kind: "tool", name: "web_search" },
            input: {},
            owner: { runId: "run-1" },
          },
          scope,
        },
      ],
      [
        "2026-11-05T10:00:00.000Z",
        {
          type: "call.started",
          data: { callId: "call-1", taskId: "task-1" },
          scope,
        },
      ],
      [
        "2026-11-05T10:01:00.000Z",
        {
          type: "call.settled",
          data: { callId: "call-1", outcome: "completed", output: {} },
          scope,
        },
      ],
    ];
    const view = foldEvents(
      emptySessionView(),
      facts.flatMap(([at, fact], line) => [
        {
          ...fact,
          meta: { at, endOfLine: true, position: { index: 0, line } },
        },
      ])
    );
    await fire("turn.settled", turnSettled(), { ...contextOf(turn), view });
    // A minute of tool on a turn that took milliseconds leaves nothing to measure.
    const [beside] = await metricsNamed("turn.delivered_beside_tools");
    expect(beside?.labels.kind).toBe("one_tool");
    expect(beside?.value).toBe(0);
    const [whole] = await metricsNamed("turn.delivered");
    expect(whole?.value).toBeGreaterThan(0);
    // Settling waits for one more paced message: the first turn asks someone's age.
  }, 15_000);

  it("a message folded into a burst says where its answer went", async () => {
    await admitPerson();
    const first = webhookRoute().handler(
      webhookRequest(textUpdate("first half")),
      routeArgs()
    );
    const second = webhookRoute().handler(
      webhookRequest(textUpdate("second half")),
      routeArgs()
    );
    await Promise.all([first, second]);
    await settled();
    expect(sent).toHaveLength(1);
    const answered = sent[0]?.options.auth.attributes.traceId;
    const folded = (await spansNamed("burst.wait")).filter(
      (span) => span.outcome === "folded"
    );
    expect(folded.length).toBeGreaterThan(0);
    expect(folded.every((span) => span.traceId !== answered)).toBe(true);
    expect(folded[0]?.attributes.link_trace_id).toBe(answered);
  });

  it("a turn recovered by the sweep keeps the trace its message started", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    sent.length = 0;
    const [conversation] = await testDb.select().from(conversations);
    const original = "a".repeat(32);
    await storeInboundMessage(testDb, {
      conversationId: conversation?.id ?? "",
      channel: "telegram",
      providerEventId: `telegram:${String(freshUpdateId())}`,
      providerMessageId: "99",
      body: "still there?",
      traceId: original,
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    await sweepMessaging({
      senderFor: () => (address) => ({
        // The person's own turn (registry batch 7b, PRG234), as their turn's record holds it.
        send: (turn, options) => {
          sent.push({
            address,
            message: PersonTurn.messageOf(turn),
            options: { ...options, context: contextWords(options.context) },
          });
          return Promise.resolve();
        },
        restart: () => Promise.resolve(),
      }),
      strandedAfterMs: 0,
    });
    expect(sent[0]?.options.auth.attributes.traceId).toBe(original);
  });
});

// Each starts with the way in, a bubble longer since wave 5 (the age question, OB5).
describe("an answer to something the agent asked", { timeout: 15_000 }, () => {
  async function askedForApproval() {
    await admitPerson();
    await deliver(textUpdate("book it"));
    openRequests.push({ interactionId: "approval-1", kind: "approval" });
    await fire(
      "interaction.opened",
      {
        type: "interaction.opened",
        data: {
          interactionId: "approval-1",
          request: {
            kind: "approval",
            prompt: "Book it for $40?",
            options: [
              { id: "approve", label: "Yes" },
              { id: "deny", label: "No" },
            ],
          },
        },
      },
      contextOf(sent[0])
    );
    const rows = await testDb.select().from(conversationMessages);
    const asked = rows.find((row) => row.idempotencyKey?.includes(":ask:"));
    if (!asked?.providerMessageId) throw new Error("Nothing was asked.");
    return asked.providerMessageId;
  }

  it("carries a trace of its own by a thumb, so the turn it resumes is not lost", async () => {
    const asked = await askedForApproval();
    await deliver({
      update_id: freshUpdateId(),
      message_reaction: {
        chat: { id: person, type: "private" },
        message_id: Number(asked),
        user: { id: person, is_bot: false, first_name: "T" },
        date: 1_793_800_000,
        old_reaction: [],
        new_reaction: [{ type: "emoji", emoji: "👍" }],
      },
    });
    expect(responded).toHaveLength(1);
    expect(responded[0]?.attributes.traceId).toMatch(/^[a-f0-9]{32}$/u);
    expect(responded[0]?.attributes.traceId).not.toBe(
      sent[0]?.options.auth.attributes.traceId
    );
  });

  it("the same by a tap", async () => {
    const asked = await askedForApproval();
    await deliver(tapUpdate("c:approve", { messageId: Number(asked) }));
    expect(responded).toHaveLength(1);
    expect(responded[0]?.attributes.traceId).toMatch(/^[a-f0-9]{32}$/u);
  });
});

// Each starts with the way in, a bubble longer since wave 5 (the age question, OB5).
describe(
  "what goes on the ledger, from the path it happens on",
  { timeout: 15_000 },
  () => {
    it("a bad signature is an auth failure with a trace, and nothing else", async () => {
      const response = await webhookRoute().handler(
        webhookRequest(textUpdate("hello"), { [secretHeader]: "wrong" }),
        routeArgs()
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      const [failed] = await auditOfType("identity.auth_failed");
      expect(failed?.traceId).toMatch(/^[a-f0-9]{32}$/u);
      expect(failed?.subjectRef).toBeNull();
      const [span] = await spansNamed("webhook.verify");
      expect(span?.outcome).toBe("denied");
    });

    it("a flood of them is one row a minute, saying how many it stands for", async () => {
      const start = Date.now() + 10 * 60_000;
      const clock = vi.spyOn(Date, "now").mockReturnValue(start);
      const refused = () =>
        webhookRoute().handler(
          webhookRequest(textUpdate("hello"), { [secretHeader]: "wrong" }),
          routeArgs()
        );
      await refused();
      await refused();
      await refused();
      clock.mockReturnValue(start + 61_000);
      await refused();
      clock.mockRestore();
      const rows = await auditOfType("identity.auth_failed");
      expect(
        rows
          .toSorted((left, right) => left.seq - right.seq)
          .map((row) => row.itemCount)
      ).toEqual([1, 3]);
      expect(await spansNamed("webhook.verify")).toHaveLength(2);
    });

    it.each([
      ["denied", "+79161234567", "deny", undefined],
      ["held", "+4915112345678", "hold", "eu"],
      ["unlisted in an internal market", usNumber, "waitlist", "us"],
    ])(
      "someone turned away (%s) on the two-step way in leaves no chain of their own",
      async (_kind, number, reasonCode, market) => {
        state.composition = buildComposition({
          overrides: { "markets.us.status": "internal" },
          internalSubjects: "telegram:1",
          twoStepDoor: true,
        });
        await deliver(textUpdate("/start", { fromId: person, chatId: person }));
        await deliver(
          tapUpdate(`c:${consentOptionId}`, { fromId: person, chatId: person })
        );
        await deliver(
          contactUpdate(number, {
            fromId: person,
            chatId: person,
            userId: person,
          })
        );
        const { audit, spans } = await everyLedgerTable();
        const denied = audit.filter((row) => row.type === "gate.denied");
        expect(denied.map((row) => [row.reasonCode, row.market])).toEqual([
          [reasonCode, market ?? null],
        ]);
        expect(denied[0]?.subjectRef).toBeNull();
        expect(denied[0]?.chainId).toBe("system:R13");
        const sentDecline = audit.filter(
          (row) => row.type === "gate.decline_sent"
        );
        expect(sentDecline).toHaveLength(1);
        expect(sentDecline[0]?.subjectRef).toBeNull();
        expect(inspect(audit, { depth: null })).not.toContain(number.slice(1));
        // They consented on the way here, so that row stands with its chain, and the link from
        // them to it goes at the next retention run, leaving a row nobody can tie to anyone.
        const consent = audit.filter((row) => row.type === "consent.recorded");
        expect(consent).toHaveLength(1);
        const handle = subjectHash("telegram", String(person));
        await vi.waitFor(async () => {
          const keys = await testDb.select().from(auditSubjectKeys);
          expect(keys[0]?.destroyAt).toBeInstanceOf(Date);
        });
        expect(
          await destroyDueSubjectKeys(testDb, new Date(Date.now() + 1000))
        ).toBe(1);
        expect(await testDb.select().from(auditSubjects)).toEqual([]);
        expect(await testDb.select().from(auditSubjectKeys)).toEqual([]);
        expect(
          await listAuditEventsForSubject(testDb, { subjectHash: handle })
        ).toEqual([]);
        expect((await verifyClean()).filter(isError)).toEqual([]);
        // Its trace has a root, though no turn ever ran on it.
        const trace = denied[0]?.traceId ?? "";
        const onIt = spans.filter((span) => span.traceId === trace);
        expect(onIt.map((span) => span.name)).toContain("turn");
      }
    );

    it.each([
      ["denied", "+79161234567", "deny", undefined],
      ["held", "+4915112345678", "hold", "eu"],
      ["unlisted in an internal market", usNumber, "waitlist", "us"],
    ])(
      "someone turned away (%s) in one tap agreed to nothing, so nothing of theirs is kept (PO1)",
      async (_kind, number, reasonCode, market) => {
        state.composition = buildComposition({
          overrides: { "markets.us.status": "internal" },
          internalSubjects: "telegram:1",
        });
        await deliver(textUpdate("/start", { fromId: person, chatId: person }));
        await deliver(
          contactUpdate(number, {
            fromId: person,
            chatId: person,
            userId: person,
          })
        );
        const { audit } = await everyLedgerTable();
        const denied = audit.filter((row) => row.type === "gate.denied");
        expect(denied.map((row) => [row.reasonCode, row.market])).toEqual([
          [reasonCode, market ?? null],
        ]);
        expect(denied[0]?.subjectRef).toBeNull();
        expect(
          audit.filter((row) => row.type === "gate.decline_sent")
        ).toHaveLength(1);
        expect(inspect(audit, { depth: null })).not.toContain(number.slice(1));
        // Turned away at the number that would have carried their yes: no consent was given.
        expect(audit.filter((row) => row.type === "consent.recorded")).toEqual(
          []
        );
        expect(await testDb.select().from(auditSubjects)).toEqual([]);
        expect(
          await listAuditEventsForSubject(testDb, {
            subjectHash: subjectHash("telegram", String(person)),
          })
        ).toEqual([]);
        expect((await verifyClean()).filter(isError)).toEqual([]);
      }
    );

    // Section 13 says a hash only. A market's name on any of these says where they are, and the
    // trace id or the vendor's message id on the same row is a way back to them.
    it("someone from a denied place is on no record by where they are", async () => {
      await deliver(textUpdate("/start", { fromId: person, chatId: person }));
      await deliver(
        tapUpdate(`c:${consentOptionId}`, { fromId: person, chatId: person })
      );
      await deliver(
        contactUpdate("+79161234567", {
          fromId: person,
          chatId: person,
          userId: person,
        })
      );
      const { audit, spans, points, delivered } = await everyLedgerTable();
      // Each of these has to have something on it, or this says nothing.
      expect(audit.map(({ type }) => type)).toContain("gate.denied");
      expect(audit.map(({ type }) => type)).toContain("gate.decline_sent");
      expect(delivered.map(({ kind }) => kind)).toContain("decline");
      expect(points.length).toBeGreaterThan(0);
      // That it was turned away is still decided and counted, as a code, under no name.
      expect(
        audit
          .filter(({ type }) => type === "policy.denied")
          .map(({ reasonCode, market }) => [reasonCode, market])
      ).toContainEqual(["entry.deny", null]);
      for (const [record, rows] of Object.entries({
        audit,
        spans,
        points,
        delivered,
      })) {
        expect(`${record}: ${inspect(rows, { depth: null })}`).not.toMatch(
          /'ru'/u
        );
      }
    });

    it("nobody's first words get a chain before they consent", async () => {
      await deliver(textUpdate(`hi ${planted.said}`));
      const { audit } = await everyLedgerTable();
      expect(audit.filter((row) => row.subjectRef !== null)).toEqual([]);
    });

    it("consent, and taking it back, each go on the longest tier", async () => {
      await admitPerson();
      const [given] = await auditOfType("consent.recorded");
      expect(given?.tier).toBe("R60");
      expect(given?.subjectRef).toBeTruthy();
      expect(given?.detailCommit).toBeTruthy();
      await deliver(textUpdate("stop"));
      const [revoked] = await auditOfType("consent.revoked");
      expect(revoked?.tier).toBe("R60");
      expect(revoked?.chainId).toBe(given?.chainId);
      expect(await metricsNamed("channel.opt_out_received")).toHaveLength(1);
      const held = await metricsNamed("channel.opt_out_latency");
      expect(held).toHaveLength(1);
      expect(held[0]?.labels).toMatchObject({ channel: "telegram" });
      expect(held[0]?.value).toBeGreaterThanOrEqual(0);
    });

    it("how long being asked not to be messaged first took to hold is counted the same way", async () => {
      await admitPerson();
      await deliver(textUpdate("stop texting me first"));
      const held = await metricsNamed("channel.opt_out_latency");
      expect(held).toHaveLength(1);
      expect(held[0]?.labels).toMatchObject({
        channel: "telegram",
        kind: "proactive",
      });
      expect(held[0]?.value).toBeGreaterThanOrEqual(0);
    });

    it("a stop works with the ledger down, and says so loudly", async () => {
      await admitPerson();
      state.composition = buildComposition({ ...internalUs, ledgerDown: true });
      bot.reset();
      await deliver(textUpdate("stop"));
      expect(bot.callsTo("sendMessage").map(textOf).join(" ")).toContain(
        "stopped"
      );
      expect(logged.join("\n")).toContain("consent.revoked");
    });

    it("linking a person and placing them in a market go on the record, with no number", async () => {
      await admitPerson();
      const [linked] = await auditOfType("identity.linked");
      const [market] = await auditOfType("identity.market_assigned");
      expect(linked?.reasonCode).toBe("verified_phone");
      expect(market?.market).toBe("us");
      expect(market?.chainId).toBe(linked?.chainId);
    });

    it("a card is on the record by where it came in, and never what it was", async () => {
      await admitPerson();
      await deliver(textUpdate("my card is 4242 4242 4242 4242"));
      // Nothing a person waits on writes these, so they get here when they get here.
      await vi.waitFor(async () => {
        const [hit] = await auditOfType("card.guard_hit");
        expect(hit?.reasonCode).toBe("inbound");
        expect(await metricsNamed("card.guard_hit")).toHaveLength(1);
      });
      const { audit, spans, points } = await everyLedgerTable();
      // Random ids and hashes can hold "4242" by chance (a row id once read "...-4242-..."), so
      // they are blanked first, and every other field is still held to no digit of the card. A
      // span's own id is 16 hex characters, as long as a card written with no spaces, so it is
      // blanked by its field's name alone (one read "0b0a2e4242234b11", B2BM2).
      const written = inspect([audit, spans, points], {
        depth: null,
      })
        .replaceAll(
          /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{32,}\b/gu,
          "<id>"
        )
        .replaceAll(/\b((?:parentS|s)panId: )'[0-9a-f]{16}'/gu, "$1'<id>'");
      expect(written).not.toContain("4242");
    });

    it("a card a model wrote is caught on its way out, on the record as output", async () => {
      await admitPerson();
      await deliver(textUpdate("hello"));
      await fire(
        "content.completed",
        completed("your card 4242 4242 4242 4242 is fine"),
        contextOf(sent[0])
      );
      const [hit] = await auditOfType("card.guard_hit");
      expect(hit?.reasonCode).toBe("output");
      expect(hit?.traceId).toBe(sent[0]?.options.auth.attributes.traceId);
    });

    it("a claim to be human is blocked, on the record, with none of its words", async () => {
      await admitPerson();
      await deliver(textUpdate("hello"));
      await fire(
        "content.completed",
        completed("I am a real person, not a bot."),
        contextOf(sent[0])
      );
      const [blocked] = await auditOfType("safety.output_blocked");
      expect(blocked?.itemCount).toBeGreaterThan(0);
      expect(await metricsNamed("output_guard.hits")).toHaveLength(1);
    });

    it("the first disclosure of a session goes on the record and the legal counter", async () => {
      await admitPerson();
      const shown = await auditOfType("disclosure.first_sent");
      expect(shown).toHaveLength(1);
      expect(shown[0]?.tier).toBe("R24");
      // Telegram's notice is in the consent step, so that is where it was first seen.
      expect(shown[0]?.reasonCode).toBe("consent_step");
      expect(shown[0]?.traceId).toMatch(/^[a-f0-9]{32}$/u);
      const counted = await metricsNamed("disclosure.sent");
      expect(counted.map((point) => point.labels.trigger)).toContain("first");
    });

    it("named exceptions go on the record once per trace, not once per call", async () => {
      await admitPerson();
      await deliver(textUpdate("hello"));
      const traceId = sent[0]?.options.auth.attributes.traceId;
      const rows = (await auditOfType("policy.exception_used")).filter(
        (row) => row.traceId === traceId
      );
      expect(rows.length).toBeGreaterThan(0);
      const keys = rows.map(
        (row) => `${row.adapter ?? ""}:${row.reasonCode ?? ""}`
      );
      expect(new Set(keys).size).toBe(keys.length);
    });
  }
);

// Each starts with the way in, a bubble longer since wave 5 (the age question, OB5).
describe("a message answered with no turn", { timeout: 15_000 }, () => {
  const rootsOf = async (traceId: string) =>
    (await spansNamed("turn")).filter((span) => span.traceId === traceId);

  it("a step of getting in closes its trace, and nothing hangs off nothing", async () => {
    await deliver(textUpdate("/start", { fromId: person, chatId: person }));
    await flushed();
    const spans = await testDb.select().from(telemetrySpans);
    const traces = new Set(spans.map((span) => span.traceId));
    expect(traces.size).toBe(1);
    const roots = spans.filter((span) => span.name === "turn");
    expect(roots).toHaveLength(1);
    expect(roots[0]?.parentSpanId).toBeNull();
    const hanging = spans.filter(
      (span) => span.parentSpanId && span.parentSpanId !== roots[0]?.spanId
    );
    expect(hanging).toEqual([]);
  });

  it("a refused card closes its trace", async () => {
    await admitPerson();
    await deliver(textUpdate("my card is 4242 4242 4242 4242"));
    const [hit] = await auditOfType("card.guard_hit");
    const roots = await rootsOf(hit?.traceId ?? "");
    expect(roots).toHaveLength(1);
    expect(roots[0]?.attributes.stage).toBe("message.in");
  });

  it("a turn that really ran keeps its own root, and the webhook adds no second", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    const traceId = sent[0]?.options.auth.attributes.traceId ?? "";
    expect(await rootsOf(traceId)).toEqual([]);
    await fire("turn.settled", turnSettled(), contextOf(sent[0]));
    expect(await rootsOf(traceId)).toHaveLength(1);
  });

  it("a message that went into someone else's burst says so on its own root", async () => {
    await admitPerson();
    const first = webhookRoute().handler(
      webhookRequest(textUpdate("first half")),
      routeArgs()
    );
    const second = webhookRoute().handler(
      webhookRequest(textUpdate("second half")),
      routeArgs()
    );
    await Promise.all([first, second]);
    await settled();
    await flushed();
    const folded = (await spansNamed("turn")).filter(
      (span) => span.outcome === "folded"
    );
    expect(folded).toHaveLength(1);
    expect(folded[0]?.attributes.stage).toBe("claimed_elsewhere");
    expect(folded[0]?.traceId).not.toBe(
      sent[0]?.options.auth.attributes.traceId
    );
  });

  it("a burst refused at the ceiling closes its trace too", async () => {
    state.composition = buildComposition({
      overrides: {
        "markets.in.status": "internal",
        "markets.in.spend": {
          ceilingMicros: 1,
          window: "day",
          degradeAt: 0.5,
          degradeRoutes: {},
          unknownCallMicros: 1,
        },
      },
      internalSubjects: `telegram:${String(person)}`,
    });
    await admitPerson(indiaNumber);
    const [row] = await testDb.select().from(channelOnboarding);
    const now = new Date();
    await testDb.insert(costSpendWindows).values({
      subjectRef: row?.handleHash ?? "",
      market: "in",
      windowStart: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
      ),
      knownMicros: 5,
    });
    await deliver(textUpdate("hello"));
    expect(sent).toEqual([]);
    const inbound = await testDb
      .select()
      .from(conversationMessages)
      .orderBy(asc(conversationMessages.id));
    const traceId = inbound.findLast(
      (message) => message.direction === "in"
    )?.traceId;
    const roots = await rootsOf(traceId ?? "");
    expect(roots).toHaveLength(1);
    expect(roots[0]?.attributes.stage).toBe("burst_without_turn");
  });
});

// Each starts with the way in, a bubble longer since wave 5 (the age question, OB5).
describe("what was said", { timeout: 15_000 }, () => {
  it("every send has a row with its trace, its provider id and a commitment, and no words", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    const turn = sent[0];
    const traceId = turn?.options.auth.attributes.traceId;
    await fire(
      "content.completed",
      completed(`hi ${planted.replied}`),
      contextOf(turn)
    );
    await flushed();
    const rows = await testDb
      .select()
      .from(deliveredMessages)
      .where(eq(deliveredMessages.traceId, traceId ?? ""));
    const said = rows.find((row) => row.kind === "say");
    expect(said).toMatchObject({
      channel: "telegram",
      adapter: "telegram",
      market: "us",
      outcome: "native",
    });
    expect(said?.providerMessageId).toBeTruthy();
    expect(said?.contentCommit).toMatch(/^[a-f0-9]{32}$/u);
    expect(said?.turnKey).toBe(turn?.options.auth.attributes.turnKey);
  });

  it("the steps of getting in, by the door, are on the record too", async () => {
    await deliver(textUpdate("/start", { fromId: person, chatId: person }));
    const { delivered } = await everyLedgerTable();
    // The disclosure and the ask are one message, the ask (OBM1); they were a tell and an ask.
    expect(delivered.map((row) => row.kind).toSorted()).toEqual(["ask"]);
    expect(delivered.every((row) => row.traceId !== null)).toBe(true);
  });

  it("a send a vendor refused is on the record as it went, with its code", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    const turn = sent[0];
    bot.script(
      "sendMessage",
      refusal(403, "Forbidden: bot was blocked by the user")
    );
    await fire("content.completed", completed("hi"), contextOf(turn));
    const { delivered, points, audit } = await everyLedgerTable();
    const said = delivered.find((row) => row.kind === "say");
    expect(said?.outcome).toBe("blocked");
    expect(said?.providerMessageId).toBeNull();
    const blocked = audit.filter((row) => row.type === "send.blocked");
    expect(blocked).toHaveLength(1);
    expect(blocked[0]?.traceId).toBe(turn?.options.auth.attributes.traceId);
    expect(inspect([delivered, audit], { depth: null })).not.toContain(
      "Forbidden"
    );
    expect(
      points.filter(
        (point) =>
          point.name === "channel.outcome" && point.labels.outcome === "blocked"
      )
    ).not.toHaveLength(0);
  });
});

// Each message through the Telegram adapter here waits out its real one-second gap per chat
// (`chatGapMs`), so a case that lets someone in and then writes takes 3.5 s to 4 s on a quiet machine,
// and lost the 5 s default under a full check's load (known-issues, the load rows). These state the
// time the describes above state (decision DTS3). No assertion changed.
const paced = { timeout: 15_000 };

describe("what it cost", paced, () => {
  it("a decision off the main loop lands on the right person, on the right trace", async () => {
    await admitPerson();
    await deliver(textUpdate("hello"));
    const traceId = sent[0]?.options.auth.attributes.traceId;
    const { cost } = await everyLedgerTable();
    const triage = cost.find((row) => row.route === "triage");
    expect(triage).toMatchObject({
      market: "us",
      adapter: "openai",
      model: "gpt-6-luna",
      traceId,
    });
    expect(triage?.subjectRef).toBe(
      sent[0]?.options.auth.attributes.subjectHash
    );
    expect(triage?.costMicros).toBeGreaterThan(0);
  });
});

describe("India's ceiling, the first market with one", paced, () => {
  // Opened at `internal`, where the founders' ceiling would apply (SC7), so the beta ceiling is
  // held where it is by an entry of its own: a spend someone set keeps what they set.
  // The founders' testing line is off here for the same reason, so these cases hear the line a
  // tester in India hears (TC1); the last case turns it on.
  const indiaOpen = {
    overrides: {
      "markets.in.status": "internal",
      "markets.in.spend.ceilingMicros": 250_000,
      "markets.in.features.testingSpendNotice": false,
    },
    internalSubjects: `telegram:${String(person)}`,
  };

  async function subjectOf() {
    const [row] = await testDb.select().from(channelOnboarding);
    return row?.handleHash ?? "";
  }

  async function spendTo(micros: number) {
    const now = new Date();
    await testDb
      .insert(costSpendWindows)
      .values({
        subjectRef: await subjectOf(),
        market: "in",
        windowStart: new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
        ),
        knownMicros: micros,
      })
      .onConflictDoUpdate({
        target: [
          costSpendWindows.subjectRef,
          costSpendWindows.market,
          costSpendWindows.windowStart,
        ],
        set: { knownMicros: micros },
      });
    // A new process, so nothing it cached before this speaks for it.
    state.composition = buildComposition(indiaOpen);
  }

  beforeEach(async () => {
    state.composition = buildComposition(indiaOpen);
    await admitPerson(indiaNumber);
    sent.length = 0;
    bot.reset();
    ai.requests.length = 0;
  });

  it("is in the config, with a day's window", () => {
    const spend = controlPlane.markets.in?.spend;
    expect(spend?.window).toBe("day");
    expect(spend?.ceilingMicros).toBeGreaterThan(0);
    expect(spend?.unknownCallMicros).toBeGreaterThan(0);
  });

  it("below it, a turn runs on its usual route", async () => {
    await deliver(textUpdate("hello"));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.spend).toBe("ok");
  });

  // Chat keeps its guarded route past the line since DEGRADE-ROUTE (decision SS4, amending AB2 and
  // H12); it was `memory`, which left 21 of 213 replies with no words where words were due.
  it("near it, chat keeps its guarded route, and a re-run with tools takes the cheaper one and does not climb back up", async () => {
    await spendTo(225_000);
    await deliver(textUpdate("hello"));
    const turn = sent[0];
    expect(turn?.options.auth.attributes.spend).toBe("degrade");
    const routing = await resolveTurnRouting({
      current: turn?.options.auth ?? null,
      initiator: null,
    });
    expect(routing.route).toBe("reply");
    expect(routing.toolsRoute).toBe("memory");
  });

  it("at it, one honest message, no model and no turn, and the next message hears nothing more", async () => {
    await spendTo(250_000);
    await deliver(textUpdate("hello"));
    expect(sent).toHaveLength(0);
    expect(
      ai.requests.filter((request) => request.path.endsWith("/responses"))
    ).toEqual([]);
    const said = bot.callsTo("sendMessage").map(textOf);
    expect(said.join(" ")).toContain("limit");
    expect(await metricsNamed("cost.ceiling_hits")).not.toHaveLength(0);

    bot.reset();
    await deliver(textUpdate("hello again"));
    expect(sent).toHaveLength(0);
    expect(bot.callsTo("sendMessage")).toEqual([]);
  });

  it("at it, promises nothing: no typing, no triage, and it says when it lifts", async () => {
    await spendTo(250_000);
    bot.reset();
    ai.requests.length = 0;
    await deliver(textUpdate("what's the weather in pune"));
    expect(bot.callsTo("sendChatAction")).toEqual([]);
    expect(ai.requests).toEqual([]);
    const [line] = bot.callsTo("sendMessage").map(textOf);
    expect(line).toContain("hit my limit");
    // A day's window ends at midnight in UTC, which is this on their clock in India.
    expect(line).toContain("5:30 am");
    expect(line).not.toContain("{{reset}}");
  });

  it("at the founders' testing cap, with its toggle on, says it is a testing cap that saves spend (TC1)", async () => {
    await spendTo(250_000);
    // After spendTo, which starts a new process with the testing line off: this one has it on,
    // as the founders' overlay leaves it at `internal` when nothing turns it off.
    const { "markets.in.features.testingSpendNotice": _off, ...rest } =
      indiaOpen.overrides;
    state.composition = buildComposition({ ...indiaOpen, overrides: rest });
    bot.reset();
    ai.requests.length = 0;
    await deliver(textUpdate("hello"));
    expect(ai.requests).toEqual([]);
    const [line] = bot.callsTo("sendMessage").map(textOf);
    expect(line).toContain("Testing spend cap reached");
    expect(line).toContain("5:30 am");
    expect(line).not.toContain("{{reset}}");
  });

  it("at it, a list can still react, and a thank-you is not told about any limit", async () => {
    await spendTo(250_000);
    bot.reset();
    await deliver(textUpdate("lol"));
    expect(bot.callsTo("setMessageReaction")).toHaveLength(1);
    expect(bot.callsTo("sendChatAction")).toEqual([]);
    expect(bot.callsTo("sendMessage")).toEqual([]);
  });

  it("at it, a death gets a short line every time, and it is not used up by the other one", async () => {
    await spendTo(250_000);
    bot.reset();
    await deliver(textUpdate("hello"));
    expect(bot.callsTo("sendMessage")).toHaveLength(1);
    bot.reset();
    await deliver(textUpdate("my grandma passed away this morning"));
    const [first] = bot.callsTo("sendMessage").map(textOf);
    expect(first).toContain("So sorry");
    expect(first).toContain("5:30 am");
    expect(bot.callsTo("sendChatAction")).toEqual([]);
    expect(bot.callsTo("setMessageReaction")).toEqual([]);
    bot.reset();
    await deliver(textUpdate("my dog died too"));
    expect(bot.callsTo("sendMessage").map(textOf).join(" ")).toContain(
      "So sorry"
    );
  });

  it("at it, what was said is on record for the next turn, as said quietly", async () => {
    await spendTo(250_000);
    await deliver(textUpdate("what's the weather in pune"));
    const rows = await testDb
      .select({ claimKey: conversationMessages.claimKey })
      .from(conversationMessages)
      .where(eq(conversationMessages.direction, "in"))
      .orderBy(asc(conversationMessages.id));
    expect(rows.at(-1)?.claimKey).toMatch(/^quiet-/u);
  });

  it("a turn that ran into it and the message after say it once between them", async () => {
    await deliver(textUpdate("hello"));
    const turn = sent[0];
    await spendTo(250_000);
    await testDb
      .update(conversationTurns)
      .set({ errorCode: "spend.ceiling" })
      .where(
        eq(
          conversationTurns.turnKey,
          turn?.options.auth.attributes.turnKey ?? ""
        )
      );
    bot.reset();
    await fire("turn.settled", turnSettled("failed"), contextOf(turn));
    await deliver(textUpdate("hello again"));
    expect(
      bot
        .callsTo("sendMessage")
        .filter((call) => textOf(call).includes("limit"))
    ).toHaveLength(1);
  });

  it("a model call that hits it mid-turn gets the same line when the turn settles", async () => {
    await deliver(textUpdate("hello"));
    const turn = sent[0];
    await spendTo(250_000);
    const stack = state.composition?.stackFor("in");
    await expect(
      stack?.search.search(
        { text: "anything" },
        {
          market: "in",
          signal: new AbortController().signal,
          correlationHash: turn?.options.auth.attributes.subjectHash,
        }
      )
    ).rejects.toMatchObject({ code: "spend.ceiling" });
    await testDb
      .update(conversationTurns)
      .set({ errorCode: "spend.ceiling" })
      .where(
        eq(
          conversationTurns.turnKey,
          turn?.options.auth.attributes.turnKey ?? ""
        )
      );
    bot.reset();
    await fire("turn.settled", turnSettled("failed"), contextOf(turn));
    expect(bot.callsTo("sendMessage").map(textOf).join(" ")).toContain("limit");
  });
});

function routeModelOf(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design.
  return model as RouteLanguageModel;
}

describe("a worker", () => {
  it("costs its parent's person, on its parent's trace, though nothing here holds a turn", async () => {
    const traceId = "b".repeat(32);
    const subject = "c".repeat(32);
    const model = guardedDefaultProvider.languageModel(
      logicalRouteId("browserWorker", "us", { subject, traceId })
    );
    ai.script({ kind: "text", text: "the page says hello" });
    const { stream } = await routeModelOf(model).doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    });
    await Array.fromAsync(stream);
    const { cost, spans } = await everyLedgerTable();
    expect(cost).toHaveLength(1);
    expect(cost[0]).toMatchObject({
      traceId,
      subjectRef: subject,
      market: "us",
      route: "browserWorker",
      adapter: "openai",
    });
    expect(cost[0]?.costMicros).toBeGreaterThan(0);
    expect(spans.map((span) => [span.name, span.traceId])).toEqual([
      ["model.call", traceId],
    ]);
    expect(spans[0]?.parentSpanId).toBe(rootSpanIdOf(traceId));
  });

  it("carries both, through the only thing a dynamic worker can hold", () => {
    const id = logicalRouteId("browserWorker", "us", {
      subject: "c".repeat(32),
      traceId: "b".repeat(32),
    });
    expect(parseLogicalRouteId(id)).toEqual({
      route: "browserWorker",
      market: "us",
      subject: "c".repeat(32),
      traceId: "b".repeat(32),
    });
  });
});

describe("a crisis referral", () => {
  it("is a count by state, a row with no one on it, and a legal counter", async () => {
    await recordCrisisReferral({
      market: "us",
      state: "US-CA",
      channel: "telegram",
    });
    await recordCrisisReferral({ market: "us", state: "CA" });
    await recordCrisisReferral({ market: "us" });
    const { crisis, audit, points } = await everyLedgerTable();
    expect(
      crisis
        .map(({ state: place, referrals }) => [place, referrals])
        .toSorted(([left], [right]) =>
          String(left).localeCompare(String(right))
        )
    ).toEqual([
      ["CA", 2],
      ["unknown", 1],
    ]);
    expect(audit.map((row) => row.type)).toEqual([
      "crisis.referral_issued",
      "crisis.referral_issued",
      "crisis.referral_issued",
    ]);
    expect(audit.every((row) => row.tier === "R60")).toBe(true);
    expect(audit.every((row) => row.subjectRef === null)).toBe(true);
    expect(
      audit
        .map((row) => String(row.subnational))
        .toSorted((left, right) => left.localeCompare(right))
    ).toEqual(["CA", "CA", "unknown"]);
    expect(
      points.filter((point) => point.name === "crisis.referral")
    ).toHaveLength(3);
  });

  it("goes out whatever the count does", async () => {
    const failing = vi.spyOn(testDb, "insert").mockImplementation(() => {
      throw new Error("The count is down.");
    });
    await expect(
      recordCrisisReferral({ market: "us" })
    ).resolves.toBeUndefined();
    failing.mockRestore();
    expect(logged.join("\n")).toContain("crisis referral count");
  });
});

describe("the head of a chain", paced, () => {
  it("moves with every row a path writes", async () => {
    await admitPerson();
    const heads = await testDb.select().from(auditChainHeads);
    const rows = await testDb.select().from(auditEvents);
    for (const head of heads) {
      expect(rows.filter((row) => row.chainId === head.chainId).length).toBe(
        head.headSeq
      );
    }
  });
});
