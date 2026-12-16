/**
 * A tool's own line that did not reach them is no answer (PX15, the cold check of 4 December
 * 2026): `sayIn` notes a line as the turn's own message only once the channel took it or holds it
 * for a provider's wait, so a refused send (a failed channel, a paused or held chat) leaves the
 * turn unanswered and the honest line still goes, once.
 */
import { describe, expect, it, vi } from "vitest";

interface Seen {
  result: "landed" | "deferred" | "refused";
  noted: { readonly turnKey: string; readonly text: string }[];
}
const seen = vi.hoisted((): Seen => ({ result: "landed", noted: [] }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async () => seen.result,
}));
vi.mock("@agent/lib/messaging/one-reply", async (original) => ({
  ...(await original<object>()),
  noteOwnWords: async (turnKey: string, _tool: string, text: string) => {
    seen.noted.push({ turnKey, text });
  },
}));

const { sayIn } = await import("@agent/lib/circles/reach");

const chat = {
  conversationId: "c-made-up",
  conversation: { channel: "telegram", conversationId: "1" },
  market: "dev",
  subjectHash: "s-made-up",
} as const;

describe("a tool's own line that never reached them (PX15)", () => {
  it("is not noted as the turn's own message where the send was refused, and is where it went or waits", async () => {
    seen.result = "refused";
    expect(
      await sayIn(chat, "people-send:call-r", "Sent to dhruv.", {
        turnKey: "turn-r",
      })
    ).toBe("refused");
    expect(seen.noted).toEqual([]);
    seen.result = "deferred";
    await sayIn(chat, "people-send:call-d", "Sent to dhruv.", {
      turnKey: "turn-d",
    });
    seen.result = "landed";
    await sayIn(chat, "people-send:call-l", "Sent to dhruv.", {
      turnKey: "turn-l",
    });
    expect(seen.noted.map((each) => each.turnKey)).toEqual([
      "turn-d",
      "turn-l",
    ]);
  });
});
