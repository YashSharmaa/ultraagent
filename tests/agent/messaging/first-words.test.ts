/**
 * What of a stranger's first message may wait on the way in to be answered once they are in
 * (SXS2-8): their own typed words, cut at a word, and nothing a guard would hold, nothing attached,
 * forwarded or shared, and no command. Made-up words, a test card number and a made-up code.
 */
import { describe, expect, it, vi } from "vitest";
import type { InboundMessage } from "@core/ports/channel";
import { firstWords } from "@config/settings";
import type { acceptInboundMessage } from "@agent/lib/messaging/inbound";

vi.mock("@db", () => ({ db: {} }));

const { answerFirstWords, forgetFirstWords, keepFirstWordsOf, waitingWordsOf } =
  await import("@agent/lib/messaging/first-words");

const conversation = { channel: "telegram" as const, conversationId: "77" };

function first(
  text: string,
  rest: Partial<InboundMessage> = {}
): InboundMessage {
  return {
    type: "message.in",
    eventId: "e1",
    occurredAt: "2026-11-26T07:49:38.000Z",
    conversation,
    message: { conversation, messageId: "1" },
    senderId: "77",
    transport: "telegram",
    text,
    attachments: [],
    ...rest,
  };
}

describe("what of a first message waits (SXS2-8)", () => {
  it("keeps their own words, as they wrote them", () => {
    expect(
      waitingWordsOf(
        first("  Hi! I'm new here. Who are you and what can you help me with? ")
      )
    ).toBe("Hi! I'm new here. Who are you and what can you help me with?");
  });

  it("cuts a long one at a word, within the most it keeps", () => {
    const long = "plan my week ".repeat(200);
    const kept = waitingWordsOf(first(long)) ?? "";
    expect(kept.length).toBeLessThanOrEqual(firstWords.mostChars);
    expect(kept.endsWith("week")).toBe(true);
  });

  it("keeps nothing of a command, a card, a code, a file, a forward or a shared item", () => {
    for (const message of [
      first("/start go_K7QF2M"),
      first("my card is 4111 1111 1111 1111, book it"),
      first("my OTP is 482913, log me in"),
      first("", {
        attachments: [
          { kind: "image", reference: "r1", mediaType: "image/jpeg" },
        ],
      }),
      first("look at this", {
        attachments: [
          { kind: "image", reference: "r1", mediaType: "image/jpeg" },
        ],
      }),
      first("book me a table", { forwarded: true }),
      first("", { shared: { kind: "location", latitude: 1, longitude: 2 } }),
      first("   "),
    ]) {
      expect(waitingWordsOf(message)).toBeUndefined();
    }
  });
});

describe("how long a first message waits (SXS3-4)", () => {
  /** What a turn was handed of a first message, as the door hands one on once they are in. */
  async function answered(subject: string) {
    const taken: string[] = [];
    const accept: typeof acceptInboundMessage = async (input) => {
      taken.push(input.message.text);
      return undefined;
    };
    await answerFirstWords({
      // SAFETY: the door only goes on to the turn, and the fake turn above reads none of it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read by the fake turn.
      door: {} as never,
      event: first("2001"),
      subject,
      sender: () => {
        throw new Error("The fake turn sends nothing.");
      },
      accept,
    });
    return taken;
  }

  it("forgets the words at keptMs whatever else happens, with no later stranger or read to sweep them", async () => {
    // The step's cold check: someone who sent a first message and never tapped Agree kept it in
    // the process's memory until a restart, or until 2,000 later strangers came. Made-up words.
    vi.useFakeTimers();
    try {
      const sentAt = Date.now();
      keepFirstWordsOf({
        channel: "telegram",
        subject: "visa",
        message: first(
          "I have my visa interview on Friday. What should I bring?"
        ),
      });
      // One timer ends them, and it is the only one.
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(firstWords.keptMs);
      expect(vi.getTimerCount()).toBe(0);
      // With the clock set back inside their hour, only words gone from memory, and not words
      // merely past their time, keep them from a turn.
      vi.setSystemTime(sentAt);
      expect(await answered("visa")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the timer with the words when they go before then, and still hands on words that wait", async () => {
    vi.useFakeTimers();
    try {
      keepFirstWordsOf({
        channel: "telegram",
        subject: "stop",
        message: first("Can you plan my week?"),
      });
      forgetFirstWords("telegram", "stop");
      expect(vi.getTimerCount()).toBe(0);
      keepFirstWordsOf({
        channel: "telegram",
        subject: "in",
        message: first("Who are you and what can you help me with?"),
      });
      vi.advanceTimersByTime(firstWords.keptMs - 1);
      expect(await answered("in")).toEqual([
        "Who are you and what can you help me with?",
      ]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
