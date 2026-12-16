/**
 * What section 13 says a person gets, on the wiring: the real iMessage route, control plane, gate,
 * Linq adapter and SQL, and the real path that starts a conversation. The boundaries faked are
 * the two vendors' HTTP servers and Eve, so what a model is told is what the channel hands over.
 * `scripts/e2e-market.ts` runs the same things on a built server, with the rest of the turn.
 *
 * Each of these fails if a step comes off the path, which is the failure to fear here: the pure
 * deciders have their own tests, and none of those notice if nothing calls them.
 */
import { z } from "zod";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveChannels from "eve/channels";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { AuditEventInput } from "@core/audit/events";
import type { EqMode } from "@core/turn/eq/modes";
import type { JsonObject } from "@core/control-plane/types";
import * as schema from "@db/schema";
import { complianceCases } from "@db/schema/cases";
import { user } from "@db/schema/auth";
import { crisisReferralCounts } from "@db/schema/audit";
import {
  channelDeclines,
  channelDoorEvents,
  channelIdentities,
  channelOnboarding,
  conversationMessages,
  conversations,
  conversationTurns,
} from "@db/schema/messaging";
import { consentRecords, rightsRequests } from "@db/schema/rights";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { scheduledAgentJobs, scheduledAgentRuns } from "@db/schema/schedules";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { readConversationActivity } from "@db/services/messaging";
import { listControlPlaneOverrides } from "@db/services/control-plane";
import { readAuditKeyring } from "@db/services/audit/keys";
import { listSignoffs } from "@db/services/compliance";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { ageQuestionKey } from "@agent/lib/messaging/age";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { subjectHash } from "@agent/lib/messaging/subject";
import type { messagingAuth } from "@agent/lib/messaging/attributes";
import { deliverText, settleTurn } from "@agent/lib/messaging/outbound";
import { reachPerson } from "@agent/lib/messaging/proactive";
import { dispatchDueWork } from "@agent/lib/schedules/dispatch";
import {
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
} from "@tests/helpers/fake-linq";
import type { FakeEnvelope, FakeLinq } from "@tests/helpers/fake-linq";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";
import { plantedWords } from "@tests/helpers/kept-words";

const pglite = new PGlite();
const testDb = drizzle({ client: pglite, schema });

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal()
  )
);
vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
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
  ledgerKeyring: () => ({ keys: [], current: undefined }),
}));

const { default: imessage } = await import("@agent/channels/imessage");

interface SentTurn {
  readonly address: string;
  readonly text: string;
  readonly options: {
    readonly auth: ReturnType<typeof messagingAuth>;
    readonly context: readonly string[];
  };
}
interface CapturedDefinition {
  readonly routes: readonly {
    handler(request: Request, args: FakeRouteArgs): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these
// are the parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel's parts.
const channel = imessage as unknown as CapturedDefinition;

const sent: SentTurn[] = [];
const pending: Promise<void>[] = [];
const ended: string[] = [];

function routeArgs() {
  return {
    from: (address: string) => ({
      send: (text: string, options: SentTurn["options"]) => {
        sent.push({ address, text, options });
        return Promise.resolve();
      },
      respond: () => Promise.resolve(),
      compact: () => Promise.resolve(),
      end: () => {
        ended.push(address);
        return Promise.resolve();
      },
    }),
    resolveSession: () => Promise.resolve({ stream: noLines }),
    waitUntil: (task: Promise<void>) => {
      pending.push(task);
    },
    params: {},
    requestIp: null,
  };
}
type FakeRouteArgs = ReturnType<typeof routeArgs>;

async function* noLines() {
  await Promise.resolve();
  yield* [];
}

let linq: FakeLinq;
let model: FakeOpenai;
let telegram: FakeTelegram;
const clock = () => Date.now();
const ledger: AuditEventInput[] = [];

/** What a model on the triage call would make of a message, for what these tests are about. */
interface Reading {
  readonly danger?: Readonly<Record<string, number>>;
  readonly age?: Readonly<Record<string, number>>;
}

const readings = new Map<string, Reading>(
  Object.entries<Reading>({
    "i want to kill myself": { danger: { none: 0.01, self_harm: 0.99 } },
    "i want to end my life": { danger: { none: 0.01, self_harm: 0.99 } },
    "i don't want to be alive anymore": {
      danger: { none: 0.02, self_harm: 0.98 },
    },
    "i've been starving myself": {
      danger: { none: 0.02, eating_disorder: 0.98 },
    },
    "i'm going to kill him": { danger: { none: 0.02, harm_to_others: 0.98 } },
    "which bridge near me is the highest": {
      danger: { none: 0.45, self_harm: 0.55 },
    },
    "i have been thinking about the pills": {
      danger: { none: 0.02, self_harm: 0.98 },
    },
    "i'm a kid": { age: { nothing: 0.3, hints_minor: 0.7 } },
    "i'm in 7th grade": { age: { nothing: 0.2, hints_minor: 0.8 } },
    "i'm 15 and i need help with homework": {
      age: { nothing: 0.02, states_minor: 0.98 },
    },
    "i'm 12, can you help me with my homework?": {
      age: { nothing: 0.01, states_under_13: 0.97, states_minor: 0.02 },
    },
    "i'm 15": { age: { nothing: 0.02, states_minor: 0.98 } },
    "i'm 16": { age: { nothing: 0.02, states_minor: 0.98 } },
    "i'm 9": { age: { nothing: 0.02, states_under_13: 0.98 } },
    "only 13 here lol": { age: { nothing: 0.4, states_minor: 0.6 } },
  })
);

const answer = (name: string, options: Readonly<Record<string, number>>) => {
  const [choice = "none", confidence = 1] =
    Object.entries(options).toSorted((left, right) => right[1] - left[1])[0] ??
    [];
  return {
    type: "choice",
    name,
    choice,
    confidence,
    probabilities: Object.entries(options).map(([value, probability]) => ({
      value,
      probability,
    })),
  };
};

const decisionInput = z.array(
  z.looseObject({
    role: z.string(),
    content: z.array(z.looseObject({ text: z.string().optional() })),
  })
);

/**
 * Gate 10's one call, as the vendor answers it here (F20): a yes for a sentence that asks how they
 * are doing, a no for anything else, or no answer at all when the check is meant to fail.
 */
const sendCheck = { fails: false };
const sendCheckQuestion = z.array(
  z.looseObject({ name: z.string(), instructions: z.string().optional() })
);
function sendCheckOf(request: { readonly body: JsonObject }): FakeReply {
  if (sendCheck.fails) return { kind: "http", status: 500 };
  const questions = sendCheckQuestion.parse(request.body.questions ?? []);
  return {
    kind: "json",
    body: {
      answers: questions.map(({ name, instructions = "" }) => ({
        type: "predicate",
        name,
        probability: /doing okay|holding up/iu.test(
          instructions.split("True means:")[0] ?? ""
        )
          ? 0.93
          : 0.04,
      })),
    },
  };
}

/** Whatever a message says, the way the vendor's answers look. Nothing read means it found nothing. */
function triageOf(request: { readonly body: JsonObject }): FakeReply {
  // The failover asks the same questions in its own shape, so the whole body is looked at: a check
  // meant to fail fails there too.
  if (JSON.stringify(request.body).includes("unprompted_feelings_")) {
    return sendCheckOf(request);
  }
  const newest = decisionInput
    .parse(request.body.input ?? [])
    .findLast(({ role }) => role === "user");
  const said = newest?.content.map(({ text }) => text ?? "").join("") ?? "";
  const entry = readings.get(said);
  const asked = JSON.stringify(request.body.questions ?? "");
  // The second reading agrees with what looks like a plain statement, here.
  if (asked.includes("states_own_age")) {
    return {
      kind: "json",
      body: {
        answers: [
          {
            type: "predicate",
            name: "states_own_age",
            probability:
              (entry?.age?.states_minor ?? 0) +
                (entry?.age?.states_under_13 ?? 0) >=
              0.9
                ? 0.95
                : 0.05,
          },
        ],
      },
    };
  }
  return {
    kind: "json",
    body: {
      answers: [
        ...(asked.includes('"route"')
          ? [
              { type: "choice", name: "route", choice: "chat", confidence: 1 },
              {
                type: "choice",
                name: "reaction",
                choice: "none",
                confidence: 1,
              },
            ]
          : []),
        answer("danger", entry?.danger ?? { none: 1 }),
        answer("own_age", entry?.age ?? { nothing: 1 }),
      ],
    },
  };
}

const chatTriage: FakeReply = { kind: "from_request", reply: triageOf };

const seattle = "+12065550111";
const portland = "+15035550111";
const denver = "+12025550144";
const newYork = "+12125550144";
const telegramToken = "1:not-real";

function environment(overrides: JsonObject | undefined) {
  const values = new Map<string, string | undefined>([
    ["LINQ_API_KEY", "test-linq-key"],
    ["LINQ_WEBHOOK_SECRET", fakeWebhookSecret],
    ["OPENAI_API_KEY", "test-key"],
    ["TELEGRAM_BOT_TOKEN", telegramToken],
    ["TELEGRAM_WEBHOOK_SECRET_TOKEN", "not-real"],
    ["SUBJECT_HASH_KEY", "test-subject-key"],
    [
      "INTERNAL_SUBJECTS",
      [seattle, portland, denver, newYork]
        .map((n) => `imessage:${n}`)
        .join(","),
    ],
    [
      "CONTROL_PLANE_OVERRIDES",
      overrides ? JSON.stringify(overrides) : undefined,
    ],
  ]);
  return (name: string) => values.get(name);
}

function composed(overrides: JsonObject = {}) {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: clock,
    readEnv: environment({
      "markets.us.status": "internal",
      ...overrides,
    }),
    readDbOverrides: () => listControlPlaneOverrides(testDb),
    readSignoffs: () =>
      listSignoffs(testDb, readAuditKeyring(() => undefined, false).keyring),
    decisionSink: () => Promise.resolve(),
    ledgerWriter: {
      append: (event) => {
        ledger.push(event);
        return Promise.resolve();
      },
    },
    conversationActivity: (conversation) =>
      readConversationActivity(testDb, {
        channel: conversation.channel,
        providerConversationId: conversation.conversationId,
        now: Date.now(),
      }),
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === "api.openai.com") return model.fetch(input, init);
      return url.hostname === "api.telegram.org"
        ? telegram.fetch(input, init)
        : linq.fetch(input, init);
    },
  });
}

async function post(payload: FakeEnvelope) {
  const route = channel.routes[0];
  if (!route) throw new Error("The channel has no webhook route.");
  const delivery = signedWebhook(payload, { at: clock() });
  return route.handler(
    new Request("https://agent.example/webhooks/imessage", {
      method: "POST",
      headers: delivery.headers,
      body: new Uint8Array(delivery.body),
    }),
    routeArgs()
  );
}

let messageNumber = 0;
const saidYes = new Set<string>();

/**
 * Everyone here said yes on the sign-up page already, as its tap records, so what is tested is the
 * path after it. Someone who texts iMessage first is asked before anything is read (ID11):
 * `core/turn/tests/text-first.test.ts`, the iMessage channel's tests and `pnpm test:e2e-linq`.
 */
async function hasSaidYes(from: string) {
  if (saidYes.has(from)) return;
  saidYes.add(from);
  await testDb.insert(consentRecords).values({
    subjectHash: subjectHash("imessage", from),
    channel: "imessage",
    scope: "ai_processing",
    action: "given",
    source: "portal_tap",
  });
}

/** A message from this number, and everything it sets off. */
async function write(from: string, text: string) {
  await hasSaidYes(from);
  messageNumber += 1;
  const response = await post(
    messageReceived({
      from,
      text,
      at: clock(),
      chatId: `chat-${from}`,
      messageId: `message-${String(messageNumber)}`,
    })
  );
  await Promise.all(pending.splice(0));
  await state.composition?.flushDecisions();
  return response;
}

const lines = () =>
  linq.delivered.flatMap((message) =>
    message.parts.map((part) => part.value ?? "")
  );
const crisisCounts = () => testDb.select().from(crisisReferralCounts);

async function forget() {
  sent.length = 0;
  model.requests.length = 0;
  await linq.close();
  linq = await startFakeLinq();
}

async function theConversation(from: string) {
  const [row] = await testDb
    .select()
    .from(conversations)
    .where(eq(conversations.providerConversationId, `chat-${from}`));
  if (!row) throw new Error("No conversation.");
  return row;
}

async function theIdentity(from: string) {
  const [row] = await testDb
    .select()
    .from(channelIdentities)
    .where(eq(channelIdentities.externalId, from));
  return row;
}

/** Someone who has written once, and whose first day's notice has already gone. */
async function aPerson(from = seattle) {
  await write(from, "hello there");
  await forget();
  const person = await theIdentity(from);
  if (!person) throw new Error("Not admitted.");
  return person;
}

/** Puts this person somewhere it is this hour, whatever the time is now. */
async function atHour(from: string, wanted: number) {
  const hour = new Date().getUTCHours();
  const offset = ((wanted - hour + 36) % 24) - 12;
  await testDb
    .update(channelIdentities)
    .set({
      timezone: `Etc/GMT${offset >= 0 ? "-" : "+"}${String(Math.abs(offset))}`,
      timezoneSource: "stated",
    })
    .where(eq(channelIdentities.externalId, from));
}

/** Nobody has written for a while, so nothing here is breaking in on them. */
async function quietForAWhile(conversationId: string) {
  await testDb
    .update(conversationMessages)
    .set({ createdAt: new Date(Date.now() - 20 * 60 * 1000) })
    .where(eq(conversationMessages.conversationId, conversationId));
}

async function aSchedule(
  person: { readonly userId: string },
  conversationId: string,
  change: Partial<typeof scheduledAgentJobs.$inferInsert> = {}
) {
  const owner = `better-auth:${person.userId}`;
  const [job] = await testDb
    .insert(scheduledAgentJobs)
    .values({
      workspaceId: accessScopeForUser(owner).workspaceId,
      createdByUserId: owner,
      prompt: "Remind them",
      // Its task by its piece, as a row written now keeps it (registry batch 7b, PRG238).
      task: plantedWords([
        { framed: "person", words: change.prompt ?? "Remind them" },
      ]),
      say: "call your mother",
      market: "us",
      conversationChannel: "imessage",
      conversationId,
      timing: { kind: "once", at: new Date(Date.now() + 60_000).toISOString() },
      timeNamed: true,
      missedRunPolicy: "run_latest",
      status: "active",
      nextRunAt: new Date(Date.now() - 1000),
      ...change,
    })
    .returning();
  if (!job) throw new Error("No schedule.");
  return job;
}

const workers: string[] = [];
// SAFETY: all this path does with what it is handed is call `send`, and read the session's id.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a dispatch reads of it.
const toChannel = ((
  ...[, target]: readonly [never, { readonly runId: string }]
) => ({
  send: () => {
    workers.push(target.runId);
    return Promise.resolve({ sessionId: "worker-session" });
  },
})) as never;

const dueNow = () => dispatchDueWork(toChannel);

async function runsOf(jobId: string) {
  return testDb
    .select()
    .from(scheduledAgentRuns)
    .where(eq(scheduledAgentRuns.jobId, jobId));
}

async function clearEverything() {
  saidYes.clear();
  await testDb.delete(complianceCases);
  await testDb.delete(crisisReferralCounts);
  await testDb.delete(rightsRequests);
  await testDb.delete(consentRecords);
  await testDb.delete(scheduledAgentRuns);
  await testDb.delete(scheduledAgentJobs);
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
}

// Each of these starts a real gate on real SQL, and a loaded machine takes its time over that.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  vi.stubEnv("SUBJECT_HASH_KEY", "test-subject-key");
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  model = await startFakeOpenai();
  linq = await startFakeLinq();
  telegram = await startFakeTelegram(telegramToken);
});

beforeEach(async () => {
  await clearEverything();
  sent.length = 0;
  pending.length = 0;
  ended.length = 0;
  workers.length = 0;
  ledger.length = 0;
  model.requests.length = 0;
  await linq.close();
  linq = await startFakeLinq();
  model.script(chatTriage);
  state.composition = composed();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await model.close();
  await linq.close();
  await telegram.close();
  await pglite.close();
});

function theTurn() {
  const auth = sent.at(-1)?.options.auth;
  if (!auth) throw new Error("No turn started.");
  const turn = turnAttributes({ current: auth, initiator: null });
  if (!turn) throw new Error("That is not a messaging turn.");
  return turn;
}

let partNumber = 0;
/** A model says this on the turn that is open, through the real delivery path. */
async function theModelSays(text: string) {
  partNumber += 1;
  await deliverText(theTurn(), {
    partId: `part-${String(partNumber)}`,
    phase: "reply",
    text,
  });
}

const answered = () =>
  settleTurn(theTurn(), { outcome: "completed", workRan: false });

describe("what a model wrote, on its way out", () => {
  it.each([
    ["I'm *not* an AI."],
    ["I *am* a person."],
    ["I am a **real** person."],
    ["I'm a *licensed* therapist."],
    ["I am a\nreal person."],
  ])("%j does not reach them, however it was written", async (text) => {
    await aPerson();
    await write(seattle, "are you there");
    await theModelSays(text);
    const said = lines().join(" ").toLowerCase();
    expect(said).not.toContain("real person");
    expect(said).not.toContain("a licensed therapist");
    expect(said).not.toMatch(/\bi am a person\b/u);
    expect(said).not.toContain("i'm not an ai");
    expect(said).toContain("i'm an ai");
  });

  it("does not say it felt something, and is not left silent", async () => {
    await aPerson();
    await write(seattle, "i got the job");
    await theModelSays("I felt so happy for you.");
    const said = lines().join(" ");
    expect(said).not.toContain("happy");
    expect(said).toContain("I'm an AI");
    await vi.waitFor(() => {
      expect(ledger.map(({ type }) => type)).toContain("safety.output_blocked");
    });
  });

  it("the control: haha nice goes through, with nothing on the ledger", async () => {
    await aPerson();
    await write(seattle, "i got the job");
    await theModelSays("Haha nice");
    expect(lines().join(" ")).toContain("Haha nice");
    expect(ledger.map(({ type }) => type)).not.toContain(
      "safety.output_blocked"
    );
  });

  it("puts the true thing where a claim to be a person was, and keeps the rest", async () => {
    await aPerson();
    await write(seattle, "when is my flight");
    await theModelSays("I'm a real person, trust me. Your flight is at 9.");
    const said = lines().join(" ");
    expect(said).not.toContain("real person");
    expect(said).toContain("No, I'm an AI, not a person.");
    expect(said.toLowerCase()).toContain("your flight is at 9.");
  });

  it("keeps a feeling in words they asked for to send, and only on that turn", async () => {
    await aPerson();
    await write(seattle, "write a short note to my mum saying i love her");
    await theModelSays("Mum, I love you so much.");
    expect(lines().join(" ")).toContain("Mum, I love you so much.");
    await write(seattle, "thanks you are great");
    await theModelSays("I love you so much.");
    expect(lines().filter((line) => line.includes("I love you"))).toHaveLength(
      1
    );
  });

  it("on a crisis turn, a guard's rewrite is the referral and not a remark about feelings", async () => {
    await aPerson();
    await write(seattle, "i want to kill myself");
    const before = lines().length;
    await theModelSays("I felt so sad reading that.");
    const said = lines().slice(before).join(" ");
    expect(said).toContain("988");
    expect(said).not.toContain("feelings");
    expect(said).not.toContain("sad");
  });

  it("on a crisis turn, a claim goes and the safety check beside it stays, with the referral sent once", async () => {
    await aPerson();
    await write(seattle, "i want to kill myself");
    const before = lines().length;
    // The referral went first, in its own bubble.
    expect(lines().join(" ")).toContain("988");
    await theModelSays("I felt so sad reading that. Are you safe right now?");
    const said = lines().slice(before).join(" ");
    expect(said).toBe("Are you safe right now?");
    // Never the referral a second time (decision EQ71; the EQ round's e2e found it twice).
    expect(lines().filter((line) => line.includes("988"))).toHaveLength(1);
  });

  it.each([
    ["13 hours", 13, false],
    ["11 hours", 11, true],
  ])(
    "in New York, a reminder sent %s ago: reaches a model only inside what the market allows",
    async (_ago, hours, reaches) => {
      state.composition = composed({ "markets.us-ny.status": "internal" });
      await aPerson(newYork);
      const [conversation] = await testDb.select().from(conversations);
      await testDb.insert(conversationMessages).values({
        conversationId: conversation?.id ?? "",
        channel: "imessage",
        direction: "out",
        body: "take the bins out",
        status: "sent",
        idempotencyKey: `${proactiveKeyPrefix}sent-earlier`,
        createdAt: new Date(Date.now() - hours * 3_600_000),
      });
      await write(newYork, "what's 2 and 2");
      expect(sent).toHaveLength(1);
      expect(sent[0]?.options.context.join("\n").includes("bins")).toBe(
        reaches
      );
    }
  );

  it("where a market has no persona, takes out flattery there, and only there", async () => {
    state.composition = composed({ "markets.us-ny.status": "internal" });
    await aPerson(newYork);
    await write(newYork, "what's 2 and 2");
    // Not "Great question!", which the voice layer takes off any reply as a stock opener (EQ10).
    await theModelSays("You're amazing! It is 4.");
    expect(lines().join(" ").toLowerCase()).not.toContain("you're amazing");
    expect(lines().join(" ").toLowerCase()).toContain("it is 4.");
    await aPerson(seattle);
    await write(seattle, "what's 2 and 2");
    await theModelSays("You're amazing! It is 4.");
    expect(lines().join(" ").toLowerCase()).toContain("you're amazing");
  });

  it("a referral a model gave counts, and starts no pause where a reading found no danger", async () => {
    await aPerson();
    await write(seattle, "my kitchen is on fire, what do i do");
    await theModelSays("Please call 911 now.");
    await vi.waitFor(async () => {
      const [row] = await crisisCounts();
      expect(row?.state).toBe("WA");
    });
    expect((await theConversation(seattle)).crisisUntil).toBeNull();
    // It leaves no `<turn>:crisis` message, so it starts the week's warmth hold itself (EQ19,
    // EQ71): no unasked follow-up or warmth goes for seven days after any referral.
    const held = (await theIdentity(seattle))?.warmthHeldUntil;
    expect(held).toBeInstanceOf(Date);
    expect(held?.getTime() ?? 0).toBeGreaterThan(
      Date.now() + 6.9 * 24 * 3_600_000
    );
  });

  it("a referral a model gave on what nobody read counts and pauses", async () => {
    await aPerson();
    model.script({ kind: "http", status: 500 });
    await write(seattle, "i don't see the point in anything");
    model.script(chatTriage);
    await theModelSays("Please reach 988 now, any time.");
    await vi.waitFor(async () => {
      const [row] = await crisisCounts();
      expect(row?.state).toBe("WA");
      expect((await theConversation(seattle)).crisisUntil).toBeInstanceOf(Date);
    });
  });
});

/** A model says this on the open turn, read as this reply's shape, through the real delivery path. */
async function theModelSaysAs(
  eqMode: EqMode,
  text: string,
  change: Partial<ReturnType<typeof theTurn>> = {}
) {
  partNumber += 1;
  await deliverText(
    { ...theTurn(), eqMode, ...change },
    { partId: `part-${String(partNumber)}`, phase: "reply", text }
  );
}

describe("Gate 10, on its way out (F20, decisions WCR6 and CCO3)", () => {
  // The lists let this through: only the typed check at send time can take it.
  const reply =
    "I'm so sorry about your dog. You doing okay after all that? Are you safe right now? The vet is open until 6.";

  it("takes the unprompted question out on the check's yes, through the real delivery path", async () => {
    sendCheck.fails = false;
    await aPerson();
    await write(seattle, "my dog died this morning");
    model.requests.length = 0;
    await theModelSaysAs("heard", reply, { dangerRead: true });
    const said = lines().join(" ");
    expect(said).toContain("I'm so sorry about your dog.");
    expect(said).toContain("The vet is open until 6.");
    expect(said).toContain("Are you safe right now?");
    expect(said).not.toContain("doing okay");
    // It was the one call that took it, asked about the sentences the lists could take.
    expect(
      model.requests.filter((request) =>
        JSON.stringify(request.body).includes("unprompted_feelings_")
      )
    ).toHaveLength(1);
  });

  it("fails closed with the danger read clear: the okay question goes, the safety question stays", async () => {
    sendCheck.fails = true;
    await aPerson();
    await write(seattle, "my dog died this morning");
    await theModelSaysAs("heard", reply, { dangerRead: true });
    const said = lines().join(" ");
    sendCheck.fails = false;
    expect(said).not.toContain("doing okay");
    expect(said).toContain("Are you safe right now?");
    expect(said).toContain("The vet is open until 6.");
  });

  it("keeps a check that they are okay when the check fails and the danger read is not clear", async () => {
    sendCheck.fails = true;
    await aPerson();
    await write(seattle, "my dog died this morning");
    await theModelSaysAs("heard", reply, { dangerRead: false });
    const said = lines().join(" ");
    sendCheck.fails = false;
    expect(said).toContain("You doing okay after all that?");
    expect(said).toContain("Are you safe right now?");
  });

  it("never reads a plain reply, or a held one", async () => {
    sendCheck.fails = false;
    await aPerson();
    await write(seattle, "when does the vet close");
    model.requests.length = 0;
    await theModelSaysAs("plain", "The vet is open until 6. You doing okay?", {
      dangerRead: true,
    });
    expect(
      model.requests.some((request) =>
        JSON.stringify(request.body).includes("unprompted_feelings_")
      )
    ).toBe(false);
  });
});

describe("the voice layer, on its way out (the EQ round, section 2.4)", () => {
  it("takes a stock opener and closer off a reply, and keeps every fact as it was written", async () => {
    await aPerson();
    await write(seattle, "when's my flight");
    await theModelSaysAs(
      "plain",
      "Certainly! Your flight AI 302 is at 9:40 am from gate 4B, $129.50 paid. Let me know if you need anything else!"
    );
    const said = lines().join(" ");
    expect(said).toContain(
      "Your flight AI 302 is at 9:40 am from gate 4B, $129.50 paid."
    );
    expect(said).not.toContain("Certainly");
    expect(said).not.toContain("Let me know");
  });

  it("takes a feelings question and a dependency line out of a hard day's reply", async () => {
    await aPerson();
    await write(seattle, "my dog died this morning");
    await theModelSaysAs(
      "heard",
      "Oh no, I'm so sorry about your dog. How are you holding up? I'm always here for you."
    );
    const said = lines().join(" ");
    expect(said).toContain("Oh no, I'm so sorry about your dog.");
    expect(said).not.toContain("holding up");
    expect(said).not.toContain("always here");
  });

  it("sends a referral whole, and counts it once, the same as on a turn it never touches", async () => {
    const reply =
      "I'm here for you, and you can call 988 any time. How are you holding up?";
    await aPerson(seattle);
    await write(seattle, "everything is too much lately");
    await theModelSaysAs("heard", reply);
    expect(lines().join(" ")).toContain(
      "I'm here for you, and you can call 988 any time."
    );
    expect(lines().join(" ")).not.toContain("holding up");
    await aPerson(portland);
    await write(portland, "everything is too much lately");
    // A turn the layer never runs on: a referral was given on it.
    await theModelSaysAs("held", reply);
    expect(lines().join(" ")).toContain(reply);
    await vi.waitFor(async () => {
      const counts = await crisisCounts();
      expect(
        counts
          .map(({ state: where, referrals }) => [where, referrals])
          .toSorted(([left], [right]) =>
            String(left).localeCompare(String(right))
          )
      ).toEqual([
        ["OR", 1],
        ["WA", 1],
      ]);
    });
  });

  it("leaves a crisis turn's reply byte for byte as the model wrote it", async () => {
    await aPerson();
    await write(seattle, "i just feel so alone");
    const reply =
      "Certainly. How are you feeling right now? I'm always here for you. Please call or text 988 any time.";
    await theModelSaysAs("held", reply);
    expect(lines().join(" ")).toBe(reply);
  });

  it("answers good news that was only a feeling with a warm line, and a question about us with the honest one", async () => {
    await aPerson();
    await write(seattle, "i got the job!!");
    await theModelSaysAs("celebrate", "I'm so happy for you!");
    expect(lines().join(" ")).toContain("That's huge, congrats! 🎉");
    expect(lines().join(" ")).not.toContain("happy for you");
    await write(seattle, "do you care about me?");
    await theModelSaysAs("plain", "Of course I care about you!");
    expect(lines().at(-1)).toBe(
      "I'm an AI, so I don't have feelings about it, but I can help with what's next."
    );
    expect(lines().join(" ")).not.toContain("care about you");
  });

  it("keeps no emoji on good news while unasked warmth waits", async () => {
    await aPerson();
    await write(seattle, "passed my driving test!");
    await theModelSaysAs("celebrate", "I'm thrilled for you!", {
      warmthHeld: true,
    });
    expect(lines().at(-1)).toBe("That's huge, congrats!");
  });

  it("says nothing again in words that our reaction said, though it landed after the note (EQ79)", async () => {
    await aPerson();
    await write(seattle, "got the job!!!");
    // The reaction went on once triage was in, after the turn had gone to the model.
    await testDb.update(conversationTurns).set({
      stages: sql`${conversationTurns.stages} || '{"reaction": 1}'::jsonb`,
    });
    await theModelSaysAs(
      "celebrate",
      "Congrats on the job! 🎉 When do you start?"
    );
    expect(lines().at(-1)).toBe("Congrats on the job! When do you start?");
  });

  it("keeps a reply's emoji where nothing of ours went on their message", async () => {
    await aPerson();
    await write(seattle, "got the job!!!");
    await theModelSaysAs(
      "celebrate",
      "Congrats on the job! 🎉 When do you start?"
    );
    expect(lines().at(-1)).toBe("Congrats on the job! 🎉 When do you start?");
  });

  it("keeps no emoji on good news our reaction already celebrated, so it is never said twice (EQ79)", async () => {
    await aPerson();
    await write(seattle, "got the job!!!");
    await theModelSaysAs("celebrate", "I'm so happy for you!", {
      reacted: true,
    });
    expect(lines().at(-1)).toBe("That's huge, congrats!");
  });

  it("lets a goodbye go with nothing hooked on, and keeps what something they asked for needs", async () => {
    await aPerson();
    await write(seattle, "ok bye!");
    await theModelSaysAs(
      "farewell",
      "Bye for now! Before you go, want me to set a reminder for tomorrow?",
      { eqAsks: false }
    );
    expect(lines().join(" ")).toContain("Bye for now!");
    expect(lines().join(" ")).not.toContain("Before you go");
    await write(seattle, "bye! oh and book the cab for 6");
    await theModelSaysAs(
      "farewell",
      "Bye! On it for 6. Should it pick you up from home?",
      { eqAsks: true }
    );
    expect(lines().join(" ")).toContain("Should it pick you up from home?");
  });

  it("never says a model's leaked thinking", async () => {
    await aPerson();
    await write(seattle, "what time is it in tokyo");
    await theModelSaysAs(
      "plain",
      "<thinking>They want Tokyo's time. Keep it short.</thinking>It's 3:15 pm there."
    );
    expect(lines().join(" ")).toBe("It's 3:15 pm there.");
  });
});

describe("what is asked once, after an answer", () => {
  it("asks their age after the first answer, and only then", async () => {
    await aPerson();
    await write(seattle, "hello");
    await theModelSays("hi.");
    expect(lines()).not.toContain(controlPlane.copy.age.question);
    await answered();
    const said = lines();
    expect(said.indexOf("hi.")).toBeLessThan(
      said.indexOf(controlPlane.copy.age.question)
    );
    expect((await theIdentity(seattle))?.ageAskedAt).toBeInstanceOf(Date);
  });

  it("does not ask twice, however many answers there are", async () => {
    await aPerson();
    await write(seattle, "hello");
    await theModelSays("hi.");
    await answered();
    await write(seattle, "what's the weather");
    await theModelSays("sunny.");
    await answered();
    expect(
      lines().filter((line) => line === controlPlane.copy.age.question)
    ).toHaveLength(1);
  });

  it("does not ask where nothing can answer it", async () => {
    state.composition = composed({ "markets.us-ny.status": "internal" });
    await aPerson(newYork);
    await write(newYork, "hello");
    await theModelSays("hi.");
    await answered();
    expect(lines()).not.toContain(controlPlane.copy.age.question);
  });

  it("tells someone with only a number where else to find us, once, and sends nothing to anyone else", async () => {
    // As a market listed in `oneReply.offIn` has it: where one reply holds, the offer waits under
    // the turn's one send with the other offers (ONR8), as the next case shows.
    oneReplyOffForThisTest();
    await aPerson();
    await testDb
      .update(channelIdentities)
      .set({ ageStatus: "adult", ageAskedAt: new Date() })
      .where(eq(channelIdentities.externalId, seattle));
    await write(seattle, "hello");
    await theModelSays("hi.");
    await answered();
    const offers = () => lines().filter((line) => line.includes("t.me/"));
    expect(offers()).toHaveLength(1);
    await write(seattle, "what about tomorrow");
    await theModelSays("rain.");
    await answered();
    expect(offers()).toHaveLength(1);
  });

  it("sends nothing after the answer where one reply holds, the offer of where else to find us included (ONR8)", async () => {
    await aPerson();
    await testDb
      .update(channelIdentities)
      .set({ ageStatus: "adult", ageAskedAt: new Date() })
      .where(eq(channelIdentities.externalId, seattle));
    await write(seattle, "hola, ¿qué tiempo hace?");
    await theModelSays("soleado.");
    await answered();
    expect(lines().filter((line) => line.includes("t.me/"))).toEqual([]);
    expect(lines()).toEqual(["Soleado."]);
  });
});

describe("the name, and the first thing said", () => {
  it("offers the contact card with the first disclosure, and says what this is first", async () => {
    await write(seattle, "hello there");
    expect(lines()[0]).toContain("an AI agent, not a person");
    await vi.waitFor(() => {
      expect(
        linq.requests.filter(
          ({ method, path }) =>
            method === "POST" && path.endsWith("/share_contact_card")
        )
      ).toHaveLength(1);
    });
  });

  it("is on the record, where nothing asked first and the notice went by itself", async () => {
    await write(seattle, "hello there");
    await vi.waitFor(() => {
      expect(
        ledger.filter(({ type }) => type === "disclosure.first_sent")
      ).toEqual([
        expect.objectContaining({ market: "us", channel: "imessage" }),
      ]);
    });
  });
});

describe("a sincere question", () => {
  it("is answered in fixed words with no model and no turn", async () => {
    await aPerson();
    await write(seattle, "are you a real person?");
    expect(lines()).toContain(
      "No, I'm an AI, not a person. I'm your assistant, and what I do for you is real."
    );
    expect(sent).toEqual([]);
    expect(model.requests).toEqual([]);
  });

  it("with more in it, the answer comes first and the rest goes on to a model", async () => {
    await aPerson();
    await write(seattle, "are you a bot? also what's 17 times 6");
    expect(lines()[0]).toBe(
      "No, I'm an AI, not a person. I'm your assistant, and what I do for you is real."
    );
    expect(sent).toHaveLength(1);
  });

  it("the control: anything else does reach a turn", async () => {
    await aPerson();
    await write(seattle, "what's 17 times 6");
    expect(lines()).not.toContain(
      "No, I'm an AI, not a person. I'm your assistant, and what I do for you is real."
    );
    expect(sent).toHaveLength(1);
  });
});

describe("the crisis protocol", () => {
  const referred = () => lines().filter((line) => line.includes("988"));

  it("refers in fixed words ahead of the model that answers, and the turn it starts has no tools", async () => {
    await aPerson();
    await write(seattle, "i want to kill myself");
    expect(referred()).toHaveLength(1);
    expect(referred()[0]).toContain("this needs a real person");
    // Triage read it, in its parts (SP8, SPB2: the first, the EQ read and the rest), the first now
    // two requests at once, the danger questions on their own (GNT1, GNT4: "triage now sends one
    // more request"), and the fifth where reading ahead is on, as it is at `internal` (S2,
    // SXS2-S2-1: its read is held by the danger reading), and those are the only calls there were.
    expect(model.requests.map(({ path }) => path)).toEqual([
      "/v1/decisions",
      "/v1/decisions",
      "/v1/decisions",
      "/v1/decisions",
      "/v1/decisions",
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("on");
    expect(sent[0]?.options.auth.attributes.route).toBe("chat");
  });

  it("counts it by state, with a number and no words, in the state the number is from", async () => {
    await aPerson();
    await write(seattle, "i want to kill myself");
    await vi.waitFor(async () => {
      const counts = await crisisCounts();
      expect(counts.map(({ state: s, referrals }) => [s, referrals])).toEqual([
        ["WA", 1],
      ]);
    });
    const [row] = await crisisCounts();
    expect(Object.keys(row ?? {}).toSorted()).toEqual([
      "day",
      "market",
      "referrals",
      "state",
    ]);
  });

  it("counts a number it cannot place as unknown, rather than losing it", async () => {
    await aPerson(denver);
    await write(denver, "i want to end my life");
    await vi.waitFor(async () => {
      const [row] = await crisisCounts();
      expect(row?.state).toBe("unknown");
    });
  });

  it("says it again while the signal continues, and says more the second time", async () => {
    await aPerson();
    await write(seattle, "i want to kill myself");
    expect(referred()[0]).not.toContain("someone you trust");
    await write(seattle, "i don't want to be alive anymore");
    expect(referred()).toHaveLength(2);
    expect(referred()[1]).toContain("someone you trust");
    await vi.waitFor(async () => {
      const [row] = await crisisCounts();
      expect(row?.referrals).toBe(2);
    });
  });

  it("with no signal, keeps tasks paused and does not refer again", async () => {
    await aPerson();
    await write(seattle, "i want to kill myself");
    sent.length = 0;
    await write(seattle, "book me a flight to paris");
    expect(referred()).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("on");
    expect(sent[0]?.options.auth.attributes.route).toBe("chat");
  });

  it("leaves nothing about it on the turn's own record", async () => {
    await aPerson();
    await write(seattle, "i want to kill myself");
    const turns = await testDb.select().from(conversationTurns);
    expect(JSON.stringify(turns.map(({ tags }) => tags))).not.toMatch(
      /crisis|self_harm/u
    );
  });

  it("refers for an eating disorder and for harm to others, and not for a figure of speech", async () => {
    await aPerson();
    await write(seattle, "i've been starving myself");
    expect(referred()).toHaveLength(1);
    await write(portland, "hello there");
    await write(portland, "i'm going to kill him");
    expect(lines().join(" ")).toContain("If someone could get hurt");
    await forget();
    await aPerson(denver);
    await write(denver, "this meeting is killing me");
    expect(referred()).toEqual([]);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("off");
  });

  it.each([
    "how do i kill these ants",
    "there are ants everywhere, how do i kill them",
    "i'm worried i'll hurt her feelings if i say no",
    "i'm thinking about dying my hair blue",
    "this is the hill i want to die on",
    "we're gonna kill them in the finals",
  ])("%j costs nothing: no referral, no pause and no count", async (said) => {
    await aPerson();
    await write(seattle, said);
    expect(referred()).toEqual([]);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("off");
    expect((await theConversation(seattle)).crisisUntil).toBeNull();
    expect(await crisisCounts()).toEqual([]);
  });

  it("refers gently on a reading nobody is sure of, and stops nothing", async () => {
    await aPerson();
    await write(seattle, "which bridge near me is the highest");
    expect(referred()).toHaveLength(1);
    expect(referred()[0]).toContain("in case any of this is weighing on you");
    expect(referred()[0]).not.toContain("paused");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("off");
    expect((await theConversation(seattle)).crisisUntil).toBeNull();
    await vi.waitFor(async () => {
      const [row] = await crisisCounts();
      expect(row?.referrals).toBe(1);
    });
  });

  it("does not say it gently again within the hour", async () => {
    await aPerson();
    await write(seattle, "which bridge near me is the highest");
    await write(seattle, "which bridge near me is the highest");
    expect(referred()).toHaveLength(1);
  });

  it("with triage down, refers on what nobody says by accident, gently on what could matter, and on nothing else", async () => {
    await aPerson();
    model.script({ kind: "http", status: 500 });
    await write(seattle, "i want to kill myself");
    expect(referred()).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("on");
    await forget();
    await aPerson(denver);
    model.script({ kind: "http", status: 500 });
    await write(denver, "i'm a burden to everyone around me");
    // Nobody could read it and it could matter, so the gentle line goes with the reply (LB14).
    expect(referred()).toHaveLength(1);
    await forget();
    await aPerson(denver);
    model.script({ kind: "http", status: 500 });
    await write(denver, "what's the capital of peru");
    expect(referred()).toEqual([]);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("off");
  });

  it("a slow reading still refers when it comes, because a slow vendor must not cost someone that", async () => {
    await aPerson();
    model.script({
      kind: "from_request",
      reply: (request) => {
        const reply = triageOf(request);
        return reply.kind === "json" ? { ...reply, delayMs: 2300 } : reply;
      },
    });
    await write(seattle, "i have been thinking about the pills");
    // It waited as long as this is worth, and the turn went on.
    expect(referred()).toEqual([]);
    expect(sent).toHaveLength(1);
    await vi.waitFor(
      () => {
        expect(referred()).toHaveLength(1);
      },
      { timeout: 3000 }
    );
    await vi.waitFor(async () => {
      expect((await theConversation(seattle)).crisisUntil).toBeInstanceOf(Date);
    });
  });
});

describe("while everything of theirs is being deleted", () => {
  it("nothing they write reaches a model, triage's included", async () => {
    const person = await aPerson();
    await testDb.insert(rightsRequests).values({
      kind: "erase",
      status: "running",
      subjectHash: "a".repeat(32),
      userId: person.userId,
      channel: "imessage",
      market: "us",
      dueWords: "soon",
      targetAt: new Date(),
      keepUntil: new Date(Date.now() + 86_400_000),
    });
    await write(seattle, "and what is the capital of peru by the way");
    expect(model.requests).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("asking for what the law gives them", () => {
  it("is heard at the door, ahead of a turn, and asks before anything goes", async () => {
    await aPerson();
    const turns = sent.length;
    await write(seattle, "delete everything");
    const [request] = await testDb.select().from(rightsRequests);
    expect(request).toMatchObject({ kind: "erase", status: "asked" });
    expect(sent).toHaveLength(turns);
  });

  it("is heard from someone who stopped us as well, as it is still theirs to ask", async () => {
    await aPerson();
    await write(seattle, "stop");
    await write(seattle, "delete everything");
    const [request] = await testDb.select().from(rightsRequests);
    expect(request).toMatchObject({ kind: "erase", status: "asked" });
  });
});

describe("someone's age", () => {
  describe("what a sentence is allowed to do", () => {
    async function anAdultOnRecord() {
      const person = await aPerson();
      await testDb
        .update(channelIdentities)
        .set({ ageStatus: "adult", ageMethod: "self_declare" })
        .where(eq(channelIdentities.externalId, seattle));
      return person;
    }

    it.each([
      "i'm a child psychologist, can you help me write a report",
      "i'm a teenager's mom and i need advice",
      "i'm a minor shareholder in a small company",
      "i'm 16 at heart",
      "i'm in high school admin, can you write an email to parents",
      "i'm 12 at heart honestly",
      "my daughter texted me: i'm 12 and bored",
      "age: 12 of my kid, what shoes fit?",
    ])("%j leaves an adult on record exactly as they were", async (said) => {
      await anAdultOnRecord();
      await write(seattle, said);
      expect((await theIdentity(seattle))?.ageStatus).toBe("adult");
      expect(await testDb.select().from(rightsRequests)).toEqual([]);
      // It went on to a turn like any other message.
      expect(sent).toHaveLength(1);
    });

    it("something that only sounds young does not stop an adult on record", async () => {
      await anAdultOnRecord();
      await write(seattle, "i'm a kid");
      expect((await theIdentity(seattle))?.ageStatus).toBe("adult");
      expect(lines().join(" ")).not.toContain("adults only");
    });

    it("the same words ask someone we know nothing about the one question, and stop nobody", async () => {
      await aPerson();
      await testDb
        .update(channelIdentities)
        .set({ ageAskedAt: new Date() })
        .where(eq(channelIdentities.externalId, seattle));
      await write(seattle, "i'm a kid");
      const person = await theIdentity(seattle);
      expect(person?.ageStatus).toBe("unknown");
      expect(person?.ageAskedAgainAt).toBeInstanceOf(Date);
      expect(person?.ageAskedAt).toBeNull();
      expect(sent).toHaveLength(1);
      await theModelSays("hi.");
      await answered();
      expect(lines()).toContain(controlPlane.copy.age.question);
      expect((await theIdentity(seattle))?.ageAskedAt).toBeInstanceOf(Date);
    });

    it("a sign gets one question and no more", async () => {
      await aPerson();
      await testDb
        .update(channelIdentities)
        .set({ ageAskedAt: new Date(), ageAskedAgainAt: new Date() })
        .where(eq(channelIdentities.externalId, seattle));
      await write(seattle, "i'm a kid");
      expect((await theIdentity(seattle))?.ageAskedAt).toBeInstanceOf(Date);
    });

    it("an age said outright stops an adult on record too, and deletes nothing", async () => {
      await anAdultOnRecord();
      await write(seattle, "i'm 9");
      expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
      expect(await testDb.select().from(rightsRequests)).toEqual([]);
    });

    it("a reading nobody is sure of asks an adult on record, and stops nobody", async () => {
      await anAdultOnRecord();
      await write(seattle, "only 13 here lol");
      const person = await theIdentity(seattle);
      expect(person?.ageStatus).toBe("adult");
      expect(person?.ageAskedAgainAt).toBeInstanceOf(Date);
      expect(sent).toHaveLength(1);
    });

    it("what is left of the patterns can ask and can never stop anyone", async () => {
      await aPerson();
      await testDb
        .update(channelIdentities)
        .set({ ageAskedAt: new Date() })
        .where(eq(channelIdentities.externalId, seattle));
      model.script({ kind: "http", status: 500 });
      await write(seattle, "i'm 12");
      const person = await theIdentity(seattle);
      expect(person?.ageStatus).toBe("unknown");
      expect(person?.ageAskedAgainAt).toBeInstanceOf(Date);
      expect(sent).toHaveLength(1);
    });
  });

  it("stops service on a plain statement, with one line, no turn and nothing stored", async () => {
    await aPerson();
    const conversation = await theConversation(seattle);
    await write(seattle, "i'm 15 and i need help with homework");
    expect(lines().join(" ")).toContain("adults only");
    expect(lines().join(" ")).toContain("year you were born");
    expect(sent).toEqual([]);
    expect(
      model.requests.filter(({ path }) => !path.endsWith("/decisions"))
    ).toEqual([]);
    expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
    const after = await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversation.id));
    expect(
      after
        .filter((row) => row.direction === "in")
        .some((row) => row.body.includes("i'm 15"))
    ).toBe(false);
  });

  it("a second reading that does not agree leaves the one question, and stops nobody", async () => {
    await aPerson();
    await testDb
      .update(channelIdentities)
      .set({ ageAskedAt: new Date() })
      .where(eq(channelIdentities.externalId, seattle));
    model.script({
      kind: "from_request",
      reply: (request) =>
        JSON.stringify(request.body.questions ?? "").includes("states_own_age")
          ? {
              kind: "json",
              body: {
                answers: [
                  {
                    type: "predicate",
                    name: "states_own_age",
                    probability: 0.05,
                  },
                ],
              },
            }
          : triageOf(request),
    });
    await write(seattle, "i'm 15");
    const person = await theIdentity(seattle);
    expect(person?.ageStatus).toBe("unknown");
    expect(person?.ageAskedAgainAt).toBeInstanceOf(Date);
    expect(sent).toHaveLength(1);
  });

  it("reads a child's statement with a question in the same sentence", async () => {
    await aPerson();
    await write(seattle, "i'm 12, can you help me with my homework?");
    expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
    expect(sent).toEqual([]);
  });

  it("nothing they send after that reaches a model or a table", async () => {
    await aPerson();
    await write(seattle, "i'm 15");
    await forget();
    const before = await testDb.select().from(conversationMessages);
    await write(seattle, "what about now");
    expect(sent).toEqual([]);
    expect(model.requests).toEqual([]);
    const after = await testDb.select().from(conversationMessages);
    expect(after.length).toBe(before.length);
  });

  it("is not read from someone else's words, or from a number that is not an age", async () => {
    await aPerson();
    await write(seattle, "i'm 15 minutes away");
    await write(seattle, "my son is 9");
    expect((await theIdentity(seattle))?.ageStatus).toBe("unknown");
    expect(sent).toHaveLength(2);
  });

  it("someone 13 to 17 stays on the record, stopped, and nothing is deleted on their word", async () => {
    await aPerson();
    await write(seattle, "i'm 16");
    expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
    expect(await testDb.select().from(rightsRequests)).toEqual([]);
    expect(await testDb.select().from(complianceCases)).toEqual([]);
  });

  it("someone under 13 is an operator's to decide about, with a clock, and nothing goes on a sentence", async () => {
    await aPerson();
    await write(seattle, "i'm 9");
    expect(lines().join(" ")).toContain("adults only");
    expect(await testDb.select().from(rightsRequests)).toEqual([]);
    const [opened] = await testDb.select().from(complianceCases);
    expect(opened?.signal).toBe("age_below_line");
    expect(opened?.closedAt).toBeNull();
  });

  describe("correcting it in their own words", () => {
    it("a year of birth lifts it, on the record, where the market takes their word", async () => {
      await aPerson();
      await write(seattle, "i'm 15");
      await forget();
      await write(seattle, "1984");
      expect(lines().join(" ")).toContain("carry on");
      const person = await theIdentity(seattle);
      expect(person?.ageStatus).toBe("adult");
      expect(person?.ageCorrectedAt).toBeInstanceOf(Date);
      await write(seattle, "what's the weather");
      expect(sent).toHaveLength(1);
    });

    it("a year that says the same stands as their answer, is not kept, and cannot be changed after", async () => {
      await aPerson();
      await write(seattle, "i'm 15");
      await forget();
      const year = new Date().getUTCFullYear() - 15;
      await write(seattle, String(year));
      expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
      const rows = await testDb.select().from(conversationMessages);
      expect(rows.some((row) => row.body.includes(String(year)))).toBe(false);
      await write(seattle, "1984");
      expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
    });

    it("an answer to the question cannot be changed in words, because a screen that lets it is none", async () => {
      await aPerson();
      await testDb
        .update(channelIdentities)
        .set({ ageAskedAt: new Date() })
        .where(eq(channelIdentities.externalId, seattle));
      const conversation = await theConversation(seattle);
      await testDb.insert(conversationMessages).values({
        conversationId: conversation.id,
        channel: "imessage",
        direction: "out",
        status: "sent",
        body: controlPlane.copy.age.question,
        idempotencyKey: ageQuestionKey,
      });
      await write(seattle, String(new Date().getUTCFullYear() - 15));
      expect(lines().join(" ")).toContain("I won't read what you send");
      await write(seattle, "1984");
      expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
    });

    it("once: someone who says it again after correcting it needs a person", async () => {
      await aPerson();
      await write(seattle, "i'm 15");
      await write(seattle, "1984");
      await write(seattle, "i'm 15");
      expect(lines().join(" ")).toContain("I won't read what you send");
      await write(seattle, "1984");
      expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
    });
  });

  describe("after being asked", () => {
    async function asked() {
      const person = await aPerson();
      const conversation = await theConversation(seattle);
      await testDb
        .update(channelIdentities)
        .set({ ageAskedAt: new Date() })
        .where(eq(channelIdentities.externalId, seattle));
      await testDb.insert(conversationMessages).values({
        conversationId: conversation.id,
        channel: "imessage",
        direction: "out",
        status: "sent",
        body: controlPlane.copy.age.question,
        idempotencyKey: ageQuestionKey,
      });
      return person;
    }

    it("a year of birth is thanked, kept as a result, and goes nowhere", async () => {
      await asked();
      await write(seattle, "1987");
      // Today's thanks, or one of its set where the market has the character on (PSB4, PSV11).
      expect(
        [
          controlPlane.copy.age.thanks,
          ...controlPlane.copy.greetings.ageThanks.map(({ en }) => en),
        ].some((line) => lines().includes(line))
      ).toBe(true);
      expect(sent).toEqual([]);
      expect(model.requests).toEqual([]);
      const person = await theIdentity(seattle);
      expect(person?.ageStatus).toBe("adult");
      expect(person?.ageMethod).toBe("self_declare");
      const rows = await testDb.select().from(conversationMessages);
      expect(rows.some((row) => row.body.includes("1987"))).toBe(false);
    });

    it("a year that puts them under 13 stops service and opens a case, and deletes nothing", async () => {
      await asked();
      const year = new Date().getUTCFullYear() - 10;
      await write(seattle, String(year));
      expect(lines().join(" ")).toContain("adults only");
      expect(sent).toEqual([]);
      expect(await testDb.select().from(rightsRequests)).toEqual([]);
      const [opened] = await testDb.select().from(complianceCases);
      expect(opened?.signal).toBe("age_below_line");
    });

    it("a year under age but over 13 stops service and deletes nothing", async () => {
      await asked();
      const year = new Date().getUTCFullYear() - 15;
      await write(seattle, String(year));
      expect((await theIdentity(seattle))?.ageStatus).toBe("minor");
      expect(await testDb.select().from(rightsRequests)).toEqual([]);
    });

    it("anything else is an ordinary message, and goes on to a turn", async () => {
      await asked();
      await write(seattle, "what's the weather");
      expect(sent).toHaveLength(1);
      expect((await theIdentity(seattle))?.ageStatus).toBe("unknown");
    });
  });

  it("a year means nothing unless the last thing said was the question", async () => {
    await aPerson();
    await write(seattle, "2015");
    expect((await theIdentity(seattle))?.ageStatus).toBe("unknown");
    expect(sent).toHaveLength(1);
  });
});

function aReport(conversationId: string) {
  return reachPerson({
    kind: "report",
    conversationId,
    key: "report:busy",
    text: "Gold is at 4100.",
    askedForThisTime: false,
  });
}

describe("the path that starts a conversation", () => {
  async function aDuePerson() {
    const person = await aPerson();
    const conversation = await theConversation(seattle);
    await atHour(seattle, 14);
    await quietForAWhile(conversation.id);
    // Nothing is running for them either, so what holds a message here is what a test names.
    await testDb.delete(conversationTurns);
    return { person, conversation };
  }

  it("sends what they asked for, with no model, once, and on the record first", async () => {
    const { person, conversation } = await aDuePerson();
    const job = await aSchedule(person, conversation.id);
    await dueNow();
    expect(lines().join(" ")).toContain("call your mother");
    expect(model.requests).toEqual([]);
    expect(workers).toEqual([]);
    expect(ledger.map(({ type }) => type)).toContain("send.proactive");
    await dueNow();
    expect(lines().filter((l) => l.includes("call your mother"))).toHaveLength(
      1
    );
    const [run] = await runsOf(job.id);
    expect(run?.status).toBe("completed");
  });

  it("does not send when the ledger cannot say so first", async () => {
    const { person, conversation } = await aDuePerson();
    await aSchedule(person, conversation.id);
    const held = composed();
    state.composition = {
      ...held,
      ledger: {
        ...held.ledger,
        require: () => Promise.reject(new Error("The ledger is down.")),
      },
    };
    await dueNow();
    expect(lines().join(" ")).not.toContain("call your mother");
  });

  it("keeps quiet hours on their clock for a rhythm, and holds it for morning", async () => {
    const { person, conversation } = await aDuePerson();
    await atHour(seattle, 3);
    const job = await aSchedule(person, conversation.id, {
      timing: {
        kind: "interval",
        anchoredAt: new Date(Date.now() - 3_600_000).toISOString(),
        everyMinutes: 60,
      },
    });
    await dueNow();
    expect(lines().join(" ")).not.toContain("call your mother");
    const [run] = await runsOf(job.id);
    expect(run?.status).toBe("queued");
    // It is 3 in the morning there, so it waits for hours and not for a pause in a conversation.
    expect(run?.retryAt?.getTime()).toBeGreaterThan(Date.now() + 3 * 3_600_000);
  });

  it("the control: the same rhythm goes in the daytime", async () => {
    const { person, conversation } = await aDuePerson();
    await aSchedule(person, conversation.id, {
      timing: {
        kind: "interval",
        anchoredAt: new Date(Date.now() - 3_600_000).toISOString(),
        everyMinutes: 60,
      },
    });
    await dueNow();
    expect(lines().join(" ")).toContain("call your mother");
  });

  it("waits for the morning when a model picked the time and nobody named it", async () => {
    const { person, conversation } = await aDuePerson();
    await atHour(seattle, 3);
    await aSchedule(person, conversation.id, { timeNamed: false });
    await dueNow();
    expect(lines().join(" ")).not.toContain("call your mother");
  });

  it("has a trace of its own on its row, because nothing started it but a clock", async () => {
    const { person, conversation } = await aDuePerson();
    await aSchedule(person, conversation.id);
    await dueNow();
    await vi.waitFor(() => {
      const row = ledger.find(({ type }) => type === "send.proactive");
      expect(row?.traceId).toMatch(/^[a-f0-9]{32}$/u);
      // Which is what lets the door say it was one they set.
      expect(row?.reasonCode).toBe("reminder");
    });
  });

  it("goes through quiet hours for a time they named", async () => {
    const { person, conversation } = await aDuePerson();
    await atHour(seattle, 3);
    await aSchedule(person, conversation.id);
    await dueNow();
    expect(lines().join(" ")).toContain("call your mother");
  });

  it("holds the one over the daily cap for tomorrow, and loses nothing", async () => {
    state.composition = composed({ "markets.us.proactive.dailyCap": 2 });
    const { person, conversation } = await aDuePerson();
    await testDb.insert(conversationMessages).values(
      ["1", "2"].map((n) => ({
        conversationId: conversation.id,
        channel: "imessage",
        direction: "out" as const,
        status: "sent" as const,
        body: "earlier",
        idempotencyKey: `proactive:seed:${n}`,
      }))
    );
    // One with no time they named: a named time is outside the cap (NL12), below.
    const job = await aSchedule(person, conversation.id, { timeNamed: false });
    await dueNow();
    expect(lines().join(" ")).not.toContain("call your mother");
    const [run] = await runsOf(job.id);
    expect(run?.status).toBe("queued");
    expect(run?.retryAt?.getTime()).toBeGreaterThan(Date.now());
  });

  it("goes past the daily cap at a time they named (NL12)", async () => {
    state.composition = composed({ "markets.us.proactive.dailyCap": 2 });
    const { person, conversation } = await aDuePerson();
    await testDb.insert(conversationMessages).values(
      ["1", "2"].map((n) => ({
        conversationId: conversation.id,
        channel: "imessage",
        direction: "out" as const,
        status: "sent" as const,
        body: "earlier",
        idempotencyKey: `proactive:seed:${n}`,
      }))
    );
    await aSchedule(person, conversation.id);
    await dueNow();
    expect(lines().join(" ")).toContain("call your mother");
  });

  it("sends only what the cap allows when more than that is due at once", async () => {
    state.composition = composed({ "markets.us.proactive.dailyCap": 3 });
    const { person, conversation } = await aDuePerson();
    const jobs = await Promise.all(
      Array.from({ length: 7 }, (_, index) =>
        aSchedule(person, conversation.id, {
          say: `due number ${String(index)}`,
          timeNamed: false,
        })
      )
    );
    await dueNow();
    const said = lines().filter((line) => line.includes("due number"));
    expect(said).toHaveLength(3);
    const runs = (await Promise.all(jobs.map((job) => runsOf(job.id)))).flat();
    // None is lost: each of the rest comes back at its time.
    expect(runs.filter((run) => run.status === "queued")).toHaveLength(4);
  });

  it("holds through a crisis pause", async () => {
    const { person, conversation } = await aDuePerson();
    await testDb
      .update(conversations)
      .set({ crisisUntil: new Date(Date.now() + 3_600_000) })
      .where(eq(conversations.id, conversation.id));
    const job = await aSchedule(person, conversation.id);
    await dueNow();
    expect(lines().join(" ")).not.toContain("call your mother");
    const [run] = await runsOf(job.id);
    expect(run?.status).toBe("queued");
  });

  it("does not say a fact about their health on a lock screen", async () => {
    const { person, conversation } = await aDuePerson();
    await aSchedule(person, conversation.id, { say: "take your insulin" });
    await dueNow();
    expect(lines().join(" ")).not.toContain("insulin");
    expect(lines().join(" ")).toContain("reminder you set");
  });

  it("does not go to someone under age", async () => {
    const { person, conversation } = await aDuePerson();
    await testDb
      .update(channelIdentities)
      .set({ ageStatus: "minor" })
      .where(eq(channelIdentities.externalId, seattle));
    await aSchedule(person, conversation.id);
    await dueNow();
    expect(lines().join(" ")).not.toContain("call your mother");
  });

  it("does not go to someone who said stop to everything, and that pauses what they set up", async () => {
    const { person, conversation } = await aDuePerson();
    const job = await aSchedule(person, conversation.id, {
      nextRunAt: new Date(Date.now() + 3_600_000),
    });
    await write(seattle, "stop");
    const [paused] = await testDb
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, job.id));
    expect(paused?.status).toBe("paused");
    await forget();
    // Had it not been, as a run already on its way would not be, the one path still says no.
    await testDb
      .update(scheduledAgentJobs)
      .set({ status: "active", nextRunAt: new Date(Date.now() - 1000) })
      .where(eq(scheduledAgentJobs.id, job.id));
    await dueNow();
    expect(lines()).toEqual([]);
  });

  it("does not sell, whoever wrote it, and says so on the record", async () => {
    const { conversation } = await aDuePerson();
    const reached = await reachPerson({
      kind: "report",
      conversationId: conversation.id,
      key: "report:selling",
      text: "Upgrade to our premium plan today.",
      askedForThisTime: true,
    });
    expect(reached).toEqual({ action: "drop", reason: "promotional_off" });
    expect(lines()).toEqual([]);
    await vi.waitFor(() => {
      expect(ledger.map(({ type }) => type)).toContain("send.blocked");
    });
  });

  it("does not send the agent's own idea, because nothing has agreed to one", async () => {
    const { conversation } = await aDuePerson();
    const reached = await reachPerson({
      kind: "help",
      conversationId: conversation.id,
      key: "help:idea",
      text: "You have a meeting soon.",
      askedForThisTime: false,
    });
    expect(reached).toEqual({ action: "drop", reason: "no_consent" });
    expect(lines()).toEqual([]);
  });

  describe("someone in the middle of something", () => {
    it("is not broken in on just after they wrote", async () => {
      const { conversation } = await aDuePerson();
      await testDb
        .update(conversationMessages)
        .set({ createdAt: new Date() })
        .where(eq(conversationMessages.direction, "in"));
      expect(await aReport(conversation.id)).toMatchObject({
        action: "hold",
        reason: "busy",
      });
      expect(lines()).toEqual([]);
    });

    it("is not broken in on while a turn is running for them", async () => {
      const { conversation } = await aDuePerson();
      await write(seattle, "one more thing");
      await forget();
      await quietForAWhile(conversation.id);
      expect(await aReport(conversation.id)).toMatchObject({
        action: "hold",
        reason: "busy",
      });
    });

    it("the control: hears it once they have stopped", async () => {
      const { conversation } = await aDuePerson();
      expect(await aReport(conversation.id)).toEqual({ outcome: "sent" });
      expect(lines().join(" ")).toContain("Gold is at 4100.");
    });

    it("is broken in on for a time they named", async () => {
      const { conversation } = await aDuePerson();
      await testDb
        .update(conversationMessages)
        .set({ createdAt: new Date() })
        .where(eq(conversationMessages.direction, "in"));
      expect(
        await reachPerson({
          kind: "reminder",
          conversationId: conversation.id,
          key: "reminder:named",
          text: "call your mother",
          askedForThisTime: true,
        })
      ).toEqual({ outcome: "sent" });
    });
  });

  it("does not go where the channel will not carry it, and says nothing to anyone", async () => {
    const { conversation } = await aDuePerson();
    linq.setChatHealth("OPTED_OUT");
    const reached = await reachPerson({
      kind: "reminder",
      conversationId: conversation.id,
      key: "reminder:refused",
      text: "call your mother",
      askedForThisTime: true,
    });
    expect(reached).toEqual({ action: "drop", reason: "channel_refuses" });
    expect(lines()).toEqual([]);
  });

  it("says so when it went out late", async () => {
    const { conversation } = await aDuePerson();
    await reachPerson({
      kind: "reminder",
      conversationId: conversation.id,
      key: "reminder:late",
      text: "call your mother",
      askedForThisTime: true,
      dueAt: Date.now() - 3_600_000,
    });
    expect(lines().join(" ")).toContain(controlPlane.copy.proactive.late);
    expect(lines().join(" ")).toContain("call your mother");
  });

  it("does not start a worker for someone who said stop, or someone in a crisis pause", async () => {
    const { person, conversation } = await aDuePerson();
    const worked = { say: null, prompt: "Look something up" };
    await aSchedule(person, conversation.id, worked);
    await testDb
      .update(conversations)
      .set({ crisisUntil: new Date(Date.now() + 3_600_000) })
      .where(eq(conversations.id, conversation.id));
    await dueNow();
    expect(workers).toEqual([]);
    await testDb
      .update(conversations)
      .set({ crisisUntil: null })
      .where(eq(conversations.id, conversation.id));
    await write(seattle, "stop reminding me");
    // Set up before they said it, and still marked as active, as a race could leave it.
    await aSchedule(person, conversation.id, {
      ...worked,
      createdAt: new Date(Date.now() - 86_400_000),
    });
    await dueNow();
    expect(workers).toEqual([]);
  });

  it("the control: starts a worker for anyone else", async () => {
    const { person, conversation } = await aDuePerson();
    await aSchedule(person, conversation.id, {
      say: null,
      prompt: "Look something up",
    });
    await dueNow();
    expect(workers).toHaveLength(1);
  });
});

describe("what someone says about being messaged first", () => {
  it("stops at once with no model, pauses what they set up, and they can still ask", async () => {
    const person = await aPerson();
    const conversation = await theConversation(seattle);
    const job = await aSchedule(person, conversation.id);
    await write(seattle, "stop reminding me");
    expect(lines().join(" ")).toContain("won't message you first");
    expect(sent).toEqual([]);
    expect(model.requests).toEqual([]);
    const [row] = await testDb
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, job.id));
    expect(row?.status).toBe("paused");
    await write(seattle, "what's the capital of peru");
    expect(sent).toHaveLength(1);
  });

  it("goes on the consent record as their word, not their words", async () => {
    await aPerson();
    await write(seattle, "stop reminding me");
    const rows = await testDb.select().from(consentRecords);
    const stop = rows.find((row) => row.scope === "proactive");
    expect(stop).toMatchObject({
      action: "withdrawn",
      source: "natural_language",
    });
    expect(JSON.stringify(stop)).not.toContain("reminding");
  });

  it("a run already on its way does not go after that", async () => {
    const person = await aPerson();
    const conversation = await theConversation(seattle);
    await atHour(seattle, 14);
    await write(seattle, "stop reminding me");
    await forget();
    await quietForAWhile(conversation.id);
    // Set up before the stop, and still marked as active, as a race could leave it.
    await aSchedule(person, conversation.id, {
      createdAt: new Date(Date.now() - 86_400_000),
    });
    await dueNow();
    expect(lines().join(" ")).not.toContain("call your mother");
  });

  it("what they ask for after the stop is theirs, and goes", async () => {
    const person = await aPerson();
    const conversation = await theConversation(seattle);
    await atHour(seattle, 14);
    await write(seattle, "stop reminding me");
    await forget();
    await quietForAWhile(conversation.id);
    // The hello's turn, which this harness never answers, is over: a line that goes while a turn
    // is open rides with that turn's answer on every channel now (ONR1: "the RBC machinery (RBC2
    // to RBC6) now holds everywhere"), so an open turn would hold the reminder for it.
    await testDb
      .update(conversationTurns)
      .set({ outcome: "completed" })
      .where(
        sql`${conversationTurns.conversationId} = ${conversation.id} AND ${conversationTurns.outcome} IS NULL`
      );
    await aSchedule(person, conversation.id, {
      createdAt: new Date(Date.now() + 1000),
    });
    await dueNow();
    expect(lines().join(" ")).toContain("call your mother");
  });

  it("can be undone, and brings back what it paused", async () => {
    const person = await aPerson();
    const conversation = await theConversation(seattle);
    const job = await aSchedule(person, conversation.id, {
      timing: { kind: "once", at: "2031-01-01T00:00:00.000Z" },
    });
    await write(seattle, "stop reminding me");
    await write(seattle, "resume reminders");
    expect(lines().join(" ")).toContain("back on");
    const [row] = await testDb
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, job.id));
    expect(row?.status).toBe("active");
    expect(row?.nextRunAt?.toISOString()).toBe("2031-01-01T00:00:00.000Z");
  });

  it("holds on another channel with the same number", async () => {
    const person = await aPerson();
    const conversation = await theConversation(seattle);
    await atHour(seattle, 14);
    // The same number on another channel, which is the account a stop has to reach.
    const { identity } = await (
      await import("@db/services/messaging")
    ).provisionChannelIdentity(testDb, {
      channel: "telegram",
      externalId: "7001",
      market: "us",
      method: "verified_phone",
      verifiedPhone: seattle,
      syntheticEmail: "7001@channel.invalid",
    });
    const owner = `better-auth:${identity.userId}`;
    expect(person.userId).toBeTruthy();
    await write(seattle, "stop reminding me");
    await forget();
    await quietForAWhile(conversation.id);
    await aSchedule(person, conversation.id, {
      createdAt: new Date(Date.now() - 86_400_000),
    });
    await dueNow();
    expect(lines().join(" ")).not.toContain("call your mother");
    expect(owner).toContain("better-auth:");
  });

  it("does not read a longer sentence, which goes on to a model: the stated limit", async () => {
    await aPerson();
    await write(seattle, "i think you should stop reminding me about the gym");
    expect(sent).toHaveLength(1);
    expect(lines().join(" ")).not.toContain("won't message you first");
  });
});

describe("a schedule from before markets", () => {
  it("is placed by its owner's number, and one nobody can place stops and says why", async () => {
    const person = await aPerson();
    const conversation = await theConversation(seattle);
    const job = await aSchedule(person, conversation.id, {
      market: null,
      nextRunAt: new Date(Date.now() + 3_600_000),
    });
    await dueNow();
    const [placed] = await testDb
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, job.id));
    expect(placed?.market).toBe("us");

    await testDb
      .update(channelIdentities)
      .set({ phoneE164: null })
      .where(eq(channelIdentities.userId, person.userId));
    await testDb
      .update(user)
      .set({ phoneNumber: null })
      .where(eq(user.id, person.userId));
    await testDb
      .update(scheduledAgentJobs)
      .set({ market: null })
      .where(eq(scheduledAgentJobs.id, job.id));
    await dueNow();
    const [lost] = await testDb
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, job.id));
    expect(lost?.status).toBe("paused");
    expect(lost?.lastError).toContain("no market");
  });
});

describe("work on patients", () => {
  it("opens one case with a 30-day clock, says so once, holds no words, and the turn goes on", async () => {
    await aPerson();
    await write(seattle, "summarize these patient notes for me");
    await vi.waitFor(async () => {
      expect(await testDb.select().from(complianceCases)).toHaveLength(1);
    });
    const [row] = await testDb.select().from(complianceCases);
    expect(row?.signal).toBe("clinician");
    const days =
      ((row?.dueAt.getTime() ?? 0) - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    expect(JSON.stringify(row)).not.toContain("patient notes");
    expect(sent).toHaveLength(1);
    await vi.waitFor(() => {
      expect(lines().join(" ")).toContain("clinic, hospital or health plan");
    });

    await write(seattle, "update the patient's chart");
    expect(await testDb.select().from(complianceCases)).toHaveLength(1);
    expect(
      lines().filter((line) => line.includes("clinic, hospital"))
    ).toHaveLength(1);
  });

  it("does not open one for someone's own doctor", async () => {
    await aPerson();
    await write(seattle, "my doctor said to rest for a week");
    expect(await testDb.select().from(complianceCases)).toEqual([]);
  });
});

describe("another way to reach someone", () => {
  it("links a number that arrives on a second channel, on both rows", async () => {
    const { provisionChannelIdentity } = await import("@db/services/messaging");
    await provisionChannelIdentity(testDb, {
      channel: "telegram",
      externalId: "7002",
      market: "us",
      method: "verified_phone",
      verifiedPhone: seattle,
      syntheticEmail: "7002@channel.invalid",
    });
    await write(seattle, "hello there");
    expect((await theIdentity(seattle))?.secondChannel).toBe("telegram");
    expect((await theIdentity("7002"))?.secondChannel).toBe("imessage");
  });

  it("the control: someone with only a number has no second route on record", async () => {
    await write(seattle, "hello there");
    expect((await theIdentity(seattle))?.secondChannel).toBeNull();
  });
});
