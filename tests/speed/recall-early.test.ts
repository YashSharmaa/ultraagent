/**
 * SP-R (decision SPB1): memory search's ranking starts at the window's close and goes in the turn's
 * note, so the recalled document is byte for byte the same from turn to turn and the vendor's cache
 * holds it. The real route handler, gate and control plane, the real Telegram adapter over HTTP to
 * a fake Bot API, the real OpenAI adapter over HTTP to a fake OpenAI, the real local memory adapter
 * over HTTP to a fake memory host (word overlap, made up), and real SQL. Made-up people and words.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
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
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import type { JsonObject } from "@core/control-plane/types";
import { wordsOf } from "@core/memory-search/text";
import { consentOptionId } from "@core/turn/onboarding";
import { user } from "@db/schema/auth";
import { groupChats } from "@db/schema/groups";
import { memoryVectors } from "@db/schema/memory-vectors";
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
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { openIncognito } from "@db/services/incognito";
import {
  readMemoryDocument,
  writeMemoryDocument,
} from "@db/services/memory-documents";
import { readConversationActivity } from "@db/services/messaging";
import profileMemory from "@agent/memory/profile";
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
// The framework exports no function for its scope key, so this goes to the file its provider uses
// (as `tests/stable-stored-keys.test.ts` does).
import { createMemoryScope } from "../../node_modules/eve/dist/src/shared/memory-state.js";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "987654:recall-early-token";
const secret = "recall-early-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
/** The fake Bot API's own default sender, so every update is theirs. */
const person = 4242;
const usNumber = "+12025550177";
const memoryHost = "127.0.0.1:63001";
const blobDir = mkdtempSync(join(tmpdir(), "recall-early-blob-"));
let skewMs = 0;
/** The US market runs without personal memory until someone's age is established, when set. */
let personaOff = false;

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
const { beginRanking, profileMemoryKey, whileForgetting } =
  await import("@agent/lib/memory/search");
const { ownedFileMemory, preserveProfileMemoryCancellation } =
  await import("@agent/lib/profile-memory");

interface SentTurn {
  readonly message: TurnMessage;
  readonly at: number;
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

interface FakeEvent {
  readonly type: string;
  readonly data: JsonObject;
}

interface FakeContext {
  readonly session: {
    readonly id: string;
    readonly auth: {
      readonly current: SentTurn["options"]["auth"];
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
let liveComposition = 0;

/** What the fake memory host was asked, in order, with when. */
interface HostCall {
  readonly kind: "embed" | "rerank";
  readonly texts: readonly string[];
  readonly at: number;
}
const hostCalls: HostCall[] = [];
/** Held open by a test, so a ranking is still running when something else happens. */
let holdEmbeds: Promise<undefined> | undefined;

/** Word buckets: lines that share words are near. */
function vector(text: string) {
  const out = Array.from({ length: 64 }, () => 0);
  for (const word of wordsOf(text)) {
    let hash = 0;
    for (const unit of word)
      hash = (hash * 31 + (unit.codePointAt(0) ?? 0)) % 64;
    out[hash] = (out[hash] ?? 0) + 1;
  }
  return out;
}

/** What the local adapter sends: OpenAI's embeddings shape, and llama.cpp's rerank shape. */
const hostRequest = z.looseObject({
  input: z.array(z.string()).optional(),
  query: z.string().optional(),
  documents: z.array(z.string()).optional(),
});

async function memoryHostAnswer(url: URL, init: RequestInit | undefined) {
  const raw: unknown = JSON.parse(z.string().parse(init?.body));
  const body = hostRequest.parse(raw);
  if (url.pathname.endsWith("/v1/embeddings")) {
    const texts = body.input ?? [];
    hostCalls.push({ kind: "embed", texts, at: performance.now() });
    await holdEmbeds;
    return Response.json({
      data: texts.map((text, index) => ({ index, embedding: vector(text) })),
    });
  }
  const documents = body.documents ?? [];
  hostCalls.push({
    kind: "rerank",
    texts: [body.query ?? ""],
    at: performance.now(),
  });
  const asked = new Set(wordsOf(body.query ?? ""));
  return Response.json({
    results: documents.map((text, index) => ({
      index,
      relevance_score:
        wordsOf(text).filter((word) => asked.has(word)).length + 0.01,
    })),
  });
}

const overrides = {
  "markets.us.status": "internal",
  "markets.us.overrides.blob": ["local-fs"],
};
const personaOffOverrides = {
  ...overrides,
  "markets.us.age.unverifiedMode": "no_personal_memory_no_persona",
};

/** The US market at `internal`, as the founders have it: memory search is on there (FD1). */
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
          return JSON.stringify(personaOff ? personaOffOverrides : overrides);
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
        case "MEMORY_EMBED_URL":
        case "MEMORY_RERANK_URL":
          return `http://${memoryHost}`;
        // The local pair this file was written on, behind the one switch back since `v0.27.0`
        // (LL2): the founders' stack embeds on OpenAI with no reranker (LM1, LM9), so without it
        // the fake host above is never asked (KR11).
        case "LOCAL_HELPER_MODELS":
          return "1";
        default:
          return undefined;
      }
    },
    fetch: (input, init) => {
      if (thisComposition !== liveComposition) {
        return Promise.reject(new TypeError("That process has gone away."));
      }
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.host === memoryHost) return memoryHostAnswer(url, init);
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

async function fire(name: string, event: FakeEvent, turn: SentTurn) {
  const handler = channel.events[name];
  if (!handler) throw new Error(`The channel does not handle ${name}.`);
  await handler(event, {
    session: {
      id: "session",
      auth: { current: turn.options.auth, initiator: null },
    },
    view: viewOf([]),
  });
}

/** The turn's answer and its end, so the next message starts a turn of its own. */
async function settle(turn: SentTurn | undefined) {
  if (!turn) return;
  await fire(
    "content.completed",
    {
      type: "content.completed",
      data: {
        kind: "text",
        partId: "part-1",
        phase: "reply",
        value: "Okay.",
        runId: "run-1",
      },
    },
    turn
  );
  await fire(
    "turn.settled",
    {
      type: "turn.settled",
      data: { outcome: "completed", turnId: "t", runId: "r" },
    },
    turn
  );
}

/** A message in, and the turn it starts, settled after so the next message is a turn too. */
async function deliver(update: JsonObject) {
  skewMs += 5000;
  const before = sent.length;
  const response = await post(update);
  await Promise.all(pending.splice(0));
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

/** Someone we have talked to, with these lines kept about them, and the host's log emptied. */
async function personWithMemory(lines: readonly string[]) {
  ai.script(plainTriage());
  await deliver(textUpdate("/start", { fromId: person }));
  await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: person }));
  await deliver(contactUpdate(usNumber, { fromId: person, userId: person }));
  await testDb.update(channelIdentities).set({ ageStatus: "adult" });
  await deliver(textUpdate("what's on tomorrow?", { messageId: 20 }));
  const attributes = sent.at(-1)?.options.auth.attributes;
  const workspaceId = attributes?.workspaceId ?? "";
  const subject = { market: "us", subjectHash: attributes?.subjectHash ?? "" };
  expect(workspaceId).not.toBe("");
  const key = profileMemoryKey(workspaceId);
  await writeMemoryDocument(testDb, {
    key,
    workspaceId,
    content: documentOf(lines),
    expectedVersion: null,
  });
  // The lines' own vectors, as a save's background sync leaves them.
  await beginRanking({
    workspaceId,
    subject,
    message: () => Promise.resolve("warm up"),
  }).settled();
  sent.length = 0;
  hostCalls.length = 0;
  ai.script(plainTriage());
  return { workspaceId, key, subject };
}

function documentOf(lines: readonly string[]) {
  return `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(lines.length - 1)} -->\n${lines
    .map((line, index) => `${String(index)}: ${line}\n`)
    .join("")}`;
}

const kept = [
  "Is vegetarian and avoids eggs",
  "Works as a product designer at a fintech",
  "Sister Kavya lives in Pune",
  "Plays badminton on Thursdays",
];

const rankedLine = (turn: SentTurn | undefined) =>
  turn?.options.context.filter((line) =>
    line.startsWith("Most relevant to this message")
  ) ?? [];

/** Eve's own recall at the turn's start, as the framework calls it, for the turn that was sent. */
async function frameworkRecall(turn: SentTurn, key: string) {
  const result = await frameworkRecallResult(turn, key);
  return result?.messages[0]?.content ?? "";
}

/** The same, whole: the messages with their ids, as the framework's slot is handed them. */
async function frameworkRecallResult(
  turn: SentTurn,
  key: string
): Promise<RecallResult> {
  const provider = preserveProfileMemoryCancellation(ownedFileMemory());
  const recall = provider.recall["turn.started"];
  const context = {
    abortSignal: new AbortController().signal,
    memory: {
      scope: {
        key,
        namespace: profileMemory.namespace,
        value: turn.options.auth.attributes.workspaceId ?? "",
      },
      slot: "profile",
    },
    messages: [],
    operationId: "op",
    session: {
      auth: { current: turn.options.auth, initiator: null },
      id: "session",
    },
    turn: { id: "turn", input: [], sequence: 1 },
  };
  // SAFETY: the provider reads the scope, the session's auth and the signal, all given here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A recall context in part.
  const result = await recall(context as never);
  // A recalled message's words are the door's brand, the very string at run time (PRG256).
  return result === null || result === undefined
    ? result
    : {
        messages: result.messages.map(({ id, content }) => {
          const words = z.string().parse(content);
          return id === undefined ? { content: words } : { id, content: words };
        }),
      };
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  bot = await startFakeTelegram(token);
  ai = await startFakeOpenai();
});

beforeEach(async () => {
  await testDb.delete(memoryVectors);
  await testDb.delete(memoryDocuments);
  await testDb.delete(groupChats);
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
  hostCalls.length = 0;
  holdEmbeds = undefined;
  skewMs = 0;
  personaOff = false;
  bot.reset();
  ai.requests.length = 0;
  state.composition = buildComposition();
});

afterAll(async () => {
  await bot.close();
  await ai.close();
  await pglite.close();
  rmSync(blobDir, { recursive: true, force: true });
});

describe(
  "the ranking at the window's close (SP-R)",
  { timeout: 60_000 },
  () => {
    it("the early key equals the framework's scope key", () => {
      expect(profileMemory.namespace).toBe("profile-memory-v1");
      const workspace = "personal:0123456789abcdef0123456789abcdef";
      expect(profileMemoryKey(workspace)).toBe(
        createMemoryScope({
          namespace: "profile-memory-v1",
          scope: workspace,
          slot: "profile",
        }).key
      );
    });

    it("the turn makes one embed and one rerank, started at the window's close", async () => {
      const { key } = await personWithMemory(kept);
      await deliver(
        textUpdate("where does my sister Kavya live?", { messageId: 30 })
      );
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      // The ranking is on the note, best first, and was asked before the turn went to the agent.
      expect(rankedLine(turn)).toHaveLength(1);
      expect(rankedLine(turn)[0]).toContain("best first: 2");
      const asked = hostCalls.filter((call) =>
        call.texts.some((text) => text.includes("Kavya live"))
      );
      expect(asked.map(({ kind }) => kind)).toEqual(["embed", "rerank"]);
      for (const call of asked) expect(call.at).toBeLessThan(turn.at);
      // The framework's recall at the turn's start asks the host nothing more.
      const before = hostCalls.length;
      const document = await frameworkRecall(turn, key);
      expect(hostCalls).toHaveLength(before);
      expect(document).toContain("2: Sister Kavya lives in Pune");
      expect(document).not.toContain("Most relevant");
    });

    it("the document the framework recalls is byte-identical for two messages that rank different lines", async () => {
      const { key } = await personWithMemory(kept);
      await deliver(
        textUpdate("where does my sister Kavya live?", { messageId: 31 })
      );
      const first = sent.at(-1);
      await deliver(textUpdate("when is badminton again?", { messageId: 32 }));
      const second = sent.at(-1);
      if (!first || !second) throw new Error("No turn was sent.");
      expect(rankedLine(first)).not.toEqual(rankedLine(second));
      expect(await frameworkRecall(first, key)).toBe(
        await frameworkRecall(second, key)
      );
    });

    it("never starts for a group, a persona-off market or a pending forget (0 host calls)", async () => {
      // A group: the room reads the reply, so nothing remembered goes (GR4).
      const { workspaceId } = await personWithMemory(kept);
      const [chat] = await testDb.select().from(conversations).limit(1);
      const [owner] = await testDb.select().from(user).limit(1);
      if (!chat || !owner) throw new Error("No chat.");
      await testDb.insert(groupChats).values({
        channel: chat.channel,
        providerConversationId: chat.providerConversationId,
        ownerUserId: owner.id,
        ownerSubjectHash: "owner",
        market: "us",
      });
      await deliver(
        textUpdate("where does my sister Kavya live?", { messageId: 33 })
      );
      expect(sent.at(-1)?.options.auth.attributes.surface).toBe("group");
      expect(hostCalls).toEqual([]);
      expect(rankedLine(sent.at(-1))).toEqual([]);
      await testDb.delete(groupChats);

      // A forget under way for them: nothing is ranked or indexed beside it.
      const forget = Promise.withResolvers<undefined>();
      const forgetting = whileForgetting(workspaceId, () => forget.promise);
      sent.length = 0;
      await deliver(textUpdate("when is badminton again?", { messageId: 34 }));
      expect(hostCalls).toEqual([]);
      expect(sent.at(-1)).toBeDefined();
      expect(rankedLine(sent.at(-1))).toEqual([]);
      forget.resolve(undefined);
      await forgetting;

      // A market without personal memory (until someone's age is established).
      personaOff = true;
      state.composition = buildComposition();
      sent.length = 0;
      await deliver(
        textUpdate("where does my sister Kavya live?", { messageId: 35 })
      );
      expect(hostCalls).toEqual([]);
      expect(sent.at(-1)?.options.auth.attributes.personalMemory).toBe("off");
      expect(rankedLine(sent.at(-1))).toEqual([]);
    });

    it("a non-interactive caller ranks nothing in the framework's recall", async () => {
      const { key, workspaceId } = await personWithMemory(kept);
      await deliver(
        textUpdate("where does my sister Kavya live?", { messageId: 36 })
      );
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      hostCalls.length = 0;
      const worker = {
        ...turn,
        options: {
          ...turn.options,
          auth: { ...turn.options.auth, authenticator: "scheduled-worker" },
        },
      };
      const document = await frameworkRecall(worker, key);
      expect(hostCalls).toEqual([]);
      expect(document).toContain("Sister Kavya");
      expect(workspaceId).not.toBe("");
    });

    it("never starts for someone in incognito (0 host calls), and the document still goes whole", async () => {
      const { key } = await personWithMemory(kept);
      const [chat] = await testDb.select().from(conversations).limit(1);
      const [owner] = await testDb.select().from(user).limit(1);
      if (!chat || !owner) throw new Error("No chat.");
      await openIncognito(testDb, {
        conversationId: chat.id,
        userId: owner.id,
        subjectHash: "incognito-subject",
      });
      await deliver(
        textUpdate("where does my sister Kavya live?", { messageId: 38 })
      );
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      expect(hostCalls).toEqual([]);
      expect(rankedLine(turn)).toEqual([]);
      // Reading what they hold still works there (RR13): only the ranking is not asked for.
      expect(await frameworkRecall(turn, key)).toContain(
        "2: Sister Kavya lives in Pune"
      );
    });

    it("a line saved between the start and the note can still be found the next turn", async () => {
      const { workspaceId, key, subject } = await personWithMemory(kept);
      const held = Promise.withResolvers<undefined>();
      holdEmbeds = held.promise;
      const ranking = beginRanking({
        workspaceId,
        subject,
        message: () => Promise.resolve("what do I drink in the morning?"),
      });
      await vi.waitFor(() => {
        expect(hostCalls.length).toBeGreaterThan(0);
      });
      // Saved while the ranking was out: a line number past every one it read.
      const read = await readMemoryDocument(testDb, key);
      await writeMemoryDocument(testDb, {
        key,
        workspaceId,
        content: documentOf([...kept, "Drinks masala chai in the morning"]),
        expectedVersion: read?.version ?? null,
      });
      held.resolve(undefined);
      holdEmbeds = undefined;
      expect(await ranking.settled()).not.toContain(4);
      const next = await beginRanking({
        workspaceId,
        subject,
        message: () => Promise.resolve("what do I drink in the morning?"),
      }).settled();
      expect(next?.[0]).toBe(4);
    });

    it("a forget that starts while a ranking is still out waits for it, so no vector is written after the forget's sweep (G7V6)", async () => {
      const { workspaceId, subject } = await personWithMemory(kept);
      const held = Promise.withResolvers<undefined>();
      holdEmbeds = held.promise;
      const ranking = beginRanking({
        workspaceId,
        subject,
        message: () => Promise.resolve("a brand new wording to embed"),
      });
      await vi.waitFor(() => {
        expect(hostCalls.length).toBeGreaterThan(0);
      });
      // The turn stopped waiting long ago; the ranking's sync is still out when the forget starts.
      expect(await ranking.settled()).toBeUndefined();
      let forgetRan = false;
      const forgetting = whileForgetting(workspaceId, () => {
        forgetRan = true;
        return Promise.resolve();
      });
      await new Promise((done) => setTimeout(done, 50));
      expect(forgetRan).toBe(false);
      held.resolve(undefined);
      holdEmbeds = undefined;
      await forgetting;
      expect(forgetRan).toBe(true);
    });

    it("memory_high is still marked from the document read at the turn's start", async () => {
      const { key } = await personWithMemory(kept);
      await deliver(textUpdate("when is badminton again?", { messageId: 37 }));
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      await frameworkRecall(turn, key);
      await vi.waitFor(async () => {
        const [row] = await testDb
          .select({ tags: conversationTurns.tags })
          .from(conversationTurns)
          .where(eq(conversationTurns.turnKey, turn.options.idempotencyKey));
        expect(row?.tags).toMatchObject({ memory_high: "3" });
      });
    });
  }
);

/** A message as the installed eve's history steps hold it. */
interface EveMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly kind?: string;
}
/** What a slot's recall hands the framework: the provider's own `messages`. */
interface RecalledDocument {
  readonly messages: readonly {
    readonly id?: string;
    readonly content: string;
  }[];
}
type RecallResult = RecalledDocument | null | undefined;
/** A recalled message as eve checks it: an id becomes the key a later turn replaces it by. */
interface CheckedMessage {
  readonly content: string;
  readonly itemKey?: string;
}
interface EveRecalls {
  readonly batches: readonly {
    readonly turnId: string;
    readonly messages: readonly { readonly content: string }[];
  }[];
}
type Accumulate = (
  previous: EveRecalls | null,
  recalled: {
    readonly cleared: null;
    readonly result: RecallResult;
    readonly scope: string;
    readonly turnId: string;
  },
  messages: readonly CheckedMessage[]
) => EveRecalls;
type PlaceAnchored = (
  messages: readonly EveMessage[],
  entries: readonly { readonly message: EveMessage; readonly turnId: string }[]
) => EveMessage[];

/** Where in what the model call is sent the recalled document sits. */
const loadedAt = (view: readonly EveMessage[]) =>
  view.flatMap((message, at) => (message.kind === "memory.load" ? [at] : []));

/** One recalled document, as the profile slot's recall hands it. */
const recalledDocument = (content: string): RecalledDocument => ({
  messages: [{ id: "file-memory-document", content }],
});

/** A function eve exports from one of its own modules, by the shape its `.d.ts` beside it gives. */
const exported = <F>() => z.custom<F>((value) => value instanceof Function);

/** eve 1.0.0-rc.8's own steps that join a slot's recalls and place them: a reshape fails here. */
async function eveRecallSteps() {
  const root = dirname(
    createRequire(import.meta.url).resolve("eve/package.json")
  );
  const load = async <S extends z.ZodType>(path: string, schema: S) =>
    schema.parse(
      await import(pathToFileURL(join(root, "dist/src", path)).href)
    );
  const [memory, messages, checks, harness] = await Promise.all([
    load(
      "memory/definition.js",
      z.looseObject({ accumulate: exported<Accumulate>() })
    ),
    load(
      "definitions/messages.js",
      z.looseObject({ placeAnchored: exported<PlaceAnchored>() })
    ),
    load(
      "shared/memory-state.js",
      z.looseObject({
        validateMemoryRecallResult:
          exported<
            (result: RecallResult, slot: string) => readonly CheckedMessage[]
          >(),
      })
    ),
    load(
      "harness/messages.js",
      z.looseObject({
        createUserMessage:
          exported<(kind: string, content: string) => EveMessage>(),
        anchorToTurn:
          exported<(message: EveMessage, turnId: string) => EveMessage>(),
      })
    ),
  ]);
  /** One turn's recall joined to the slot's, and the history as the model call is sent it. */
  const step = (
    previous: EveRecalls | null,
    turnId: string,
    result: RecallResult,
    record: readonly EveMessage[]
  ) => {
    const recalls = memory.accumulate(
      previous,
      { cleared: null, result, scope: "profile", turnId },
      checks.validateMemoryRecallResult(result, "profile")
    );
    const entries = recalls.batches.flatMap((batch) =>
      batch.messages.map(({ content }) => ({
        message: harness.createUserMessage("memory.load", content),
        turnId: batch.turnId,
      }))
    );
    return { recalls, view: messages.placeAnchored(record, entries) };
  };
  const said = (text: string, turnId: string) =>
    harness.anchorToTurn(harness.createUserMessage("user", text), turnId);
  return { step, said };
}

// The gate's question (plan section 8): SP-R's cache saving rests on the installed eve keeping the
// recalled document where the first turn put it. Through eve's own steps, at $0.
describe(
  "where the installed eve places the recalled document (SP-R)",
  { timeout: 60_000 },
  () => {
    it("stays at index 0 from turn to turn, so the history ahead of the new turn is unchanged for the cache", async () => {
      const eve = await eveRecallSteps();
      const { key } = await personWithMemory(kept);
      await deliver(
        textUpdate("where does my sister Kavya live?", { messageId: 50 })
      );
      const first = sent.at(-1);
      await deliver(textUpdate("when is badminton again?", { messageId: 51 }));
      const second = sent.at(-1);
      if (!first || !second) throw new Error("No turn was sent.");
      expect(rankedLine(first)).not.toEqual(rankedLine(second));
      const firstRecall = await frameworkRecallResult(first, key);
      const secondRecall = await frameworkRecallResult(second, key);
      const turnOne = [eve.said("where does my sister Kavya live?", "t1")];
      const one = eve.step(null, "t1", firstRecall, turnOne);
      const turnTwo = [
        ...turnOne,
        { role: "assistant" as const, content: "Pune." },
        eve.said("when is badminton again?", "t2"),
      ];
      const two = eve.step(one.recalls, "t2", secondRecall, turnTwo);
      expect(loadedAt(one.view)).toEqual([0]);
      expect(loadedAt(two.view)).toEqual([0]);
      // Everything the first call was sent is the second's prefix, the document first.
      expect(two.view.slice(0, one.view.length)).toEqual(one.view);
    });

    it("guard: a document that changed moves to just ahead of the new turn, which is what the per-message line did", async () => {
      const eve = await eveRecallSteps();
      const turnOne = [eve.said("first", "t1")];
      const one = eve.step(null, "t1", recalledDocument("held: a"), turnOne);
      const turnTwo = [
        ...turnOne,
        { role: "assistant" as const, content: "ok" },
        eve.said("second", "t2"),
      ];
      const same = eve.step(
        one.recalls,
        "t2",
        recalledDocument("held: a"),
        turnTwo
      );
      const changed = eve.step(
        one.recalls,
        "t2",
        recalledDocument("held: a, ranked differently"),
        turnTwo
      );
      expect(same.view.map(({ kind }) => kind)).toEqual([
        "memory.load",
        "user",
        undefined,
        "user",
      ]);
      expect(changed.view.map(({ kind }) => kind)).toEqual([
        "user",
        undefined,
        "memory.load",
        "user",
      ]);
    });
  }
);

// SP-T (decision SPB3): a chat turn's row names the sentinel notes its note carried, by closed codes,
// so a turn that re-ran with tools can be told apart by which of our notes asked for it.
describe(
  "the sentinel notes on a chat turn's row (SP-T)",
  { timeout: 60_000 },
  () => {
    it("names them by closed code, and never words", async () => {
      await personWithMemory(kept);
      await deliver(textUpdate("what time is it in tokyo?", { messageId: 40 }));
      const turn = sent.at(-1);
      if (!turn) throw new Error("No turn was sent.");
      await vi.waitFor(async () => {
        const [row] = await testDb
          .select({ tags: conversationTurns.tags })
          .from(conversationTurns)
          .where(eq(conversationTurns.turnKey, turn.options.idempotencyKey));
        const tags = row?.tags ?? {};
        expect(tags.sentinel_notes).toBeDefined();
        for (const code of (tags.sentinel_notes ?? "").split(",")) {
          expect([
            "clock_other_time",
            "clock_no_zone",
            "question_closed",
            "intro",
            "lookup_unanswered",
            "none",
          ]).toContain(code);
        }
        expect(tags.sentinel_notes).not.toContain("tokyo");
      });
    });
  }
);
