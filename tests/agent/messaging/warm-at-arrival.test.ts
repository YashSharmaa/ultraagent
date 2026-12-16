/**
 * Memory search's warm-up as a message comes in (decision BFC4), through the one caller that asks
 * for it, `answerInboundMessage`: the real route handler, gate, control plane and SQL, the real
 * Telegram adapter over HTTP to a fake Bot API, and the real OpenAI adapter over HTTP to a fake
 * OpenAI. The market's memory search is a stand-in whose `warm` is counted, held or made to fail,
 * so each of the caller's conditions shows: asked once beside triage and never waited for; not at
 * the spend ceiling, not while an erasure runs, not for a throttled message, not where the market's
 * memory search is off; and a warm-up that fails or never answers changes nothing a person gets
 * and puts nothing of theirs in a log line. Made-up people and words.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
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
import type * as Abuse from "@agent/lib/messaging/abuse";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type * as Settings from "@config/settings";
import { readEverySignoff } from "@tests/helpers/compliance";
import type { JsonObject } from "@core/control-plane/types";
import { consentOptionId } from "@core/turn/onboarding";
import { user } from "@db/schema/auth";
import {
  channelDeclines,
  channelDoorEvents,
  channelIdentities,
  channelOnboarding,
  conversationMessages,
  conversations,
  conversationTurns,
  memoryDocuments,
} from "@db/schema/messaging";
import { rightsRequests } from "@db/schema/rights";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { readConversationActivity } from "@db/services/messaging";
import type { TurnMessage } from "@agent/lib/messaging/inbound";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import {
  contactUpdate,
  startFakeTelegram,
  tapUpdate,
  textUpdate,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { viewOf } from "@tests/helpers/session-view";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "987654:warm-at-arrival-token";
const secret = "warm-at-arrival-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
/** The fake Bot API's own default sender, so every update is theirs. */
const person = 4242;
const usNumber = "+12025550144";
/** Their words, which must reach no log line whatever the warm-up does. */
const theirWords = "did Meera send the Lisbon itinerary yet?";
const blobDir = mkdtempSync(join(tmpdir(), "warm-at-arrival-blob-"));

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
  /** Memory search's switch at `internal`, where a test turns it off; `undefined` is the file's. */
  memorySearchOn?: boolean;
  /** What the throttle reads for the next message, where a test sets it; else the real read. */
  throttle?: Awaited<ReturnType<typeof Abuse.throttleNow>>;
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
// The settings file owns the switch the warm-up reads first.
vi.mock("@config/settings", async (importOriginal) => {
  const real = await importOriginal<typeof Settings>();
  return {
    ...real,
    memorySearchConfig: {
      ...real.memorySearchConfig,
      enabled: {
        ...real.memorySearchConfig.enabled,
        get internal() {
          return (
            state.memorySearchOn ?? real.memorySearchConfig.enabled.internal
          );
        },
      },
    },
  };
});
// The abuse module owns the throttle's read; a founder at `internal` is never throttled for real.
vi.mock("@agent/lib/messaging/abuse", async (importOriginal) => {
  const real = await importOriginal<typeof Abuse>();
  return {
    ...real,
    throttleNow: (input: Parameters<typeof real.throttleNow>[0]) =>
      state.throttle === undefined
        ? real.throttleNow(input)
        : Promise.resolve(state.throttle),
  };
});

const { createMessagingChannel } = await import("@agent/lib/messaging/channel");

interface SentTurn {
  readonly message: TurnMessage;
  readonly at: number;
  readonly options: {
    readonly auth: { readonly attributes: Record<string, string> };
    readonly context: readonly string[];
  };
}

const sent: SentTurn[] = [];
const pending: Promise<void>[] = [];

async function* noSessionLines() {
  await Promise.resolve();
  yield* [];
}

function routeArgs() {
  return {
    from: () => ({
      send: (message: TurnMessage, options: SentTurn["options"]) => {
        sent.push({ message, options, at: performance.now() });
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
  readonly events: Readonly<
    Record<
      string,
      (
        event: { readonly type: string; readonly data: JsonObject },
        ctx: never
      ) => void | Promise<void>
    >
  >;
}

// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these are the
// parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const channel = createMessagingChannel({
  channel: "telegram",
  path: "/webhooks/telegram",
}) as unknown as CapturedDefinition;

let bot: FakeTelegram;
let ai: FakeOpenai;
let skewMs = 0;

/** Each time the stand-in's `warm` was asked, and what it answers with. */
const warmAsked: number[] = [];
let warmAnswer: () => Promise<void> = () => Promise.resolve();
/** Whether the next message reads as at the spend ceiling, through the composition's meter. */
let atCeiling = false;

type GatedMemorySearch = ReturnType<Composition["stackFor"]>["memorySearch"];

/** The market's memory search: an embedder whose `warm` is observable, and no reranker. */
const memorySearch: GatedMemorySearch = {
  models: () =>
    Promise.resolve({
      embedder: {
        model: "stand-in-embedder",
        embed: (texts) =>
          Promise.resolve(texts.map(() => Float32Array.of(1, 0, 0, 0))),
        warm: () => {
          warmAsked.push(performance.now());
          return warmAnswer();
        },
      },
      reranker: undefined,
    }),
};

/** The US market at `internal`, as the founders have it: memory search is on there (FD1). */
function buildComposition(): Composition {
  const real = createComposition({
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
      const url = new URL(input instanceof Request ? input.url : input);
      return url.host === "api.telegram.org"
        ? bot.fetch(input, init)
        : ai.fetch(input, init);
    },
  });
  return {
    ...real,
    stackFor: (market, options) => ({
      ...real.stackFor(market, options),
      memorySearch,
    }),
    meter: {
      ...real.meter,
      spendState: (market, subject) =>
        atCeiling
          ? Promise.resolve("ceiling")
          : real.meter.spendState(market, subject),
    },
  };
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

/** The turn's answer and its end, so the next message starts a turn of its own. */
async function settle(turn: SentTurn | undefined) {
  if (!turn) return;
  const ctx = {
    session: {
      id: "session",
      auth: { current: turn.options.auth, initiator: null },
    },
    view: viewOf([]),
  };
  const fire = async (name: string, data: JsonObject) => {
    const handler = channel.events[name];
    if (!handler) throw new Error(`The channel does not handle ${name}.`);
    // SAFETY: the handlers read the session's auth and its id, both given here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handler's context in part.
    await handler({ type: name, data }, ctx as never);
  };
  await fire("content.completed", {
    kind: "text",
    partId: "part-1",
    phase: "reply",
    value: "Okay.",
    runId: "run-1",
  });
  await fire("turn.settled", { outcome: "completed", turnId: "t", runId: "r" });
}

/**
 * A message in, and the turn it starts, settled after. Where `within` is given, the delivery is
 * given that long and no more, so a caller that waited on the warm-up shows as no turn, not a hang.
 */
async function deliver(update: JsonObject, within?: number) {
  skewMs += 5000;
  const before = sent.length;
  const delivery = (async () => {
    const response = await post(update);
    await Promise.all(pending.splice(0));
    return response;
  })();
  const response =
    within === undefined
      ? await delivery
      : await Promise.race([
          delivery,
          new Promise<undefined>((done) => setTimeout(done, within)),
        ]);
  if (sent.length > before) await settle(sent.at(-1));
  return response;
}

/** Chat, words wanted, no danger; and a plain EQ read, all at once. */
function plainTriage(): FakeReply {
  const eqRead: JsonObject[] = [
    {
      type: "choice",
      name: "reply_needs",
      choice: "just_the_task",
      confidence: 0.95,
    },
  ];
  const firstPart: JsonObject[] = [
    { type: "choice", name: "route", choice: "chat", confidence: 1 },
    { type: "predicate", name: "needs_words", probability: 1 },
    { type: "choice", name: "danger", choice: "none", confidence: 0.99 },
  ];
  return {
    kind: "from_request",
    reply: (request) => ({
      kind: "json",
      body: {
        answers: JSON.stringify(request.body).includes('"reply_needs"')
          ? eqRead
          : firstPart,
      },
    }),
  };
}

/** Someone through the door and talked to once, with the warm-up count emptied after. */
async function personTalkedTo() {
  ai.script(plainTriage());
  await deliver(textUpdate("/start", { fromId: person }));
  await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: person }));
  await deliver(contactUpdate(usNumber, { fromId: person, userId: person }));
  await testDb.update(channelIdentities).set({ ageStatus: "adult" });
  await deliver(textUpdate("hello again", { messageId: 20 }));
  const subjectHash = sent.at(-1)?.options.auth.attributes.subjectHash ?? "";
  expect(subjectHash).not.toBe("");
  const [owner] = await testDb.select({ id: user.id }).from(user).limit(1);
  if (!owner) throw new Error("Nobody signed up.");
  sent.length = 0;
  warmAsked.length = 0;
  ai.script(plainTriage());
  return { userId: owner.id, subjectHash };
}

/** Every line written to the console while `work` runs, and what it returned. */
async function linesWhile<T>(work: () => Promise<T>) {
  const lines: string[] = [];
  const capture = (...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  };
  const spies = [
    vi.spyOn(console, "error").mockImplementation(capture),
    vi.spyOn(console, "warn").mockImplementation(capture),
    vi.spyOn(console, "log").mockImplementation(capture),
    vi.spyOn(console, "info").mockImplementation(capture),
  ];
  try {
    return { result: await work(), lines };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/** What a person's message became: the turn the agent was handed, and the words the bot sent. */
function whatTheyGot() {
  const turn = sent.at(-1);
  return {
    turns: sent.length,
    message: turn?.message,
    context: turn?.options.context.filter(
      // The turn's own clock line moves with the test's clock, and nothing else here does.
      (line) => !/\d{1,2}:\d{2}/u.test(line)
    ),
    botSends: bot.calls.length,
  };
}

/** Until the warm-up's own background work has had its turn to run. */
async function settledBackground() {
  await new Promise((done) => setTimeout(done, 50));
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  bot = await startFakeTelegram(token);
  ai = await startFakeOpenai();
});

/** Nobody here yet, and every stand-in as the file has it. */
async function wipe() {
  await testDb.delete(rightsRequests);
  await testDb.delete(memoryDocuments);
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
  warmAsked.length = 0;
  warmAnswer = () => Promise.resolve();
  atCeiling = false;
  state.memorySearchOn = undefined;
  state.throttle = undefined;
  skewMs = 0;
  bot.reset();
  ai.requests.length = 0;
  state.composition = buildComposition();
}

beforeEach(wipe);

/**
 * One person from the start, whose message meets a warm-up that answers as given: what they got,
 * every console line while it ran, and their subject's hash.
 */
async function answeredWith(answer: () => Promise<void>) {
  await wipe();
  const { subjectHash } = await personTalkedTo();
  bot.reset();
  warmAnswer = answer;
  const { lines } = await linesWhile(async () => {
    await deliver(textUpdate(theirWords, { messageId: 35 }), 10_000);
    await settledBackground();
  });
  return { got: whatTheyGot(), asked: warmAsked.length, lines, subjectHash };
}

/** None of their words, their number or who they are in any line. */
function nothingOfTheirs(lines: readonly string[], subjectHash: string) {
  const logged = lines.join("\n");
  for (const personal of [
    theirWords,
    "Lisbon",
    usNumber,
    subjectHash,
    String(person),
  ]) {
    expect(logged).not.toContain(personal);
  }
  return logged;
}

afterAll(async () => {
  await bot.close();
  await ai.close();
  await pglite.close();
  rmSync(blobDir, { recursive: true, force: true });
});

describe(
  "memory search's warm-up as a message comes in (BFC4)",
  { timeout: 60_000 },
  () => {
    it("is asked once for an ordinary message, before the turn goes, and the turn never waits on it", async () => {
      await personTalkedTo();
      // A warm-up that has not answered by the time the turn goes, nor long after.
      const held = Promise.withResolvers<undefined>();
      warmAnswer = () => held.promise;
      await deliver(textUpdate(theirWords, { messageId: 30 }), 10_000);
      const turn = sent.at(-1);
      if (!turn) throw new Error("The turn waited on the warm-up.");
      expect(warmAsked).toHaveLength(1);
      // Asked as the message came in, beside triage: before the turn was handed to the agent.
      expect(warmAsked[0]).toBeLessThan(turn.at);
      held.resolve(undefined);
    });

    it("is not asked for a person at their spend ceiling", async () => {
      await personTalkedTo();
      atCeiling = true;
      const response = await deliver(textUpdate(theirWords, { messageId: 31 }));
      expect(response?.ok).toBe(true);
      await settledBackground();
      expect(warmAsked).toEqual([]);
    });

    it("is not asked while their erasure is under way", async () => {
      const { userId, subjectHash } = await personTalkedTo();
      const now = new Date();
      await testDb.insert(rightsRequests).values({
        kind: "erase",
        status: "running",
        userId,
        subjectHash,
        channel: "telegram",
        market: "us",
        dueWords: "within 30 days",
        targetAt: now,
        keepUntil: now,
      });
      const response = await deliver(textUpdate(theirWords, { messageId: 32 }));
      expect(response?.ok).toBe(true);
      await settledBackground();
      expect(warmAsked).toEqual([]);
    });

    it("is not asked for a throttled message", async () => {
      await personTalkedTo();
      state.throttle = {
        outcome: "quiet",
        reason: "rate",
        liftsAt: Date.now() + 60 * 60_000,
        noticeKey: undefined,
      };
      const response = await deliver(textUpdate(theirWords, { messageId: 33 }));
      expect(response?.ok).toBe(true);
      await settledBackground();
      expect(warmAsked).toEqual([]);
    });

    it("is not asked where the market's memory search is off", async () => {
      await personTalkedTo();
      state.memorySearchOn = false;
      await deliver(textUpdate(theirWords, { messageId: 34 }));
      expect(sent.at(-1)).toBeDefined();
      await settledBackground();
      expect(warmAsked).toEqual([]);
    });

    it("that throws changes nothing they get, and logs nothing of theirs", async () => {
      const asBefore = await answeredWith(() => Promise.resolve());
      expect(asBefore.asked).toBe(1);
      expect(asBefore.got.turns).toBe(1);
      const failed = await answeredWith(() =>
        Promise.reject(new Error(`refused: ${theirWords} from ${usNumber}`))
      );
      expect(failed.asked).toBe(1);
      expect(failed.got).toEqual(asBefore.got);
      expect(nothingOfTheirs(failed.lines, failed.subjectHash)).toContain(
        "[messaging] memory search warm failed"
      );
    });

    it("that never answers changes nothing they get, and logs nothing of theirs", async () => {
      const asBefore = await answeredWith(() => Promise.resolve());
      expect(asBefore.got.turns).toBe(1);
      const silent = await answeredWith(
        () => new Promise<void>(() => undefined)
      );
      expect(silent.asked).toBe(1);
      expect(silent.got).toEqual(asBefore.got);
      nothingOfTheirs(silent.lines, silent.subjectHash);
    });
  }
);
