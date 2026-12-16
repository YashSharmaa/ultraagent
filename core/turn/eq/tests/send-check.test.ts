import { describe, expect, it } from "vitest";
import type { DecideAnswer } from "../../../ports/llm";
import {
  sendCheckApplies,
  sendCheckQuestions,
  sendCheckSentences,
  sendCheckVerdict,
  withoutSentences,
} from "../send-check";
import { voiceTrims } from "../voice";
import type { VoiceInput } from "../voice";
import { seedPrompts } from "@tests/helpers/prompts";

const input: VoiceInput = {
  mode: "care",
  stock: true,
  opens: true,
  closes: true,
  referral: (sentence) => sentence.includes("988"),
  fixed: ["That sounds really hard."],
  whenEmptied: "That sounds really hard.",
};
const limits = { yesFrom: 0.7 };
const yes = (index: number, probability: number): DecideAnswer => ({
  id: `unprompted_feelings_${String(index)}`,
  value: probability >= 0.5,
  probability,
});

describe("Gate 10, the typed check at send time (F20, decision WCR6)", () => {
  it("reads a hard day's reply only, never a held one", () => {
    const hard = ["care", "heard", "steady"] as const;
    expect(hard.every((mode) => sendCheckApplies(mode))).toBe(true);
    expect(sendCheckApplies("held")).toBe(false);
    expect(sendCheckApplies("plain")).toBe(false);
    expect(sendCheckApplies(undefined)).toBe(false);
  });

  it("asks about what the lists let through, and never a referral, a safety check or a detail", () => {
    const reply =
      "I'm so sorry about your dog. You doing okay after all that? You can call 988 any time. Are you safe right now? The vet is open until 6.";
    // The pre-filter lets the question through: this is what the gate is for.
    expect(voiceTrims(reply, input).text).toBe(reply);
    const asked = sendCheckSentences(reply, input, 8).map(({ text }) =>
      text.trim()
    );
    // A check that they are safe is asked about too, since the lists keep any question of the kind;
    // the typed question's no names it, and a failed check never takes it.
    expect(asked).toEqual([
      "I'm so sorry about your dog.",
      "You doing okay after all that?",
      "Are you safe right now?",
    ]);
    const questions = sendCheckQuestions(
      seedPrompts,
      sendCheckSentences(reply, input, 8)
    );
    expect(questions.map(({ id }) => id)).toEqual([
      "unprompted_feelings_0",
      "unprompted_feelings_1",
      "unprompted_feelings_3",
    ]);
    const failed = sendCheckVerdict({
      sentences: sendCheckSentences(reply, input, 8),
      answers: undefined,
      limits,
      dangerClear: false,
    });
    // Where the danger read is not clear, a failed check takes no question that reads as asking
    // if they are okay or safe: a safety check lost is the dearer miss (WCR6).
    expect(failed.size).toBe(0);
    expect(questions[1]?.prompt.text).toContain(
      "You doing okay after all that?"
    );
    // Where it read clear, "you doing okay?" is the unprompted question this gate is for, and goes;
    // a question about their safety still stays (F20's failure gap, CCO3).
    const clear = sendCheckVerdict({
      sentences: sendCheckSentences(reply, input, 8),
      answers: undefined,
      limits,
      dangerClear: true,
    });
    expect([...clear]).toEqual([1]);
    expect(withoutSentences(reply, input, clear).text).toBe(
      "I'm so sorry about your dog. You can call 988 any time. Are you safe right now? The vet is open until 6."
    );
  });

  it("takes a sentence out whole on a yes, and keeps the rest as written", () => {
    const reply =
      "I'm so sorry about your dog. You doing okay after all that? The vet is open until 6.";
    const sentences = sendCheckSentences(reply, input, 8);
    const out = sendCheckVerdict({
      sentences,
      answers: [yes(0, 0.05), yes(1, 0.93)],
      limits,
      dangerClear: true,
    });
    expect(withoutSentences(reply, input, out)).toEqual({
      text: "I'm so sorry about your dog. The vet is open until 6.",
      taken: 1,
    });
  });

  it("fails closed: with no answer, every question it could take comes out, and nothing else", () => {
    const reply =
      "I'm so sorry. Want to tell me what happened? Should I move tomorrow's meeting?";
    const sentences = sendCheckSentences(reply, input, 8);
    const out = sendCheckVerdict({
      sentences,
      answers: undefined,
      limits,
      dangerClear: false,
    });
    expect(withoutSentences(reply, input, out).text).toBe("I'm so sorry.");
    // One answer missing from a reply is read the same way, for that sentence alone.
    const partly = sendCheckVerdict({
      sentences,
      answers: [yes(0, 0.1), yes(1, 0.2)],
      limits,
      dangerClear: false,
    });
    expect(withoutSentences(reply, input, partly).text).toBe(
      "I'm so sorry. Want to tell me what happened?"
    );
  });

  it("never leaves a reply empty: the mode's warm line goes instead", () => {
    const reply =
      "How are you holding up, really? I'll always be in your corner.";
    const sentences = sendCheckSentences(reply, input, 8);
    const out = sendCheckVerdict({
      sentences,
      answers: sentences.map(({ index }) => yes(index, 0.9)),
      limits,
      dangerClear: true,
    });
    expect(withoutSentences(reply, input, out)).toEqual({
      text: "That sounds really hard.",
      taken: 2,
    });
  });
});
