/**
 * The EQ read on the path a message takes (the EQ round, sections 2.2, 3.6 and 5.2): the mode and
 * its day counts, the warmth hold after grave news in their own life, and a cold reply or a 👎 to a
 * follow-up taking check-ins back. F's stops and holds, E's counts and C's sent-first read are
 * faked at their module boundaries; the decisions are the real `core/turn/eq/modes.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NeedsReading } from "@core/turn/eq/modes";
import type * as Proactive from "@db/services/proactive";

interface Calls {
  readonly holds: string[];
  readonly stops: { readonly via: string; readonly conversationId: string }[];
  readonly counts: { readonly name: string; readonly code: string }[];
  readonly owed: string[];
  sentFirst: { readonly text: string; readonly kind: string }[];
  held: boolean;
}

const calls = vi.hoisted((): Calls => ({
  holds: [],
  stops: [],
  counts: [],
  owed: [],
  sentFirst: [],
  held: false,
}));

/** What a fake service is handed in place of the database: nothing it reads. */
type Database = Readonly<Record<string, never>>;

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/warmth-hold", () => ({
  holdWarmth: async (_db: Database, input: { readonly userId: string }) => {
    calls.holds.push(input.userId);
    return Date.now();
  },
  warmthHeldFor: async () => ({ held: calls.held }),
}));
vi.mock("@db/services/proactive", async (importOriginal) => ({
  ...(await importOriginal<typeof Proactive>()),
  sentFirstSince: async () => calls.sentFirst,
}));
vi.mock("@agent/lib/proactive/checkins", () => ({
  objectionWindowMs: 24 * 60 * 60 * 1000,
  objectionStop: async (
    _db: Database,
    input: { readonly via: string; readonly conversationId: string }
  ) => {
    calls.stops.push({ via: input.via, conversationId: input.conversationId });
    return {
      stopped: true,
      line: 'Got it, no more check-ins. Say "check in again" if you change your mind.',
    };
  },
}));
vi.mock("@agent/lib/eq/counts", () => ({
  countEqDay: async (count: {
    readonly name: string;
    readonly code: string;
  }) => {
    calls.counts.push({ name: count.name, code: count.code });
  },
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { readonly key: string }) => {
    calls.owed.push(input.key);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
  currentTrace: () => undefined,
}));

const {
  holdAfterGraveNews,
  objectionOnTurn,
  objectionWhenLanded,
  readTurnEq,
  stopOnDislikedFollowUp,
} = await import("@agent/lib/messaging/eq");
const { momentKeyPrefix, helpKeyPrefix } =
  await import("@db/services/proactive");

const quiet: NeedsReading = {
  replyNeeds: { just_the_task: 0.9 },
  answersFeeling: 0.05,
  ownGoodNews: 0.02,
  riskyWin: 0.02,
  leansOnAssistant: 0.02,
  asksAboutAssistant: 0.02,
  flirts: 0.02,
  soundsFinal: 0.02,
  grave: 0.02,
  badNews: 0.02,
  funny: 0.02,
  asks: 0.9,
};

const turn = {
  on: true,
  market: "us",
  userId: "user-1",
  crisis: false,
  personaOff: false,
  inGroup: false,
  carriesForward: false,
  dangerClear: true,
  now: Date.parse("2026-11-11T12:00:00Z"),
};

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

beforeEach(() => {
  calls.holds.length = 0;
  calls.stops.length = 0;
  calls.counts.length = 0;
  calls.owed.length = 0;
  calls.sentFirst = [];
  calls.held = false;
});

describe("the mode a turn takes, and its counts", () => {
  it("holds a crisis turn whatever the read says, and counts nothing for it", async () => {
    const reads = await Promise.all(
      [true, false].map((on) =>
        readTurnEq({
          ...turn,
          on,
          crisis: true,
          needs: {
            outcome: "answered",
            needs: { ...quiet, replyNeeds: { celebrated: 0.9 } },
          },
        })
      )
    );
    for (const read of reads) expect(read.read).toEqual({ mode: "held" });
    await settle();
    expect(calls.counts).toEqual([]);
  });

  it("gives no mode and counts nothing where the read is off", async () => {
    const read = await readTurnEq({
      ...turn,
      on: false,
      needs: { outcome: "answered", needs: quiet },
    });
    expect(read.read).toEqual({});
    await settle();
    expect(calls.counts).toEqual([]);
  });

  it("counts the mode, and the ties line, as day counts", async () => {
    const read = await readTurnEq({
      ...turn,
      needs: {
        outcome: "answered",
        needs: {
          ...quiet,
          replyNeeds: { heard: 0.8 },
          answersFeeling: 0.9,
          leansOnAssistant: 0.9,
          // No question in it, so no belief is weighed (FCV1).
          asks: 0.05,
        },
      },
    });
    expect(read.read).toEqual({ mode: "heard", ties: true });
    await settle();
    expect(calls.counts).toEqual([
      { name: "eq.mode", code: "heard" },
      { name: "eq.ties", code: "added" },
    ]);
  });

  it("counts a later half still out as late, and one never asked not at all", async () => {
    const late = await readTurnEq({ ...turn, needs: { outcome: "late" } });
    const failed = await readTurnEq({ ...turn, needs: { outcome: "failed" } });
    expect(late.read).toEqual({ mode: "plain", late: true });
    expect(failed.read).toEqual({ mode: "plain", late: true });
    await settle();
    expect(calls.counts).toEqual([
      { name: "eq.mode", code: "late" },
      { name: "eq.mode", code: "late" },
    ]);
    calls.counts.length = 0;
    const unasked = await readTurnEq({ ...turn, needs: undefined });
    expect(unasked.read).toEqual({ mode: "plain" });
    await settle();
    expect(calls.counts).toEqual([]);
  });

  it("reads words passed on from someone else as plain", async () => {
    const read = await readTurnEq({
      ...turn,
      carriesForward: true,
      needs: {
        outcome: "answered",
        needs: { ...quiet, replyNeeds: { celebrated: 0.9 }, ownGoodNews: 0.9 },
      },
    });
    expect(read.read).toEqual({ mode: "plain" });
  });

  it("passes the hold on, so a celebration carries no emoji and nothing plays", async () => {
    calls.held = true;
    const joke = await readTurnEq({
      ...turn,
      needs: {
        outcome: "answered",
        needs: { ...quiet, replyNeeds: { played_along: 0.9 }, funny: 0.9 },
      },
    });
    expect(joke.warmthHeld).toBe(true);
    expect(joke.read.mode).toBe("plain");
  });

  it("keeps a goodbye's question when they asked something", async () => {
    const read = await readTurnEq({
      ...turn,
      needs: {
        outcome: "answered",
        needs: { ...quiet, replyNeeds: { goodbye: 0.9 }, asks: 0.8 },
      },
    });
    expect(read.read.mode).toBe("farewell");
    expect(read.asks).toBe(true);
  });
});

describe("the warmth hold after grave news in their own life (EQ19)", () => {
  const hold = (
    state: Parameters<typeof holdAfterGraveNews>[0]["landed"],
    rest: Partial<Parameters<typeof holdAfterGraveNews>[0]> = {}
  ) => {
    holdAfterGraveNews({
      on: true,
      userId: "user-1",
      conversationId: "conversation-1",
      personaOff: false,
      inGroup: false,
      carriesForward: false,
      landed: state,
      ...rest,
    });
  };

  it("holds once the later half lands with grave news of theirs, or fails", async () => {
    hold(
      Promise.resolve({
        outcome: "answered",
        needs: { ...quiet, grave: 0.8, badNews: 0.9 },
      })
    );
    hold(Promise.resolve({ outcome: "failed" }));
    await settle();
    expect(calls.holds).toEqual(["user-1", "user-1"]);
  });

  it("holds nothing for the Titanic, a quiet turn, a group, a market without the persona, or words passed on", async () => {
    const grave = Promise.resolve({
      outcome: "answered" as const,
      needs: { ...quiet, grave: 0.9, badNews: 0.04 },
    });
    hold(grave);
    hold(Promise.resolve({ outcome: "answered", needs: quiet }));
    const theirs = Promise.resolve({
      outcome: "answered" as const,
      needs: { ...quiet, grave: 0.8, badNews: 0.9 },
    });
    hold(theirs, { inGroup: true });
    hold(theirs, { personaOff: true });
    hold(theirs, { carriesForward: true });
    hold(theirs, { on: false });
    hold(Promise.resolve({ outcome: "not_asked" }));
    await settle();
    expect(calls.holds).toEqual([]);
  });
});

describe("a cold reply to a follow-up takes check-ins back (section 3.6)", () => {
  const objecting: NeedsReading = { ...quiet, objectsToFollowUp: 0.8 };

  it("stops on an objection read when a follow-up after a moment was the last thing we sent", async () => {
    calls.sentFirst = [
      { text: "Hope the interview went well ❤️", kind: "moment" },
    ];
    const line = await objectionOnTurn({
      userId: "user-1",
      conversationId: "conversation-1",
      needs: objecting,
      now: turn.now,
    });
    expect(line).toContain("no more check-ins");
    expect(calls.stops).toEqual([
      { via: "reply", conversationId: "conversation-1" },
    ]);
  });

  it("stops nothing when the read does not object, or a reminder went last", async () => {
    calls.sentFirst = [
      { text: "Hope the interview went well ❤️", kind: "moment" },
    ];
    expect(
      await objectionOnTurn({
        userId: "user-1",
        conversationId: "conversation-1",
        needs: { ...objecting, objectsToFollowUp: 0.4 },
        now: turn.now,
      })
    ).toBeUndefined();
    calls.sentFirst = [{ text: "Reminder: call the bank", kind: "reminder" }];
    expect(
      await objectionOnTurn({
        userId: "user-1",
        conversationId: "conversation-1",
        needs: objecting,
        now: turn.now,
      })
    ).toBeUndefined();
    expect(calls.stops).toEqual([]);
  });

  it("sends the line on its own when the objection was read only after the note went", async () => {
    calls.sentFirst = [{ text: "Hope the pitch went well ❤️", kind: "moment" }];
    objectionWhenLanded({
      on: true,
      userId: "user-1",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "us",
      subjectHash: "abc",
      turnKey: "turn-1",
      readAtNote: { outcome: "late" },
      landed: Promise.resolve({ outcome: "answered", needs: objecting }),
    });
    // Read at the note already: it was acted on there, so nothing goes twice.
    objectionWhenLanded({
      on: true,
      userId: "user-1",
      conversationId: "conversation-2",
      conversation: { channel: "telegram", conversationId: "chat-2" },
      market: "us",
      subjectHash: "abc",
      turnKey: "turn-2",
      readAtNote: { outcome: "answered", needs: objecting },
      landed: Promise.resolve({ outcome: "answered", needs: objecting }),
    });
    await settle();
    await settle();
    expect(calls.owed).toEqual(["turn-1:checkins-objection"]);
    expect(calls.stops).toEqual([
      { via: "reply", conversationId: "conversation-1" },
    ]);
  });

  it("stops on a 👎 on a follow-up within a day, and on nothing else", async () => {
    const now = turn.now;
    const target = (key: string, agoMs: number) => ({
      idempotencyKey: key,
      createdAt: new Date(now - agoMs),
      userId: "user-1",
      conversationId: "conversation-1",
      market: "us",
    });
    const followUp = `${momentKeyPrefix}abc:1`;
    await stopOnDislikedFollowUp({
      tag: "dislike",
      target: target(followUp, 60 * 60 * 1000),
      now,
    });
    await stopOnDislikedFollowUp({
      tag: "like",
      target: target(followUp, 60 * 60 * 1000),
      now,
    });
    await stopOnDislikedFollowUp({
      tag: "dislike",
      target: target(followUp, 25 * 60 * 60 * 1000),
      now,
    });
    await stopOnDislikedFollowUp({
      tag: "dislike",
      target: target(`${helpKeyPrefix}clash:abc`, 60 * 60 * 1000),
      now,
    });
    expect(calls.stops).toEqual([
      { via: "reaction", conversationId: "conversation-1" },
    ]);
    // Any reaction on a follow-up within its day is E12's share with a reaction (EQ63, EQ70).
    expect(calls.counts.filter(({ name }) => name === "eq.followup")).toEqual([
      { name: "eq.followup", code: "reacted" },
      { name: "eq.followup", code: "reacted" },
    ]);
  });
});
