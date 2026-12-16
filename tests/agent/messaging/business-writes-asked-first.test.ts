/**
 * The business round's asked writes under `v0.29.1`'s approval rules (B2BM3). Each is irreversible
 * in the tools table, so the bound, dated answer (LPA1, LPA3: `tests/control-plane/unbound-answers
 * .test.ts` walks the table) is the only yes that grants it, and the root agent's policy refuses it
 * while a question of ours to the person is open (LPA4). Taking either out fails here: a write the
 * table calls anything else, or a policy that lets it run beside an open question.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import {
  askedFirst,
  noteCallAsked,
  noteQuestionOpened,
} from "@agent/lib/messaging/asked-first";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const askedWrites = [
  "crm-update",
  "crm-create-contact",
  "slack-post",
  "teams-post",
  "marketing-email-draft",
  "app-do",
] as const;

let count = 0;

function aTurn() {
  count += 1;
  const turnKey = `turn-business-${String(count)}`;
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

describe("the business round's asked writes (B2BM3)", () => {
  it.each(askedWrites)(
    "%s is irreversible in the table, so only its own bound answer grants it",
    (tool) => {
      expect(toolEntryOf(controlPlane, tool)?.effectClass).toBe("irreversible");
    }
  );

  it.each(askedWrites)(
    "%s is refused in a step that also asked them a question",
    (tool) => {
      const { turnKey, policy } = aTurn();
      noteCallAsked({
        turnKey,
        callId: "q",
        toolName: "ask_question",
        runId: "r",
      });
      noteCallAsked({ turnKey, callId: "w", toolName: tool, runId: "r" });
      expect(policy(tool, "w")).toEqual(
        expect.objectContaining({ type: "denied" })
      );
    }
  );

  it.each(askedWrites)(
    "%s is refused while a question the session opened waits on them",
    (tool) => {
      const { turnKey, policy } = aTurn();
      noteQuestionOpened(turnKey, "interaction-1");
      noteCallAsked({ turnKey, callId: "w", toolName: tool, runId: "r2" });
      expect(policy(tool, "w")).toEqual(
        expect.objectContaining({ type: "denied" })
      );
    }
  );

  it.each(askedWrites)(
    "%s goes on to its own question when nothing of ours is open",
    (tool) => {
      const { turnKey, policy } = aTurn();
      noteCallAsked({ turnKey, callId: "w", toolName: tool, runId: "r" });
      expect(policy(tool, "w")).toBeUndefined();
    }
  );
});
