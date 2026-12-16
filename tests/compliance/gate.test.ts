/**
 * The gate on a real stack: the real iMessage route, control plane, gate, Linq adapter,
 * OpenAI adapter and SQL, and the real `pnpm ctl` on the same database. The boundaries faked
 * are the two vendors' HTTP servers and Eve. A +1 line is what reaches a denied place, so this
 * is the channel the gate has to hold on. `scripts/e2e-ladder.ts` runs the same flip on a
 * built server and a real Postgres.
 */
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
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
import { marketBlockers } from "@core/compliance/ladder";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import type { JsonObject } from "@core/control-plane/types";
import { user } from "@db/schema/auth";
import { complianceSignoffs } from "@db/schema/compliance";
import {
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import {
  channelDeclines,
  channelDoorEvents,
  channelIdentities,
  channelOnboarding,
  conversationMessages,
  conversations,
  conversationTurns,
} from "@db/schema/messaging";
import { consentRecords } from "@db/schema/rights";
import { waitlistLeads } from "@db/schema/waitlist";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { readAuditKeyring } from "@db/services/audit/keys";
import { listSignoffs } from "@db/services/compliance";
import { listControlPlaneOverrides } from "@db/services/control-plane";
import { readConversationActivity } from "@db/services/messaging";
import { personalMemoryOff } from "@agent/lib/messaging/attributes";
import { subjectHash } from "@agent/lib/messaging/subject";
import { sweepMessaging } from "@agent/lib/messaging/sweep";
import {
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
} from "@tests/helpers/fake-linq";
import type { FakeEnvelope, FakeLinq } from "@tests/helpers/fake-linq";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { runCtl } from "../../scripts/ctl/commands";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const pglite = new PGlite();
// A case that moves Date runs on a database of its own, which takes this name for that case:
// `onItsOwnDatabase` below says why (decision DTS1).
let testDb = drizzle(pglite);

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { default: imessage } = await import("@agent/channels/imessage");

interface MessagingAuth {
  readonly attributes: Readonly<Record<string, string>>;
  readonly authenticator: string;
  readonly principalId: string;
  readonly principalType: "user";
}

interface SentTurn {
  readonly address: string;
  readonly options: {
    readonly auth: MessagingAuth;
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
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const channel = imessage as unknown as CapturedDefinition;

const operator = "+12025550100";
const invited = "+12025550111";
const stranger = "+12025550122";

const sent: SentTurn[] = [];
const pending: Promise<void>[] = [];

function routeArgs() {
  return {
    from: (address: string) => ({
      send: (_text: string, options: SentTurn["options"]) => {
        sent.push({ address, options });
        return Promise.resolve();
      },
      respond: () => Promise.resolve(),
      compact: () => Promise.resolve(),
      end: () => Promise.resolve(),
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

let linq: FakeLinq;
let model: FakeOpenai;
let clock = Date.parse("2026-11-10T12:00:00Z");

const chatTriage: FakeReply = {
  kind: "json",
  body: {
    answers: [
      { type: "choice", name: "route", choice: "chat", confidence: 1 },
      { type: "choice", name: "reaction", choice: "none", confidence: 1 },
    ],
  },
};

function environment(overrides: JsonObject | undefined) {
  const values = new Map<string, string | undefined>([
    ["LINQ_API_KEY", "test-linq-key"],
    ["LINQ_WEBHOOK_SECRET", fakeWebhookSecret],
    ["OPENAI_API_KEY", "test-key"],
    ["TELEGRAM_BOT_TOKEN", "1:not-real"],
    ["TELEGRAM_WEBHOOK_SECRET_TOKEN", "not-real"],
    ["SUBJECT_HASH_KEY", "test-subject-key"],
    [
      "INTERNAL_SUBJECTS",
      `imessage:${operator},imessage:+12125550100,imessage:+15145550100,imessage:+51987654321,imessage:+919876543210,imessage:+79161234567`,
    ],
    [
      "CONTROL_PLANE_OVERRIDES",
      overrides ? JSON.stringify(overrides) : undefined,
    ],
  ]);
  return (name: string) => values.get(name);
}

function composed(overrides?: JsonObject) {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => clock,
    readEnv: environment(overrides),
    readDbOverrides: () => listControlPlaneOverrides(testDb),
    readSignoffs: () =>
      listSignoffs(testDb, readAuditKeyring(() => undefined, false).keyring),
    decisionSink: () => Promise.resolve(),
    conversationActivity: (conversation) =>
      readConversationActivity(testDb, {
        channel: conversation.channel,
        providerConversationId: conversation.conversationId,
        now: Date.now(),
      }),
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return url.hostname === "api.openai.com"
        ? model.fetch(input, init)
        : linq.fetch(input, init);
    },
  });
}

async function* noLines() {
  await Promise.resolve();
  yield* [];
}

function composition() {
  const current = state.composition;
  if (!current) throw new Error("No composition.");
  return current;
}

async function post(payload: FakeEnvelope) {
  const route = channel.routes[0];
  if (!route) throw new Error("The channel has no webhook route.");
  const delivery = signedWebhook(payload, { at: clock });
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
 * Everyone here said yes on the sign-up page already, as its tap records, so the gate's own answer
 * is what reaches them. Someone who texts iMessage first is asked before anything is read (ID11):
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

/** A message from this number, through a +1 line, and everything it sets off. */
async function write(from: string, text = "hello there") {
  await hasSaidYes(from);
  messageNumber += 1;
  const response = await post(
    messageReceived({
      from,
      text,
      at: clock,
      chatId: `chat-${from}`,
      messageId: `message-${String(messageNumber)}`,
    })
  );
  await Promise.all(pending.splice(0));
  await state.composition?.flushDecisions();
  return response;
}

const textsSent = () =>
  linq.delivered.flatMap((message) => message.parts.map((part) => part.value));

/** All that was said, as one line. Linq sends a link as a message of its own. */
const said = () => textsSent().join(" ");

function forgetWhatWasSaid() {
  sent.length = 0;
  model.requests.length = 0;
}

/** Runs `pnpm ctl` as an operator would, on the same database and clock. */
async function pnpmCtl(args: readonly string[], overrides?: JsonObject) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: environment(overrides),
    production: false,
    actor: "test-operator",
    database: testDb,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => clock,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function storedPeople() {
  return testDb.select().from(channelIdentities);
}

async function declineRows() {
  return testDb.select().from(channelDeclines);
}

/** Moves every decline on the record back this many days, as time would. */
async function ageDeclines(days: number) {
  await testDb.update(channelDeclines).set({
    declinedAt: sql`${channelDeclines.declinedAt} - make_interval(days => ${days})`,
  });
}

async function clearEverything() {
  saidYes.clear();
  await testDb.delete(consentRecords);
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
  await testDb.delete(controlPlaneOverrides);
  await testDb.delete(controlPlaneOverrideAudit);
  await testDb.delete(complianceSignoffs);
}

beforeAll(async () => {
  vi.stubEnv("SUBJECT_HASH_KEY", "test-subject-key");
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  model = await startFakeOpenai();
  linq = await startFakeLinq();
});

beforeEach(async () => {
  clock = Date.parse("2026-11-10T12:00:00Z");
  await clearEverything();
  sent.length = 0;
  pending.length = 0;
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
  await pglite.close();
});

const dayMs = 24 * 60 * 60 * 1000;

/**
 * Runs a case that moves only `Date`, on a database of its own that is closed before `Date` comes
 * back. The in-memory Postgres reads `Date` for its own clock: a timeout it arms at the moved time
 * (31 days ahead) would, once `Date` is back, ask Node for a 31-day timer, which Node clamps to
 * 1 ms, and so re-arm every millisecond for the rest of the file (about 30,000
 * `TimeoutOverflowWarning`s and a busy core for a minute). The database the code reads is still
 * moved with `Date`, as the decline's own `now()` must be (decision DTS1).
 */
async function onItsOwnDatabase(run: (start: number) => Promise<void>) {
  const shared = testDb;
  const own = new PGlite();
  const ownDb = drizzle(own);
  await migrate(ownDb, { migrationsFolder: "db/migrations" });
  testDb = ownDb;
  state.database = ownDb;
  const start = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  try {
    await run(start);
  } finally {
    await own.close();
    vi.useRealTimers();
    testDb = shared;
    state.database = shared;
  }
}

const denyLine = "Sorry, this service isn't available here.";
const holdLine =
  "UltraAgent is an AI agent and isn't available where you are. I won't message you again.";
const waitlistLine =
  "UltraAgent is an AI agent. Access is opening gradually, one place at a time, and it isn't open where you are yet. More here: https://example.com/waitlist";

async function expectNoModelNoTrace() {
  expect(sent).toEqual([]);
  expect(model.requests).toEqual([]);
  expect(await storedPeople()).toEqual([]);
  expect(await testDb.select().from(conversations)).toEqual([]);
  expect(await testDb.select().from(conversationMessages)).toEqual([]);
  expect(await testDb.select().from(user)).toEqual([]);
}

describe("a denied place", () => {
  const denied = [
    ["BY", "+375291234567"],
    ["CN", "+8613800138000"],
    ["CU", "+5352123456"],
    ["HK", "+85251234567"],
    ["IR", "+989121234567"],
    ["KP", "+8501911234567"],
    ["MO", "+85366123456"],
    ["RU", "+79161234567"],
    ["SY", "+963944567890"],
    ["VE", "+584121234567"],
    // Kosovo's own row since OBR2: the vendor's list leaves it out.
    ["XK", "+38344123456"],
  ] as const;

  it.each(denied)(
    "refuses a denied country through a +1 iMessage line before any model call: %s",
    async (_country, from) => {
      const response = await write(from, "hello from far away");
      expect(response.status).toBe(202);
      await expectNoModelNoTrace();
      expect(said()).toBe(denyLine);
    }
  );

  it("leaves a hash and nothing else, not where they are and not what they said", async () => {
    await write("+79161234567", "my name is Ivan");
    const rows = await declineRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.country).toBeNull();
    expect(rows[0]?.handleHash).toBe(subjectHash("imessage", "+79161234567"));
    const everything = JSON.stringify(rows);
    expect(everything).not.toContain("Ivan");
    expect(everything).not.toContain("79161234567");
    expect(everything).not.toContain("RU");
  });

  // Only the date is moved, so a provider's own key on the send cannot hide a second line.
  it("says one line and no more, even after 30 days", async () => {
    await onItsOwnDatabase(async (start) => {
      await write("+79161234567", "one");
      await write("+79161234567", "two");
      vi.setSystemTime(start + 31 * dayMs);
      await write("+79161234567", "three");
      expect(said()).toBe(denyLine);
      await expectNoModelNoTrace();
    });
  });

  it("does not try again when its one line did not land", async () => {
    linq.failSends(500, 1000, 1);
    await write("+79161234567", "one");
    expect(textsSent()).toEqual([]);
    expect(await declineRows()).toHaveLength(1);
    await write("+79161234567", "two");
    expect(textsSent()).toEqual([]);
  });

  it("cannot be opened by the internal list, or by anything a person can set", async () => {
    // On the list, and writing from a denied place.
    await write("+79161234567");
    expect(said()).toBe(denyLine);
    await expectNoModelNoTrace();
    const set = await pnpmCtl([
      "set",
      "markets.ru.status",
      "internal",
      "--reason",
      "x",
    ]);
    expect(set.code).toBe(1);
    expect(set.err).toContain("nothing but `deny` applies");
    const env = await pnpmCtl(["doctor"], { "markets.ru.status": "internal" });
    expect(env.code).toBe(1);
    expect(env.err).toContain("overrides.rejected");
  });

  it("is told apart from Kazakhstan on the same +7, which is only on a waitlist", async () => {
    await write("+77011234567");
    expect(said()).toBe(waitlistLine);
    expect((await declineRows())[0]?.country).toBe("KZ");
  });
});

describe("a held place", () => {
  it("says a decline with no link and no capture", async () => {
    await write("+4915112345678", "hallo, ich heisse Klaus");
    expect(said()).toBe(holdLine);
    await expectNoModelNoTrace();
    const rows = await declineRows();
    expect(rows[0]?.country).toBe("DE");
    expect(JSON.stringify(rows)).not.toContain("Klaus");
    expect(JSON.stringify(rows)).not.toContain("15112345678");
  });

  it.each([
    ["the UK", "+442079460958", "GB"],
    ["Switzerland", "+41791234567", "CH"],
    ["Svalbard, on Norway's +47", "+4779123456", "SJ"],
    ["Aland, on Finland's +358", "+358181234567", "AX"],
  ])("holds %s the same way", async (_name, from, country) => {
    await write(from);
    expect(said()).toBe(holdLine);
    expect((await declineRows())[0]?.country).toBe(country);
  });

  it("keeps a hash and a country for a held place, and purges them after 30 days", async () => {
    await write("+4915112345678");
    await ageDeclines(29);
    expect(
      (await sweepMessaging({ senderFor: () => undefined })).declinesPurged
    ).toBe(0);
    expect(await declineRows()).toHaveLength(1);
    await ageDeclines(2);
    expect(
      (await sweepMessaging({ senderFor: () => undefined })).declinesPurged
    ).toBe(1);
    expect(await declineRows()).toEqual([]);
  });

  it("takes the way in with it when its record goes", async () => {
    await write("+4915112345678");
    await testDb.insert(channelOnboarding).values({
      channel: "imessage",
      handleHash: subjectHash("imessage", "+4915112345678"),
      stage: "declined",
      updatedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    });
    await sweepMessaging({ senderFor: () => undefined });
    expect(await testDb.select().from(channelOnboarding)).toHaveLength(1);
    await ageDeclines(31);
    await sweepMessaging({ senderFor: () => undefined });
    expect(await declineRows()).toEqual([]);
    expect(await testDb.select().from(channelOnboarding)).toEqual([]);
  });

  it("purges by which countries are held now, so a status change moves the row's time", async () => {
    await write("+819012345678");
    state.composition = composed({ "markets.jp.status": "hold" });
    await ageDeclines(31);
    expect(
      (await sweepMessaging({ senderFor: () => undefined })).declinesPurged
    ).toBe(1);
  });
});

describe("somewhere not open yet", () => {
  it("says a decline with a page and asks nothing in the thread", async () => {
    await write("+819012345678", "こんにちは");
    expect(said()).toBe(waitlistLine);
    await expectNoModelNoTrace();
    expect(said()).not.toContain("?");
    expect(said().toLowerCase()).not.toContain("reply");
    // The first thing it ever sends is words, and the link comes after.
    expect(textsSent()[1]).toBe("https://example.com/waitlist");
  });

  it("keeps a hash, a country and a time, for 12 months", async () => {
    await write("+819012345678", "こんにちは");
    const rows = await declineRows();
    expect(rows[0]?.country).toBe("JP");
    expect(rows[0]?.declinedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(rows)).not.toContain("こんにちは");
    await ageDeclines(364);
    await sweepMessaging({ senderFor: () => undefined });
    expect(await declineRows()).toHaveLength(1);
    await ageDeclines(2);
    await sweepMessaging({ senderFor: () => undefined });
    expect(await declineRows()).toEqual([]);
  });

  // Only the date is moved, so a provider's own key on the send is held to the same days.
  // 3,455 ms at the gate's own load, on the 5 s default (B2T3, measured 2026-11-19).
  it(
    "replies at most once per handle per 30 days",
    { timeout: 15_000 },
    async () => {
      await onItsOwnDatabase(async (start) => {
        await write("+819012345678", "one");
        await write("+819012345678", "two");
        vi.setSystemTime(start + 29 * dayMs);
        await write("+819012345678", "three");
        expect(said()).toBe(waitlistLine);
        vi.setSystemTime(start + 31 * dayMs);
        await write("+819012345678", "four");
        expect(said()).toBe(`${waitlistLine} ${waitlistLine}`);
        await expectNoModelNoTrace();
      });
    }
  );

  it("goes without the link when a deployment cannot name its page", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "");
    vi.resetModules();
    const { waitlistPage } = await import("@agent/lib/messaging/admission");
    expect(waitlistPage()).toBeUndefined();
    vi.unstubAllEnvs();
    vi.stubEnv("SUBJECT_HASH_KEY", "test-subject-key");
  });

  it("sends Puerto Rico nowhere near the US market, on the same +1", async () => {
    state.composition = composed({ "markets.us.status": "internal" });
    await write("+17875550123");
    expect(said()).toBe(waitlistLine);
    expect((await declineRows())[0]?.country).toBe("PR");
    await expectNoModelNoTrace();
  });

  // 3,036 ms at the gate's own load, on the 5 s default (B2T3, measured 2026-11-19).
  it("changes what it says with no code", { timeout: 15_000 }, async () => {
    state.composition = composed({
      "markets.jp.decline.text": "{{name}} has not reached Japan yet.",
      "copy.decline.waitlistLink": "See {{url}} for more.",
    });
    await write("+819012345678");
    expect(said()).toBe(
      "UltraAgent has not reached Japan yet. See https://example.com/waitlist for more."
    );
  });
});

// The landing site's list goes by the minute sweep itself, past its 12 months (JWL8, cold check R8).
describe("the landing site's waitlist", () => {
  it("loses a lead past its date to the minute sweep, and keeps one that is not", async () => {
    await testDb.delete(waitlistLeads);
    const lead = (hash: string, expiresAt: Date) => ({
      leadHash: hash,
      sealedEmail: "sealed",
      sealedName: "sealed",
      consentWording: "d".repeat(16),
      consentedAt: new Date(expiresAt.getTime() - 365 * dayMs),
      expiresAt,
      from: "site" as const,
    });
    await testDb
      .insert(waitlistLeads)
      .values([
        lead("a".repeat(32), new Date(Date.now() - 1000)),
        lead("b".repeat(32), new Date(Date.now() + dayMs)),
      ]);
    await sweepMessaging({ senderFor: () => undefined });
    expect(
      (await testDb.select().from(waitlistLeads)).map((row) => row.leadHash)
    ).toEqual(["b".repeat(32)]);
    await testDb.delete(waitlistLeads);
  });

  // The sweep's welcome step (WLM3) sends only through the deployment's mail sender, and this
  // stack serves none, so a due row stays due and nothing is opened or counted.
  it("leaves a due welcome due where no mail sender serves the deployment", async () => {
    await testDb.delete(waitlistLeads);
    const dueAt = new Date(Date.now() - 1000);
    await testDb.insert(waitlistLeads).values({
      leadHash: "c".repeat(32),
      sealedEmail: "sealed",
      sealedName: "sealed",
      consentWording: "d".repeat(16),
      consentedAt: dueAt,
      expiresAt: new Date(dueAt.getTime() + 365 * dayMs),
      from: "site",
      welcomeDueAt: dueAt,
    });
    const swept = await sweepMessaging({ senderFor: () => undefined });
    expect(swept.waitlistWelcomes).toEqual({
      sent: 0,
      failed: 0,
      late: 0,
      held: 0,
      repeat: 0,
      blocked: 0,
    });
    const [row] = await testDb.select().from(waitlistLeads);
    expect(row?.welcomeDueAt).toEqual(dueAt);
    expect(row?.welcomeTries).toBe(0);
    await testDb.delete(waitlistLeads);
  });
});

describe("the internal status", () => {
  it.each([
    ["the US", "us", operator],
    ["New York", "us-ny", "+12125550100"],
    ["Québec, which is held to waitlist", "ca-qc", "+15145550100"],
    ["India", "in", "+919876543210"],
    ["Peru, whose law nobody has reviewed", "pe", "+51987654321"],
  ])("admits someone listed in %s", async (_name, market, from) => {
    state.composition = composed({ [`markets.${market}.status`]: "internal" });
    await write(from);
    expect(sent).toHaveLength(1);
    const [identity] = await storedPeople();
    expect(identity?.market).toBe(market);
    expect(await declineRows()).toEqual([]);
  });

  it("admits nobody else, and says what the public hears, with no sign it is open", async () => {
    state.composition = composed({ "markets.us.status": "internal" });
    await write(stranger, "let me in");
    expect(said()).toBe(waitlistLine);
    await expectNoModelNoTrace();
  });

  it("admits a closed-beta tester on its list, who stands where the founders stand (FD2, CBT1)", async () => {
    state.composition = composed({
      "markets.us.status": "internal",
      "markets.us.beta.allowlist": [subjectHash("imessage", stranger)],
    });
    await write(stranger);
    expect(sent).toHaveLength(1);
    expect(await declineRows()).toEqual([]);
  });

  it("gives someone listed nothing at waitlist", async () => {
    await write(operator);
    expect(said()).toBe(waitlistLine);
    await expectNoModelNoTrace();
  });
});

describe("a sub-national key", () => {
  it("keeps Québec on waitlist with Canada open", async () => {
    state.composition = composed({ "markets.ca.status": "internal" });
    await write("+15145550100");
    expect(said()).toBe(waitlistLine);
    await expectNoModelNoTrace();
  });

  it("is reached by its country being turned off", async () => {
    state.composition = composed({
      "markets.us-ny.status": "internal",
      "markets.us.status": "off",
    });
    await write("+12125550100");
    await expectNoModelNoTrace();
    expect(said()).toBe(
      "UltraAgent is an AI agent and isn't available where you are yet."
    );
  });
});

describe("the blocks reach a real turn", () => {
  it("runs a New York number without memory or persona", async () => {
    state.composition = composed({ "markets.us-ny.status": "internal" });
    const from = "+12125550100";
    await write(from);
    const [turn] = sent;
    if (!turn) throw new Error("No turn started.");
    const { auth, context } = turn.options;
    expect(auth.attributes.personalMemory).toBe("off");
    expect(auth.attributes.market).toBe("us-ny");
    expect(context.join("\n")).toContain("drop the persona");

    // Each memory slot reads this through its scope: agent/lib/tests/profile-memory.test.ts.
    expect(personalMemoryOff({ current: auth, initiator: null })).toBe(true);

    // And a model call there has the tools that hold memory taken off its request.
    const admitted = await composition()
      .stackFor("us-ny", { asDeployment: true })
      .authorize(
        { tool: "workstreams__read", effectClass: "reversible" },
        { market: "us-ny", signal: new AbortController().signal }
      );
    expect(admitted.reasons.map((reason) => reason.code)).toContain(
      "toggle.personal_memory_off"
    );
  });

  it("leaves everyone else in the country with their memory", async () => {
    state.composition = composed({ "markets.us.status": "internal" });
    await write(operator);
    const [turn] = sent;
    if (!turn) throw new Error("No turn started.");
    const { auth, context } = turn.options;
    expect(auth.attributes.personalMemory).toBe("on");
    expect(context.join("\n")).not.toContain("drop the persona");
    expect(personalMemoryOff({ current: auth, initiator: null })).toBe(false);
    const admitted = await composition()
      .stackFor("us", { asDeployment: true })
      .authorize(
        { tool: "workstreams__read", effectClass: "reversible" },
        { market: "us", signal: new AbortController().signal }
      );
    expect(admitted.reasons.map((reason) => reason.code)).not.toContain(
      "toggle.personal_memory_off"
    );
  });

  it("leaves the market's crisis line out of every turn's notes, since the session's instruction says it (CR19)", async () => {
    state.composition = composed({ "markets.us.status": "internal" });
    await write(operator);
    // Said once a session by `agent/instructions/48-crisis-line.ts`, and again after a summary
    // leaves it out: a note here as well would say it twice. Its own test reads what it says.
    expect(sent[0]?.options.context.join("\n")).not.toContain("crisis line");
    sent.length = 0;
    model.script(chatTriage);
    await write(operator, "and another thing");
    expect(sent[0]?.options.context.join("\n")).not.toContain("crisis line");
  });

  it("names no line where nobody has confirmed one", async () => {
    state.composition = composed({ "markets.pe.status": "internal" });
    await write("+51987654321");
    expect(sent[0]?.options.context.join("\n")).not.toContain("crisis line");
  });

  it("sends a market's own disclosure, with no code", async () => {
    state.composition = composed({
      "markets.us.status": "internal",
      "markets.us.disclosure": "Hi, {{name}} here. I'm an AI agent.",
    });
    await write(operator);
    // Its first bubble carries the welcome where no consent tap says it (LM11).
    expect(textsSent()[0]).toBe(
      "Hi, UltraAgent here. I'm an AI agent. Welcome in!"
    );
  });
});

/** Every obligation standing in this market's way today, by `pnpm ctl signoff`. */
async function signOffWhatBlocks(market: string, list: "inForce" | "dueSoon") {
  const world = await state.composition?.world();
  if (!world) throw new Error("No composition.");
  const keys = marketBlockers(world, market)[list].map(({ key }) => key);
  /* oxlint-disable eslint/no-await-in-loop -- As an operator would, one at a time. */
  for (const key of keys) {
    const result = await pnpmCtl([
      "signoff",
      "--obligation",
      key,
      "--by",
      "Outside counsel",
      "--evidence",
      "https://example.com/memo",
      "--expires",
      "2027-06-01",
    ]);
    expect(result.code).toBe(0);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await state.composition?.source.refresh();
  return keys;
}

/** What each kind of person gets right now, with nothing kept between them. */
async function everyoneTries() {
  const hears = async (from: string) => {
    await testDb.delete(channelDeclines);
    await testDb.delete(conversationTurns);
    await testDb.delete(conversationMessages);
    await testDb.delete(conversations);
    await testDb.delete(channelIdentities);
    await testDb.delete(workspaceMemberships);
    await testDb.delete(workspaces);
    await testDb.delete(user);
    // A new line each time, whose provider has never heard of this person.
    await linq.close();
    linq = await startFakeLinq();
    forgetWhatWasSaid();
    model.script(chatTriage);
    await write(from);
    return sent.length > 0 ? "served" : said() || "nothing";
  };
  return {
    operator: await hears(operator),
    invited: await hears(invited),
    stranger: await hears(stranger),
  };
}

const inviteLine =
  "UltraAgent is an AI agent. Access is opening gradually, by invite for now, and this number isn't in yet.";

describe("flipping a market through the ladder", () => {
  const closed = {
    operator: waitlistLine,
    invited: waitlistLine,
    stranger: waitlistLine,
  };

  it("shows what happens at each step", { timeout: 180_000 }, async () => {
    // The list a beta market holds is set the way an operator sets it, ahead of time.
    expect(
      (
        await pnpmCtl([
          "set",
          "markets.us.beta.allowlist",
          JSON.stringify([subjectHash("imessage", invited)]),
          "--reason",
          "Invites",
        ])
      ).code
    ).toBe(0);
    await state.composition?.source.refresh();

    // Step 1: it ships at waitlist, and nobody is served.
    expect(controlPlane.markets.us?.status).toBe("waitlist");
    expect(await everyoneTries()).toEqual(closed);

    // Step 2: nobody can move it up while obligations in force are unmet, and the doctor
    // stays clean because nothing was stored.
    for (const status of ["beta", "live"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One flip at a time, in order.
      const refused = await pnpmCtl([
        "set",
        "markets.us.status",
        status,
        "--reason",
        "Going",
      ]);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain(
        "blocking obligation(s) in force and unmet"
      );
      expect(refused.err).toContain("pnpm ctl compliance --market us");
    }
    expect((await pnpmCtl(["get", "markets.us.status"])).out).toContain(
      "waitlist"
    );
    expect((await pnpmCtl(["doctor"])).code).toBe(0);
    expect(
      (await pnpmCtl(["compliance", "--market", "us", "--for", "beta"])).code
    ).toBe(1);

    // Step 3: internal needs no compliance and serves the founders' list and the closed-beta
    // testers on the allowlist, who stand with them (FD2, CBT1), and nobody else.
    expect(
      (
        await pnpmCtl([
          "set",
          "markets.us.status",
          "internal",
          "--reason",
          "Testing",
        ])
      ).code
    ).toBe(0);
    await state.composition?.source.refresh();
    expect(await everyoneTries()).toEqual({
      operator: "served",
      invited: "served",
      stranger: waitlistLine,
    });

    // Step 4: a sign-off on all but one leaves it blocked, and names the one.
    const world = await state.composition?.world();
    if (!world) throw new Error("No composition.");
    const inForce = marketBlockers(world, "us").inForce.map(({ key }) => key);
    expect(inForce.length).toBeGreaterThan(50);
    const last = "pci-dss/no-stored-pan-in-hosted-product";
    expect(inForce).toContain(last);
    await signOffWhatBlocks("us", "inForce");
    expect(
      (
        await pnpmCtl([
          "signoff",
          "--obligation",
          last,
          "--revoke",
          "--reason",
          "Not yet",
        ])
      ).code
    ).toBe(0);
    await state.composition?.source.refresh();
    const stillBlocked = await pnpmCtl([
      "compliance",
      "--market",
      "us",
      "--json",
    ]);
    expect(stillBlocked.code).toBe(0);
    expect(stillBlocked.out).toContain(last);
    const oneLeft = await pnpmCtl([
      "set",
      "markets.us.status",
      "beta",
      "--reason",
      "Go",
    ]);
    expect(oneLeft.code).toBe(1);
    expect(oneLeft.err).toContain(last);

    // Step 5: the last one lets it move to beta, and only the invited get in.
    expect(
      (
        await pnpmCtl([
          "signoff",
          "--obligation",
          last,
          "--by",
          "Outside counsel",
          "--evidence",
          "https://example.com/memo",
          "--expires",
          "2027-06-01",
        ])
      ).code
    ).toBe(0);
    expect(
      (await pnpmCtl(["compliance", "--market", "us", "--for", "beta"])).code
    ).toBe(0);
    expect(
      (await pnpmCtl(["set", "markets.us.status", "beta", "--reason", "Go"]))
        .code
    ).toBe(0);
    await state.composition?.source.refresh();
    expect((await pnpmCtl(["doctor"])).code).toBe(0);
    expect(await everyoneTries()).toEqual({
      // Being an operator opens `internal` and nothing else.
      operator: inviteLine,
      invited: "served",
      stranger: inviteLine,
    });

    // Step 6: in December, what starts on New Year's Day already keeps it out of live.
    clock = Date.parse("2026-12-20T12:00:00Z");
    const notYet = await pnpmCtl([
      "set",
      "markets.us.status",
      "live",
      "--reason",
      "Go",
    ]);
    expect(notYet.code).toBe(1);
    expect(notYet.err).toContain("starting within 30 days");
    expect(notYet.err).toContain("us-ca-sb1119/age-determination");
    expect(
      (await pnpmCtl(["compliance", "--market", "us", "--for", "live"])).code
    ).toBe(1);

    // Step 7: once those are signed too, it can go live, and everyone is served.
    await signOffWhatBlocks("us", "dueSoon");
    expect(
      (await pnpmCtl(["set", "markets.us.status", "live", "--reason", "Go"]))
        .code
    ).toBe(0);
    await state.composition?.source.refresh();
    const afterLive = await pnpmCtl(["doctor"]);
    expect(afterLive.err).toBe("");
    expect(afterLive.code).toBe(0);
    expect(await everyoneTries()).toEqual({
      operator: "served",
      invited: "served",
      stranger: "served",
    });

    // Step 8: withdrawing one sign-off holds it down at once, with no deploy and no restart.
    expect(
      (
        await pnpmCtl([
          "signoff",
          "--obligation",
          last,
          "--revoke",
          "--reason",
          "Withdrawn",
        ])
      ).code
    ).toBe(0);
    await state.composition?.source.refresh();
    expect(await everyoneTries()).toEqual(closed);
    const doctor = await pnpmCtl(["doctor"]);
    expect(doctor.code).toBe(1);
    expect(doctor.err).toContain("compliance.unmet_in_force");
    expect(doctor.err).toContain(last);
    const rollout = await pnpmCtl(["rollout"]);
    expect(rollout.out).toContain("us: live, held at waitlist");

    // Step 9: signing again brings it back, and a sign-off that runs out does the same as
    // withdrawing it, on the day after, with nobody doing anything.
    expect(
      (
        await pnpmCtl([
          "signoff",
          "--obligation",
          last,
          "--by",
          "Outside counsel",
          "--evidence",
          "https://example.com/memo",
          "--expires",
          "2027-01-10",
        ])
      ).code
    ).toBe(0);
    await state.composition?.source.refresh();
    expect((await everyoneTries()).stranger).toBe("served");
    clock = Date.parse("2027-01-10T12:00:00Z");
    expect((await everyoneTries()).stranger).toBe("served");
    clock = Date.parse("2027-01-11T12:00:00Z");
    expect(await everyoneTries()).toEqual(closed);

    // Step 10: past the market's own review date it falls back, whatever is signed.
    expect(
      (
        await pnpmCtl([
          "signoff",
          "--obligation",
          last,
          "--by",
          "Outside counsel",
          "--evidence",
          "https://example.com/memo",
          "--expires",
          "2027-06-01",
        ])
      ).code
    ).toBe(0);
    await state.composition?.source.refresh();
    expect((await everyoneTries()).stranger).toBe("served");
    // A date can only come forward by a row, and every adapter's own review lapses after this.
    expect(
      (
        await pnpmCtl([
          "set",
          "markets.us.reviewBy",
          "2027-01-12",
          "--reason",
          "Sooner",
        ])
      ).code
    ).toBe(0);
    await state.composition?.source.refresh();
    expect((await everyoneTries()).stranger).toBe("served");
    clock = Date.parse("2027-01-13T12:00:00Z");
    expect(await everyoneTries()).toEqual(closed);
    const lapsed = await pnpmCtl(["doctor"]);
    expect(lapsed.code).toBe(1);
    expect(lapsed.err).toContain("compliance.review_lapsed");

    // Step 11: and turning it off is always allowed, and needs nothing signed.
    expect(
      (await pnpmCtl(["set", "markets.us.status", "off", "--reason", "Stop"]))
        .code
    ).toBe(0);
    await state.composition?.source.refresh();
    const off =
      "UltraAgent is an AI agent and isn't available where you are yet.";
    expect(await everyoneTries()).toEqual({
      operator: off,
      invited: off,
      stranger: off,
    });
  });
});

describe("a market whose number lands in a sub-national key", () => {
  it("resolves on the real config", () => {
    expect(resolveMarketForPhone(controlPlane, "+12125550100")).toMatchObject({
      market: "us-ny",
      status: "waitlist",
    });
  });
});
