/**
 * Moments on the agent's side, on real SQL (the EQ round, builder D): what A's later hello and C's
 * follow-ups read, raised once by the first turn after one ends, marked done when a follow-up goes,
 * and gone wherever it is kept once they say to forget it, so a finder reading them finds nothing.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { forgetInDocument, forgettableTerms } from "@core/memory/edits";
import { user } from "@db/schema/auth";
import {
  channelIdentities,
  conversationMessages,
  memoryDocuments,
} from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import type { DecideAnswer } from "@core/ports/llm";
import {
  ensureConversation,
  storeInboundMessage,
} from "@db/services/messaging";
import {
  forgetMomentsAbout,
  markMomentDone,
  markMomentsEndedBy,
  momentJustPassedFor,
  momentsOf,
  prefersNoEmojiFor,
} from "@agent/lib/memory/moments";
import { keepSpottedMoment } from "@agent/lib/memory/occasions";
import { lookBackAfterTurn } from "@agent/lib/memory/open-loops";
import { findChatMoments } from "@core/proactive/moments";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const client = new PGlite();
const database = drizzle(client);
const userId = "someone";
const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
const mumbai = "Asia/Kolkata";

const theirs = [
  "<!-- eve-memory-file-v1 lastAllocatedIndex=15 -->",
  "1: [rule] no emoji please",
  "12: [moment 2026-11-13T10:00 interview] job interview at Northwind [until 2026-11-15]",
  "14: [moment 2026-11-14 other_event asked] check-in [until 2026-11-16]",
  "15: [moment 2026-11-01 party] Maya's party [until 2026-11-03]",
  "",
].join("\n");
const waiting = [
  "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->",
  "0: [moment 2026-11-20 interview] Contoso interview [until 2026-11-22]",
  "",
].join("\n");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 09:30 on Friday 13 November in Mumbai.
  vi.setSystemTime(new Date("2026-11-13T04:00:00Z"));
  await database.delete(memoryDocuments);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: userId, name: "n", email: `${userId}@channel.invalid` });
  await database.insert(workspaces).values({ id: workspaceId });
  await database.insert(workspaceMemberships).values({
    workspaceId,
    userId: `better-auth:${userId}`,
    role: "owner",
  });
  await database.insert(channelIdentities).values({
    channel: "telegram",
    externalId: "7300",
    userId,
    market: "in",
    method: "channel_sender",
    timezone: mumbai,
    timezoneSource: "stated",
    ageStatus: "adult",
  });
  await database.insert(memoryDocuments).values([
    { key: "theirs", workspaceId, content: theirs },
    { key: `waiting:${workspaceId}`, workspaceId, content: waiting },
  ]);
});

afterAll(async () => {
  vi.useRealTimers();
  await client.close();
});

const document = async (key: string) =>
  (await database.select().from(memoryDocuments)).find((row) => row.key === key)
    ?.content ?? "";

describe("what reads moments", () => {
  it("gets every one up to its last day, with the document it is in", async () => {
    const moments = await momentsOf(userId);
    expect(
      moments.map(({ index, documentKey }) => `${documentKey}:${String(index)}`)
    ).toEqual(["theirs:12", "theirs:14", `waiting:${workspaceId}:0`]);
  });

  it("names the one that just happened to a later hello, never one with no words", async () => {
    const saturday = Date.parse("2026-11-14T12:00:00Z");
    const passed = await momentJustPassedFor({
      userId,
      now: saturday,
      zone: mumbai,
    });
    expect(passed).toMatchObject({
      index: 12,
      kind: "interview",
      words: "job interview at Northwind",
      documentKey: "theirs",
    });
    expect(
      await momentJustPassedFor({ userId, now: Date.now(), zone: mumbai })
    ).toBeUndefined();
  });

  it("knows they asked for no emoji, so no heart goes", async () => {
    expect(await prefersNoEmojiFor(userId)).toBe(true);
  });
});

describe("raised once, then done", () => {
  it("is done after a turn that started once it had ended, and not before", async () => {
    await markMomentsEndedBy({
      userId,
      channel: "telegram",
      at: Date.parse("2026-11-13T05:00:00Z"),
    });
    expect(await document("theirs")).toContain("interview] job interview");
    await markMomentsEndedBy({
      userId,
      channel: "telegram",
      at: Date.parse("2026-11-13T06:00:00Z"),
    });
    expect(await document("theirs")).toContain(
      "12: [moment 2026-11-13T10:00 interview done] job interview at Northwind"
    );
    expect(await document("theirs")).toContain(
      "14: [moment 2026-11-14 other_event asked] check-in"
    );
  });

  it("is done when a follow-up went, in the document it is in", async () => {
    expect(
      await markMomentDone({
        userId,
        index: 0,
        documentKey: `waiting:${workspaceId}`,
        market: "in",
      })
    ).toBe(true);
    expect(await document(`waiting:${workspaceId}`)).toContain(
      "[moment 2026-11-20 interview done]"
    );
    expect(await document("theirs")).not.toContain("done]");
    expect(await markMomentDone({ userId, index: 0, market: "in" })).toBe(
      false
    );
  });
});

describe("forgotten", () => {
  it("leaves no interview anywhere it was kept, so a finder finds nothing", async () => {
    const terms = forgettableTerms(["the interview"]);
    const forgotten = forgetInDocument(theirs, { indexes: [], terms });
    await database
      .update(memoryDocuments)
      .set({ content: forgotten.document })
      .where(eq(memoryDocuments.key, "theirs"));
    await forgetMomentsAbout({
      workspaceId,
      terms,
      removed: forgotten.removed.filter(({ moment }) => moment !== undefined)
        .length,
      market: "in",
    });
    const left = await momentsOf(userId);
    expect(left.map(({ kind }) => kind)).toEqual(["other_event"]);
    expect(await document(`waiting:${workspaceId}`)).not.toContain("Contoso");
  });
});

describe("never kept", () => {
  const spotted = {
    mentions: true,
    kind: "interview" as const,
    asked: true,
    ageSign: false,
  };
  const turn = (extra: Partial<Parameters<typeof messagingAuth>[0]>) => ({
    current: messagingAuth({
      userId,
      channel: "telegram",
      conversationId: "c1",
      conversation: { channel: "telegram", conversationId: "7300" },
      market: "in",
      route: "chat",
      turnKey: "turn-1",
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
      ...extra,
    }),
    initiator: null,
  });

  it.each([
    ["a crisis turn", { crisis: true }],
    ["a turn with the persona off", { personalMemory: "off" as const }],
    ["a group's turn", { inGroup: true }],
  ])("from %s, before any model is asked", async (_what, extra) => {
    const stack = vi.spyOn(productionComposition, "stackFor");
    expect(
      await keepSpottedMoment({
        auth: turn(extra),
        reading: spotted,
        lines: ["They said: job interview tomorrow at 10"],
      })
    ).toBe("skipped");
    expect(stack).not.toHaveBeenCalled();
    stack.mockRestore();
  });

  it("from a turn with any sign about their age, or where nothing was spotted", async () => {
    const stack = vi.spyOn(productionComposition, "stackFor");
    for (const reading of [
      { ...spotted, ageSign: true },
      { ...spotted, mentions: false },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two readings, one after the other.
      const kept = await keepSpottedMoment({
        auth: turn({}),
        reading,
        lines: ["They said: board exams start monday"],
      });
      expect(kept).toBe("skipped");
    }
    expect(stack).not.toHaveBeenCalled();
    stack.mockRestore();
  });
});

/** The answers the look back's one request gets: a moment, asked for, and no age sign. */
const lookBackRead: readonly DecideAnswer[] = [
  { id: "changes_open_work", value: false, probability: 0.01 },
  { id: "how_they_like_it", value: "nothing", probability: 1 },
  { id: "mentions_upcoming_occasion", value: true, probability: 0.95 },
  { id: "occasion_kind", value: "other_event", probability: 0.9 },
  { id: "asks_check_in", value: true, probability: 0.95 },
  { id: "own_age", value: "nothing", probability: 0.98 },
];

/** The words' own read: health, and nothing else of the sensitive set. */
const wordsRead: readonly DecideAnswer[] = [
  { id: "about_health", value: true, probability: 0.9 },
  ...[
    "about_death",
    "about_legal",
    "about_money_trouble",
    "about_job_trouble",
    "about_religion",
    "about_dating",
    "about_identity",
    "about_politics",
    "about_leaving_for_safety",
  ].map((id) => ({ id, value: false, probability: 0.02 })),
  { id: "occasion_kind", value: "other_event", probability: 0.9 },
];

const surgeryNote =
  '{"words":"mum\'s surgery","day":"2026-11-15","time":"","check_in":true}';

/**
 * Moments on in `in`, and a stack whose quick reads and note-taker answer as above, in place of the
 * real ones until `restore`. `asked` is each read's cache key, and `note` for the note-taker.
 */
function madeUpWorld(
  calledOff?: DecideAnswer,
  /** What the note-taker writes and how each moment's words read, where not the surgery's. */
  noted: {
    readonly note: string;
    readonly words: readonly DecideAnswer[];
  } = { note: surgeryNote, words: wordsRead }
) {
  const plane = {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      in: {
        ...controlPlane.markets.in,
        features: {
          ...controlPlane.markets.in?.features,
          momentFollowUps: true,
        },
      },
    },
  };
  const asked: string[] = [];
  const llm = {
    decide: (request: { readonly promptCacheKey?: string | undefined }) => {
      asked.push(request.promptCacheKey ?? "");
      return Promise.resolve({
        answers:
          request.promptCacheKey === "look-back-moments-v1"
            ? lookBackRead
            : request.promptCacheKey === "look-back-moments-called-off-v1"
              ? [...lookBackRead, ...(calledOff ? [calledOff] : [])]
              : noted.words,
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
    complete: () => {
      asked.push("note");
      return Promise.resolve({ text: noted.note });
    },
  };
  // SAFETY: only `plane` is read from the effective plane on these paths.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A made-up plane for one read.
  const effectivePlane = { plane } as never;
  // SAFETY: only `llm.decide` and `llm.complete` are read from a stack on these paths.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A made-up stack for one turn.
  const stack = { llm } as never;
  const effective = vi
    .spyOn(productionComposition.source, "effective")
    .mockResolvedValue(effectivePlane);
  const stackFor = vi
    .spyOn(productionComposition, "stackFor")
    .mockReturnValue(stack);
  return {
    asked,
    restore: () => {
      effective.mockRestore();
      stackFor.mockRestore();
    },
  };
}

/** A turn of theirs in its own conversation, with their message in it. */
async function aTurn(thread: string, body: string) {
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: thread,
    userId,
    market: "in",
  });
  const own = await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `e-${thread}`,
    providerMessageId: `m-${thread}`,
    body,
  });
  return {
    current: messagingAuth({
      userId,
      channel: "telegram",
      conversationId,
      conversation: { channel: "telegram", conversationId: thread },
      market: "in",
      route: "chat",
      turnKey: `turn-${thread}`,
      // The message just stored: a look back reads up to its turn's own message, by id (OWN207).
      inboundId: own.id,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
}

const surgery = "can you check in on me after mum's surgery? it's in two days";
const kept =
  "16: [moment 2026-11-15 other_event asked said 2026-11-13] check-in [until 2026-11-17]";

/** Words that read as nothing sensitive: an occasion like any other. */
const plainWordsRead: readonly DecideAnswer[] = [
  { id: "about_health", value: false, probability: 0.02 },
  ...wordsRead.filter(({ id }) => id !== "about_health"),
];

describe("kept after a turn, with every read made up", () => {
  // The acceptance run of 2026-11-26 (scenario 04) named a sister's birthday beside other things in
  // one message, and the note-taker could keep one occasion of a message. Each with a day is kept
  // now, up to three (SXS2-6). Made-up days, inside the sixty days a moment is kept from.
  it("keeps every occasion one message names with a day (SXS2-6)", async () => {
    const said =
      "a few things so you can keep them in mind: my sister Meera's birthday is 14 December, and the office party is on the 20th at 7";
    const auth = await aTurn("7302", said);
    const world = madeUpWorld(undefined, {
      note: '{"occasions":[{"words":"Meera\'s birthday","day":"2026-12-14","time":"","check_in":false},{"words":"office party","day":"2026-11-20","time":"19:00","check_in":false}]}',
      words: plainWordsRead,
    });
    const outcome = await keepSpottedMoment({
      auth,
      reading: {
        mentions: true,
        kind: "other_event",
        asked: false,
        ageSign: false,
      },
      lines: [`They said: ${said}`],
    });
    world.restore();
    expect(outcome).toBe("kept");
    // The note once, and each moment's own words read on their own.
    expect(world.asked).toEqual(["note", "moment-keep-v1", "moment-keep-v1"]);
    const both = await document("theirs");
    expect(both).toContain(
      "[moment 2026-12-14 other_event said 2026-11-13] Meera's birthday"
    );
    expect(both).toContain(
      "[moment 2026-11-20T19:00 other_event said 2026-11-13] office party"
    );
  });

  it("keeps an asked check-in after something that reads as health with no words", async () => {
    const auth = await aTurn("7300", surgery);
    const world = madeUpWorld();
    const outcome = await keepSpottedMoment({
      auth,
      reading: {
        mentions: true,
        kind: "other_event",
        asked: true,
        ageSign: false,
      },
      lines: [`They said: ${surgery}`],
    });
    world.restore();
    expect(world.asked).toEqual(["note", "moment-keep-v1"]);
    expect(outcome).toBe("kept");
    expect(await document("theirs")).toContain(kept);
  });

  it("is asked in the look back's one request, which keeps it the same way", async () => {
    const auth = await aTurn("7301", surgery);
    const world = madeUpWorld();
    lookBackAfterTurn(
      // SAFETY: the look back reads the session's auth and id, its scope's key and its operation.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A turn's context, as far as it is read.
      {
        session: { auth, id: "session-7301" },
        memory: {
          scope: { key: "workstreams-key", namespace: "w", value: workspaceId },
          slot: "w",
        },
        operationId: "op-7301",
        abortSignal: new AbortController().signal,
      } as never,
      { userId: `better-auth:${userId}`, workspaceId }
    );
    // Not waited for by a turn, so given its time, with nothing else on the one connection. Only
    // the date is made up, so the timers are real.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    world.restore();
    // Their moments still to come are listed in the same request (F13), so its key is its own.
    expect(world.asked).toEqual([
      "look-back-moments-called-off-v1",
      "note",
      "moment-keep-v1",
    ]);
    expect(await document("theirs")).toContain(kept);
  });
});

/** The look back's context for a turn, as far as it is read. */
function lookBackContext(
  auth: Awaited<ReturnType<typeof aTurn>>,
  thread: string
) {
  // SAFETY: the look back reads the session's auth and id, its scope's key and its operation.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A turn's context, as far as it is read.
  return {
    session: { auth, id: `session-${thread}` },
    memory: {
      scope: { key: "workstreams-key", namespace: "w", value: workspaceId },
      slot: "w",
    },
    operationId: `op-${thread}`,
    abortSignal: new AbortController().signal,
  } as never;
}

describe("called off in chat (F13)", () => {
  const cancelled =
    "the Northwind interview got cancelled, they filled the role";
  const lookBack = async (thread: string, answer: DecideAnswer) => {
    const auth = await aTurn(thread, cancelled);
    const world = madeUpWorld(answer);
    lookBackAfterTurn(lookBackContext(auth, thread), {
      userId: `better-auth:${userId}`,
      workspaceId,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    world.restore();
    return world;
  };

  it("sends nothing for a moment their message called off: no recall, no line after it", async () => {
    // The soonest still to come is first: Northwind (13th), the check-in (14th), Contoso (20th).
    const world = await lookBack("7310", {
      id: "moment_called_off",
      value: "1",
      options: { none: 0.04, "1": 0.94 },
    });
    expect(world.asked[0]).toBe("look-back-moments-called-off-v1");
    expect(await document("theirs")).toContain(
      "12: [moment 2026-11-13T10:00 interview done] job interview at Northwind"
    );
    // Nothing else of theirs was touched.
    expect(await document("theirs")).toContain(
      "14: [moment 2026-11-14 other_event asked] check-in"
    );
    expect(await document(`waiting:${workspaceId}`)).not.toContain("done]");
    // The day after, when its follow-up would go, nothing is found to send or to raise.
    const saturday = Date.parse("2026-11-14T12:00:00Z");
    const followUps = findChatMoments({
      moments: await momentsOf(userId),
      now: saturday,
      zone: mumbai,
      keyOf: (moment) => String(moment.index),
    });
    expect(followUps.map(({ index }) => index)).not.toContain(12);
    expect(
      await momentJustPassedFor({ userId, now: saturday, zone: mumbai })
    ).toBeUndefined();
  });

  // 4,521 ms at the gate's own load, on the 5 s default (B2T3, measured 2026-11-19).
  it(
    "calls nothing off on an unsure read, a no, or a number with nothing listed at it",
    { timeout: 15_000 },
    async () => {
      for (const [thread, answer] of [
        [
          "7311",
          { id: "moment_called_off", value: "1", options: { "1": 0.6 } },
        ],
        [
          "7312",
          { id: "moment_called_off", value: "none", options: { none: 0.97 } },
        ],
        [
          "7313",
          { id: "moment_called_off", value: "9", options: { "9": 0.99 } },
        ],
      ] as const) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One look back at a time, on one connection.
        await lookBack(thread, answer);
      }
      // Only the party, over since the 1st, is done, as every turn after it ends marks it.
      const open = await momentsOf(userId);
      expect(open.filter(({ done }) => done).map(({ index }) => index)).toEqual(
        []
      );
      expect(open.map(({ index }) => index)).toEqual(
        expect.arrayContaining([12, 14, 0])
      );
    }
  );
});

describe("a turn's moments, by its own message's time", () => {
  // Their next message can land as a turn settles (e2e-telegram 7B board, gate of 2026-12-01). A
  // moment that ended between the two is the next turn's to raise, so this turn's look back does
  // not mark it done by the newer message's time.
  it("marks done only what had ended when its own message came, never by a newer one's", async () => {
    const thread = "7320";
    const conversationId = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: thread,
      userId,
      market: "in",
    });
    const stored = async (suffix: string, body: string, at: string) => {
      const { id } = await storeInboundMessage(database, {
        conversationId,
        channel: "telegram",
        providerEventId: `e-${thread}-${suffix}`,
        providerMessageId: `m-${thread}-${suffix}`,
        body,
      });
      await database
        .update(conversationMessages)
        .set({ createdAt: new Date(at) })
        .where(eq(conversationMessages.id, id));
      return id;
    };
    // The interview at 10:00 in Mumbai has not ended at 10:30 there, and has by 11:30.
    const own = await stored("own", "morning!", "2026-11-13T05:00:00Z");
    const newer = await stored(
      "next",
      "how did it go?",
      "2026-11-13T06:00:00Z"
    );
    const turnOf = (inboundId: bigint) => ({
      current: messagingAuth({
        userId,
        channel: "telegram",
        conversationId,
        conversation: { channel: "telegram", conversationId: thread },
        market: "in",
        route: "chat",
        turnKey: `turn-${inboundId.toString()}`,
        inboundId,
        subjectHash: "abcdefabcdefabcd",
      }),
      initiator: null,
    });
    const lookBackOf = async (inboundId: bigint) => {
      const world = madeUpWorld();
      lookBackAfterTurn(lookBackContext(turnOf(inboundId), thread), {
        userId: `better-auth:${userId}`,
        workspaceId,
      });
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      world.restore();
    };
    await lookBackOf(own);
    expect(await document("theirs")).toContain(
      "12: [moment 2026-11-13T10:00 interview] job interview at Northwind"
    );
    // The newer message's own turn marks it, as every turn after it ends does.
    await lookBackOf(newer);
    expect(await document("theirs")).toContain(
      "12: [moment 2026-11-13T10:00 interview done] job interview at Northwind"
    );
  });
});
