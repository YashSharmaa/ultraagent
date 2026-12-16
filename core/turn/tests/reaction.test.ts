import { describe, expect, it } from "vitest";
import {
  approvalAnswerIn,
  isPlainYes,
  decideReaction,
  reactionAnswerWindowMs,
  shortcutOf,
} from "../reaction";

const now = Date.parse("2026-11-04T12:00:00.000Z");
const onAsk = {
  idempotencyKey: "turn-1:ask:interaction-1",
  sentAt: now - 1000,
};
const onReply = { idempotencyKey: "turn-1:reply:part-1", sentAt: now - 1000 };

const decide = (input: Partial<Parameters<typeof decideReaction>[0]> = {}) =>
  decideReaction({
    op: "add",
    emoji: "👍",
    senderProven: true,
    senderIsOwner: true,
    target: onAsk,
    now,
    ...input,
  });

describe("a typed answer to an approval", () => {
  it.each([
    "yes",
    "Yes.",
    "YES!",
    "yes please",
    "yes thanks",
    "ok",
    "okay",
    "sure",
    "go ahead",
    "ok go ahead",
    "yes do it",
    "approve",
    "👍",
    "👍🏽",
  ])("%s is a yes", (text) => {
    expect(approvalAnswerIn(text)).toBe("approve");
  });

  it.each([
    "no",
    "No.",
    "no thanks",
    "no thank you",
    "nope",
    "don't",
    "dont",
    "cancel",
    "deny",
    "👎",
    "👎🏿",
  ])("%s is a no", (text) => {
    expect(approvalAnswerIn(text)).toBe("deny");
  });

  // What it must never do is hear a yes in someone saying something else.
  it.each([
    "",
    "   ",
    "yes but make it friday",
    "yes, and can you also book a taxi",
    "no idea",
    "not yes",
    "ok let me think",
    "sure why not ask me tomorrow",
    "do it tomorrow",
    "please",
    "maybe",
    "why",
    "👍 no wait",
    "👍👎",
    "👍👍",
    "❤️",
    "oui",
  ])("%j is not an answer", (text) => {
    expect(approvalAnswerIn(text)).toBeUndefined();
  });
});

describe("what can answer something that cannot be undone", () => {
  it.each([
    "yes",
    "Yes.",
    "yes please",
    "yeah",
    "go ahead",
    "yes do it",
    "go for it",
    "yes approve it",
    "approve",
    "confirm",
    "👍",
    "👍🏽",
  ])("%s plainly says yes", (text) => {
    expect(approvalAnswerIn(text)).toBe("approve");
    expect(isPlainYes(text)).toBe(true);
  });

  // They answer a question about something that can be undone, and nothing past that.
  it.each(["ok", "okay", "OK.", "sure", "Sure!"])(
    "%s is a yes to something small, and only that",
    (text) => {
      expect(approvalAnswerIn(text)).toBe("approve");
      expect(isPlainYes(text)).toBe(false);
    }
  );

  it.each(["no", "thanks", "lol", "maybe", "yes but friday", ""])(
    "%j is not one",
    (text) => {
      expect(isPlainYes(text)).toBe(false);
    }
  );
});

describe("a tapback", () => {
  it("on an approval approves or denies it, and that is all it can do", () => {
    expect(decide()).toEqual({
      action: "answer",
      interactionId: "interaction-1",
      answer: "approve",
    });
    expect(decide({ emoji: "👎" })).toEqual({
      action: "answer",
      interactionId: "interaction-1",
      answer: "deny",
    });
  });

  it("takes a skin tone for the same thumb", () => {
    expect(decide({ emoji: "👍🏽" })).toMatchObject({ answer: "approve" });
    expect(decide({ emoji: "👎🏿" })).toMatchObject({ answer: "deny" });
  });

  it.each(["❤️", "😂", "‼️", "❓", "🎉"])(
    "of %s approves nothing, and stays a signal",
    (emoji) => {
      expect(decide({ emoji }).action).toBe("signal");
    }
  );

  it("on an ordinary reply is a signal", () => {
    expect(decide({ target: onReply })).toEqual({
      action: "signal",
      tag: "like",
    });
  });

  it("on nothing of ours is nothing", () => {
    expect(decide({ target: undefined }).action).toBe("ignore");
  });

  it("from someone who is not this conversation's owner is nothing", () => {
    expect(decide({ senderIsOwner: false }).action).toBe("ignore");
  });

  it("over a transport that proves nothing cannot approve", () => {
    expect(decide({ senderProven: false })).toEqual({
      action: "signal",
      tag: "like",
    });
  });

  it("cannot answer past its window, right up to the edge", () => {
    const at = (age: number) => ({ ...onAsk, sentAt: now - age });
    expect(decide({ target: at(reactionAnswerWindowMs) }).action).toBe(
      "answer"
    );
    expect(decide({ target: at(reactionAnswerWindowMs + 1) }).action).toBe(
      "signal"
    );
  });

  it("taken back answers nothing", () => {
    expect(decide({ op: "remove" })).toEqual({
      action: "signal",
      tag: "removed",
    });
  });

  it("does not read an interaction out of a key that does not name one", () => {
    expect(
      decide({ target: { idempotencyKey: null, sentAt: now - 1 } }).action
    ).toBe("signal");
    expect(
      decide({ target: { idempotencyKey: "disclosure", sentAt: now - 1 } })
        .action
    ).toBe("signal");
  });
});

describe("a reaction as a shortcut (BD4)", () => {
  const card = {
    idempotencyKey: "task:3f2a9c1e-77aa-4c1b-9d2e-0123456789ab:status:card",
    sentAt: now - 60_000,
  };
  const undo = {
    idempotencyKey: "undo:0f8a2c1e-77aa-4c1b-9d2e-0123456789ab",
    sentAt: now - 5000,
  };

  it("asks when to remind them, on our message or theirs, from iMessage's clock or Telegram's nearest", () => {
    for (const emoji of ["⏰", "🔔", "✍️", "😴"]) {
      expect(decide({ emoji, target: onReply, shortcuts: true })).toEqual({
        action: "shortcut",
        shortcut: "remind",
        on: "ours",
      });
    }
    expect(
      decide({
        emoji: "⏰",
        target: undefined,
        theirs: { sentAt: now - 1000 },
        shortcuts: true,
      })
    ).toEqual({ action: "shortcut", shortcut: "remind", on: "theirs" });
  });

  it("offers to watch what eyes land on", () => {
    expect(decide({ emoji: "👀", target: onReply, shortcuts: true })).toEqual({
      action: "shortcut",
      shortcut: "watch",
      on: "ours",
    });
  });

  it("asks to stop a job only on that job's card, under whichever message it is on now", () => {
    expect(decide({ emoji: "❌", target: card, shortcuts: true })).toEqual({
      action: "shortcut",
      shortcut: "stop",
      taskId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
    });
    expect(
      decide({
        emoji: "🛑",
        target: { ...card, idempotencyKey: `${card.idempotencyKey}:2` },
        shortcuts: true,
      })
    ).toMatchObject({ shortcut: "stop" });
    expect(
      decide({ emoji: "❌", target: onReply, shortcuts: true }).action
    ).toBe("signal");
  });

  it("is only a signal where the market has shortcuts off, from a sender nothing proves, or from someone else", () => {
    expect(decide({ emoji: "⏰", target: onReply }).action).toBe("signal");
    expect(
      decide({
        emoji: "⏰",
        target: onReply,
        shortcuts: true,
        senderProven: false,
      }).action
    ).toBe("signal");
    expect(
      decide({
        emoji: "⏰",
        target: onReply,
        shortcuts: true,
        senderIsOwner: false,
      }).action
    ).toBe("ignore");
  });

  it("never turns an approval's question into a shortcut", () => {
    expect(decide({ emoji: "⏰", target: onAsk, shortcuts: true }).action).toBe(
      "signal"
    );
  });

  it("takes a send back with a thumbs down or a cross on its countdown, and nothing else does", () => {
    expect(decide({ emoji: "👎", target: undo })).toEqual({
      action: "undo",
      holdId: "0f8a2c1e-77aa-4c1b-9d2e-0123456789ab",
    });
    expect(decide({ emoji: "❌", target: undo })).toMatchObject({
      action: "undo",
    });
    expect(decide({ emoji: "👍", target: undo }).action).toBe("signal");
    expect(
      decide({ emoji: "👎", target: undo, senderProven: false }).action
    ).toBe("signal");
  });

  it("reads an emoji with its presentation selector as the emoji", () => {
    expect(shortcutOf("✍️")).toBe("remind");
    expect(shortcutOf("✖️")).toBe("stop");
    expect(shortcutOf("🎉")).toBeUndefined();
  });
});
