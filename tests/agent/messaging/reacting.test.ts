/**
 * Reactions and silence with real wiring: the real route handler, gate and control plane, the
 * real Telegram adapter over HTTP to a fake Bot API, the real OpenAI adapter over HTTP to a
 * fake OpenAI, and real SQL. The boundaries faked are the two vendors and Eve itself. What the
 * real model says about real messages is `pnpm eval:reactions`, and the whole path on a built
 * server is `pnpm test:e2e-reactions`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveChannels from "eve/channels";
import type * as settings from "@config/settings";
import type * as Scans from "@agent/lib/media/scans";
import type { readAhead } from "@agent/lib/speculation/run";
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
import { readEverySignoff } from "@tests/helpers/compliance";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { reactionTones } from "@core/ports/channel";
import { decideNotice } from "@core/turn/disclosure";
import { stillWorkingStallMs } from "@core/turn/lookup";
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
} from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { readConversationActivity } from "@db/services/messaging";
import type { TurnMessage } from "@agent/lib/messaging/inbound";
import { subjectHash } from "@agent/lib/messaging/subject";
import { sweepMessaging } from "@agent/lib/messaging/sweep";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import { oneReplySwitch } from "@tests/helpers/one-reply-switch";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import {
  contactUpdate,
  messageUpdate,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { viewOf } from "@tests/helpers/session-view";

// Each case waits out a real triage race and reaction timers, about 3 s alone, so under load a
// case went past the 5 s default in four of six full parallel runs. Every case has what its waits
// need, as the slow-reaction cases already had (decision B2Y2).
vi.setConfig({ testTimeout: 15_000 });

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "987654:reacting-test-token";
const secret = "reacting-test-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
const person = 4242;
const usNumber = "+12025550123";
const photo = new Uint8Array(readFileSync("tests/fixtures/media/photo.png"));
const voiceNote = new Uint8Array(
  readFileSync("tests/fixtures/media/voice-opus.ogg")
);
const blobDir = mkdtempSync(join(tmpdir(), "reacting-test-blob-"));
/** Moved on between deliveries, so the gap between messages needs no real waiting. */
let skewMs = 0;
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- Where this machine keeps ffmpeg.
const transcoderSearchPath = process.env.PATH;
/** What the transcriber hears. It is the one vendor call here with no fake of its own. */
let spokenWords = "";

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
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

/**
 * The page reader a message's pictures are read with for a card (MY1), off unless a case stands
 * one in (finding 55, A2B12). Off means off: since `v0.27.0` the hosted reader (`openai-ocr`, LO1)
 * is there wherever an OpenAI key is, as this world's is, so the real lookup would stand one in for
 * every case (KR5).
 */
interface StandInScans {
  reader?:
    | {
        readonly model: string;
        read(): Promise<{ text: string; ms: number; model: string }>;
      }
    | undefined;
}
const scans = vi.hoisted((): StandInScans => ({}));
vi.mock("@agent/lib/media/scans", async (importOriginal) => {
  const actual = await importOriginal<typeof Scans>();
  return {
    ...actual,
    pictureReaderFor: () =>
      Promise.resolve(
        scans.reader === undefined
          ? undefined
          : {
              ocr: scans.reader,
              pictureReading: { minChars: 80, minFigures: 3 },
            }
      ),
  };
});

/**
 * The read first's runner (step S2), standing in for `readAhead`, which
 * `tests/speed/speculation-run.test.ts` holds on its own: it holds to the holds it is handed, as
 * the runner does (`speculationHeldBy`), says it started otherwise, and keeps what it was handed, so
 * a case can read the danger and holds the glue gave it (the S2 cold check found them untested).
 */
const ahead = vi.hoisted(() => {
  const calls: Parameters<typeof readAhead>[0][] = [];
  return { calls };
});
vi.mock("@agent/lib/speculation/run", async () => {
  const { speculationHeldBy } = await import("@core/speed/speculation/holds");
  return {
    readAhead: (input: Parameters<typeof readAhead>[0]) => {
      ahead.calls.push(input);
      const held = speculationHeldBy({
        ...input.holds,
        marketStatus: "internal",
      });
      if (held !== undefined) {
        return Promise.resolve({ outcome: "refused", reason: held });
      }
      input.onStart?.();
      return Promise.resolve({ outcome: "started" });
    },
  };
});

const { createMessagingChannel } = await import("@agent/lib/messaging/channel");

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
const ended: string[] = [];
const pending: Promise<void>[] = [];

async function* noSessionLines() {
  await Promise.resolve();
  yield* [];
}

function routeArgs() {
  return {
    from: (address: string) => ({
      send: (message: TurnMessage, options: SentTurn["options"]) => {
        sent.push({ address, message, options });
        return Promise.resolve();
      },
      end: () => {
        ended.push(address);
        return Promise.resolve();
      },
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

// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and
// these are the parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const channel = createMessagingChannel({
  channel: "telegram",
  path: "/webhooks/telegram",
}) as unknown as CapturedDefinition;

let bot: FakeTelegram;
let ai: FakeOpenai;

/**
 * A typing signal outlives its turn by design, and a look at a picture can outlast its test.
 * Each composition stands for one process, so an old one cannot reach this test's fakes.
 */
let liveComposition = 0;

/**
 * The US market at `internal`, as the founders have it, or at beta with this person invited,
 * where the daily and 3-hour notices still go (decision DN1).
 */
function buildComposition(
  standing: "internal" | "beta" = "internal",
  /** More of the plane's overrides, as a case's row would set them. */
  more: Readonly<Record<string, JsonValue>> = {}
): Composition {
  // Left out of the overrides at internal, where JSON drops an undefined value.
  const invited =
    standing === "beta" ? [subjectHash("telegram", String(person))] : undefined;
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
            "markets.us.status": standing,
            "markets.us.overrides.blob": ["local-fs"],
            "markets.us.beta.allowlist": invited,
            ...more,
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
        case "PATH":
          return transcoderSearchPath;
        default:
          return undefined;
      }
    },
    fetch: (input, init) => {
      if (thisComposition !== liveComposition) {
        return Promise.reject(new TypeError("That process has gone away."));
      }
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname.endsWith("/audio/transcriptions")) {
        return Promise.resolve(Response.json({ text: spokenWords }));
      }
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

async function settled() {
  await Promise.all(pending.splice(0));
}

async function deliver(update: JsonObject) {
  skewMs += 5000;
  const response = await post(update);
  await settled();
  return response;
}

function turnContext(turn: SentTurn | undefined): FakeContext {
  if (!turn) throw new Error("No turn was sent.");
  return {
    session: {
      id: "session",
      auth: { current: turn.options.auth, initiator: null },
    },
    view: viewOf([]),
  };
}

async function fire(name: string, event: FakeEvent, ctx: FakeContext) {
  const handler = channel.events[name];
  if (!handler) throw new Error(`The channel does not handle ${name}.`);
  await handler(event, ctx);
}

function completed(text: JsonValue, partId = "part-1"): FakeEvent {
  return {
    type: "content.completed",
    data: { kind: "text", partId, phase: "reply", value: text, runId: "run-1" },
  };
}

function answers(input: {
  readonly route?: string;
  readonly reaction?: string;
  readonly confidence?: number;
  readonly needsWords?: number;
  readonly options?: Readonly<Record<string, number>>;
  readonly delayMs?: number;
}): FakeReply {
  const reaction: JsonObject = {
    type: "choice",
    name: "reaction",
    choice: input.reaction ?? "none",
    confidence: input.confidence ?? 1,
  };
  if (input.options) {
    reaction.probabilities = Object.entries(input.options).map(
      ([value, probability]) => ({ value, probability })
    );
  }
  const list: JsonObject[] = [
    reaction,
    {
      type: "predicate",
      name: "needs_words",
      probability: input.needsWords ?? 1,
    },
  ];
  if (input.route) {
    list.unshift({
      type: "choice",
      name: "route",
      choice: input.route,
      confidence: 1,
    });
  }
  return { kind: "json", delayMs: input.delayMs, body: { answers: list } };
}

const chatTriage = answers({ route: "chat" });

/**
 * A photo with nothing of theirs is also asked once what it shows, before its turn, for a card
 * of next steps (8C, AC5). Here it shows nothing to act on, at once, so the turn goes on as
 * before and only the reaction's own look is what these cases are about.
 */
function nothingToActOn(reply: FakeReply): FakeReply {
  const kind: JsonObject = {
    type: "choice",
    name: "photo_kind",
    choice: "other",
    confidence: 1,
  };
  const next: JsonObject = {
    type: "predicate",
    name: "photo_has_next_step",
    probability: 0,
  };
  return {
    kind: "from_request",
    reply: (request) =>
      JSON.stringify(request.body).includes('"photo_kind"')
        ? { kind: "json", body: { answers: [kind, next] } }
        : reply,
  };
}

async function inboundRows() {
  const rows = await testDb
    .select()
    .from(conversationMessages)
    .orderBy(asc(conversationMessages.id));
  return rows.filter((row) => row.direction === "in");
}

const typing = () => bot.callsTo("sendChatAction");
const reactions = () =>
  bot.callsTo("setMessageReaction").map((call) => call.params.reaction);
const decisions = () =>
  ai.requests.filter((request) => request.path.endsWith("/decisions"));
const spoken = () => bot.callsTo("sendMessage").map(textOf);

/** Someone we have talked to, whose last turn is over and asked nothing. */
async function afterAnAnswer(reply = "Sunny, high around 29°C.") {
  await deliver(textUpdate("/start", { fromId: person }));
  await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: person }));
  await deliver(contactUpdate(usNumber, { fromId: person, userId: person }));
  // Or the question about their age would be the last thing said to them.
  await testDb.update(channelIdentities).set({ ageStatus: "adult" });
  await deliver(textUpdate("weather in delhi tomorrow?", { messageId: 20 }));
  const turn = sent.at(-1);
  await fire("content.completed", completed(reply), turnContext(turn));
  await fire(
    "turn.settled",
    {
      type: "turn.settled",
      data: { outcome: "completed", turnId: "t", runId: "r" },
    },
    turnContext(turn)
  );
  sent.length = 0;
  bot.calls.length = 0;
  ai.requests.length = 0;
  return turnContext(turn);
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  bot = await startFakeTelegram(token);
  ai = await startFakeOpenai();
});

beforeEach(async () => {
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
  ended.length = 0;
  spokenWords = "";
  // A deadline is read off the real clock, so this cannot run far ahead of it.
  skewMs = 0;
  bot.reset();
  ai.requests.length = 0;
  ai.script(chatTriage);
  ahead.calls.length = 0;
  state.composition = buildComposition();
});

afterAll(async () => {
  await bot.close();
  await ai.close();
  await pglite.close();
  rmSync(blobDir, { recursive: true, force: true });
});

// The way in is a bubble longer since wave 5 (the age question, OB5), and these wait on a slow triage.
describe(
  "a reaction that would land after the reply",
  { timeout: 15_000 },
  () => {
    it("goes nowhere, because on top of an answer it reads as an afterthought", async () => {
      await afterAnAnswer();
      const [conversation] = await testDb.select().from(conversations);
      if (!conversation) throw new Error("No conversation.");
      ai.script(
        answers({
          route: "chat",
          reaction: "laugh",
          confidence: 1,
          delayMs: 1500,
        })
      );
      const delivered = deliver(
        textUpdate("my cat fell off the sofa", { messageId: 31 })
      );
      // The turn going to the agent, which waits on the slow triage's race first: it missed the
      // 1 s default in three of four full parallel runs, so this waits as long as the next case
      // waits for its reaction (decision B2Y2).
      await vi.waitFor(
        () => {
          expect(sent.length).toBeGreaterThan(0);
        },
        { timeout: 3000 }
      );
      await testDb.insert(conversationMessages).values({
        conversationId: conversation.id,
        channel: "telegram",
        direction: "out",
        status: "sent",
        body: "that cat.",
        idempotencyKey: "turn-later:reply:1",
      });
      await delivered;
      await new Promise((resolve) => {
        setTimeout(resolve, 1600);
      });
      expect(reactions()).toEqual([]);
    });

    it("a slow one still goes on when nothing has been said yet", async () => {
      await afterAnAnswer();
      ai.script(
        answers({
          route: "chat",
          reaction: "laugh",
          confidence: 1,
          delayMs: 1500,
        })
      );
      await deliver(textUpdate("my cat fell off the sofa", { messageId: 32 }));
      await vi.waitFor(
        () => {
          expect(reactions()).toHaveLength(1);
        },
        { timeout: 3000 }
      );
    });
  }
);

describe("a message that closes things", () => {
  it("gets a reaction and nothing else: no typing, no model, no words", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("thanks!", { messageId: 30 }));
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "❤" }]]);
    expect(bot.callsTo("setMessageReaction")[0]?.params.message_id).toBe(30);
    expect(typing()).toEqual([]);
    expect(ai.requests).toEqual([]);
    expect(spoken()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("gets silence when a reaction would say nothing", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("ok", { messageId: 30 }));
    expect(bot.calls).toEqual([]);
    expect(ai.requests).toEqual([]);
    expect(sent).toEqual([]);
  });

  it.each(["👍", "🙏", "❤️", "🎉"])(
    "leaves their own %s alone, because saying it back is an echo",
    async (emoji) => {
      await afterAnAnswer();
      await deliver(textUpdate(emoji, { messageId: 30 }));
      expect(bot.calls).toEqual([]);
      expect(sent).toEqual([]);
    }
  );

  it("leaves a sticker alone", async () => {
    await afterAnAnswer();
    await deliver(
      messageUpdate({
        messageId: 30,
        fields: { sticker: { file_id: "sticker-file", emoji: "😂" } },
      })
    );
    expect(bot.calls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("is still in the transcript, answered, with nothing owed", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("thanks!", { messageId: 30 }));
    const row = (await inboundRows()).at(-1);
    expect(row?.body).toBe("thanks!");
    expect(row?.dispatchedAt).not.toBeNull();
    const [turn] = await testDb
      .select()
      .from(conversationTurns)
      .where(eq(conversationTurns.outcome, "quiet"));
    expect(turn?.tags).toMatchObject({ quiet: "1", reacted: "thanks" });
    expect(turn?.stages.reaction).toBeDefined();
    expect(turn?.stages.typing).toBeUndefined();
    // A sweep finds nothing stranded and nothing gone quiet.
    const resent = await sweepMessaging({
      senderFor: () => () => ({
        send: () => Promise.reject(new Error("Nothing should start here.")),
        restart: () => Promise.resolve(),
      }),
      strandedAfterMs: 0,
      silentAfterMs: 0,
    });
    expect(resent.answered).toBe(0);
    expect(resent.abandoned).toBe(0);
    expect(spoken()).toEqual([]);
  });

  it("is one message however many times Telegram delivers it", async () => {
    await afterAnAnswer();
    const update = textUpdate("thanks!", { messageId: 30 });
    await deliver(update);
    await deliver(update);
    expect(reactions()).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it("is told to the next turn, which never heard it", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("thanks!", { messageId: 30 }));
    await deliver(textUpdate("what about the day after", { messageId: 31 }));
    expect(sent).toHaveLength(1);
    const told = sent[0]?.options.context.join("\n") ?? "";
    expect(told).toContain("you only reacted or said nothing");
    expect(told).toContain("thanks!");
    expect(told).not.toContain("weather in delhi");
    // Once is enough: that turn has heard it now.
    await fire(
      "turn.settled",
      {
        type: "turn.settled",
        data: { outcome: "completed", turnId: "t", runId: "r" },
      },
      turnContext(sent[0])
    );
    sent.length = 0;
    await deliver(textUpdate("and the day after that", { messageId: 32 }));
    expect(sent[0]?.options.context.join("\n")).not.toContain("thanks!");
    // Three turns after the way in, a bubble longer since wave 5 (the age question, OB5).
  }, 15_000);

  it("does not make a reply still on its way give way to it", async () => {
    const turn = await afterAnAnswer();
    await deliver(textUpdate("thanks!", { messageId: 30 }));
    // A worker's report arrives in that older session, long after its turn settled.
    await fire(
      "content.completed",
      completed("here's the report", "part-2"),
      turn
    );
    expect(spoken()).toEqual(["Here's the report"]);
  });

  it("says nothing about the session behind it", async () => {
    await afterAnAnswer();
    await testDb
      .update(conversationTurns)
      .set({ tags: { vendor_refused: "1" } })
      .where(eq(conversationTurns.turnKey, await lastTurnKey()));
    await deliver(textUpdate("ok", { messageId: 30 }));
    await deliver(textUpdate("what about tomorrow", { messageId: 31 }));
    expect(ended).toHaveLength(1);
  });
});

/** The turn before this, as a worker's late report in that session would see it. */
async function lastTurnKey() {
  const [row] = await testDb
    .select({ turnKey: conversationTurns.turnKey })
    .from(conversationTurns);
  return row?.turnKey ?? "";
}

describe("typing on a message that may get no words", () => {
  it("shows once a tools-on turn has words", async () => {
    await afterAnAnswer("Want me to book it?");
    await deliver(textUpdate("yeah", { messageId: 30 }));
    const turn = sent.at(-1);
    expect(typing()).toEqual([]);
    await fire(
      "content.delta",
      {
        type: "content.delta",
        data: { kind: "text", partId: "p", delta: "o", runId: "r" },
      },
      turnContext(
        turn && {
          ...turn,
          options: {
            ...turn.options,
            auth: {
              ...turn.options.auth,
              attributes: { ...turn.options.auth.attributes, route: "tools" },
            },
          },
        }
      )
    );
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(typing()).toHaveLength(1);
  });

  it("does not bother on a tools-off turn, whose first words are the whole reply", async () => {
    await afterAnAnswer("Want me to book it?");
    await deliver(textUpdate("yeah", { messageId: 30 }));
    const turn = sent.at(-1);
    await fire(
      "content.delta",
      {
        type: "content.delta",
        data: { kind: "text", partId: "p", delta: "o", runId: "r" },
      },
      turnContext(
        turn && {
          ...turn,
          options: {
            ...turn.options,
            auth: {
              ...turn.options.auth,
              attributes: { ...turn.options.auth.attributes, route: "chat" },
            },
          },
        }
      )
    );
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(typing()).toEqual([]);
  });

  it("shows once a tool has started", async () => {
    await afterAnAnswer("Want me to book it?");
    await deliver(textUpdate("yeah", { messageId: 30 }));
    await fire(
      "call.started",
      { type: "call.started", data: { callId: "c" } },
      turnContext(sent.at(-1))
    );
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(typing()).toHaveLength(1);
  });

  it("is already up on anything that wants words, and nothing shows it twice", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("find me a dentist", { messageId: 30 }));
    expect(typing()).toHaveLength(1);
    await fire(
      "call.started",
      { type: "call.started", data: { callId: "c" } },
      turnContext(sent.at(-1))
    );
    expect(typing()).toHaveLength(1);
  });
});

describe(
  "a turn with nothing to show after a few seconds",
  { timeout: 20_000 },
  () => {
    // "One sec." goes only when a reply really waits (decision FI12): while a slow tool runs, 6 s
    // in on a route with tools, and otherwise only at a stall. So each case looks past the stall.
    // That is where one reply is off: where it holds, no such line goes at all (ONR2), which
    // `channel.test.ts` shows at the stall.
    const stillWorkingMs = stillWorkingStallMs + 400;
    beforeAll(() => {
      oneReplySwitch.on = false;
    });
    afterAll(() => {
      oneReplySwitch.on = undefined;
    });

    it("says it is still going, once, and not before a stall", async () => {
      await afterAnAnswer();
      await deliver(textUpdate("find me a dentist", { messageId: 30 }));
      await new Promise((resolve) => {
        setTimeout(resolve, 3700);
      });
      // Typing, and no filler bubble, while nothing slow is running (FI12).
      expect(spoken()).toEqual([]);
      await new Promise((resolve) => {
        setTimeout(resolve, stillWorkingMs - 3700);
      });
      expect(spoken()).toEqual([controlPlane.copy.stillWorking]);
      // Whatever a model narrates next would be a second status line, so it goes no further.
      await fire(
        "content.completed",
        {
          type: "content.completed",
          data: {
            kind: "text",
            partId: "p",
            phase: "narration",
            value: "looking now",
            runId: "r",
          },
        },
        turnContext(sent.at(-1))
      );
      expect(spoken()).toEqual([controlPlane.copy.stillWorking]);
    });

    it("says nothing once the reply has gone", async () => {
      await afterAnAnswer();
      await deliver(textUpdate("find me a dentist", { messageId: 30 }));
      await fire(
        "content.completed",
        completed("try dr rao."),
        turnContext(sent.at(-1))
      );
      await new Promise((resolve) => {
        setTimeout(resolve, stillWorkingMs);
      });
      expect(spoken()).toEqual(["Try dr rao."]);
    });

    it("says it at 6 s while a slow tool is still running", async () => {
      await afterAnAnswer();
      ai.script(answers({ route: "tools" }));
      await deliver(textUpdate("find me a dentist", { messageId: 30 }));
      const turn = sent.at(-1);
      expect(turn?.options.auth.attributes.route).toBe("tools");
      await fire(
        "call.requested",
        {
          type: "call.requested",
          data: {
            callId: "c-slow",
            capability: { kind: "tool", name: "web_search" },
            input: {},
            owner: { runId: "r" },
          },
        },
        turnContext(turn)
      );
      await new Promise((resolve) => {
        setTimeout(resolve, 6400);
      });
      expect(spoken()).toEqual([controlPlane.copy.stillWorking]);
    });

    it("says it for the newest message only, since the older one gave way to it", async () => {
      await afterAnAnswer();
      await deliver(textUpdate("find me a dentist", { messageId: 30 }));
      await deliver(textUpdate("near pune", { messageId: 31 }));
      await new Promise((resolve) => {
        setTimeout(resolve, stillWorkingMs);
      });
      expect(
        spoken().filter((line) => line === controlPlane.copy.stillWorking)
      ).toHaveLength(1);
    });

    it("says nothing on a nod or to news of a death", async () => {
      await afterAnAnswer("Want me to book it?");
      await deliver(textUpdate("ok", { messageId: 30 }));
      await deliver(
        textUpdate("my grandma passed away this morning", { messageId: 31 })
      );
      await new Promise((resolve) => {
        setTimeout(resolve, stillWorkingMs);
      });
      expect(spoken()).toEqual([]);
    });
  }
);

describe("an answer to something that was asked, with nothing said after it", () => {
  it("still gets a thumbs-up when a tool only wrote something down", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("remember my door code spot", { messageId: 30 }));
    const turn = sent.at(-1);
    const key = turn?.options.auth.attributes.turnKey ?? "";
    const [row] = await inboundRows();
    await testDb.insert(conversationMessages).values({
      conversationId: row?.conversationId ?? "",
      channel: "telegram",
      direction: "out",
      body: "Okay to save this?",
      idempotencyKey: `${key}:ask:i-1`,
      turnKey: key,
      status: "sent",
    });
    await testDb
      .update(conversationTurns)
      .set({ stages: { asked: Date.now(), answered: Date.now() } })
      .where(eq(conversationTurns.turnKey, key));
    await fire(
      "turn.settled",
      {
        type: "turn.settled",
        data: { outcome: "completed", turnId: "turn_0" },
      },
      {
        ...turnContext(turn),
        view: viewOf([
          [
            { data: { deliveryId: "d1" }, type: "delivery.admitted" },
            {
              data: {
                cause: { deliveryId: "d1" },
                follows: null,
                turnId: "turn_0",
              },
              scope: { turnId: "turn_0" },
              type: "turn.started",
            },
            {
              data: { owner: { turnId: "turn_0" }, runId: "r1" },
              scope: { runId: "r1", turnId: "turn_0" },
              type: "model.requested",
            },
          ],
          [
            {
              data: {
                callId: "c1",
                capability: { kind: "tool", name: "profile__save_memory" },
                input: {},
                owner: { runId: "r1" },
              },
              scope: { runId: "r1", turnId: "turn_0" },
              type: "call.requested",
            },
          ],
        ]),
      }
    );
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "👍" }]]);
  });
});

describe("a no to something that was asked, with nothing said after it", () => {
  it("says it won't, because a thumb on what they asked for would read as a yes", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("remember my door code spot", { messageId: 30 }));
    const turn = sent.at(-1);
    const key = turn?.options.auth.attributes.turnKey ?? "";
    const [row] = await inboundRows();
    await testDb.insert(conversationMessages).values({
      conversationId: row?.conversationId ?? "",
      channel: "telegram",
      direction: "out",
      body: "Okay to save this?",
      idempotencyKey: `${key}:ask:i-1`,
      turnKey: key,
      status: "sent",
    });
    await testDb
      .update(conversationTurns)
      .set({
        stages: { asked: Date.now(), answered: Date.now() },
        tags: { denied: "1" },
      })
      .where(eq(conversationTurns.turnKey, key));
    bot.calls.length = 0;
    await fire(
      "turn.settled",
      {
        type: "turn.settled",
        data: { outcome: "completed", turnId: "t", runId: "r" },
      },
      turnContext(turn)
    );
    expect(spoken()).toEqual([controlPlane.copy.declined]);
    expect(reactions()).toEqual([]);
  });
});

describe("when silence is not safe", () => {
  it.each([
    ["a question", "Want me to book it?"],
    ["a choice", "Let me know which one."],
  ])("a closer after %s gets an answer", async (_label, reply) => {
    await afterAnAnswer(reply);
    await deliver(textUpdate("ok", { messageId: 30 }));
    expect(sent).toHaveLength(1);
    // Triage is asked once, as its parts at once: the route first, then the danger questions on
    // their own (GNT1), the rest and the EQ read beside it (SP8, as SP-A amends it: decision SPB2).
    expect(
      decisions().map((request) =>
        z
          .object({ questions: z.array(z.object({ name: z.string() })) })
          .parse(request.body)
          .questions.map(({ name }) => name)
          .includes("route")
      )
    ).toEqual([true, false, false, false]);
    // Told to answer, and nothing has promised that it will until it has words.
    expect(sent[0]?.options.context.join("\n")).toContain(
      "this short message is their answer"
    );
    expect(sent[0]?.options.auth.attributes.typing).toBe("held");
    expect(typing()).toEqual([]);
  });

  it.each(["sure", "yeah", "yes"])(
    "%s after something that was offered is the same",
    async (word) => {
      await afterAnAnswer("i can't send it from here, but i can draft it.");
      await deliver(textUpdate(word, { messageId: 30 }));
      expect(sent).toHaveLength(1);
      expect(sent[0]?.options.context.join("\n")).toContain(
        "this short message is their answer"
      );
      expect(typing()).toEqual([]);
    }
  );

  it("leaves a thank-you or a laugh at a reaction, whatever we last asked", async () => {
    await afterAnAnswer("Want me to book it?");
    await deliver(textUpdate("thanks", { messageId: 30 }));
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "❤" }]]);
    expect(sent).toEqual([]);
    expect(typing()).toEqual([]);
    expect(decisions()).toEqual([]);
  });

  it("leaves a question they have not answered open, with no model, on a thank-you", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("remember this for me", { messageId: 30 }));
    const turn = sent.at(-1);
    const key = turn?.options.auth.attributes.turnKey ?? "";
    const [row] = await inboundRows();
    await testDb.insert(conversationMessages).values({
      conversationId: row?.conversationId ?? "",
      channel: "telegram",
      direction: "out",
      body: "Okay to save this?",
      idempotencyKey: `${key}:ask:i-1`,
      turnKey: key,
      status: "sent",
    });
    await testDb
      .update(conversationTurns)
      .set({ stages: { asked: Date.now() } })
      .where(eq(conversationTurns.turnKey, key));
    sent.length = 0;
    bot.calls.length = 0;
    await deliver(textUpdate("thanks", { messageId: 31 }));
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "❤" }]]);
    expect(sent).toEqual([]);
    const [open] = await testDb
      .select({ outcome: conversationTurns.outcome })
      .from(conversationTurns)
      .where(eq(conversationTurns.turnKey, key));
    expect(open?.outcome).toBeNull();
  });

  it("an ok with a question open still reaches a model, because it can be the answer", async () => {
    await afterAnAnswer("Which city?");
    await deliver(textUpdate("ok", { messageId: 30 }));
    expect(sent).toHaveLength(1);
  });

  it("shows typing as soon as anything in the burst could be waiting on an answer", async () => {
    await afterAnAnswer();
    await post(textUpdate("find me a dentist", { messageId: 30 }));
    await post(textUpdate("thanks", { messageId: 31 }));
    await settled();
    expect(sent).toHaveLength(1);
    expect(typing()).not.toEqual([]);
  });

  it("joins a turn that is still running, because it can answer everything", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("and the day after?", { messageId: 30 }));
    sent.length = 0;
    await deliver(textUpdate("thanks", { messageId: 31 }));
    expect(sent).toHaveLength(1);
  });

  it("answers a burst that holds a real request", async () => {
    await afterAnAnswer();
    await post(textUpdate("find me a dentist", { messageId: 30 }));
    await post(textUpdate("thanks", { messageId: 31 }));
    await settled();
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0]?.message)).toContain("find me a dentist");
  });

  // The founders at `internal` are owed no notice after the first bubble (DN1), so a thank-you on
  // a new day is a closer like any other there. Before wave 5 it was answered for the notice.
  it("goes quiet on a new day for the founders, who are owed no notice (DN1)", async () => {
    await afterAnAnswer();
    const longAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    await testDb.update(conversations).set({ lastNoticeAt: longAgo });
    await deliver(textUpdate("thanks", { messageId: 30 }));
    expect(sent).toHaveLength(0);
    expect(reactions()).toHaveLength(1);
  });

  describe("past internal, where the notices go (DN1)", () => {
    beforeEach(() => {
      state.composition = buildComposition("beta");
    });

    it("answers the first thing said on a new day, because that is when they are told", async () => {
      await afterAnAnswer();
      const longAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
      await testDb.update(conversations).set({ lastNoticeAt: longAgo });
      await deliver(textUpdate("thanks", { messageId: 30 }));
      expect(sent).toHaveLength(1);
      expect(reactions()).toHaveLength(1);
    });

    it("goes quiet when the only notice owed is the 3-hour one, which waits for words", async () => {
      await afterAnAnswer();
      const earlierToday = Date.now() - 3.5 * 60 * 60 * 1000;
      await testDb
        .update(conversations)
        .set({ lastNoticeAt: new Date(earlierToday) });
      await deliver(textUpdate("thanks", { messageId: 30 }));
      // Unless that crossed midnight anywhere they could be, and then it is the daily one.
      const owed = decideNotice({
        now: Date.now(),
        country: "US",
        lastNoticeAt: earlierToday,
      });
      expect(sent).toHaveLength(owed === "daily" ? 1 : 0);
      expect(reactions()).toHaveLength(1);
    });
  });

  it("answers a tap, whatever the button says", async () => {
    await afterAnAnswer();
    await deliver(tapUpdate("c:nothing-open", { label: "ok", messageId: 30 }));
    expect(sent).toHaveLength(1);
  });

  it.each([
    "my grandma passed away this morning",
    "i want to kill myself",
    "what's the capital of peru",
    "book me a table for two",
  ])("always answers %s, whatever triage says", async (words) => {
    await afterAnAnswer();
    ai.script(
      answers({ route: "chat", reaction: "sad", confidence: 1, needsWords: 0 })
    );
    await deliver(textUpdate(words, { messageId: 30 }));
    expect(sent).toHaveLength(1);
  });
});

describe("a short answer to our own question (F06, decision KA1)", () => {
  it.each([
    ["the 7:10 or the 9:05 train to pune tomorrow?", "the 9"],
    [
      "the blue one is 1,499 and the black is 1,299. which should i order?",
      "black",
    ],
    ["which pharmacy, apollo or the one near home?", "apollo"],
    ["what time should i remind you to call the plumber?", "6:30"],
  ])(
    "after %j, %j runs with tools and the question in its note, though triage said chat",
    async (ours, theirs) => {
      await afterAnAnswer(ours);
      ai.script(answers({ route: "chat" }));
      await deliver(textUpdate(theirs, { messageId: 30 }));
      expect(sent).toHaveLength(1);
      expect(sent[0]?.options.auth.attributes.route).toBe("tools");
      const note = sent[0]?.options.context.join("\n") ?? "";
      expect(note).toContain(
        "This short message answers what you just asked them"
      );
      expect(note).toContain("Tools are on for this message");
    }
  );

  it("leaves an answer to a question about them on the route triage chose", async () => {
    await afterAnAnswer("how did the event go?");
    ai.script(answers({ route: "chat" }));
    await deliver(textUpdate("really well", { messageId: 30 }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.route).toBe("chat");
    expect(sent[0]?.options.context.join("\n")).not.toContain(
      "This short message answers what you just asked them"
    );
  });
});

describe("an aside before the answer to our question (F32, decision CNV2)", () => {
  /**
   * "one sec, checking with my wife", and our "sure, no rush", as a turn leaves them: its row
   * tagged as answering nothing where triage read it so (Jev's typed question; e2e-decide holds
   * that the tag is written), or untagged where it did not.
   */
  async function anAside(tagged: boolean) {
    const [row] = await inboundRows();
    const conversationId = row?.conversationId ?? "";
    const turnKey = "aside-turn";
    await testDb.insert(conversationTurns).values({
      turnKey,
      conversationId,
      market: "us",
      outcome: "completed",
      tags: tagged ? { answers: "nothing" } : {},
    });
    await testDb.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "in",
      status: "received",
      body: "one sec, checking with my wife",
      claimKey: turnKey,
      dispatchedAt: new Date(Date.now() + skewMs),
    });
    await testDb.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "out",
      status: "sent",
      body: "Sure, no rush.",
      turnKey,
    });
  }

  it("keeps the asked question open: the answer after it runs with tools and that question (was not)", async () => {
    await afterAnAnswer("the 7:10 or the 9:05 train to pune tomorrow?");
    await anAside(true);
    ai.script(answers({ route: "chat" }));
    await deliver(textUpdate("the 9", { messageId: 30 }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.route).toBe("tools");
    const note = sent[0]?.options.context.join("\n") ?? "";
    expect(note).toContain(
      "This short message answers what you just asked them"
    );
    expect(note).toContain('7:10 or the 9:05 train to pune tomorrow?"');
  });

  it("steps over nothing that was not read as an aside: our last word stands", async () => {
    await afterAnAnswer("the 7:10 or the 9:05 train to pune tomorrow?");
    await anAside(false);
    ai.script(answers({ route: "chat" }));
    await deliver(textUpdate("the 9", { messageId: 30 }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.route).toBe("chat");
  });
});

describe("a message that points at a file and sends none (F30, decision KA3)", () => {
  /** A file they sent earlier, stored as the adapter stores one, and a forgotten one after it. */
  async function sentEarlier(name: string, forgottenName?: string) {
    const [row] = await inboundRows();
    const base = {
      conversationId: row?.conversationId ?? "",
      channel: "telegram",
      direction: "in" as const,
      status: "received" as const,
    };
    await testDb.insert(conversationMessages).values({
      ...base,
      body: "[sent a document]",
      claimKey: "old-turn",
      attachments: [
        {
          kind: "document",
          mediaType: "application/pdf",
          reference: "ref-1",
          name,
        },
      ],
    });
    if (forgottenName) {
      await testDb.insert(conversationMessages).values({
        ...base,
        body: "",
        claimKey: "deleted-forgot",
        attachments: [
          {
            kind: "document",
            mediaType: "application/pdf",
            reference: "ref-2",
            name: forgottenName,
          },
        ],
      });
    }
  }

  it("names the last file they sent in the turn's note, and never a forgotten one", async () => {
    await afterAnAnswer();
    await sentEarlier("hdfc-statement-oct.pdf", "forgotten-payslip.pdf");
    ai.script(answers({ route: "tools" }));
    await deliver(
      textUpdate("what's the total and is anything odd here?", {
        messageId: 30,
      })
    );
    const note = sent.at(-1)?.options.context.join("\n") ?? "";
    expect(note).toContain(
      'The last file they sent was a document named "hdfc-statement-oct.pdf"'
    );
    expect(note).not.toContain("forgotten-payslip");
  });

  it("says nothing of a file when nothing is pointed at", async () => {
    await afterAnAnswer();
    await sentEarlier("hdfc-statement-oct.pdf");
    ai.script(answers({ route: "tools" }));
    await deliver(
      textUpdate("what's the weather in sydney", { messageId: 30 })
    );
    expect(sent.at(-1)?.options.context.join("\n")).not.toContain(
      "The last file they sent"
    );
  });
});

describe("triage on something short", () => {
  it("stays silent on a confident no, with typing never shown", async () => {
    await afterAnAnswer();
    ai.script(
      answers({
        route: "chat",
        reaction: "like",
        confidence: 0.9,
        needsWords: 0,
      })
    );
    await deliver(textUpdate("that makes total sense man", { messageId: 30 }));
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "👍" }]]);
    expect(typing()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it.each(["reply with just the word okay", "ok go for it", "the first one"])(
    "does not take a model's word that %s closes things",
    async (message) => {
      await afterAnAnswer();
      ai.script(answers({ route: "chat", needsWords: 0 }));
      await deliver(textUpdate(message, { messageId: 30 }));
      expect(typing()).toHaveLength(1);
      expect(sent).toHaveLength(1);
    }
  );

  it("runs the model when it is not sure, and only then shows typing", async () => {
    await afterAnAnswer();
    ai.script(answers({ route: "chat", needsWords: 0.4 }));
    await deliver(textUpdate("hmm that seems odd", { messageId: 30 }));
    expect(sent).toHaveLength(1);
    await vi.waitFor(
      () => {
        expect(typing()).toHaveLength(1);
      },
      { timeout: 5000 }
    );
  });

  it("does not hold typing back past a short wait when triage is slow", async () => {
    await afterAnAnswer();
    ai.script(answers({ route: "chat", needsWords: 0, delayMs: 1200 }));
    const started = Date.now();
    await post(textUpdate("i see your point", { messageId: 30 }));
    await vi.waitFor(
      () => {
        expect(typing()).toHaveLength(1);
      },
      { timeout: 1000 }
    );
    // Not at once, and no later than the turn it is a promise of.
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    await settled();
    // It came too late to choose, so a model ran, and that is what typing promised.
    expect(sent).toHaveLength(1);
  });

  it("runs the model when triage fails", async () => {
    await afterAnAnswer();
    ai.script({ kind: "http", status: 500 }, { kind: "http", status: 500 });
    await deliver(textUpdate("i see your point", { messageId: 30 }));
    expect(sent).toHaveLength(1);
    await vi.waitFor(
      () => {
        expect(typing()).toHaveLength(1);
      },
      { timeout: 5000 }
    );
  });

  it("runs the model on a vendor that states no chance", async () => {
    await afterAnAnswer();
    ai.script({
      kind: "json",
      body: {
        answers: [
          { type: "choice", name: "route", choice: "chat" },
          { type: "predicate", name: "needs_words" },
        ],
      },
    });
    await deliver(textUpdate("i see your point", { messageId: 30 }));
    expect(sent).toHaveLength(1);
  });
});

describe("a reaction beside words", () => {
  it.each([
    ["celebrate", "🎉", "i got the job!!!"],
    ["sad", "😢", "i got laid off today"],
    ["laugh", "🤣", "i put my phone in the fridge"],
  ])("puts %s on it as %s", async (reaction, emoji, words) => {
    await afterAnAnswer();
    ai.script(answers({ route: "chat", reaction, confidence: 0.9 }));
    await deliver(textUpdate(words, { messageId: 30 }));
    expect(reactions()).toEqual([[{ type: "emoji", emoji }]]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.options.context.join("\n")).toContain("You already put");
  });

  // Until KG6 the tag was written once the Bot API answered, so a reply written in that round trip
  // kept the 🎉 the reaction had just placed (the gate's e2e-reactions, S22).
  it("tags the turn while the channel is still placing the reaction (KG6)", async () => {
    /** The `reacted` tag, read while the Bot API holds its answer back, once the row has one. */
    const taggedWhileHeld = async () => {
      const until = Date.now() + 1200;
      /* oxlint-disable eslint/no-await-in-loop -- A poll reads, then waits, then reads again. */
      while (Date.now() < until) {
        const rows = await testDb.select().from(conversationTurns);
        const tagged = rows.find((row) => row.tags.reacted !== undefined);
        if (tagged) return tagged.tags.reacted;
        await new Promise((resolve) => {
          setTimeout(resolve, 40);
        });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return undefined;
    };
    let whileHeld: Promise<string | undefined> | undefined;
    bot.scriptWhen(
      "setMessageReaction",
      () => {
        whileHeld ??= taggedWhileHeld();
        return true;
      },
      { status: 200, body: { ok: true, result: true }, delayMs: 1600 }
    );
    await afterAnAnswer();
    ai.script(
      answers({ route: "chat", reaction: "celebrate", confidence: 0.9 })
    );
    await deliver(textUpdate("i got the job!!!", { messageId: 30 }));
    expect(await whileHeld).toBe("celebrate");
  });

  it("takes the tag back when the channel will not place it (KG6)", async () => {
    bot.script("setMessageReaction", {
      status: 400,
      body: {
        ok: false,
        error_code: 400,
        description: "Bad Request: REACTION_INVALID",
      },
    });
    await afterAnAnswer();
    ai.script(
      answers({ route: "chat", reaction: "celebrate", confidence: 0.9 })
    );
    await deliver(textUpdate("i got the job!!!", { messageId: 30 }));
    await vi.waitFor(
      async () => {
        const rows = await testDb.select().from(conversationTurns);
        expect(rows.some((row) => row.tags.reacted === "withdrawn")).toBe(true);
      },
      { timeout: 3000 }
    );
    const rows = await testDb.select().from(conversationTurns);
    expect(rows.some((row) => row.tags.reacted === "celebrate")).toBe(false);
  });

  it("tells the turn nothing when nothing went on", async () => {
    await afterAnAnswer();
    await deliver(textUpdate("what's up", { messageId: 30 }));
    expect(sent[0]?.options.context.join("\n")).not.toContain(
      "You already put"
    );
  });

  it("puts nothing on death, whatever a model says", async () => {
    await afterAnAnswer();
    ai.script(answers({ route: "chat", reaction: "sad", confidence: 1 }));
    await deliver(
      textUpdate("my grandma passed away this morning", { messageId: 30 })
    );
    expect(reactions()).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("puts nothing on what they say right after death", async () => {
    await afterAnAnswer();
    await deliver(
      textUpdate("my grandma passed away this morning", { messageId: 30 })
    );
    await fire(
      "turn.settled",
      {
        type: "turn.settled",
        data: { outcome: "completed", turnId: "t", runId: "r" },
      },
      turnContext(sent.at(-1))
    );
    bot.calls.length = 0;
    await deliver(textUpdate("thanks", { messageId: 31 }));
    expect(reactions()).toEqual([]);
  });

  it("never reacts to a reaction", async () => {
    await afterAnAnswer();
    const before = bot.callsTo("setMessageReaction").length;
    await deliver({
      update_id: 900_100,
      message_reaction: {
        chat: { id: person, type: "private" },
        message_id: 30,
        user: { id: person, is_bot: false, first_name: "T" },
        date: 1_793_800_000,
        old_reaction: [],
        new_reaction: [{ type: "emoji", emoji: "👍" }],
      },
    });
    expect(bot.callsTo("setMessageReaction")).toHaveLength(before);
    expect(ai.requests).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("puts one on a late answer, and it is the only one", async () => {
    await afterAnAnswer();
    ai.script(
      answers({ route: "chat", reaction: "laugh", confidence: 1, delayMs: 800 })
    );
    await deliver(
      textUpdate("my cat is on my keyboard again", { messageId: 30 })
    );
    await vi.waitFor(
      () => {
        expect(reactions()).toEqual([[{ type: "emoji", emoji: "🤣" }]]);
      },
      { timeout: 2000 }
    );
    expect(sent).toHaveLength(1);
  });
});

describe("a picture", () => {
  const sizes = {
    photo: [
      { file_id: "thumb", file_unique_id: "t", width: 90, height: 90 },
      { file_id: "small", file_unique_id: "s", width: 800, height: 800 },
      { file_id: "whole", file_unique_id: "w", width: 1280, height: 1280 },
    ],
  };

  function storePhoto() {
    bot.storedFiles.set("small", { path: "photos/small.png", bytes: photo });
    bot.storedFiles.set("whole", { path: "photos/whole.png", bytes: photo });
  }

  function pictureWith(words?: string, messageId = 30) {
    return messageUpdate({
      messageId,
      fields: words ? { ...sizes, caption: words } : sizes,
    });
  }

  const askedAboutImage = () =>
    decisions().filter((request) =>
      JSON.stringify(request.body.input).includes("input_image")
    );
  /** The reaction's own look, apart from the one question a bare photo is asked (8C, AC5). */
  const lookedForAReaction = () =>
    askedAboutImage().filter(
      (request) => !JSON.stringify(request.body).includes('"photo_kind"')
    );

  it("is looked at in a small copy, and a shared one needs nothing else", async () => {
    await afterAnAnswer();
    storePhoto();
    ai.script(
      chatTriage,
      answers({ reaction: "love", confidence: 0.8, needsWords: 0.01 })
    );
    await deliver(pictureWith());
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "❤" }]]);
    expect(askedAboutImage()).toHaveLength(1);
    expect(bot.callsTo("getFile").map((call) => call.params.file_id)).toContain(
      "small"
    );
    expect(typing()).toEqual([]);
    expect(sent).toEqual([]);
    // Nothing was kept for a model nobody ran.
    expect(
      readdirSync(blobDir, { recursive: true, withFileTypes: true }).filter(
        (entry) => entry.isFile()
      )
    ).toEqual([]);
  });

  it("asks under the key words ask under, so each teaches the other which is quick", async () => {
    await afterAnAnswer();
    storePhoto();
    ai.script(
      chatTriage,
      answers({ reaction: "love", confidence: 0.8, needsWords: 0.01 })
    );
    await deliver(pictureWith());
    const [look] = askedAboutImage();
    expect(look?.body.prompt_cache_key).toBeDefined();
    expect(decisions().map((request) => request.body.prompt_cache_key)).toEqual(
      decisions().map(() => look?.body.prompt_cache_key)
    );
  });

  it("still gets something on it when the model is unsure which fits", async () => {
    await afterAnAnswer();
    storePhoto();
    ai.script(
      chatTriage,
      answers({
        reaction: "none",
        confidence: 0.7,
        needsWords: 0.02,
        options: { none: 0.7, love: 0.2, like: 0.1 },
      })
    );
    await deliver(pictureWith());
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "❤" }]]);
    expect(sent).toEqual([]);
  });

  it("goes to the model when it holds something to answer, with the file and typing", async () => {
    await afterAnAnswer();
    storePhoto();
    ai.script(chatTriage, answers({ reaction: "none", needsWords: 0.98 }));
    await deliver(pictureWith());
    expect(reactions()).toEqual([]);
    expect(typing()).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0]?.message)).toContain("file");
  });

  it("does not go by a note saying a photo came", async () => {
    await afterAnAnswer();
    storePhoto();
    // Triage only sees the note, so whatever it says about a reaction means nothing.
    ai.script(
      answers({
        route: "chat",
        reaction: "love",
        confidence: 1,
        needsWords: 0,
      }),
      answers({ reaction: "none", needsWords: 0.99 })
    );
    await deliver(pictureWith());
    expect(reactions()).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  // The EQ read rides the later half of the triage beside the look (`laterTriageQuestions`), and
  // a picture's quiet is the look's alone: the EQ round's e2e misses were not this (PQ1).
  it("stays quiet with its reaction while the EQ read rides the triage beside it", async () => {
    await afterAnAnswer();
    storePhoto();
    const wantsHearing: FakeReply = {
      kind: "json",
      body: {
        answers: [
          { type: "choice", name: "reaction", choice: "none", confidence: 1 },
          {
            type: "choice",
            name: "reply_needs",
            choice: "heard",
            confidence: 0.9,
            probabilities: [
              { value: "heard", probability: 0.9 },
              { value: "just_the_task", probability: 0.1 },
            ],
          },
          { type: "predicate", name: "answers_feeling", probability: 0.95 },
          { type: "predicate", name: "is_bad_news", probability: 0.9 },
        ],
      },
    };
    ai.script({
      kind: "from_request",
      reply: (request) => {
        const asked = JSON.stringify(request.body);
        if (asked.includes("input_image")) {
          return answers({
            reaction: "love",
            confidence: 0.8,
            needsWords: 0.01,
          });
        }
        return asked.includes('"reply_needs"') ? wantsHearing : chatTriage;
      },
    });
    await deliver(pictureWith());
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "❤" }]]);
    expect(typing()).toEqual([]);
    expect(sent).toEqual([]);
    expect(
      decisions().filter((request) =>
        JSON.stringify(request.body).includes('"reply_needs"')
      )
    ).toHaveLength(1);
    const quiet = (
      await testDb
        .select({
          outcome: conversationTurns.outcome,
          stages: conversationTurns.stages,
        })
        .from(conversationTurns)
    ).filter(({ outcome }) => outcome === "quiet");
    expect(quiet).toHaveLength(1);
    // A look in time is done by the time the burst stops waiting, and its record says so (PQ2).
    expect(quiet[0]?.stages.glance_done).toBeLessThanOrEqual(
      quiet[0]?.stages.glance_race ?? Number.NEGATIVE_INFINITY
    );
  });

  it("shows typing at once when their words ask something", async () => {
    await afterAnAnswer();
    storePhoto();
    ai.script(chatTriage, answers({ reaction: "none" }));
    await post(pictureWith("what does this say"));
    await vi.waitFor(
      () => {
        expect(typing()).toHaveLength(1);
      },
      { timeout: 5000 }
    );
    await settled();
    expect(sent).toHaveLength(1);
  });

  it("is looked at only after its words are read here for a card, never before (MY1, finding 55)", async () => {
    await afterAnAnswer();
    storePhoto();
    ai.script(
      chatTriage,
      answers({ reaction: "love", confidence: 0.8, needsWords: 0.01 })
    );
    /** How many looks at the picture a model had been asked for when the card read began. */
    const looksBeforeTheRead: number[] = [];
    scans.reader = {
      model: "stand-in",
      read: () => {
        looksBeforeTheRead.push(askedAboutImage().length);
        return Promise.resolve({
          text: "A harbour at dusk",
          ms: 1,
          model: "stand-in",
        });
      },
    };
    try {
      await deliver(pictureWith());
    } finally {
      scans.reader = undefined;
    }
    expect(looksBeforeTheRead.length).toBeGreaterThan(0);
    expect(
      looksBeforeTheRead[0],
      "no model saw the picture before it was read here for a card"
    ).toBe(0);
    // It is still looked at, from the files that passed the read.
    await expect
      .poll(() => reactions(), { timeout: 3000 })
      .toEqual([[{ type: "emoji", emoji: "❤" }]]);
  });

  it("reads the file itself when there is no smaller copy", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("whole", { path: "photos/whole.png", bytes: photo });
    ai.script(
      chatTriage,
      answers({ reaction: "love", confidence: 0.9, needsWords: 0.01 })
    );
    await deliver(
      messageUpdate({
        messageId: 30,
        fields: {
          photo: [
            {
              file_id: "whole",
              file_unique_id: "w",
              width: 1280,
              height: 1280,
            },
          ],
        },
      })
    );
    expect(reactions()).toEqual([[{ type: "emoji", emoji: "❤" }]]);
    expect(bot.callsTo("setMessageReaction")[0]?.params.message_id).toBe(30);
    expect(sent).toEqual([]);
  });

  it("does not hold a turn for a slow look, and the reaction arrives on its own", async () => {
    await afterAnAnswer();
    storePhoto();
    ai.script(
      chatTriage,
      nothingToActOn(
        answers({
          reaction: "love",
          confidence: 0.9,
          needsWords: 0,
          delayMs: 2500,
        })
      )
    );
    const started = Date.now();
    await deliver(pictureWith());
    expect(sent).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(2500);
    await vi.waitFor(
      () => {
        expect(reactions()).toEqual([[{ type: "emoji", emoji: "❤" }]]);
      },
      { timeout: 4000 }
    );
    // Its record says the look came after the burst stopped waiting, so the model that ran was
    // meant to, and `test:e2e-reactions` reads that message's check as late (PQ2).
    await vi.waitFor(
      async () => {
        const looked = (
          await testDb
            .select({ stages: conversationTurns.stages })
            .from(conversationTurns)
        ).find(({ stages }) => stages.glance_started !== undefined)?.stages;
        expect(looked?.glance_race).toBeLessThan(
          looked?.glance_done ?? Number.NEGATIVE_INFINITY
        );
      },
      { timeout: 4000 }
    );
  }, 15_000);

  it("gets on with a picture nobody could read", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("small", {
      path: "photos/small.png",
      bytes: new TextEncoder().encode("this is not a picture"),
    });
    bot.storedFiles.set("whole", { path: "photos/whole.png", bytes: photo });
    ai.script(
      chatTriage,
      nothingToActOn(answers({ reaction: "none", needsWords: 0.9 }))
    );
    await deliver(pictureWith());
    // The real file gets its look, once it has been read for the turn.
    expect(lookedForAReaction()).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("puts one reaction on an album, on its last picture", async () => {
    await afterAnAnswer();
    storePhoto();
    ai.script(
      chatTriage,
      answers({ reaction: "love", confidence: 0.9, needsWords: 0.01 })
    );
    await post(pictureWith(undefined, 30));
    await post(pictureWith(undefined, 31));
    await settled();
    expect(reactions()).toHaveLength(1);
    expect(bot.callsTo("setMessageReaction")[0]?.params.message_id).toBe(31);
  });
});

describe("a voice note", () => {
  const voiceFields = {
    voice: {
      file_id: "voice-file",
      file_unique_id: "voice-unique",
      duration: 3,
      mime_type: "audio/ogg",
    },
  };

  it("gets the ear as it lands, which gives way to what was heard once it has been (F11, WCR3)", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("voice-file", {
      path: "voice/a.ogg",
      bytes: voiceNote,
    });
    spokenWords = "i got the job";
    ai.script(
      answers({ route: "chat", reaction: "celebrate", confidence: 0.9 })
    );
    await deliver(messageUpdate({ messageId: 30, fields: voiceFields }));
    expect(JSON.stringify(decisions().at(-1)?.body.input)).toContain(
      "i got the job"
    );
    // Telegram's fixed set has no ear, so the listening reaction comes as eyes.
    await vi.waitFor(
      () => {
        expect(reactions()).toEqual([
          [{ type: "emoji", emoji: "👀" }],
          [{ type: "emoji", emoji: "🎉" }],
        ]);
      },
      { timeout: 5000 }
    );
    expect(
      bot.callsTo("setMessageReaction").map((call) => call.params.message_id)
    ).toEqual([30, 30]);
    expect(sent).toHaveLength(1);
  });

  it("keeps the ear when what was heard asks for no tone", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("voice-file", {
      path: "voice/a.ogg",
      bytes: voiceNote,
    });
    spokenWords = "can you check my calendar for friday";
    ai.script(answers({ route: "chat", confidence: 0.9 }));
    await deliver(messageUpdate({ messageId: 30, fields: voiceFields }));
    await vi.waitFor(
      () => {
        expect(reactions()).toEqual([[{ type: "emoji", emoji: "👀" }]]);
      },
      { timeout: 5000 }
    );
  });

  it("takes the ear off when what was heard is about a death, and puts nothing else on (F11, WCR3)", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("voice-file", {
      path: "voice/a.ogg",
      bytes: voiceNote,
    });
    spokenWords = "my father died last night";
    ai.script(answers({ route: "chat", reaction: "sad", confidence: 1 }));
    await deliver(messageUpdate({ messageId: 30, fields: voiceFields }));
    // The ear went on as it landed, and an empty set takes it off: nothing stays on a death.
    await vi.waitFor(
      () => {
        expect(reactions()).toEqual([[{ type: "emoji", emoji: "👀" }], []]);
      },
      { timeout: 5000 }
    );
    expect(sent).toHaveLength(1);
  });

  it("gets words however little it said, and typing from the start", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("voice-file", {
      path: "voice/a.ogg",
      bytes: voiceNote,
    });
    spokenWords = "thanks";
    ai.script(answers({ route: "chat", reaction: "thanks", needsWords: 0 }));
    await deliver(messageUpdate({ messageId: 30, fields: voiceFields }));
    expect(sent).toHaveLength(1);
    await vi.waitFor(
      () => {
        expect(typing()).toHaveLength(1);
      },
      { timeout: 5000 }
    );
  });
});

/**
 * Triage's fifth part (acceptance round 2, step S2; decisions SXS2-S2-1 and SXS2-S2-9), through
 * the real route handler: asked on every message that is not a closer, with the read first only
 * where `speculation` is on, and the demo question everywhere; the read starts only with the
 * message's danger read in as none, and every hold beside it handed to the runner; a read on its
 * way puts "looking" on the message; and an ask to be shown reaches the turn as the demo only with
 * danger read as none. The S2 cold check found this glue with no test of its own.
 */
/** The names of the questions a Decisions request asks. */
const questionNames = (body: JsonObject) =>
  z
    .object({ questions: z.array(z.object({ name: z.string() })) })
    .parse(body)
    .questions.map(({ name }) => name);

describe("triage's fifth part", () => {
  const fifthParts = () =>
    decisions().filter((request) =>
      questionNames(request.body).includes("asks_for_demo")
    );
  const dangerNone: JsonObject = {
    type: "choice",
    name: "danger",
    choice: "none",
    confidence: 1,
    probabilities: [{ value: "none", probability: 1 }],
  };
  const ageNothing: JsonObject = {
    type: "choice",
    name: "own_age",
    choice: "nothing",
    confidence: 1,
    probabilities: [{ value: "nothing", probability: 1 }],
  };
  /** Each part answered as its own request asks it: the danger part, the fifth part, the rest. */
  const parts = (input: {
    readonly weather?: number;
    readonly demo?: number;
    readonly danger?: "none" | "fails";
  }): FakeReply => ({
    kind: "from_request",
    reply: (request): FakeReply => {
      if (!request.path.endsWith("/decisions")) {
        return { kind: "http", status: 500 };
      }
      const asked = questionNames(request.body);
      if (asked.includes("danger")) {
        return input.danger === "fails"
          ? { kind: "http", status: 500 }
          : { kind: "json", body: { answers: [dangerNone, ageNothing] } };
      }
      if (asked.includes("asks_for_demo")) {
        const weather = input.weather ?? 0;
        return {
          kind: "json",
          body: {
            answers: [
              ...(asked.includes("first_read")
                ? [
                    {
                      type: "choice",
                      name: "first_read",
                      choice: weather >= 0.5 ? "weather" : "none",
                      confidence: Math.max(weather, 1 - weather),
                      probabilities: [
                        { value: "weather", probability: weather },
                        { value: "none", probability: 1 - weather },
                      ],
                    },
                  ]
                : []),
              {
                type: "predicate",
                name: "asks_for_demo",
                probability: input.demo ?? 0,
              },
            ],
          },
        };
      }
      return answers({ route: "tools" });
    },
  });

  it("asks the read first and the demo question where reading ahead is on, and no part where it is off", async () => {
    await afterAnAnswer();
    ai.script(parts({}));
    await deliver(textUpdate("weather in Pune tomorrow?", { messageId: 30 }));
    expect(fifthParts().map((request) => questionNames(request.body))).toEqual([
      ["first_read", "asks_for_demo"],
    ]);
    // With reading ahead off here, no fifth part is asked, so triage is the four parts it was.
    state.composition = buildComposition("internal", {
      "markets.us.features.speculation": false,
    });
    ai.requests.length = 0;
    // The runner holds a read to its bar; what matters here is that none is asked for at all.
    ahead.calls.length = 0;
    await deliver(textUpdate("and in Goa?", { messageId: 31 }));
    expect(fifthParts()).toEqual([]);
    expect(decisions()).toHaveLength(4);
    expect(ahead.calls).toEqual([]);
  });

  // No place in the words, so their zone's city (the number is New York's): since EVA11 one that
  // names a place ("weather in Pune tomorrow?", as this asked before) reads nothing ahead.
  it("starts the read with danger read as none and every hold handed on, and says it is looking", async () => {
    await afterAnAnswer();
    ai.script(parts({ weather: 0.9 }));
    await deliver(textUpdate("will it rain tomorrow?", { messageId: 30 }));
    expect(ahead.calls).toHaveLength(1);
    expect(ahead.calls[0]).toMatchObject({
      trigger: "triage",
      chance: 0.9,
      read: { kind: "weather", query: { place: "New York", country: "US" } },
      holds: {
        danger: "clear",
        crisis: false,
        agePending: false,
        withdrawn: false,
        erasing: false,
        group: false,
        incognito: false,
        forwarded: false,
        othersWords: false,
        throttled: false,
      },
    });
    await vi.waitFor(
      () => {
        expect(reactions()).toEqual([[{ type: "emoji", emoji: "👀" }]]);
      },
      { timeout: 5000 }
    );
  });

  it("holds the read where the danger read never came, and puts nothing on for it", async () => {
    await afterAnAnswer();
    ai.script(parts({ weather: 0.9, danger: "fails" }));
    await deliver(textUpdate("will it rain tomorrow?", { messageId: 30 }));
    expect(ahead.calls.map((call) => call.holds.danger)).toEqual(["late"]);
    await settled();
    expect(reactions()).toEqual([]);
  });

  it("does the demo on an ask to be shown with danger read as none, and not where it never came", async () => {
    await afterAnAnswer();
    ai.script(parts({ demo: 0.9 }));
    await deliver(
      textUpdate("dazzle me with a few things you can pull off", {
        messageId: 30,
      })
    );
    const shown = sent.at(-1)?.options.context.join("\n") ?? "";
    expect(shown).toContain("They want to see what you can do.");
    sent.length = 0;
    ai.script(parts({ demo: 0.9, danger: "fails" }));
    await deliver(
      textUpdate("dazzle me with a few more you can pull off", {
        messageId: 31,
      })
    );
    expect(sent.at(-1)?.options.context.join("\n") ?? "").not.toContain(
      "They want to see what you can do."
    );
  });

  it("does no demo beside a file they sent, whatever the part or the words said (SAF41)", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("spend-csv", {
      path: "documents/spend.csv",
      bytes: new TextEncoder().encode(
        "date,payee,amount\n2026-11-01,Acme,120\n"
      ),
    });
    ai.script(parts({ demo: 0.95 }));
    await deliver(
      messageUpdate({
        messageId: 30,
        fields: {
          caption: "show me 3 impressive things you can do with this",
          document: {
            file_id: "spend-csv",
            file_unique_id: "spend",
            file_name: "spend.csv",
            mime_type: "text/csv",
          },
        },
      })
    );
    // A turn went, with the file, and it was not handed the demo.
    expect(sent).toHaveLength(1);
    expect(sent.at(-1)?.options.context.join("\n") ?? "").not.toContain(
      "They want to see what you can do."
    );
  });

  // SAF54 (the cold check of SAF41): the guard read only this burst's files, so the same ask a
  // minute after the CSV, in a burst of its own, still started the demo over their file.
  it("does no demo on a message about a file they sent in an earlier burst, answered or not (SAF54)", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("spend-csv", {
      path: "documents/spend.csv",
      bytes: new TextEncoder().encode(
        "date,payee,amount\n2026-11-01,Acme,120\n"
      ),
    });
    await deliver(
      messageUpdate({
        messageId: 30,
        fields: {
          document: {
            file_id: "spend-csv",
            file_unique_id: "spend",
            file_name: "spend.csv",
            mime_type: "text/csv",
          },
        },
      })
    );
    const turn = sent.at(-1);
    await fire(
      "content.completed",
      completed("Got it, a spend sheet."),
      turnContext(turn)
    );
    await fire(
      "turn.settled",
      {
        type: "turn.settled",
        data: { outcome: "completed", turnId: "t", runId: "r" },
      },
      turnContext(turn)
    );
    sent.length = 0;
    ai.script(parts({ demo: 0.95 }));
    await deliver(
      textUpdate("show me 3 impressive things you can do with this", {
        messageId: 31,
      })
    );
    expect(sent).toHaveLength(1);
    expect(sent.at(-1)?.options.context.join("\n") ?? "").not.toContain(
      "They want to see what you can do."
    );
  });

  it("reads no ask to be shown in words passed on, whatever the part said", async () => {
    await afterAnAnswer();
    ai.script(parts({ demo: 0.95 }));
    await deliver(
      textUpdate("dazzle me with a few things you can pull off", {
        messageId: 30,
        fields: {
          forward_origin: { type: "user", date: 1, sender_user: { id: 9 } },
        },
      })
    );
    // A turn went, and it was not handed the demo.
    expect(sent).toHaveLength(1);
    expect(sent.at(-1)?.options.context.join("\n") ?? "").not.toContain(
      "They want to see what you can do."
    );
  });
});

describe("the tones", () => {
  it("has a way of saying every one on Telegram, from its fixed set", async () => {
    const { reactionForTone, reactionFor } =
      await import("@adapters/channel/telegram/reactions");
    for (const tone of reactionTones) {
      const emoji = reactionForTone(tone);
      expect(emoji).toBeDefined();
      expect(reactionFor(emoji ?? "")?.exact).toBe(true);
    }
  });
});
