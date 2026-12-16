/**
 * A reply held for its rerun is delivered or apologised for, never lost (TKA4, known issue C8).
 * The names check's own time (700 ms) running out holds a chat reply for one rerun, and the turn
 * counts it as delivered, since the rerun is on its way. Before, anything that kept the rerun from
 * starting (a row that could not be read, a continuation that threw, or one eve would not take) was
 * logged and nothing more: the person never heard back. Now the row is read once more, and a rerun
 * that cannot start gets the turn's one plain line. The held words themselves never go. The row,
 * the apology and the ledger's store are the boundaries faked. Made-up turns.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EveContinueSinks } from "eve/channels";
import type { apologize } from "@agent/lib/messaging/outbound";
import type { readConversationTurn } from "@db/services/messaging";
import { hookContextFor } from "@tests/helpers/hook-context";

const seen = vi.hoisted(() => ({
  apologized: vi.fn<typeof apologize>(() => Promise.resolve()),
  row: vi.fn<typeof readConversationTurn>(),
  tags: new Array<[string, string]>(),
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  readConversationTurn: seen.row,
}));
vi.mock("@agent/lib/messaging/outbound", () => ({
  apologize: seen.apologized,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  recordTag: (_key: string, tag: string, value: string) => {
    seen.tags.push([tag, value]);
  },
}));
// The ledger's store, which the door writes the rerun's digests to first (PRG253, PRG257).
vi.mock("@db/services/session-words", () => ({
  recordSessionDigests: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));
// The deployed seeds, as a registry that cannot be read gives them (PRG47).
vi.mock("@agent/lib/registry/call", async () => {
  const { seedPrompts } = await import("@tests/helpers/prompts");
  return { promptsFor: () => Promise.resolve(seedPrompts) };
});

const { default: replyCheckHook } = await import("@agent/hooks/reply-check");
const { messagingAuth } = await import("@agent/lib/messaging/attributes");

const auth = {
  current: messagingAuth({
    userId: "u",
    channel: "simulator",
    conversationId: "conversation-1",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "dev",
    route: "chat",
    turnKey: "turn-held",
    inboundId: 7n,
    subjectHash: "abcdefabcdefabcd",
  }),
  initiator: null,
};

/** A held reply's row, as the turn's own tags keep it. */
function heldRow(
  tags: Record<string, string> = { reply_held: "names_unsaid" }
) {
  // SAFETY: the hook reads the row's tags alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The field the hook reads.
  return { tags } as never;
}

const completed = {
  data: { outcome: "completed", turnId: "turn-1" },
  scope: { turnId: "turn-1" },
  type: "turn.settled",
} as const;

function settle(continueTurn: EveContinueSinks["continue"]) {
  return replyCheckHook.events["turn.settled"]?.(
    completed,
    hookContextFor({ auth, continueTurn })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  seen.tags.length = 0;
  seen.row.mockReset();
  seen.row.mockResolvedValue(heldRow());
});

describe("a reply held for its rerun (TKA4)", () => {
  it("runs again once, and says nothing more", async () => {
    const continued: unknown[] = [];
    await settle((message) => {
      continued.push(message);
      return { queued: true };
    });
    expect(continued).toHaveLength(1);
    expect(seen.tags).toEqual([["reply_rerun", "1"]]);
    expect(seen.apologized).not.toHaveBeenCalled();
  });

  it("a rerun that cannot start gets the turn's plain line (was silence)", async () => {
    await settle(() => {
      throw new Error("The handler had settled.");
    });
    expect(seen.apologized).toHaveBeenCalledTimes(1);
    expect(seen.apologized.mock.calls[0]?.[1]).toBe("turn_failed");
  });

  it("a rerun eve would not take gets the turn's plain line (was silence)", async () => {
    await settle(() => ({ queued: false, reason: "auth-conflict" }));
    expect(seen.apologized).toHaveBeenCalledTimes(1);
  });

  it("a row that could not be read once is read again, and the rerun goes (was lost)", async () => {
    seen.row
      .mockRejectedValueOnce(new Error("Connection reset."))
      .mockResolvedValueOnce(heldRow());
    const continued: unknown[] = [];
    await settle((message) => {
      continued.push(message);
      return { queued: true };
    });
    expect(continued).toHaveLength(1);
    expect(seen.apologized).not.toHaveBeenCalled();
  });

  it("a reply not held, or already run again, is left alone", async () => {
    seen.row.mockResolvedValue(heldRow({}));
    const continued: unknown[] = [];
    const continueTurn: EveContinueSinks["continue"] = (message) => {
      continued.push(message);
      return { queued: true };
    };
    await settle(continueTurn);
    seen.row.mockResolvedValue(
      heldRow({ reply_held: "names_unsaid", reply_rerun: "1" })
    );
    await settle(continueTurn);
    expect(continued).toHaveLength(0);
    expect(seen.apologized).not.toHaveBeenCalled();
  });
});
