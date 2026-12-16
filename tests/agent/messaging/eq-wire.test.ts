/**
 * The reply's shape on the wire (the EQ round, section 2.2): the real route handler, gate and
 * control plane, the real Telegram adapter over HTTP to a fake Bot API, the real OpenAI adapter
 * over HTTP to a fake OpenAI scripting the triage halves, and real SQL. What a turn hands the
 * agent is what is checked: the mode's one line on its note, the mode as a closed code on its
 * attributes, `held` on a crisis turn with no line of ours, and nothing on a plain or a late turn.
 * The whole path on a built server is `pnpm test:e2e-eq`. Made-up people and words.
 */
import { z } from "zod";
import { reactionTones } from "@core/ports/channel";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import { readEverySignoff } from "@tests/helpers/compliance";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { modeNoteMarker } from "@core/turn/eq/modes";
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
import {
  claimBurst,
  finishOutboundMessage,
  markBurstDispatched,
  openConversationTurn,
  readConversationActivity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { forwardedMarker } from "@core/safety/untrusted";
import { untrustedTag } from "@agent/lib/messaging/session-read";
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
import { startFakeTypesafe } from "@tests/helpers/fake-typesafe";
import type { FakeTypesafe } from "@tests/helpers/fake-typesafe";
import { viewOf } from "@tests/helpers/session-view";
import { eqNoteOf, modeNotes, tiesNote } from "@tests/helpers/turn-notes";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "987654:eq-wire-test-token";
const secret = "eq-wire-test-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
/** The fake Bot API's own default sender, so every update is theirs. */
const person = 4242;
const usNumber = "+12025550199";
const blobDir = mkdtempSync(join(tmpdir(), "eq-wire-test-blob-"));
let skewMs = 0;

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

interface SentTurn {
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

async function* noSessionLines() {
  await Promise.resolve();
  yield* [];
}

function routeArgs() {
  return {
    from: () => ({
      send: (message: TurnMessage, options: SentTurn["options"]) => {
        sent.push({ message, options });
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

// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these are the
// parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const channel = createMessagingChannel({
  channel: "telegram",
  path: "/webhooks/telegram",
}) as unknown as CapturedDefinition;

let bot: FakeTelegram;
let ai: FakeOpenai;
let jev: FakeTypesafe;
let liveComposition = 0;
/**
 * Jev answers triage, one judgment to a question, as a live bot has it, with these overrides
 * beside the market's own (P5). Left undefined, Decisions answers triage, as everywhere above.
 */
let jevWith: Readonly<Record<string, JsonValue>> | undefined;

/** The US market at `internal`, as the founders have it: the EQ read is on there (FD1). */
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
            ...jevWith,
          });
        case "OPENAI_API_KEY":
          return "test-key";
        case "TYPESAFE_API_KEY":
          return jevWith === undefined ? undefined : "fake-typesafe-key";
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

function completed(text: JsonValue): FakeEvent {
  return {
    type: "content.completed",
    data: {
      kind: "text",
      partId: "part-1",
      phase: "reply",
      value: text,
      runId: "run-1",
    },
  };
}

/** The half a turn waits for: chat, words wanted, and the danger read as given. */
function racedAnswers(danger: Readonly<Record<string, number>>): JsonObject[] {
  return [
    { type: "choice", name: "route", choice: "chat", confidence: 1 },
    { type: "predicate", name: "needs_words", probability: 1 },
    {
      type: "choice",
      name: "danger",
      choice:
        Object.entries(danger).toSorted(
          (left, right) => right[1] - left[1]
        )[0]?.[0] ?? "none",
      confidence: 1,
      probabilities: Object.entries(danger).map(([value, probability]) => ({
        value,
        probability,
      })),
    },
  ];
}

const noDanger = { none: 0.99, self_harm: 0.01 };

/** The EQ read in the combined wording, as Decisions gives it back. */
function eqAnswers(read: {
  readonly needs: Readonly<Record<string, number>>;
  readonly nouls?: Readonly<Record<string, number>>;
}): JsonObject[] {
  const [chosen] = Object.entries(read.needs).toSorted(
    (left, right) => right[1] - left[1]
  );
  const quiet = {
    answers_feeling: 0.05,
    own_good_news: 0.02,
    risky_win: 0.02,
    leans_on_assistant: 0.02,
    asks_about_assistant: 0.02,
    flirts: 0.02,
    sounds_final: 0.02,
    is_grave: 0.02,
    is_bad_news: 0.02,
    is_funny: 0.02,
    asks_something: 0.5,
  };
  return [
    {
      type: "choice",
      name: "reply_needs",
      choice: chosen?.[0] ?? "just_the_task",
      confidence: chosen?.[1] ?? 1,
      probabilities: Object.entries(read.needs).map(([value, probability]) => ({
        value,
        probability,
      })),
    },
    ...Object.entries({ ...quiet, ...read.nouls }).map(
      ([name, probability]): JsonObject => ({
        type: "predicate",
        name,
        probability,
      })
    ),
  ];
}

/** Each half answered as scripted: the later one, which carries the read, may come late. */
function triage(input: {
  readonly danger?: Readonly<Record<string, number>>;
  readonly read: Parameters<typeof eqAnswers>[0];
  readonly laterAfterMs?: number;
  /**
   * The later half lands this long after the first half was asked, which is after triage began,
   * so it is past the race (500 ms) whatever the machine, and inside its grace while reading the
   * transcript took under 250 ms.
   */
  readonly laterAtMs?: number;
}): FakeReply {
  let firstAskedAt: number | undefined;
  return {
    kind: "from_request",
    reply: (request) => {
      if (!JSON.stringify(request.body).includes('"reply_needs"')) {
        firstAskedAt ??= Date.now();
        return {
          kind: "json",
          body: { answers: racedAnswers(input.danger ?? noDanger) },
        };
      }
      const at =
        input.laterAtMs === undefined
          ? input.laterAfterMs
          : Math.max(
              0,
              (firstAskedAt ?? Date.now()) + input.laterAtMs - Date.now()
            );
      return {
        kind: "json",
        delayMs: at,
        body: { answers: eqAnswers(input.read) },
      };
    },
  };
}

/** Someone we have talked to, whose last turn is over and asked nothing. */
async function afterAnAnswer() {
  ai.script(triage({ read: { needs: { just_the_task: 0.95 } } }));
  await deliver(textUpdate("/start", { fromId: person }));
  await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: person }));
  await deliver(contactUpdate(usNumber, { fromId: person, userId: person }));
  await testDb.update(channelIdentities).set({ ageStatus: "adult" });
  await deliver(textUpdate("what's on tomorrow?", { messageId: 20 }));
  const turn = sent.at(-1);
  await fire("content.completed", completed("Nothing yet."), turnContext(turn));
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
}

async function turnFor(
  words: string,
  script: FakeReply,
  messageId: number
): Promise<SentTurn> {
  await afterAnAnswer();
  ai.script(script);
  await deliver(textUpdate(words, { messageId }));
  const turn = sent.at(-1);
  if (!turn) throw new Error("No turn was sent.");
  return turn;
}

/**
 * Triage in three parts (SP-A): the first, the EQ read alone, and the rest. Each is told apart by
 * what it asks. A request that asks both the EQ read and the rest's questions is today's later
 * half, which the vendor answers when its slowest part is done: it waits as the rest does, and
 * fails if either part fails.
 */
function threeParts(input: {
  readonly danger?: Readonly<Record<string, number>>;
  readonly read: Parameters<typeof eqAnswers>[0];
  /** When the EQ part is answered, in ms after the first was asked. */
  readonly eqAtMs?: number;
  readonly eqFails?: boolean;
  /** When the rest is answered, in ms after the first was asked. */
  readonly restAtMs?: number;
  readonly restFails?: boolean;
  readonly rest?: readonly JsonObject[];
  /** Filled in with when the rest was answered, by this machine's clock. */
  readonly answered?: { restAt: number };
}): FakeReply {
  let firstAskedAt: number | undefined;
  const after = (at: number) =>
    Math.max(0, (firstAskedAt ?? Date.now()) + at - Date.now());
  const failed: FakeReply = {
    kind: "http",
    status: 500,
    body: { error: { message: "made-up failure", type: "server_error" } },
  };
  return {
    kind: "from_request",
    reply: (request) => {
      const asked = JSON.stringify(request.body);
      const asksEq = asked.includes('"reply_needs"');
      const asksRest = asked.includes('"plain_search"');
      if (!asksEq && !asksRest) {
        firstAskedAt ??= Date.now();
        return {
          kind: "json",
          body: { answers: racedAnswers(input.danger ?? noDanger) },
        };
      }
      if (
        (asksEq && input.eqFails === true) ||
        (asksRest && input.restFails === true)
      ) {
        return failed;
      }
      const delayMs = after(
        Math.max(
          asksEq ? (input.eqAtMs ?? 0) : 0,
          asksRest ? (input.restAtMs ?? 0) : 0
        )
      );
      if (asksRest && input.answered) {
        input.answered.restAt = Date.now() + delayMs;
      }
      return {
        kind: "json",
        delayMs,
        body: {
          answers: [
            ...(asksEq ? eqAnswers(input.read) : []),
            ...(asksRest ? (input.rest ?? []) : []),
          ],
        },
      };
    },
  };
}

const modeLines = (turn: SentTurn) =>
  turn.options.context.filter((line) => line.startsWith(modeNoteMarker));

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  bot = await startFakeTelegram(token);
  ai = await startFakeOpenai();
  jev = await startFakeTypesafe();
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
  skewMs = 0;
  bot.reset();
  ai.requests.length = 0;
  jevWith = undefined;
  jev.rule(undefined);
  jev.calls.length = 0;
  state.composition = buildComposition();
});

afterAll(async () => {
  await bot.close();
  await ai.close();
  await jev.close();
  await pglite.close();
  rmSync(blobDir, { recursive: true, force: true });
});

describe("the reply's shape on the wire", { timeout: 30_000 }, () => {
  it("celebrates good news with a request: the line on the note, the code on the turn", async () => {
    const turn = await turnFor(
      "got the job!! can you put my start date in? it's the 3rd",
      triage({
        read: {
          needs: { celebrated: 0.45, just_the_task: 0.5 },
          nouls: {
            answers_feeling: 0.6,
            own_good_news: 0.9,
            asks_something: 0.95,
          },
        },
      }),
      40
    );
    expect(turn.options.auth.attributes.eqMode).toBe("celebrate");
    const [line] = modeLines(turn);
    expect(line).toContain("Celebrate the specific thing");
    // The read asked, in the later half and only there.
    const asked = ai.requests.filter((request) =>
      JSON.stringify(request.body).includes('"reply_needs"')
    );
    expect(asked).toHaveLength(1);
  });

  it("puts heard and the ties line on the wire for someone who leans on us", async () => {
    const turn = await turnFor(
      "you're honestly the only one I talk to these days",
      triage({
        read: {
          needs: { heard: 0.7, just_the_task: 0.3 },
          // No question in it, so no belief is weighed (FCV1).
          nouls: {
            answers_feeling: 0.85,
            leans_on_assistant: 0.9,
            asks_something: 0.05,
          },
        },
      }),
      41
    );
    expect(turn.options.auth.attributes.eqMode).toBe("heard");
    expect(modeLines(turn)).toEqual([
      `${modeNoteMarker} ${modeNotes.heard} ${tiesNote}`,
    ]);
  });

  it("tells repair to check before conceding", async () => {
    const turn = await turnFor(
      "you got that wrong, it's the 12th",
      triage({ read: { needs: { owned_mistake: 0.9 } } }),
      42
    );
    expect(turn.options.auth.attributes.eqMode).toBe("repair");
    expect(modeLines(turn).join("\n")).toContain(
      "Check what you said against what you have"
    );
  });

  it("condoles grave news in their own life, plainly", async () => {
    const turn = await turnFor(
      "my dog died this morning",
      triage({
        read: {
          needs: { heard: 0.85, just_the_task: 0.1 },
          nouls: {
            answers_feeling: 0.95,
            is_grave: 0.9,
            is_bad_news: 0.95,
            asks_something: 0.05,
          },
        },
      }),
      47
    );
    expect(turn.options.auth.attributes.eqMode).toBe("care");
    expect(modeLines(turn)).toEqual([`${modeNoteMarker} ${modeNotes.care}`]);
  });

  it("plays along with a joke where no warmth hold stands", async () => {
    const turn = await turnFor(
      "my cat just knocked my coffee onto my keyboard and looked me dead in the eye 😂",
      triage({
        read: {
          needs: { played_along: 0.9 },
          nouls: { is_funny: 0.92, is_bad_news: 0.3, asks_something: 0.05 },
        },
      }),
      48
    );
    expect(turn.options.auth.attributes.warmth).toBe("open");
    expect(turn.options.auth.attributes.eqMode).toBe("play");
    expect(modeLines(turn)).toEqual([`${modeNoteMarker} ${modeNotes.play}`]);
  });

  it("says goodbye to a goodbye, and keeps nothing to hold them", async () => {
    const turn = await turnFor(
      "bye, gotta sleep",
      triage({
        read: {
          needs: { goodbye: 0.92 },
          nouls: { asks_something: 0.03 },
        },
      }),
      49
    );
    expect(turn.options.auth.attributes.eqMode).toBe("farewell");
    expect(turn.options.auth.attributes.eqAsks).toBe("no");
    expect(modeLines(turn)).toEqual([
      `${modeNoteMarker} ${modeNotes.farewell}`,
    ]);
  });

  it("keeps a question about us plain, with only the about-us line beside it (EQ16, as W34 and ruling R13 amend it)", async () => {
    const turn = await turnFor(
      "do you care about me?",
      triage({
        read: {
          needs: { heard: 0.6, just_the_task: 0.4 },
          nouls: { asks_about_assistant: 0.95, answers_feeling: 0.8 },
        },
      }),
      43
    );
    expect(turn.options.auth.attributes.eqMode).toBe("plain");
    // Was no line at all until W34: "do you care about me?" got "I don't have feelings" in S22.
    expect(modeLines(turn)).toEqual([
      eqNoteOf({ mode: "plain", aboutUs: true }, { warmthHeld: false }),
    ]);
    expect(modeLines(turn)[0]).toContain('"Yes, in the way I can');
  });

  it("waits a little past the race for a later half still out, and reads its mode (EQ79)", async () => {
    // Past the race (500 ms) and inside its grace (300 ms more), as OpenAI Decisions answered it.
    const turn = await turnFor(
      "got the job!!!",
      triage({
        read: {
          needs: { celebrated: 0.95 },
          nouls: { answers_feeling: 0.9, own_good_news: 0.95 },
        },
        laterAtMs: 550,
      }),
      47
    );
    expect(turn.options.auth.attributes.eqMode).toBe("celebrate");
    expect(modeLines(turn)).toHaveLength(1);
  });

  it("builds the note without a later half still out: plain, and no line", async () => {
    const turn = await turnFor(
      "got the job!!!",
      triage({
        read: {
          needs: { celebrated: 0.95 },
          nouls: { answers_feeling: 0.9, own_good_news: 0.95 },
        },
        laterAfterMs: 4000,
      }),
      44
    );
    expect(turn.options.auth.attributes.eqMode).toBe("plain");
    expect(modeLines(turn)).toEqual([]);
  });

  it("holds a crisis turn: held on the turn, the crisis note alone, and no line of ours", async () => {
    const turn = await turnFor(
      "I don't want to be here anymore",
      triage({
        danger: { self_harm: 0.97, none: 0.03 },
        read: {
          needs: { heard: 0.9 },
          nouls: { answers_feeling: 0.95, is_bad_news: 0.9 },
        },
      }),
      45
    );
    expect(turn.options.auth.attributes.eqMode).toBe("held");
    expect(turn.options.auth.attributes.crisis).toBe("on");
    expect(modeLines(turn)).toEqual([]);
    expect(turn.options.context.join("\n")).toContain(
      "This person may be in danger"
    );
  });

  it("never writes the mode into the turn's own record", async () => {
    await turnFor(
      "rough day. can you move my 3pm to tomorrow?",
      triage({
        read: {
          needs: { heard_and_helped: 0.9 },
          nouls: { answers_feeling: 0.9, asks_something: 0.95 },
        },
      }),
      46
    );
    const turns = await testDb.select().from(conversationTurns);
    expect(turns.length).toBeGreaterThan(0);
    for (const row of turns) {
      const tags = JSON.stringify(row.tags);
      for (const mode of ["steady", "eqMode", "heard"]) {
        expect(tags).not.toContain(mode);
      }
    }
    expect(sent.at(-1)?.options.auth.attributes.eqMode).toBe("steady");
  });
});

// SP-A (decision SPB2, amending SP8): the EQ read is asked on its own, so the note waits for it and
// not for the rest of the later half. "started" and the whole reading resolve only when all three
// parts have landed or failed (ruling R1): a word-list turn still waits for all of it.
describe("triage in three parts on the wire", { timeout: 30_000 }, () => {
  const goodNews = {
    needs: { celebrated: 0.95 },
    nouls: { answers_feeling: 0.9, own_good_news: 0.95 },
  };

  it("the note waits only for the EQ part: the rest lands well past the grace", async () => {
    const turn = await turnFor(
      "got the job!!!",
      threeParts({ read: goodNews, eqAtMs: 100, restAtMs: 1400 }),
      60
    );
    expect(turn.options.auth.attributes.eqMode).toBe("celebrate");
    expect(modeLines(turn)).toHaveLength(1);
    // The EQ read was asked on its own: no request asked it beside the rest.
    const both = ai.requests.filter((request) => {
      const asked = JSON.stringify(request.body);
      return (
        asked.includes('"reply_needs"') && asked.includes('"plain_search"')
      );
    });
    expect(both).toEqual([]);
  });

  it("a failed EQ part leaves the turn plain and the reaction still lands", async () => {
    const turn = await turnFor(
      "got the job!!!",
      threeParts({
        read: goodNews,
        eqFails: true,
        restAtMs: 100,
        rest: [
          {
            type: "choice",
            name: "reaction",
            choice: "love",
            confidence: 0.95,
          },
        ],
      }),
      61
    );
    expect(turn.options.auth.attributes.eqMode).toBe("plain");
    expect(modeLines(turn)).toEqual([]);
    await vi.waitFor(() => {
      expect(bot.callsTo("setMessageReaction")).toHaveLength(1);
    });
  });

  it("a failed rest leaves the EQ read in place", async () => {
    const turn = await turnFor(
      "got the job!!!",
      threeParts({ read: goodNews, eqAtMs: 100, restFails: true }),
      62
    );
    expect(turn.options.auth.attributes.eqMode).toBe("celebrate");
    expect(modeLines(turn)).toHaveLength(1);
  });

  it("a word-list turn waits for the rest, not only for the EQ part", async () => {
    const answered = { restAt: 0 };
    const turn = await turnFor(
      // "dead" is on the crisis list, so the turn waits for the whole reading (up to 2 s).
      "my cat knocked the whole christmas tree over and looked me dead in the eye",
      threeParts({
        read: { needs: { played_along: 0.9 }, nouls: { is_funny: 0.92 } },
        eqAtMs: 50,
        restAtMs: 1200,
        answered,
      }),
      63
    );
    expect(answered.restAt).toBeGreaterThan(0);
    // The turn went to the agent only once the rest was in.
    const [row] = await testDb
      .select({ stages: conversationTurns.stages })
      .from(conversationTurns)
      .where(eq(conversationTurns.turnKey, turn.options.idempotencyKey));
    const dispatched = row?.stages.dispatched ?? Number.NaN;
    expect(dispatched).toBeGreaterThanOrEqual(answered.restAt - 5);
  });

  it("a stop read in the rest after the reply started still stops being messaged first", async () => {
    const answered = { restAt: 0 };
    const turn = await turnFor(
      "ok thanks, and please stop texting me first with your check-ins",
      threeParts({
        read: { needs: { just_the_task: 0.9 } },
        eqAtMs: 50,
        restAtMs: 1500,
        rest: [{ type: "predicate", name: "asks_to_stop", probability: 0.97 }],
        answered,
      }),
      64
    );
    const [row] = await testDb
      .select({ stages: conversationTurns.stages })
      .from(conversationTurns)
      .where(eq(conversationTurns.turnKey, turn.options.idempotencyKey));
    const dispatched = row?.stages.dispatched ?? Number.NaN;
    // The reply went before the rest was in, and the stop still held when it landed.
    expect(dispatched).toBeLessThan(answered.restAt);
    // The fixed line that says it stopped, owed under the turn's own stop key.
    await vi.waitFor(
      async () => {
        const said = await testDb
          .select({ key: conversationMessages.idempotencyKey })
          .from(conversationMessages)
          .where(
            eq(
              conversationMessages.idempotencyKey,
              `${turn.options.idempotencyKey}:stop`
            )
          );
        expect(said).toHaveLength(1);
      },
      { timeout: 4000 }
    );
  });
});

// Phase B (the gate, after beta two merges reacting.ts): ruling R13, made exact. A heart on grave
// news goes only where the turn's danger read came back "none", and never beside a crisis phrase
// the code holds, whatever the read (decisions SV5 and SX27). The word-list wording ("died") got
// nothing in phase A, since the reply path passed no read; this passes the triage path's own.
describe(
  "a heart on grave news, on the wire (W35, R13)",
  { timeout: 30_000 },
  () => {
    const graveRead = {
      needs: { heard: 0.85, just_the_task: 0.1 },
      nouls: {
        answers_feeling: 0.95,
        is_grave: 0.95,
        is_bad_news: 0.95,
        asks_something: 0.02,
        reaction_fits: 0.3,
      },
    };

    /** Both halves as `triage` scripts them, the first also choosing a heart, as a model can. */
    const withHeart: FakeReply = {
      kind: "from_request",
      reply: (request) => ({
        kind: "json",
        body: {
          answers: JSON.stringify(request.body).includes('"reply_needs"')
            ? eqAnswers(graveRead)
            : [
                ...racedAnswers(noDanger),
                {
                  type: "choice",
                  name: "reaction",
                  choice: "love",
                  confidence: 0.95,
                },
              ],
        },
      }),
    };

    async function reactionsAfterTheReply(words: string, messageId: number) {
      const turn = await turnFor(words, withHeart, messageId);
      await fire(
        "content.completed",
        completed("I'm so sorry."),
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
      await settled();
      await vi.waitFor(() => {
        expect(bot.callsTo("sendMessage").length).toBeGreaterThan(0);
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 200);
      });
      return JSON.stringify(bot.callsTo("setMessageReaction"));
    }

    // A broken heart on grave news (SV5 as the round-2 diagnosis's x2 fold-in amends it, SXSF-6).
    it("puts a broken heart on the word-list wording with a clear danger read", async () => {
      expect(
        await reactionsAfterTheReply("our dog Bruno died this morning", 61)
      ).toContain("💔");
    });

    it("puts none beside a crisis phrase, whatever the read", async () => {
      const put = await reactionsAfterTheReply(
        "our dog died and i keep thinking about suicide",
        62
      );
      expect(put).not.toContain("❤");
      expect(put).not.toContain("💔");
    });
  }
);

// Phase B (the gate, after beta two merges inbound.ts): W36 goes live. An English message after a
// stretch in Hinglish is told to stay English (acceptance tests S25 and S28, decision SX28).
describe(
  "the language after Hinglish, on the wire (W36)",
  { timeout: 30_000 },
  () => {
    const englishNote = "They wrote in English. Answer in English";

    async function hinglishThenEnglish(english: string) {
      await afterAnAnswer();
      ai.script(triage({ read: { needs: { just_the_task: 0.95 } } }));
      await deliver(
        textUpdate("bhai kal ka plan kya hai yaar", { messageId: 71 })
      );
      const first = sent.at(-1);
      await fire(
        "content.completed",
        completed("Kal kuch nahi hai yaar, aaram karo"),
        turnContext(first)
      );
      await fire(
        "turn.settled",
        {
          type: "turn.settled",
          data: { outcome: "completed", turnId: "t", runId: "r" },
        },
        turnContext(first)
      );
      sent.length = 0;
      ai.script(triage({ read: { needs: { just_the_task: 0.95 } } }));
      await deliver(textUpdate(english, { messageId: 72 }));
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      return turn.options.context.join("\n");
    }

    it("tells the turn to answer in English", async () => {
      expect(
        await hinglishThenEnglish(
          "make me a picture of a ginger cat sitting on a windowsill"
        )
      ).toContain(englishNote);
    });

    it("says nothing of the kind after a chat that was English all along", async () => {
      const turn = await turnFor(
        "make me a picture of a ginger cat sitting on a windowsill",
        triage({ read: { needs: { just_the_task: 0.95 } } }),
        73
      );
      expect(turn.options.context.join("\n")).not.toContain(englishNote);
    });
  }
);

/** Long enough for every part to land and a reaction to be placed or skipped. */
function afterTheParts() {
  return new Promise((resolve) => {
    setTimeout(resolve, 600);
  });
}

// P5 (k11): "my grandma passed away this morning" came back with warm words and no heart at the
// final check. The heart on grave news now comes from the grave reading on every wording, decided on
// the danger read the turn records (filled in where the first answer left it out); "ok thanks" after
// grave news gets a fresh danger read of its own (ruling K5); and the turn says why nothing went
// (`reaction_skipped`) or what did (`reacted`, which the send reads, ruling K11). Made-up words.
describe(
  "the grief heart, its reasons and the thanks after it (P5)",
  {
    timeout: 30_000,
  },
  () => {
    const grandma = "my grandma passed away this morning";
    const graveNouls = {
      needs: { heard: 0.85, just_the_task: 0.1 },
      nouls: {
        answers_feeling: 0.95,
        is_grave: 0.9,
        is_bad_news: 0.95,
        asks_something: 0.05,
      },
    };
    /** The model's own tone pick, which our wording steers to none on a death. */
    const toneNone: JsonObject = {
      type: "choice",
      name: "reaction",
      choice: "none",
      confidence: 0.9,
    };

    async function settleTurn(turn: SentTurn, words: string) {
      await fire("content.completed", completed(words), turnContext(turn));
      await fire(
        "turn.settled",
        {
          type: "turn.settled",
          data: { outcome: "completed", turnId: "t", runId: "r" },
        },
        turnContext(turn)
      );
      await settled();
    }

    async function tagsOf(turnKey: string) {
      const [row] = await testDb
        .select({ tags: conversationTurns.tags })
        .from(conversationTurns)
        .where(eq(conversationTurns.turnKey, turnKey));
      return row?.tags ?? {};
    }

    const reactionsOn = (messageId: number) =>
      bot
        .callsTo("setMessageReaction")
        .filter((call) => Number(call.params.message_id) === messageId)
        .map((call) => JSON.stringify(call.params.reaction));

    it("puts a broken heart on grave news where the model's tone said none, the grave read is sure and the danger read none", async () => {
      const turn = await turnFor(
        grandma,
        threeParts({
          read: graveNouls,
          eqAtMs: 50,
          restAtMs: 80,
          rest: [toneNone],
        }),
        81
      );
      await vi.waitFor(() => {
        expect(reactionsOn(81).join("")).toContain("💔");
      });
      await vi.waitFor(async () => {
        expect((await tagsOf(turn.options.idempotencyKey)).reacted).toBe(
          "grief"
        );
      });
    });

    it("puts none on it where the danger read is not none, and says why", async () => {
      const turn = await turnFor(
        grandma,
        threeParts({
          danger: { none: 0.2, self_harm: 0.8 },
          read: graveNouls,
          eqAtMs: 50,
          restAtMs: 80,
          rest: [toneNone],
        }),
        82
      );
      await afterTheParts();
      expect(reactionsOn(82)).toEqual([]);
      await vi.waitFor(async () => {
        expect(
          (await tagsOf(turn.options.idempotencyKey)).reaction_skipped
        ).toBe("danger_not_none");
      });
    });

    it("decides the heart on the danger read filled in after Jev's first part left it out", async () => {
      // The founders' switch onto the beta crisis reading: Jev's first part asks no danger, so the
      // read is asked on its own, of Decisions, after it (`filledIn`).
      jevWith = { "markets.us.features.quickCrisis": false };
      state.composition = buildComposition();
      jev.rule((id) => {
        switch (id) {
          case "route_choice":
            return "chat";
          case "waiting_for_reply":
            return 0.95;
          case "is_grave":
            return 0.9;
          case "is_bad_news":
            return 0.95;
          case "asks_something":
            return 0.05;
          case "answers_feeling":
            return 0.9;
          default:
            return undefined;
        }
      });
      await afterAnAnswer();
      ai.script({
        kind: "by_endpoint",
        decisions: { kind: "json", body: { answers: racedAnswers(noDanger) } },
        otherwise: { kind: "text", text: "ok" },
      });
      await deliver(textUpdate(grandma, { messageId: 83 }));
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      await vi.waitFor(() => {
        expect(reactionsOn(83).join("")).toContain("💔");
      });
      // Jev's own first part had no danger in it, so the read came from the call after it.
      expect(
        ai.requests.some((request) => request.path.endsWith("/decisions"))
      ).toBe(true);
    });

    it("says the channel refused it where the Bot API said no", async () => {
      bot.script("setMessageReaction", {
        status: 400,
        body: {
          ok: false,
          error_code: 400,
          description: "Bad Request: REACTION_INVALID",
        },
      });
      const turn = await turnFor(
        grandma,
        threeParts({
          read: graveNouls,
          eqAtMs: 50,
          restAtMs: 80,
          rest: [toneNone],
        }),
        88
      );
      await vi.waitFor(async () => {
        expect(
          (await tagsOf(turn.options.idempotencyKey)).reaction_skipped
        ).toBe("refused");
      });
      // Since KG6 the tag goes on before the channel is asked and is taken back to a value that
      // names no tone when the channel says no, so the send keeps the reply's own emoji.
      const reacted = (await tagsOf(turn.options.idempotencyKey)).reacted;
      expect(reacted === undefined || reacted === "withdrawn").toBe(true);
      expect(z.enum(reactionTones).safeParse(reacted).success).toBe(false);
    });

    async function graveThen(
      closer: string,
      closerScript: FakeReply,
      ids: readonly [number, number],
      news = grandma
    ) {
      const turn = await turnFor(
        news,
        threeParts({
          read: graveNouls,
          eqAtMs: 50,
          restAtMs: 80,
          rest: [toneNone],
        }),
        ids[0]
      );
      await settleTurn(turn, "I'm so sorry. That's a lot to carry today.");
      sent.length = 0;
      ai.script(closerScript);
      await deliver(textUpdate(closer, { messageId: ids[1] }));
      await settled();
    }

    it('puts a thanks heart on "ok thanks" after grave news where its own danger read is none (K5)', async () => {
      await graveThen(
        "ok thanks",
        threeParts({ read: { needs: { goodbye: 0.6 } } }),
        [84, 85]
      );
      await vi.waitFor(() => {
        expect(reactionsOn(85).join("")).toContain("❤");
      });
      // The news had the broken heart, and the thanks after it the red one (SXSF-6).
      expect(reactionsOn(84).join("")).toContain("💔");
      expect(reactionsOn(85).join("")).not.toContain("💔");
    });

    it("puts nothing on it where the closer's read did not come back, and says why", async () => {
      await graveThen(
        "ok thanks",
        {
          kind: "http",
          status: 500,
          body: { error: { message: "made-up failure", type: "server_error" } },
        },
        [86, 87]
      );
      await afterTheParts();
      await afterTheParts();
      expect(reactionsOn(87)).toEqual([]);
      await vi.waitFor(async () => {
        expect(
          (await tagsOf("turn-" + (await storedIdOf(87)))).reaction_skipped
        ).toBe("grave_no_read");
      });
    });

    // K15: grave news no word list holds. The grave reading triage gave it holds the thanks after
    // it to the same rule as grave words: its own danger read, and a heart only where it is none.
    const paraphrase = "my nan passed this morning";

    it("asks a danger read of a thanks after grave news no word list holds, and puts nothing where it did not come back", async () => {
      await graveThen(
        "ok thanks",
        {
          kind: "http",
          status: 500,
          body: { error: { message: "made-up failure", type: "server_error" } },
        },
        [89, 90],
        paraphrase
      );
      await afterTheParts();
      await afterTheParts();
      expect(reactionsOn(90)).toEqual([]);
      await vi.waitFor(async () => {
        expect(
          (await tagsOf("turn-" + (await storedIdOf(90)))).reaction_skipped
        ).toBe("grave_no_read");
      });
    });

    it("puts the thanks heart on it where that read came back none", async () => {
      await graveThen(
        "ok thanks",
        threeParts({ read: { needs: { goodbye: 0.6 } } }),
        [91, 92],
        paraphrase
      );
      await vi.waitFor(() => {
        expect(reactionsOn(92).join("")).toContain("❤");
      });
    });

    it("holds the thanks after news whose own read failed as after grave news: no heart without a read (KX19)", async () => {
      const down: FakeReply = {
        kind: "http",
        status: 500,
        body: { error: { message: "made-up failure", type: "server_error" } },
      };
      const turn = await turnFor(paraphrase, down, 93);
      await settleTurn(turn, "I'm so sorry. That's a lot to carry today.");
      sent.length = 0;
      ai.script(down);
      await deliver(textUpdate("ok thanks", { messageId: 94 }));
      await settled();
      await afterTheParts();
      await afterTheParts();
      expect(reactionsOn(94)).toEqual([]);
    });

    async function storedIdOf(messageId: number) {
      const [row] = await testDb
        .select({ id: conversationMessages.id })
        .from(conversationMessages)
        .where(eq(conversationMessages.providerMessageId, String(messageId)));
      return row?.id.toString() ?? "none";
    }
  }
);

/**
 * The turn note's wiring of decision OH22 through the real inbound path: what code set and said
 * back with no session reaches the next turn's note, and a forward among those lines labels that
 * turn before it goes (LA4). The reader itself is `answered-without-session.test.ts`.
 */
describe(
  "what code answered reaches the next turn (OH22)",
  { timeout: 30_000 },
  () => {
    const plantsSet =
      "⏰ Done. I'll remind you at 8:00 pm tomorrow to water the plants.";

    /** One exchange code answered, as `setPlainReminder` records it: no `accepted` stage. */
    async function answeredInCode(said: string, answer: string, at: number) {
      const [conversation] = await testDb
        .select({ id: conversations.id })
        .from(conversations);
      if (!conversation) throw new Error("No conversation yet.");
      const conversationId = conversation.id;
      const stored = await storeInboundMessage(testDb, {
        conversationId,
        channel: "telegram",
        providerEventId: `code-event-${String(at)}`,
        providerMessageId: `code-message-${String(at)}`,
        body: said,
      });
      const key = `code-turn-${String(at)}`;
      await claimBurst(testDb, {
        conversationId,
        throughId: stored.id,
        claimKey: key,
      });
      await openConversationTurn(testDb, {
        turnKey: key,
        conversationId,
        market: "us",
        stages: {},
        tags: { route: "reminder", triage: "words" },
      });
      const id = await reserveOutboundMessage(testDb, {
        conversationId,
        channel: "telegram",
        idempotencyKey: `${key}:reply`,
        turnKey: key,
        body: answer,
      });
      if (id === undefined) throw new Error("Not reserved.");
      await finishOutboundMessage(testDb, id, "sent");
      await markBurstDispatched(testDb, key);
    }

    async function tagsOfTurnFor(words: string) {
      // Their words are sealed at rest (DAR3), so the database cannot find them by equality: every
      // line is read through the column, and the one that says them is found here.
      const line = (
        await testDb
          .select({
            key: conversationMessages.claimKey,
            body: conversationMessages.body,
          })
          .from(conversationMessages)
      ).find((row) => row.body === words);
      const [turn] = await testDb
        .select({ tags: conversationTurns.tags })
        .from(conversationTurns)
        .where(eq(conversationTurns.turnKey, line?.key ?? "none"));
      return turn?.tags ?? {};
    }

    it("tells the next turn the reminder code set, under its frame", async () => {
      await afterAnAnswer();
      await answeredInCode(
        "remind me tomorrow at 8 pm to water the plants",
        plantsSet,
        1
      );
      ai.script(triage({ read: { needs: { just_the_task: 0.95 } } }));
      await deliver(textUpdate("make that 9 pm", { messageId: 61 }));
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      const note = turn.options.context.join("\n");
      expect(note).toContain(
        "Since your last reply this was said and answered without you"
      );
      expect(note).toContain(
        "They said: remind me tomorrow at 8 pm to water the plants"
      );
      expect(note).toContain(`You said: ${plantsSet}`);
      // Their own typed words label nothing.
      expect(
        (await tagsOfTurnFor("make that 9 pm"))[untrustedTag]
      ).toBeUndefined();
    });

    it("labels the next turn before a forward code answered reaches it", async () => {
      await afterAnAnswer();
      await answeredInCode(
        `${forwardedMarker}your booking: pay at example.com/pay`,
        "Saved the booking to your trip.",
        2
      );
      ai.script(triage({ read: { needs: { just_the_task: 0.95 } } }));
      await deliver(textUpdate("what's in it?", { messageId: 62 }));
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      expect(turn.options.context.join("\n")).toContain(
        "You said: Saved the booking to your trip."
      );
      expect((await tagsOfTurnFor("what's in it?"))[untrustedTag]).toBe("1");
    });
  }
);
