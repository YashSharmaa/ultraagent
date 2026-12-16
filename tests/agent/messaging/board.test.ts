/**
 * The pinned Now board (decisions BD1 and BD2, A-13, I-07), on real SQL, the real Telegram adapter
 * and a fake Bot API: it goes up by itself once two errands are open, pinned and quiet, with each
 * errand's #n and 7A's own buttons; it changes in place when one ends; "hide the board" takes it down
 * and keeps it down; "show the board" brings it back at the bottom; and at 8 in the morning where they
 * are it is drawn again. Made-up people and jobs, and the schema as the tree has it.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import type * as settings from "@config/settings";
import type { ChannelPort, InboundMessage } from "@core/ports/channel";
import { boardStates } from "@db/schema/board";
import { livingMessages } from "@db/schema/living";
import { channelIdentities } from "@db/schema/messaging";
import { scheduledAgentJobs } from "@db/schema/schedules";
import { backgroundTasks } from "@db/schema/tasks";
import { createErrand, forgetInErrandRows } from "@db/services/errands";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import { oneReplySwitch } from "@tests/helpers/one-reply-switch";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import {
  applyTreeSchema,
  seedJob,
  seedPerson,
  telegramComposition,
} from "@tests/helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): Hoisted => ({}));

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

const { passBoardWords, refreshBoard, sweepBoards } =
  await import("@agent/lib/messaging/board");

const client = new PGlite();
const database = drizzle(client);
const token = "777001:board-test-token-never-to-appear";
const chat = 4343;
/** Tue 10 Nov 2026, 7:30 am in Sydney, where this person's +61 number puts them. */
const start = Date.parse("2026-11-09T20:30:00Z");
const firstJob = "1a2b3c4d-0000-4000-8000-000000000001";
const secondJob = "1a2b3c4d-0000-4000-8000-000000000002";

let fake: FakeTelegram;
let telegramPort: ChannelPort | undefined;
let conversationId = "";
let userId = "";

/** The plane, with the board on for the market this person is in, as FD1 gives the founders. */
const plane = {
  ...controlPlane,
  markets: Object.fromEntries(
    Object.entries(controlPlane.markets).map(([id, market]) => [
      id,
      { ...market, features: { ...market.features, nowBoard: true } },
    ])
  ),
};

// SAFETY: the stack's `authorize` stands in for the gate, the only reader of the door on this path.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Nothing reads it.
const door = {} as never;

function boardMessages() {
  return fake
    .messagesIn(chat)
    .filter(
      ({ text, deleted }) =>
        text?.startsWith("Now:") === true && deleted !== true
    );
}

function wordsIn(text: string, eventId: string): InboundMessage {
  const conversation = {
    channel: "telegram" as const,
    conversationId: String(chat),
  };
  return {
    type: "message.in",
    conversation,
    eventId,
    occurredAt: new Date().toISOString(),
    message: { conversation, messageId: eventId },
    senderId: String(chat),
    transport: "telegram",
    text,
    attachments: [],
  };
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  const made = telegramComposition(fake, token);
  telegramPort = made.telegram;
  state.composition = {
    ...made.composition,
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({
      channel: made.telegram,
      authorize: () => Promise.resolve({ outcome: "allow" }),
      available: () => Promise.resolve(false),
    }),
  };
  ({ userId, conversationId } = await seedPerson(database, {
    chat,
    disclosedAt: new Date(start - 60 * 60_000),
  }));
  // They said where they are, so every time on the board is theirs.
  await database
    .update(channelIdentities)
    .set({ timezone: "Australia/Sydney", timezoneSource: "stated" })
    .where(eq(channelIdentities.userId, userId));
  for (const [id, label] of [
    [firstJob, "Sony headphones"],
    [secondJob, "Goa fares"],
  ] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two jobs, in the order they began.
    await seedJob(database, {
      id,
      conversationId,
      userId,
      label,
      // Past a short job's time, so each counts toward the board going up (FRS2).
      createdAt: new Date(start - 3 * 60_000),
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each with the next #n, as 7A gives them.
    await createErrand(database, {
      conversationId,
      userId,
      market: "us",
      channel: "telegram",
      subjectHash: "h",
      kind: "job",
      sourceId: id,
      label,
      now: start - 3 * 60_000,
    });
  }
});

afterEach(() => {
  vi.clearAllTimers();
});

afterAll(async () => {
  vi.useRealTimers();
  await fake.close();
  await client.close();
});

describe("the pinned Now board (BD1, A-13)", () => {
  // A board that goes up unasked, as in a market listed in `oneReply.offIn`: where one reply holds
  // it goes up only when they ask (ONR10), tested in that rule's own block.
  beforeAll(() => {
    oneReplySwitch.on = false;
  });
  afterAll(() => {
    oneReplySwitch.on = undefined;
  });

  it("goes up by itself once two errands are open: pinned, quiet, each with its #n and 7A's own buttons", async () => {
    await expect(refreshBoard(conversationId)).resolves.toBe("sent");
    const [board] = boardMessages();
    expect(board?.text?.split("\n")[0]).toBe("Now: 2 running");
    expect(board?.text).toContain("#1 Sony headphones, since 7:27 am");
    expect(board?.text).toContain("#2 Goa fares, since 7:27 am");
    expect(board?.pinned).toBe(true);
    const sent = fake.callsTo("sendMessage").at(-1);
    expect(sent?.params.disable_notification).toBe(true);
    expect(fake.notificationsIn(chat)).toHaveLength(0);
    const pin = fake.callsTo("pinChatMessage")[0];
    expect(pin?.params.disable_notification).toBe(true);
    expect(JSON.stringify(board?.replyMarkup)).toContain(
      '"callback_data":"c:e:1:p"'
    );
    expect(JSON.stringify(board?.replyMarkup)).toContain(
      '"callback_data":"c:e:2:c"'
    );
    expect(JSON.stringify(board?.replyMarkup)).toContain(
      '"callback_data":"c:b:h"'
    );
  });

  it("changes in place within the sweep when an errand ends, and nothing new is sent", async () => {
    vi.setSystemTime(start + 60_000);
    await database
      .update(backgroundTasks)
      .set({ status: "done", finishedAt: new Date(start + 50_000) })
      .where(eq(backgroundTasks.id, firstJob));
    const sends = fake.callsTo("sendMessage").length;
    await expect(sweepBoards(start + 60_000)).resolves.toMatchObject({
      drawn: 1,
    });
    expect(fake.callsTo("sendMessage")).toHaveLength(sends);
    const [board] = boardMessages();
    expect(board?.text?.split("\n")[0]).toBe("Now: 1 running");
    expect(board?.text).toContain("Done today\n#1 Sony headphones, done");
    expect(board?.edits).toBe(1);
  });

  it('comes down on "hide the board", unpinned and taken back, and stays down', async () => {
    vi.setSystemTime(start + 2 * 60_000);
    const answer = await passBoardWords({
      door,
      event: wordsIn("hide the board", "9001"),
    });
    expect(answer).toBeDefined();
    await answer?.();
    expect(fake.callsTo("unpinChatMessage")).toHaveLength(1);
    // The take-back the adapter makes since FGT10: one deleteMessage a message, never the bulk call
    // whose answer is true even when nothing went (SXR23, as SXR18).
    expect(fake.callsTo("deleteMessage")).toHaveLength(1);
    expect(fake.callsTo("deleteMessages")).toHaveLength(0);
    expect(boardMessages()).toHaveLength(0);
    const [kept] = await database
      .select()
      .from(boardStates)
      .where(eq(boardStates.conversationId, conversationId));
    expect(kept?.hidden).toBe(true);
    expect(fake.messagesIn(chat).at(-1)?.text).toBe(
      'Okay, I\'ve taken the board down. Say "show the board" to bring it back.'
    );
    // Nothing draws it again unasked.
    await expect(refreshBoard(conversationId)).resolves.toBe("off");
  });

  it('comes back at the bottom, pinned, on "show the board"', async () => {
    vi.setSystemTime(start + 3 * 60_000);
    const answer = await passBoardWords({
      door,
      event: wordsIn("show the board", "9002"),
    });
    await answer?.();
    const boards = boardMessages();
    expect(boards).toHaveLength(1);
    expect(boards[0]?.pinned).toBe(true);
    // Asked for, it is an answer, so it is not quiet.
    expect(
      fake.callsTo("sendMessage").at(-1)?.params.disable_notification
    ).toBeUndefined();
  });

  it("is drawn again once each morning at 8 where they are, and only once", async () => {
    const eight = Date.parse("2026-11-09T21:05:00Z");
    vi.setSystemTime(eight);
    await database
      .update(backgroundTasks)
      .set({ status: "running", finishedAt: null })
      .where(eq(backgroundTasks.id, firstJob));
    await expect(sweepBoards(eight)).resolves.toMatchObject({ mornings: 1 });
    const [kept] = await database
      .select()
      .from(boardStates)
      .where(eq(boardStates.conversationId, conversationId));
    expect(kept?.morningOn).toBe("2026-11-10");
    await expect(sweepBoards(eight + 60_000)).resolves.toMatchObject({
      mornings: 0,
    });
    const [row] = await database
      .select()
      .from(livingMessages)
      .where(eq(livingMessages.conversationId, conversationId));
    expect(row?.kind).toBe("board");
    expect(boardMessages()[0]?.text?.split("\n")[0]).toBe("Now: 2 running");
  });
});

describe("a short job and the board (FRS2, the cofounder's test of 2026-11-15)", () => {
  // A board that goes up unasked, as in a market listed in `oneReply.offIn`: where one reply holds
  // it goes up only when they ask (ONR10), tested in that rule's own block.
  beforeAll(() => {
    oneReplySwitch.on = false;
  });
  afterAll(() => {
    oneReplySwitch.on = undefined;
  });

  const quickChat = 4344;
  const longJob = "1a2b3c4d-0000-4000-8000-000000000003";
  const quickJob = "1a2b3c4d-0000-4000-8000-000000000004";
  let quickConversation = "";

  const quickBoards = () =>
    fake
      .messagesIn(quickChat)
      .filter(({ text }) => text?.startsWith("Now:") === true);

  async function seedErrandJob(
    who: { readonly conversationId: string; readonly userId: string },
    id: string,
    label: string,
    at: number
  ) {
    await seedJob(database, {
      id,
      conversationId: who.conversationId,
      userId: who.userId,
      label,
      createdAt: new Date(at),
    });
    await createErrand(database, {
      conversationId: who.conversationId,
      userId: who.userId,
      market: "us",
      channel: "telegram",
      subjectHash: "h2",
      kind: "job",
      sourceId: id,
      label,
      now: at,
    });
  }

  it("does not go up for a job of a few seconds beside another errand, and does once it has run long", async () => {
    const now = start + 4 * 60 * 60_000;
    vi.setSystemTime(now);
    const who = await seedPerson(database, {
      chat: quickChat,
      disclosedAt: new Date(now - 60 * 60_000),
    });
    quickConversation = who.conversationId;
    await seedErrandJob(who, longJob, "Flat hunt", now - 10 * 60_000);
    // The quick recommendation job, started ten seconds ago: its first line and its answer say it.
    await seedErrandJob(who, quickJob, "Meeting spots", now - 10_000);
    await expect(refreshBoard(quickConversation)).resolves.toBe("off");
    expect(quickBoards()).toHaveLength(0);
    // The same job still open three minutes on is a long one, and the board earns its place.
    vi.setSystemTime(now + 3 * 60_000);
    await expect(refreshBoard(quickConversation)).resolves.toBe("sent");
    expect(quickBoards()).toHaveLength(1);
  });
});

describe("only long work running puts a board up, and it goes when that ends (QM1)", () => {
  // A board that goes up unasked, as in a market listed in `oneReply.offIn`: where one reply holds
  // it goes up only when they ask (ONR10), tested in that rule's own block.
  beforeAll(() => {
    oneReplySwitch.on = false;
  });
  afterAll(() => {
    oneReplySwitch.on = undefined;
  });

  /** Made-up people, each in a chat of their own, with what they asked for. */
  const base = start + 8 * 60 * 60_000;

  function boardsIn(chatId: number) {
    return fake
      .messagesIn(chatId)
      .filter(
        ({ text, deleted }) =>
          text?.startsWith("Now:") === true && deleted !== true
      );
  }

  async function seedReminder(
    who: { readonly conversationId: string; readonly userId: string },
    say: string,
    at: number
  ) {
    const scope = accessScopeForUser(`better-auth:${who.userId}`);
    await database.insert(scheduledAgentJobs).values({
      workspaceId: scope.workspaceId,
      createdByUserId: scope.userId,
      prompt: say,
      say,
      conversationChannel: "telegram",
      conversationId: who.conversationId,
      timing: { kind: "once", at: new Date(at).toISOString() },
      timeNamed: true,
      nextRunAt: new Date(at),
      createdAt: new Date(base - 60 * 60_000),
    });
  }

  async function seedLongJob(
    who: { readonly conversationId: string; readonly userId: string },
    id: string,
    label: string,
    at: number
  ) {
    await seedJob(database, {
      id,
      conversationId: who.conversationId,
      userId: who.userId,
      label,
      createdAt: new Date(at),
    });
    await createErrand(database, {
      conversationId: who.conversationId,
      userId: who.userId,
      market: "us",
      channel: "telegram",
      subjectHash: "h3",
      kind: "job",
      sourceId: id,
      label,
      now: at,
    });
  }

  it("never goes up for reminders alone, however many, nor for them beside one long job", async () => {
    vi.setSystemTime(base);
    const chatId = 4351;
    const who = await seedPerson(database, {
      chat: chatId,
      disclosedAt: new Date(base - 60 * 60_000),
    });
    // Three of their own reminders, in three languages, one long after the other.
    await seedReminder(who, "Water the balcony ferns", base + 60 * 60_000);
    await seedReminder(who, "Llamar al fontanero", base + 2 * 60 * 60_000);
    await seedReminder(who, "Abhi dawai lena", base + 3 * 60 * 60_000);
    await expect(refreshBoard(who.conversationId)).resolves.toBe("off");
    await seedLongJob(
      who,
      "1a2b3c4d-0000-4000-8000-000000000011",
      "Second-hand cello prices",
      base - 10 * 60_000
    );
    await expect(refreshBoard(who.conversationId)).resolves.toBe("off");
    expect(boardsIn(chatId)).toHaveLength(0);
  });

  it("comes down by itself once nothing long is running, after a board's moment on screen", async () => {
    vi.setSystemTime(base);
    const chatId = 4352;
    const who = await seedPerson(database, {
      chat: chatId,
      disclosedAt: new Date(base - 60 * 60_000),
    });
    const first = "1a2b3c4d-0000-4000-8000-000000000012";
    const second = "1a2b3c4d-0000-4000-8000-000000000013";
    await seedLongJob(who, first, "Kyoto ryokan prices", base - 5 * 60_000);
    await seedLongJob(who, second, "Used e-bike listings", base - 4 * 60_000);
    await expect(refreshBoard(who.conversationId)).resolves.toBe("sent");
    expect(boardsIn(chatId)).toHaveLength(1);
    // Both end a minute later: it is not taken down while it has only just gone up.
    for (const id of [first, second]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two jobs, each ended.
      await database
        .update(backgroundTasks)
        .set({ status: "done", finishedAt: new Date(base + 50_000) })
        .where(eq(backgroundTasks.id, id));
    }
    vi.setSystemTime(base + 60_000);
    await refreshBoard(who.conversationId, { now: base + 60_000 });
    expect(boardsIn(chatId)).toHaveLength(1);
    // Past that, with nothing long running, it goes: unpinned and taken back.
    vi.setSystemTime(base + 6 * 60_000);
    await expect(
      refreshBoard(who.conversationId, { now: base + 6 * 60_000 })
    ).resolves.toBe("off");
    expect(boardsIn(chatId)).toHaveLength(0);
    // And a reminder of theirs set afterwards does not bring it back.
    await seedReminder(who, "Return the library books", base + 60 * 60_000);
    await expect(refreshBoard(who.conversationId)).resolves.toBe("off");
    expect(boardsIn(chatId)).toHaveLength(0);
  });

  it("keeps nothing they asked to forget on a board that stands", async () => {
    vi.setSystemTime(base);
    const chatId = 4353;
    const who = await seedPerson(database, {
      chat: chatId,
      disclosedAt: new Date(base - 60 * 60_000),
    });
    await seedLongJob(
      who,
      "1a2b3c4d-0000-4000-8000-000000000014",
      "Gift ideas for Anouk",
      base - 5 * 60_000
    );
    await seedLongJob(
      who,
      "1a2b3c4d-0000-4000-8000-000000000015",
      "Quiet cafés near the office",
      base - 4 * 60_000
    );
    await expect(refreshBoard(who.conversationId)).resolves.toBe("sent");
    expect(boardsIn(chatId)[0]?.text).toContain("Anouk");
    await forgetInErrandRows(database, {
      userId: who.userId,
      terms: ["Anouk"],
    });
    vi.setSystemTime(base + 20_000);
    await refreshBoard(who.conversationId, { now: base + 20_000 });
    const [board] = boardsIn(chatId);
    expect(board?.text).toBeDefined();
    expect(board?.text).not.toContain("Anouk");
  });

  it("goes up only when they ask what is running, where one reply holds (ONR10)", async () => {
    oneReplySwitch.on = true;
    onTestFinished(() => {
      oneReplySwitch.on = false;
    });
    vi.setSystemTime(base);
    const chatId = 4354;
    const who = await seedPerson(database, {
      chat: chatId,
      disclosedAt: new Date(base - 60 * 60_000),
    });
    await seedLongJob(
      who,
      "1a2b3c4d-0000-4000-8000-000000000016",
      "Flat viewings in Leith",
      base - 5 * 60_000
    );
    await seedLongJob(
      who,
      "1a2b3c4d-0000-4000-8000-000000000017",
      "Piano teachers nearby",
      base - 4 * 60_000
    );
    // Two long jobs running, which put a board up unasked where the rule is off.
    await expect(refreshBoard(who.conversationId)).resolves.toBe("off");
    await expect(
      refreshBoard(who.conversationId, { why: "morning", now: base })
    ).resolves.toBe("off");
    expect(boardsIn(chatId)).toHaveLength(0);
    // They ask what is running: the board is that answer.
    await expect(
      refreshBoard(who.conversationId, { why: "asked", now: base })
    ).resolves.toBe("sent");
    expect(boardsIn(chatId)).toHaveLength(1);
  });
});

// 2026-11-30: three passes a minute asked each chat's capabilities through the gate, a named
// exception each time with no trace, so the ledger took a row every 20 seconds per chat.
describe("the sweep's reads of a chat", () => {
  it("asks a chat what it can do once in ten minutes, not on each of the three passes", async () => {
    if (!telegramPort) throw new Error("No channel port.");
    const asked = vi.spyOn(telegramPort, "capabilities");
    onTestFinished(() => {
      asked.mockRestore();
    });
    const askedOfChat = () =>
      asked.mock.calls.filter(
        ([conversation]) => conversation.conversationId === String(chat)
      ).length;
    // Past any read the tests above made.
    const at = start + 6 * 60 * 60_000;
    for (const pass of [0, 20_000, 40_000]) {
      vi.setSystemTime(at + pass);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One pass after another, as the schedule runs them.
      await sweepBoards(at + pass);
    }
    expect(askedOfChat()).toBe(1);
    vi.setSystemTime(at + 11 * 60_000);
    await sweepBoards(at + 11 * 60_000);
    expect(askedOfChat()).toBe(2);
  });
});
