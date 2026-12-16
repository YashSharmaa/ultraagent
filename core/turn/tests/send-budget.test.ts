/**
 * The send budget's pure rules (decisions RBC2, RBC4, RBC5, RBC6): what fits a turn, what rides with
 * its answer and in what order, and what `decideInitiate` does when only a service window is shut.
 */
import { describe, expect, it } from "vitest";
import {
  foldRiders,
  onItDue,
  optionalSendFits,
  ridersAlone,
} from "@core/turn/send-budget";
import type { Rider } from "@core/turn/send-budget";
import { decideInitiate } from "@core/proactive/decide";
import type { InitiateInput } from "@core/proactive/decide";

const rider = (id: number, words: string, buttons = false): Rider => ({
  id: BigInt(id),
  bubbles: [words],
  buttons,
});

describe("what a person can do without", () => {
  it("always fits where a channel states no budget", () => {
    expect(
      optionalSendFits({ most: undefined, sent: 9, answerOwed: true })
    ).toBe(true);
  });

  it("keeps the one place for the answer at a budget of one", () => {
    expect(optionalSendFits({ most: 1, sent: 0, answerOwed: true })).toBe(
      false
    );
    expect(optionalSendFits({ most: 1, sent: 1, answerOwed: false })).toBe(
      false
    );
    expect(optionalSendFits({ most: 2, sent: 0, answerOwed: true })).toBe(true);
    expect(optionalSendFits({ most: 2, sent: 1, answerOwed: true })).toBe(
      false
    );
  });
});

describe("what rides with an answer", () => {
  it("puts the riders first, oldest first, then the answer", () => {
    expect(
      foldRiders({
        answer: ["Sunny."],
        answerHasButtons: false,
        riders: [rider(1, "First."), rider(2, "Second.")],
        chars: 1000,
      })
    ).toEqual({
      before: ["First.", "Second."],
      after: [],
      taken: [1n, 2n],
      buttonsFrom: undefined,
    });
  });

  it("puts one rider with buttons after an answer that has none", () => {
    expect(
      foldRiders({
        answer: ["Sunny."],
        answerHasButtons: false,
        riders: [
          rider(1, "Want it?", true),
          rider(2, "Plain."),
          rider(3, "Also?", true),
        ],
        chars: 1000,
      })
    ).toEqual({
      before: ["Plain."],
      after: ["Want it?"],
      taken: [1n, 2n],
      buttonsFrom: 1n,
    });
  });

  it("leaves a rider with buttons beside an answer with its own", () => {
    const folded = foldRiders({
      answer: ["Pick one."],
      answerHasButtons: true,
      riders: [rider(1, "Want it?", true)],
      chars: 1000,
    });
    expect(folded.taken).toEqual([]);
  });

  it("stays inside one message, in order, and leaves the rest for the next", () => {
    const folded = foldRiders({
      answer: ["a".repeat(50)],
      answerHasButtons: false,
      riders: [
        rider(1, "b".repeat(30)),
        rider(2, "c".repeat(30)),
        rider(3, "d"),
      ],
      chars: 90,
    });
    expect(folded.taken).toEqual([1n]);
  });
});

describe("riders no answer carried", () => {
  it("go in as few messages as hold them, each with at most one set of buttons", () => {
    const messages = ridersAlone(
      [rider(1, "One."), rider(2, "Two?", true), rider(3, "Three?", true)],
      1000
    );
    expect(messages.map(({ taken }) => taken)).toEqual([[1n, 2n], [3n]]);
    expect(messages.map(({ buttonsFrom }) => buttonsFrom)).toEqual([2n, 3n]);
  });
});

describe("a line we start while a channel's window is shut", () => {
  const facts: InitiateInput = {
    kind: "reminder",
    now: Date.parse("2026-11-18T19:00:00Z"),
    askedForThisTime: true,
    quietHours: { start: "21:00", end: "08:00" },
    timezone: "UTC",
    withdrawn: false,
    proactiveStopped: false,
    helpConsented: false,
    promotionalOptIn: false,
    promotional: "off",
    sentToday: 0,
    dailyCap: 5,
  };

  it("is held to ride with their next message, not dropped", () => {
    expect(
      decideInitiate({
        ...facts,
        channel: { canSendFreeform: false, windowShut: true },
      })
    ).toEqual({ action: "send", ride: "window" });
  });

  it("is still dropped where the channel refuses for good", () => {
    expect(
      decideInitiate({ ...facts, channel: { canSendFreeform: false } })
    ).toEqual({ action: "drop", reason: "channel_refuses" });
  });

  it("still waits for a crisis pause first", () => {
    expect(
      decideInitiate({
        ...facts,
        crisisUntil: facts.now + 60_000,
        channel: { canSendFreeform: false, windowShut: true },
      })
    ).toMatchObject({ action: "hold", reason: "crisis" });
  });

  it("is dropped when they stopped us, whatever the window", () => {
    expect(
      decideInitiate({
        ...facts,
        withdrawn: true,
        channel: { canSendFreeform: false, windowShut: true },
      })
    ).toMatchObject({ action: "drop" });
  });
});

const footnote = (id: number, words: string): Rider => ({
  id: BigInt(id),
  bubbles: [words],
  buttons: false,
  after: true,
});

describe("a footnote that rides after the answer (GPU17)", () => {
  it("goes after the answer's bubbles, while other riders stay ahead of it", () => {
    const folded = foldRiders({
      answer: ["Two new mails from Ana."],
      answerHasButtons: false,
      riders: [rider(1, "Reminder set."), footnote(2, "Reconnect here: link")],
      chars: 3800,
    });
    expect(folded.before).toEqual(["Reminder set."]);
    expect(folded.after).toEqual(["Reconnect here: link"]);
    expect(folded.taken).toEqual([1n, 2n]);
  });

  it("goes ahead where the answer's own buttons must stay last", () => {
    const folded = foldRiders({
      answer: ["Send it?"],
      answerHasButtons: true,
      riders: [footnote(2, "Reconnect here: link")],
      chars: 3800,
    });
    expect(folded.before).toEqual(["Reconnect here: link"]);
    expect(folded.after).toEqual([]);
  });

  it("goes alone as itself when nothing carried it", () => {
    expect(ridersAlone([footnote(3, "Reconnect here: link")], 3800)).toEqual([
      {
        before: [],
        after: ["Reconnect here: link"],
        taken: [3n],
        buttonsFrom: undefined,
      },
    ]);
  });
});

// Acceptance round 2, step S2 (decision SXS2-S2-8): the amendment to one reply per message. A
// reply sat silent 86 s (acceptance scenario 39) and 106 s (49). One fixed line goes past about 30 s, only while
// work is under way and nothing of ours has reached them, and never where one reply does not hold,
// where the status line already goes.
describe("the On it line for long work", () => {
  const waiting = {
    oneReply: true,
    sentToThem: false,
    writing: false,
    asked: false,
    overtaken: false,
    turnOpen: true,
    jobsOpen: 0,
  };

  it("is owed while the turn runs, or a job it started does, with nothing said yet", () => {
    expect(onItDue(waiting)).toBe(true);
    expect(onItDue({ ...waiting, turnOpen: false, jobsOpen: 1 })).toBe(true);
  });

  it("is not owed once anything of ours reached them, they were asked, or they wrote again", () => {
    expect(onItDue({ ...waiting, sentToThem: true })).toBe(false);
    // The model has begun the answer's words: it is seconds away (the S2 cold check).
    expect(onItDue({ ...waiting, writing: true })).toBe(false);
    expect(onItDue({ ...waiting, asked: true })).toBe(false);
    expect(onItDue({ ...waiting, overtaken: true })).toBe(false);
  });

  it("is not owed once the work is over, or where one reply does not hold", () => {
    expect(onItDue({ ...waiting, turnOpen: false })).toBe(false);
    expect(onItDue({ ...waiting, oneReply: false })).toBe(false);
  });
});
