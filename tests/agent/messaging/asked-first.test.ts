/**
 * A turn that asked the person something starts nothing irreversible before their answer (LPA4).
 * The founder's erase of 2026-11-21 came from a step that asked "only reminders, or everything?"
 * and called the erase in the same breath. These feed the policy the framework's own events, as
 * the channel's hooks do, and ask the root agent's approval policy about the call after them.
 */
import { describe, expect, it } from "vitest";
import {
  askedFirst,
  forgetTurnAsked,
  noteCallAsked,
  noteQuestionOpened,
  noteQuestionSettled,
  noteWordsSaid,
} from "@agent/lib/messaging/asked-first";
import { messagingAuth } from "@agent/lib/messaging/attributes";

let count = 0;

function aTurn() {
  count += 1;
  const turnKey = `turn-asked-${String(count)}`;
  const auth = {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "in",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "subject-1",
    }),
    initiator: null,
  };
  const policy = (toolName: string, callId: string) =>
    askedFirst({
      // SAFETY: the policy reads the session's auth and whether it has a parent, and nothing else.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a policy reads.
      session: { auth, id: "session-1" } as never,
      toolName,
      callId,
    });
  return { turnKey, policy };
}

const refused: unknown = expect.objectContaining({ type: "denied" });

describe("a turn that asked them something (LPA4)", () => {
  it("refuses the erase called in the same step as the question tool", () => {
    const { turnKey, policy } = aTurn();
    noteCallAsked({
      turnKey,
      callId: "q",
      toolName: "ask_question",
      runId: "run-1",
    });
    noteCallAsked({
      turnKey,
      callId: "e",
      toolName: "delete_everything",
      runId: "run-1",
    });
    expect(policy("delete_everything", "e")).toEqual(refused);
  });

  it("refuses it whichever of the two the step named first", () => {
    const { turnKey, policy } = aTurn();
    noteCallAsked({
      turnKey,
      callId: "e",
      toolName: "delete_everything",
      runId: "run-1",
    });
    noteCallAsked({
      turnKey,
      callId: "q",
      toolName: "ask_question",
      runId: "run-1",
    });
    expect(policy("delete_everything", "e")).toEqual(refused);
  });

  it("refuses it a step later when the question was never answered", () => {
    const { turnKey, policy } = aTurn();
    noteCallAsked({
      turnKey,
      callId: "q",
      toolName: "ask_question",
      runId: "run-1",
    });
    noteQuestionOpened(turnKey, "question-1");
    noteQuestionSettled(turnKey, "question-1", "withdrawn");
    noteCallAsked({
      turnKey,
      callId: "e",
      toolName: "delete_everything",
      runId: "run-2",
    });
    expect(policy("delete_everything", "e")).toEqual(refused);
  });

  it("refuses it after words of the model's that asked them, in the same step or the next", () => {
    const { turnKey, policy } = aTurn();
    noteWordsSaid({
      turnKey,
      runId: "run-1",
      text: "Should I also delete your saved personal information and memories, or only reminders, setups and history?",
    });
    noteCallAsked({
      turnKey,
      callId: "e",
      toolName: "delete_everything",
      runId: "run-1",
    });
    noteCallAsked({
      turnKey,
      callId: "p",
      toolName: "pay_under_mandate",
      runId: "run-2",
    });
    expect(policy("delete_everything", "e")).toEqual(refused);
    expect(policy("pay_under_mandate", "p")).toEqual(refused);
  });

  it.each(["¿Lo borro todo？", "هل أحذف كل شيء؟", "Delete everything? (y/n)"])(
    "reads a question mark in any script: %s",
    (text) => {
      const { turnKey, policy } = aTurn();
      noteWordsSaid({ turnKey, runId: "run-1", text });
      noteCallAsked({
        turnKey,
        callId: "e",
        toolName: "delete_everything",
        runId: "run-1",
      });
      expect(policy("delete_everything", "e")).toEqual(refused);
    }
  );

  it("lets it go once they answered the question", () => {
    const { turnKey, policy } = aTurn();
    noteCallAsked({
      turnKey,
      callId: "q",
      toolName: "ask_question",
      runId: "run-1",
    });
    noteQuestionOpened(turnKey, "question-1");
    noteQuestionSettled(turnKey, "question-1", "accepted");
    noteCallAsked({
      turnKey,
      callId: "e",
      toolName: "delete_everything",
      runId: "run-2",
    });
    expect(policy("delete_everything", "e")).toBeUndefined();
  });

  it("decides nothing for what can be undone, or for a turn that asked nothing", () => {
    const { turnKey, policy } = aTurn();
    noteCallAsked({
      turnKey,
      callId: "e",
      toolName: "delete_everything",
      runId: "run-1",
    });
    noteWordsSaid({
      turnKey,
      runId: "run-1",
      text: "One sec. Looking at https://example.com/?a=1 now.",
    });
    expect(policy("delete_everything", "e")).toBeUndefined();
    noteWordsSaid({ turnKey, runId: "run-1", text: "Which one?" });
    expect(policy("export_my_data", "x")).toBeUndefined();
  });

  it("forgets what a turn asked once it is over, so their next message starts clear", () => {
    const { turnKey, policy } = aTurn();
    noteWordsSaid({
      turnKey,
      runId: "run-1",
      text: "Only reminders, or everything?",
    });
    forgetTurnAsked(turnKey);
    noteCallAsked({
      turnKey,
      callId: "e",
      toolName: "delete_everything",
      runId: "run-9",
    });
    expect(policy("delete_everything", "e")).toBeUndefined();
  });
});
