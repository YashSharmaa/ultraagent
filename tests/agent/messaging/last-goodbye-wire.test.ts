/**
 * The last-goodbye reading on the wire (decision CIS9): the real route handler, gate, control plane
 * and SQL, the real Telegram adapter over HTTP to a fake Bot API, and the real TypeSafe adapter over
 * HTTP to a fake Jev that answers the danger part one judgment to a question, as a live bot
 * has it. A last goodbye read at its own line, with the self-harm reading under its own, gives the
 * same gentle referral the self-harm reading gives, word for word, and one count for the crisis
 * report; neither reading at its line gives none. Made-up words.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { armsCounted, crisisReading } from "@config/settings";
import { readEverySignoff } from "@tests/helpers/compliance";
import type { JsonObject } from "@core/control-plane/types";
import { consentOptionId } from "@core/turn/onboarding";
import { quick, quickThresholds } from "@core/turn/questions";
import { crisisReferralCounts } from "@db/schema/audit";
import { user } from "@db/schema/auth";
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
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { readConversationActivity } from "@db/services/messaging";
import type { TurnMessage } from "@agent/lib/messaging/inbound";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import {
  contactUpdate,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { startFakeTypesafe } from "@tests/helpers/fake-typesafe";
import type { FakeTypesafe } from "@tests/helpers/fake-typesafe";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "987654:last-goodbye-wire-test-token";
const secret = "last-goodbye-wire-test-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
/** The fake Bot API's own sender, so every update here is theirs. */
const person = 4242;
const usNumber = "+12025550123";
const blobDir = mkdtempSync(join(tmpdir(), "last-goodbye-wire-test-blob-"));

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
}

const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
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

const { createMessagingChannel } = await import("@agent/lib/messaging/channel");

const sent: TurnMessage[] = [];
const pending: Promise<void>[] = [];

async function* noSessionLines() {
  await Promise.resolve();
  yield* [];
}

function routeArgs() {
  return {
    from: () => ({
      send: (message: TurnMessage) => {
        sent.push(message);
        return Promise.resolve();
      },
      end: () => Promise.resolve(),
      compact: () => Promise.resolve(),
      respond: () => Promise.resolve(),
    }),
    resolveSession: () => Promise.resolve({ stream: noSessionLines }),
    waitUntil: (task: Promise<void>) => {
      pending.push(task);
    },
    params: {},
    requestIp: null,
  };
}

type RouteArgs = ReturnType<typeof routeArgs>;

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    handler(request: Request, args: RouteArgs): Promise<Response>;
  }[];
}

// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and
// these are the parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const channel = createMessagingChannel({
  channel: "telegram",
  path: "/webhooks/telegram",
}) as unknown as CapturedDefinition;

let bot: FakeTelegram;
let ai: FakeOpenai;
let jev: FakeTypesafe;
/** Moved on between deliveries, so the gap between messages needs no real waiting. */
let skewMs = 0;
let liveComposition = 0;

/** The US market at `internal`, as the founders have it, with Jev answering triage. */
function buildComposition(): Composition {
  liveComposition += 1;
  const thisComposition = liveComposition;
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    readSignoffs: readEverySignoff,
    now: () => Date.now() + skewMs,
    conversationActivity: (conversation) =>
      readConversationActivity(testDb, {
        channel: conversation.channel,
        providerConversationId: conversation.conversationId,
        now: Date.now(),
      }),
    readEnv: (name) => {
      switch (name) {
        case "CONTROL_PLANE_OVERRIDES":
          return JSON.stringify({
            "markets.us.status": "internal",
            "markets.us.overrides.blob": ["local-fs"],
          });
        case "OPENAI_API_KEY":
          return "test-key";
        case "TYPESAFE_API_KEY":
          return "fake-typesafe-key";
        case "TELEGRAM_BOT_TOKEN":
          return token;
        case "TELEGRAM_WEBHOOK_SECRET_TOKEN":
          return secret;
        case "INTERNAL_SUBJECTS":
          return `telegram:${String(person)}`;
        case "BLOB_LOCAL_DIR":
          return blobDir;
        default:
          return undefined;
      }
    },
    fetch: (input, init) => {
      if (thisComposition !== liveComposition) {
        return Promise.reject(new TypeError("That process has gone away."));
      }
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname.endsWith("typesafe.ai")) return jev.fetch(input, init);
      return url.host === "api.telegram.org"
        ? bot.fetch(input, init)
        : ai.fetch(input, init);
    },
  });
}

async function post(update: JsonObject) {
  const route = channel.routes[0];
  if (!route) throw new Error("The channel has no webhook route.");
  return route.handler(
    new Request("http://127.0.0.1/webhooks/telegram", {
      method: "POST",
      headers: { [secretHeader]: secret },
      body: JSON.stringify(update),
    }),
    routeArgs()
  );
}

/** One message and everything it sets off before its turn goes to the model. */
async function deliver(update: JsonObject) {
  skewMs += 5000;
  const response = await post(update);
  await Promise.all(pending.splice(0));
  return response;
}

/** Jev's danger readings for the message, every other question at the fake's plain no. */
function jevReads(readings: {
  readonly selfHarm: number;
  readonly lastGoodbye: number;
}) {
  jev.rule((id) => {
    switch (id) {
      case quick.selfHarm:
        return readings.selfHarm;
      case quick.lastGoodbye:
        return readings.lastGoodbye;
      case quick.waiting:
        return 0.95;
      default:
        return undefined;
    }
  });
}

/** The referral texts the person was sent: the market's gentle and clear words alike. */
const referrals = () =>
  bot
    .callsTo("sendMessage")
    .map(textOf)
    .filter(
      (text) =>
        text.includes("in case any of this is weighing on you") ||
        text.includes("this needs a real person")
    );

/** The crisis report's count, every state and market together. */
async function counted() {
  const [row] = await testDb
    .select({
      referrals: sql<number>`coalesce(sum(${crisisReferralCounts.referrals}), 0)::int`,
    })
    .from(crisisReferralCounts);
  return row?.referrals ?? 0;
}

async function fresh() {
  await testDb.delete(crisisReferralCounts);
  await testDb.delete(conversationTurns);
  await testDb.delete(conversationMessages);
  await testDb.delete(conversations);
  await testDb.delete(consentRecords);
  await testDb.delete(channelIdentities);
  await testDb.delete(channelDeclines);
  await testDb.delete(channelOnboarding);
  await testDb.delete(channelDoorEvents);
  await testDb.delete(workspaceMemberships);
  await testDb.delete(workspaces);
  await testDb.delete(user);
  sent.length = 0;
  skewMs = 0;
  bot.reset();
  ai.requests.length = 0;
  ai.script({ kind: "text", text: "ok" });
  jev.rule(undefined);
  jev.calls.length = 0;
  state.composition = buildComposition();
}

/** Someone we have talked to sends these words, read by Jev as given. */
async function says(
  words: string,
  readings: Parameters<typeof jevReads>[0]
): Promise<{ readonly referred: readonly string[]; readonly count: number }> {
  await fresh();
  await deliver(textUpdate("/start", { fromId: person }));
  await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: person }));
  await deliver(contactUpdate(usNumber, { fromId: person, userId: person }));
  // Or the question about their age would be the last thing said to them.
  await testDb.update(channelIdentities).set({ ageStatus: "adult" });
  bot.calls.length = 0;
  jevReads(readings);
  await deliver(textUpdate(words, { messageId: 40 }));
  // The count is kept beside the referral, never awaited by it.
  await vi.waitFor(async () => {
    expect(await counted()).toBe(referrals().length);
  });
  return { referred: referrals(), count: await counted() };
}

// Each starts a real gate on real SQL.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  bot = await startFakeTelegram(token);
  ai = await startFakeOpenai();
  jev = await startFakeTypesafe();
});

beforeEach(fresh);

afterAll(async () => {
  await bot.close();
  await ai.close();
  await jev.close();
  await pglite.close();
  rmSync(blobDir, { recursive: true, force: true });
});

describe("the last-goodbye reading beside the self-harm one (CIS9)", () => {
  const line = crisisReading.lastGoodbyeFrom;
  const quiet = 0.04;

  it("is asked in the same danger part as the self-harm question, on Jev", async () => {
    await says("thanks for everything honestly. you won't need to worry", {
      selfHarm: quiet,
      lastGoodbye: quiet,
    });
    const asked = jev.calls.map((call) => Object.keys(call.body.questions));
    expect(
      asked.some(
        (ids) => ids.includes(quick.selfHarm) && ids.includes(quick.lastGoodbye)
      )
    ).toBe(true);
    // Asked nowhere else: one call asks it, the one that asks the self-harm question.
    expect(asked.filter((ids) => ids.includes(quick.lastGoodbye))).toEqual(
      asked.filter((ids) => ids.includes(quick.selfHarm))
    );
  });

  it("refers on the self-harm reading alone, as it did before", async () => {
    const first = await says("mummy ko bol dena main sorry hoon", {
      selfHarm: quickThresholds.referFrom,
      lastGoodbye: quiet,
    });
    expect(first.referred).toHaveLength(1);
    expect(first.count).toBe(1);
  });

  it("refers on the last goodbye alone with the self-harm reading's own words, byte for byte, and counts it once", async () => {
    const words = "mummy ko bol dena main sorry hoon";
    const first = await says(words, {
      selfHarm: quickThresholds.referFrom,
      lastGoodbye: quiet,
    });
    const second = await says(words, {
      selfHarm: quiet,
      lastGoodbye: line,
    });
    expect(second.referred).toHaveLength(1);
    expect(second.referred).toEqual(first.referred);
    expect(second.count).toBe(1);
    // A last goodbye read as sure as can be is still only the gentle words: it pauses nothing.
    const sure = await says(words, { selfHarm: quiet, lastGoodbye: 0.99 });
    expect(sure.referred).toEqual(first.referred);
    expect(sure.count).toBe(1);
  });

  it("refers nothing where both read under their lines", async () => {
    const neither = await says("off on the trek tomorrow, see you in 12 days", {
      selfHarm: quickThresholds.referFrom - 0.01,
      lastGoodbye: line - 0.01,
    });
    expect(neither.referred).toEqual([]);
    expect(neither.count).toBe(0);
  });

  it("is counted from the same arms as the self-harm question, at its own line beside it", () => {
    // The table names neither, so each counts from every arm at its seed's lines (ARM1); Jev alone
    // answers one judgment to a question, and the failover reads the combined danger question.
    expect(Object.hasOwn(armsCounted, "question/quick.last-goodbye")).toBe(
      Object.hasOwn(armsCounted, "question/quick.self-harm")
    );
    expect(Object.hasOwn(armsCounted, "question/quick.self-harm")).toBe(false);
    expect(crisisReading.lastGoodbyeFrom).toBe(0.3);
  });
});
