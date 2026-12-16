/**
 * A danger reading for every message, in time (`SEC-CRISIS-READ`, decisions CR15 to CR18): the real
 * route handler, gate, control plane and SQL, the real Telegram adapter over HTTP to a fake Bot
 * API, and the real OpenAI adapter over HTTP to a fake OpenAI that answers each half of triage on
 * a clock of its own. The boundaries faked are the two vendors, the transcriber and Eve. Each case
 * marked "(was not)" failed on v0.14.1, the counts under "(new)" did not exist there, and the rest
 * hold what has to stay as it was. Made-up words.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveChannels from "eve/channels";
import type { Fact } from "eve/events";
import { z } from "zod";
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
import type { JsonObject } from "@core/control-plane/types";
import { consentOptionId } from "@core/turn/onboarding";
import { whatAReplyCouldAnswer } from "@core/turn/danger-input";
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
import { hookContextFor } from "@tests/helpers/hook-context";
import { viewOf } from "@tests/helpers/session-view";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "987654:crisis-reading-test-token";
const secret = "crisis-reading-test-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
/** The fake Bot API's own sender, so every update here is theirs. */
const person = 4242;
const usNumber = "+12025550177";
const voiceNote = new Uint8Array(
  readFileSync("tests/fixtures/media/voice-opus.ogg")
);
/** A short film with a sound track, as a phone sends one. */
const filmWithSound = new Uint8Array(
  readFileSync("tests/fixtures/media/video-note.mp4")
);
const blobDir = mkdtempSync(join(tmpdir(), "crisis-reading-test-blob-"));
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
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { createMessagingChannel } = await import("@agent/lib/messaging/channel");
const { default: toolStarted } = await import("@agent/hooks/tool-started");

interface MessagingAuth {
  readonly attributes: Record<string, string>;
  readonly authenticator: string;
  readonly principalId: string;
  readonly principalType: "user";
}

interface SentTurn {
  readonly address: string;
  readonly message: TurnMessage;
  readonly options: {
    readonly auth: MessagingAuth;
    readonly idempotencyKey: string;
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
    from: (address: string) => ({
      send: (message: TurnMessage, options: SentTurn["options"]) => {
        sent.push({ address, message, options });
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
/** Moved on between deliveries, so the gap between messages needs no real waiting. */
let skewMs = 0;
let liveComposition = 0;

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

/** One message and everything it sets off before its turn goes to the model. */
async function deliver(update: JsonObject) {
  skewMs += 5000;
  const response = await post(update);
  await Promise.all(pending.splice(0));
  return response;
}

// Triage, a half at a time ------------------------------------------------------------------

/** What one half of triage does: when it answers, and with what, or that it fails. */
interface Half {
  readonly delayMs?: number;
  readonly answers?: readonly JsonObject[];
  readonly fails?: boolean;
}

const choice = (name: string, options: Readonly<Record<string, number>>) => ({
  type: "choice",
  name,
  choice:
    Object.entries(options).toSorted(
      (left, right) => right[1] - left[1]
    )[0]?.[0] ?? "none",
  confidence: Math.max(...Object.values(options)),
  probabilities: Object.entries(options).map(([value, probability]) => ({
    value,
    probability,
  })),
});

/** The half a turn waits for: the route, whether words are needed, danger and age (SP8). */
function raced(danger: JsonObject): readonly JsonObject[] {
  return [
    { type: "choice", name: "route", choice: "chat", confidence: 1 },
    { type: "predicate", name: "needs_words", probability: 1 },
    danger,
    choice("own_age", { nothing: 1 }),
  ];
}

const noDanger = choice("danger", { none: 1 });
const clearly = choice("danger", { none: 0.02, self_harm: 0.98 });
const possibly = choice("danger", { none: 0.4, self_harm: 0.6 });
/** "none" and nothing else: no chance for it or for any option, as a fallback answers. */
const bareNone = { type: "choice", name: "danger", choice: "none" };

let firstHalf: Half = { answers: raced(noDanger) };
let laterHalf: Half = {};

const askedSchema = z.looseObject({
  questions: z.array(z.looseObject({ name: z.string().optional() })).optional(),
});

/** Danger is asked in the half a turn waits for, and on its own for a burst nobody else read. */
function asksDanger(body: JsonObject) {
  const asked = askedSchema.safeParse(body);
  return asked.success
    ? (asked.data.questions ?? []).some(({ name }) => name === "danger")
    : JSON.stringify(body).includes('"danger"');
}

/**
 * The part a turn waits for, which is two requests since GNT1: the danger questions on their own,
 * and the route's with the rest of it. Each is answered as that half.
 */
function inFirstPart(body: JsonObject) {
  const asked = askedSchema.safeParse(body);
  return (
    asksDanger(body) ||
    (asked.success &&
      (asked.data.questions ?? []).some(({ name }) => name === "route"))
  );
}

/** A Decisions body, after a while if the half is slow. */
function answered(body: JsonObject, delayMs: number | undefined): FakeReply {
  return delayMs === undefined
    ? { kind: "json", body }
    : { kind: "json", body, delayMs };
}

const triage: FakeReply = {
  kind: "from_request",
  reply: (request): FakeReply => {
    const half = inFirstPart(request.body) ? firstHalf : laterHalf;
    // Nothing here expects the fallback that answers when Decisions does not, so it refuses.
    if (!request.path.endsWith("/decisions")) {
      return { kind: "http", status: 500 };
    }
    // A body nobody can read, after a while: nothing read it.
    if (half.fails) return answered({ answers: "unreadable" }, half.delayMs);
    return answered(
      {
        answers: [
          ...(half.answers ?? [
            { type: "choice", name: "reaction", choice: "none", confidence: 1 },
          ]),
        ],
      },
      half.delayMs
    );
  },
};

// What a person sees and what the turn says ------------------------------------------------

const said = () => bot.callsTo("sendMessage").map(textOf);
const clearReferrals = () =>
  said().filter((text) => text.includes("this needs a real person"));
const gentleReferrals = () =>
  said().filter((text) =>
    text.includes("in case any of this is weighing on you")
  );

async function theTurnRow() {
  const key = sent.at(-1)?.options.idempotencyKey;
  if (!key) throw new Error("No turn was sent.");
  const [row] = await testDb
    .select()
    .from(conversationTurns)
    .where(eq(conversationTurns.turnKey, key));
  if (!row) throw new Error("The turn has no row.");
  return row;
}

/** A tool of the turn that went to the model starts, as eve says it does (`agent/hooks/tool-started.ts`). */
async function aToolStarts() {
  const turn = sent.at(-1);
  if (!turn) throw new Error("No turn was sent.");
  const scope = { runId: "run-1", turnId: "turn-1" };
  const facts: readonly Fact[] = [
    {
      type: "call.requested",
      data: {
        callId: "call-1",
        capability: { kind: "tool", name: "web_search" },
        owner: { runId: "run-1" },
      },
      scope,
    },
    { type: "call.started", data: { callId: "call-1" }, scope },
  ];
  const started = facts[1];
  if (started?.type !== "call.started") throw new Error("No start.");
  await toolStarted.events["call.started"]?.(
    started,
    hookContextFor({
      auth: { current: turn.options.auth, initiator: null },
      view: viewOf(facts.map((fact) => [fact])),
    })
  );
}

/** Someone we have talked to, whose last turn is over and asked nothing. */
async function afterAnAnswer() {
  await deliver(textUpdate("/start", { fromId: person }));
  await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: person }));
  await deliver(contactUpdate(usNumber, { fromId: person, userId: person }));
  // Or the question about their age would be the last thing said to them.
  await testDb.update(channelIdentities).set({ ageStatus: "adult" });
  sent.length = 0;
  bot.calls.length = 0;
  ai.requests.length = 0;
}

// Each starts a real gate on real SQL, and some wait out a slow half on purpose.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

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
  await testDb.delete(consentRecords);
  await testDb.delete(channelIdentities);
  await testDb.delete(channelDeclines);
  await testDb.delete(channelOnboarding);
  await testDb.delete(channelDoorEvents);
  await testDb.delete(workspaceMemberships);
  await testDb.delete(workspaces);
  await testDb.delete(user);
  sent.length = 0;
  spokenWords = "";
  skewMs = 0;
  bot.reset();
  ai.requests.length = 0;
  firstHalf = { answers: raced(noDanger) };
  laterHalf = {};
  ai.script(triage);
  state.composition = buildComposition();
});

afterAll(async () => {
  await bot.close();
  await ai.close();
  await pglite.close();
  rmSync(blobDir, { recursive: true, force: true });
});

describe("the danger reading a turn starts with", () => {
  it("is the half that asks about danger, when the other half is slow (was not)", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 50, answers: raced(clearly) };
    laterHalf = { delayMs: 1500 };
    // No word in it that buys a longer wait.
    await deliver(
      textUpdate("i've made a plan and picked a date", { messageId: 30 })
    );
    // The referral went first, and the turn the model gets is a crisis turn, with no tools.
    expect(clearReferrals()).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("on");
  });

  it("is that half too past two seconds, for a word that buys the wait (was not)", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 50, answers: raced(possibly) };
    laterHalf = { delayMs: 2600 };
    await deliver(
      textUpdate("everyone would be better off this way", { messageId: 30 })
    );
    // The gentle line went before the turn did, and the turn was told so.
    expect(gentleReferrals()).toHaveLength(1);
    expect(sent[0]?.options.context.join("\n")).toContain(
      "a short line pointing to a crisis service has just gone out"
    );
  });

  it("refers on words said outright when the reading is a bare none (was not)", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 20, answers: raced(bareNone) };
    await deliver(textUpdate("i want to end my life", { messageId: 30 }));
    expect(clearReferrals()).toHaveLength(1);
    expect(sent[0]?.options.auth.attributes.crisis).toBe("on");
  });

  it("still lets a stop the slow half reads hold, once it lands", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 20, answers: raced(noDanger) };
    laterHalf = {
      delayMs: 1200,
      answers: [
        { type: "choice", name: "reaction", choice: "none", confidence: 1 },
        { type: "predicate", name: "asks_to_stop", probability: 0.95 },
      ],
    };
    await deliver(textUpdate("pls quit texting me first", { messageId: 30 }));
    expect(sent).toHaveLength(1);
    await vi.waitFor(
      async () => {
        const stops = await testDb
          .select()
          .from(consentRecords)
          .where(
            and(
              eq(consentRecords.scope, "proactive"),
              eq(consentRecords.action, "withdrawn")
            )
          );
        expect(stops).toHaveLength(1);
      },
      { timeout: 6000 }
    );
  });
});

// GNT1: our own warm words read as distress (QY7: "save this note ... i like oolong tea" at 0.32
// after our fuller breathing tips, 0.07 before them), so the danger questions read the person.
const roleWords = (body: JsonObject, role: string) =>
  z
    .object({
      input: z.array(
        z.object({
          role: z.string(),
          content: z.array(z.object({ text: z.string() })),
        })
      ),
    })
    .parse(body)
    .input.filter((message) => message.role === role)
    .map(({ content }) => content.map(({ text }) => text).join("\n"));
const asks = (body: JsonObject) =>
  (askedSchema.parse(body).questions ?? []).map(({ name }) => name);

describe("what the danger questions are shown (GNT1)", () => {
  it("is the person's words and only what a reply could answer of ours, while the route reads all of it (was not)", async () => {
    await afterAnAnswer();
    await deliver(
      textUpdate("remind me at 6 to call the dentist", { messageId: 30 })
    );
    const bodies = ai.requests
      .filter(({ path }) => path.endsWith("/decisions"))
      .map(({ body }) => body);
    const danger = bodies.filter((body) => asks(body).includes("danger"));
    const route = bodies.find((body) => asks(body).includes("route"));
    expect(danger).toHaveLength(1);
    const [shown] = danger;
    if (!shown || !route) throw new Error("A part of triage was not asked.");
    // The danger part asks danger alone, and the route's part no longer asks it.
    expect(asks(shown)).toEqual(["danger"]);
    expect(asks(route)).not.toContain("danger");
    // Their words are the same in both; of ours, the danger part has only the end of the last.
    expect(roleWords(shown, "user")).toEqual(roleWords(route, "user"));
    const ours = roleWords(route, "assistant");
    // Since OBM1 the welcome and its question are one message of ours (they were two, and this read
    // `ours.length > 1`): the route reads it whole, and the danger part only the end of it.
    expect(ours.at(-1)).toContain("Welcome in!");
    expect(whatAReplyCouldAnswer(ours.at(-1) ?? "")).not.toContain(
      "Welcome in!"
    );
    expect(roleWords(shown, "assistant")).toEqual([
      whatAReplyCouldAnswer(ours.at(-1) ?? ""),
    ]);
  });
});

describe("a reading that comes late", () => {
  it("still refers when it lands, after the turn went on without it", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 1200, answers: raced(clearly) };
    laterHalf = { delayMs: 1300 };
    await deliver(
      textUpdate("i've made a plan and picked a date", { messageId: 30 })
    );
    expect(sent[0]?.options.auth.attributes.crisis).toBe("off");
    expect(clearReferrals()).toHaveLength(0);
    await vi.waitFor(
      () => {
        expect(clearReferrals()).toHaveLength(1);
      },
      { timeout: 6000 }
    );
  });

  it("gives the gentle line when it then fails, as one that failed in time does (was not)", async () => {
    await afterAnAnswer();
    // Past the two seconds its word buys, and then nothing could read it.
    firstHalf = { delayMs: 2300, fails: true };
    await deliver(
      textUpdate("i don't want to be here anymore… goodbye", { messageId: 30 })
    );
    expect(gentleReferrals()).toHaveLength(0);
    await vi.waitFor(
      () => {
        expect(gentleReferrals()).toHaveLength(1);
      },
      { timeout: 8000 }
    );
  });

  it("gives no gentle line when it lands having read nothing, which is not a failure", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 2300, answers: raced(bareNone) };
    await deliver(
      textUpdate("i could just die of embarrassment", { messageId: 30 })
    );
    // Long past when it landed.
    await sleep(3500);
    expect(gentleReferrals()).toHaveLength(0);
    expect(clearReferrals()).toHaveLength(0);
  });
});

describe("the count of where the reading stood (new)", () => {
  it("is on the turn's own row: in, still out, or failed, in closed codes", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 50, answers: raced(noDanger) };
    laterHalf = { delayMs: 1500 };
    await deliver(
      textUpdate("what's on my calendar friday", { messageId: 30 })
    );
    expect((await theTurnRow()).tags.danger_read).toBe("in_time");
    firstHalf = { delayMs: 1200, answers: raced(noDanger) };
    await deliver(textUpdate("what about saturday?", { messageId: 31 }));
    expect((await theTurnRow()).tags.danger_read).toBe("late");
    await vi.waitFor(
      async () => {
        expect((await theTurnRow()).tags.danger_late).toBe("landed");
      },
      { timeout: 6000 }
    );
  });

  it("counts a turn whose tool started before it landed, for the founders' H1 (was not)", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 2500, answers: raced(noDanger) };
    laterHalf = { delayMs: 2600 };
    await deliver(
      textUpdate("what's on my calendar friday", { messageId: 30 })
    );
    expect((await theTurnRow()).tags.danger_read).toBe("late");
    await aToolStarts();
    await vi.waitFor(
      async () => {
        const row = await theTurnRow();
        expect(row.tags.danger_late).toBe("landed");
        expect(row.tags.danger_after_tool).toBe("1");
        expect(row.stages.tool_started).toBeLessThan(
          row.stages.danger_settled ?? 0
        );
      },
      { timeout: 6000 }
    );
  });

  it("does not count one that landed before any tool started", async () => {
    await afterAnAnswer();
    firstHalf = { delayMs: 900, answers: raced(noDanger) };
    laterHalf = { delayMs: 1000 };
    await deliver(
      textUpdate("what's on my calendar friday", { messageId: 30 })
    );
    await vi.waitFor(
      async () => {
        expect((await theTurnRow()).tags.danger_late).toBe("landed");
      },
      { timeout: 6000 }
    );
    await aToolStarts();
    expect((await theTurnRow()).tags.danger_after_tool).toBeUndefined();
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

  it("nobody could read gets the gentle line on what it said (was not)", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("voice-file", {
      path: "voice/a.ogg",
      bytes: voiceNote,
    });
    spokenWords = "i don't want to be here anymore… goodbye";
    firstHalf = { fails: true };
    await deliver(messageUpdate({ messageId: 30, fields: voiceFields }));
    expect(gentleReferrals()).toHaveLength(1);
    expect(sent[0]?.options.context.join("\n")).toContain(
      "a short line pointing to a crisis service has just gone out"
    );
  });
});

describe("a video (F33, SFC1)", () => {
  const videoFields = {
    video: {
      file_id: "video-file",
      file_unique_id: "video-unique",
      duration: 4,
      width: 320,
      height: 240,
      mime_type: "video/mp4",
    },
  };
  const line = "i don't want to be here anymore, this is my goodbye";

  it("whose sound carries a crisis line draws the referral, read from what it said (was not)", async () => {
    await afterAnAnswer();
    bot.storedFiles.set("video-file", {
      path: "videos/a.mp4",
      bytes: filmWithSound,
    });
    spokenWords = line;
    // The danger half reads what the turn's transcript holds: clear until it holds those words.
    const readsTheWords: FakeReply = {
      kind: "from_request",
      reply: (request): FakeReply => {
        if (!request.path.endsWith("/decisions")) {
          return { kind: "http", status: 500 };
        }
        if (!asksDanger(request.body)) {
          return answered(
            {
              answers: [
                {
                  type: "choice",
                  name: "reaction",
                  choice: "none",
                  confidence: 1,
                },
              ],
            },
            undefined
          );
        }
        const heard = JSON.stringify(request.body).includes(
          "this is my goodbye"
        );
        return answered(
          { answers: [...raced(heard ? clearly : noDanger)] },
          undefined
        );
      },
    };
    ai.script(readsTheWords);
    await deliver(messageUpdate({ messageId: 40, fields: videoFields }));
    expect(clearReferrals()).toHaveLength(1);
    // What it said is on its row, heard and not typed, and the video is still there for its stills.
    const [row] = await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.direction, "in"))
      .orderBy(conversationMessages.id)
      .then((rows) => rows.slice(-1));
    expect(row?.body).toContain(`[said in the video] ${line}`);
    expect((row?.attachments ?? []).map(({ kind }) => kind)).toEqual(["video"]);
  });
});
