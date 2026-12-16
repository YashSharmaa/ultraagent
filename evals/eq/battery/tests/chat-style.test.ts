/**
 * The chat-style layer for Claude models (KC10), at $0: the reply Opus 5.5 sent on the model test
 * of 2026-11-14 with its planning note as a bubble, and made-up replies around it. The vendor's note
 * itself is proven on the wire in `adapters/llm/openrouter/tests/style.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { planningNote, voiceTrims } from "@core/turn/eq/voice";

const plain = {
  mode: "plain" as const,
  stock: true,
  opens: true,
  closes: true,
  asked: true,
  referral: () => false,
};

describe("a planning note sent as a bubble", () => {
  it("is taken out of the reply, and the answer around it stays", () => {
    const voiced = voiceTrims(
      "Need current facts; search.\nThe market closes at 4 pm today.",
      plain
    );
    expect(voiced.text).toBe("The market closes at 4 pm today.");
    expect(voiced.trims).toEqual(["leak"]);
  });

  it("reads the shapes a model writes to itself, and not a person's ordinary words", () => {
    for (const note of [
      "need current facts; search.",
      "need latest score: search",
      "i need the hours; look it up.",
      "next: fetch the page.",
    ]) {
      expect({ note, reads: planningNote.test(note) }).toEqual({
        note,
        reads: true,
      });
    }
    for (const line of [
      "you need a visa: check the embassy's page.",
      "need anything else?",
      "i searched and the shop opens at 9.",
      "worth a check with your doctor.",
      "let me know if you want the link.",
    ]) {
      expect({ line, reads: planningNote.test(line) }).toEqual({
        line,
        reads: false,
      });
    }
  });
});
