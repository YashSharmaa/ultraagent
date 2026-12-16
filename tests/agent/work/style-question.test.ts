/**
 * Our own question before a first draft in their voice (W-13; WT16): with no style note kept, the
 * draft tools draft nothing and ask whether they may learn how they write, and that result brings
 * style-note-learn back by name, so the turn that answers holds it on its list and a bare yes runs
 * it (the founder's rule, F88). Every tool that passes the question on passes the tool on too.
 */
import { describe, expect, it, vi } from "vitest";
import { bringsBackSchema, broughtBackBy } from "@core/turn/deferred-tools";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("@agent/lib/work/voice", () => ({
  styleOf: () => Promise.resolve({ state: "none" }),
}));

const { mailDraftReply } = await import("@agent/tools/triage");

const auth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
};

describe("the question before a first draft in their voice", () => {
  it("drafts nothing, asks, and brings style-note-learn back for the answer", async () => {
    const result = await mailDraftReply.execute(
      {
        provider: "google",
        inboxRow: 2,
        says: "Thursday 3pm works.",
        save: true,
        withoutStyle: false,
      },
      toolContextFor({ auth, toolName: "mail-draft-reply" })
    );
    expect(result).toMatchObject({ drafted: false });
    expect(JSON.stringify(result)).toContain("learn how they write");
    const read = bringsBackSchema.parse(result);
    expect(broughtBackBy("mail-draft-reply", read.brings_back)).toEqual([
      "style-note-learn",
    ]);
  });
});
