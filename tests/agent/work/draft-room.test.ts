/**
 * A reply drafted in their voice asks for no thinking, which its 900 tokens were never sized for,
 * and a body cut at that cap never reaches their Drafts (SXS4-6 and SXS4-7, the cold check of step
 * x4). SXS4-1 put the chat reply at reasoning `low`, and the draft writer runs on that route, while
 * the cap counts the thinking (AB4); it never read how its call ended, so half an email was saved
 * as their draft. The model, their mailbox and the draft store are stood in for; the cut body is
 * the acceptance run's own draft to Northwind (11, 2026-11-26), cut short.
 */
import type { ToolContext } from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Gmail from "@agent/lib/google-workspace/gmail";
import type * as Attributes from "@agent/lib/messaging/attributes";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type { CompleteRequest, CompleteResult } from "@core/ports/llm";
import { seedPrompts } from "@tests/helpers/prompts";
import { toolContextFor } from "@tests/helpers/tool-context";

interface World {
  readonly asked: CompleteRequest[];
  /** What the writer's one call answers. */
  reply: Pick<CompleteResult, "text" | "finishReason">;
  /** Each draft put in their mailbox, and each kept here. */
  readonly inMailbox: string[];
  readonly kept: string[];
}
const world = vi.hoisted((): World => ({
  asked: [],
  reply: { text: "", finishReason: "stop" },
  inMailbox: [],
  kept: [],
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      llm: {
        complete: (request: CompleteRequest) => {
          world.asked.push(request);
          return Promise.resolve({
            ...world.reply,
            toolCalls: [],
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          });
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/registry/call", () => ({
  callPrompts: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/work/voice", () => ({
  styleOf: () => Promise.resolve({ state: "none" }),
}));
vi.mock("@agent/lib/work/cards", () => ({
  readInboxCard: () => undefined,
  tickCardRow: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/group-calls", () => ({
  heldAsGroup: () => Promise.resolve(false),
}));
vi.mock("@agent/lib/messaging/trace", () => ({ logFailure: () => undefined }));
vi.mock("@agent/lib/messaging/attributes", async (importOriginal) => ({
  ...(await importOriginal<typeof Attributes>()),
  turnAttributes: () => ({
    conversationId: "conversation-1",
    turnKey: "turn-1",
    market: "us",
    subjectHash: "subject-1",
    channel: "telegram",
    threadTo: undefined,
  }),
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  connectionOwner: () => "user-1",
  withConnectedAccount: () => Promise.reject(new Error("Not in this test.")),
  // Their Gmail is our own grant: no Outlook the connection service holds stands in (OLK27).
  heldConnectionOf: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/google-workspace/gmail", () => ({
  readGmailThread: () =>
    Promise.resolve({
      messages: [
        {
          from: "Northwind Studio <hello@northwind.example>",
          subject: "Website agreement",
          body: "Please find the agreement attached.",
          labels: ["INBOX"],
          messageId: "<agreement@northwind.example>",
        },
      ],
    }),
  draftGmail: (
    _context: Parameters<typeof Gmail.draftGmail>[0],
    payload: Parameters<typeof Gmail.draftGmail>[1]
  ) => {
    world.inMailbox.push(payload.body);
    return Promise.resolve({ draftId: "draft-1", threadId: "thread-1" });
  },
  sendGmail: () => Promise.reject(new Error("Nothing sends here.")),
}));
vi.mock("@db/services/work", () => ({
  latestWorkCard: () => Promise.resolve(undefined),
  saveWorkDraft: (input: { readonly body: string }) => {
    world.kept.push(input.body);
    return Promise.resolve({ id: "kept-1" });
  },
  markWorkDraftSent: () => Promise.resolve(),
  readWorkDrafts: () => Promise.resolve([]),
  unmarkWorkDraftSent: () => Promise.resolve(),
}));

const { draftInTheirVoice } = await import("@agent/lib/work/drafts");

/** A person's own turn: the writer reads only that they are a user, and the rest is stood in for. */
const auth: ToolContext["session"]["auth"] = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "42" },
    market: "us",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "subject-1",
  }),
  initiator: null,
};
const context = toolContextFor({ auth });

/** The acceptance run's ask (11): a short draft to Northwind asking for the contract's changes. */
const ask = {
  provider: "google",
  threadId: "thread-1",
  says: "Ask Northwind for the agreement changes: shorter notice, no early termination fee, and the code and design files handed over. Firm but friendly, under 150 words.",
  save: true,
  withoutStyle: true,
} as const;

beforeEach(() => {
  world.asked.length = 0;
  world.inMailbox.length = 0;
  world.kept.length = 0;
});

describe("a reply drafted in their voice (SXS4-6, SXS4-7)", () => {
  it("is written with no thinking, in the room it was sized for", async () => {
    world.reply = {
      text: "Hi Northwind team,\n\nThanks for sending the agreement. Before signing, I'd like a 45-day notice on each side.\n\nBest,\nSam",
      finishReason: "stop",
    };
    const outcome = await draftInTheirVoice(context, ask);
    expect(world.asked).toHaveLength(1);
    expect(world.asked[0]).toMatchObject({
      route: "reply",
      reasoning: "none",
      maxOutputTokens: 900,
    });
    expect(outcome).toMatchObject({ drafted: true });
    expect(world.kept).toHaveLength(1);
    expect(world.kept[0]).toContain("45-day notice on each side");
  });

  it("never saves a body cut at its cap, in their mailbox or here", async () => {
    world.reply = {
      text: "Hi Northwind team,\n\nThanks for sending the agreement. Before signing, I'd like to request a few changes:\n• Shorter termination notice and no early termination fee.\n• Ownership of the website code and",
      finishReason: "length",
    };
    await expect(draftInTheirVoice(context, ask)).rejects.toThrow(
      "nothing was drafted or saved"
    );
    expect(world.inMailbox).toEqual([]);
    expect(world.kept).toEqual([]);
  });
});
