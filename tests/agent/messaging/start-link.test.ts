/**
 * "/start" never stays in their chat as their words (decision SXSY4-4). The acceptance run 15
 * (2026-11-26): the code page's "Send the code in Telegram" button opened their chat with the bot,
 * which sent `/start LINK-062530` for them, and the chat showed "/start" as the person's message
 * twice, which reads as starting over. Once read, a code that came by the start link is taken back
 * from the chat where the channel lets a bot take back what a person sent; a code they typed
 * themselves, a bare start and a message with no id are left as they are. Made-up codes.
 */
import { describe, expect, it, vi } from "vitest";
import type { ConversationRef, MessageRef } from "@core/ports/channel";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
}));

const { takeBackStartLink } = await import("@agent/lib/messaging/link-codes");

const conversation: ConversationRef = {
  channel: "telegram",
  conversationId: "5550793",
};
const ctl = { market: "in", signal: new AbortController().signal };

/** A channel that writes down every message it was asked to take back. */
function aChannel(refuses = false) {
  const taken: MessageRef[] = [];
  return {
    taken,
    channel: {
      unsend: (message: MessageRef) => {
        taken.push(message);
        return refuses
          ? Promise.reject(new Error("Telegram would not delete this message"))
          : Promise.resolve({ mode: "native" as const });
      },
    },
  };
}

describe('"/start" is taken back once the code it carried is read (SXSY4-4)', () => {
  it("takes back run 15's own start link message, by its id in that chat", () => {
    const { taken, channel } = aChannel();
    takeBackStartLink({
      channel,
      conversation,
      words: "/start LINK-062530",
      messageId: "4211",
      ctl,
    });
    expect(taken).toEqual([{ conversation, messageId: "4211" }]);
  });

  it("takes back the bot-addressed form too", () => {
    const { taken, channel } = aChannel();
    takeBackStartLink({
      channel,
      conversation,
      words: "/start@assistant_test_bot LINK-417208",
      messageId: "4212",
      ctl,
    });
    expect(taken).toHaveLength(1);
  });

  it("leaves a code they typed, a bare start, and a message with no id", () => {
    const { taken, channel } = aChannel();
    for (const words of [
      "LINK 062 530",
      "LINK-062530",
      "/start",
      "/start hi",
    ]) {
      takeBackStartLink({
        channel,
        conversation,
        words,
        messageId: "4213",
        ctl,
      });
    }
    takeBackStartLink({
      channel,
      conversation,
      words: "/start LINK-062530",
      messageId: undefined,
      ctl,
    });
    takeBackStartLink({
      channel,
      conversation,
      words: "/start LINK-062530",
      messageId: null,
      ctl,
    });
    expect(taken).toEqual([]);
  });

  it("never throws where the channel will not take it back", async () => {
    const { taken, channel } = aChannel(true);
    expect(() => {
      takeBackStartLink({
        channel,
        conversation,
        words: "/start LINK-062530",
        messageId: "4214",
        ctl,
      });
    }).not.toThrow();
    await Promise.resolve();
    expect(taken).toHaveLength(1);
  });
});
