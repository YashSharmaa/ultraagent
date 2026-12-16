/**
 * Batch 1's end (registry design 5.1, decision PRG81): a quick question's words are
 * `RegisteredText` by type, so one worded in code as a string does not compile. Each
 * `@ts-expect-error` below fails `tsc` the day a plain string fits again, and the view's own
 * question is what fits instead.
 */
import { describe, expect, it } from "vitest";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { isRegistered } from "@core/ports/registered-text";
import { questionWords } from "@core/ports/llm";
import type { DecideOption, DecideQuestion } from "@core/ports/llm";
import { seedPrompts } from "@tests/helpers/prompts";

describe("a quick question's words", () => {
  it("do not compile as plain strings, in any field a model reads", () => {
    const refused: unknown[] = [
      // @ts-expect-error A prompt written in code is not registered text.
      { id: "x", kind: "predicate", prompt: "Is it?" } satisfies DecideQuestion,
      {
        id: "x",
        kind: "predicate",
        prompt: seedPrompts.question("question/quick.stop").prompt,
        // @ts-expect-error What a yes means, written in code, is not registered text.
        whenTrue: "Yes.",
      } satisfies DecideQuestion,
      {
        id: "x",
        kind: "predicate",
        prompt: seedPrompts.question("question/quick.stop").prompt,
        // @ts-expect-error What a no means, written in code, is not registered text.
        whenFalse: "No.",
      } satisfies DecideQuestion,
      // @ts-expect-error An option's words written in code are not registered text.
      { value: "a", description: "An option." } satisfies DecideOption,
      {
        id: "x",
        kind: "score",
        prompt: seedPrompts.question("question/quick.stop").prompt,
        // @ts-expect-error A level written in code is not registered text.
        levels: ["Low", "High"],
      } satisfies DecideQuestion,
    ];
    expect(refused).toHaveLength(5);
  });

  it("are the view's registered text, which the wire reads word for word", () => {
    const question = asDecideQuestion(
      seedPrompts.question("question/quick.stop")
    );
    expect(isRegistered(question.prompt)).toBe(true);
    const words = questionWords(question);
    expect(words.prompt).toBe(question.prompt.text);
    expect(words.prompt).toBe(
      seedPrompts.artifact("question/quick.stop").words.body
    );
  });

  it("read as their own words wherever they are turned to a string or JSON", () => {
    const { prompt } = asDecideQuestion(
      seedPrompts.question("question/quick.stop")
    );
    // Never "[object Object]" or `{}`: a fake or a log that serialises a request reads the words.
    expect(String(prompt)).toBe(prompt.text);
    expect(JSON.stringify({ prompt })).toBe(
      JSON.stringify({ prompt: prompt.text })
    );
    // And what comes back is a plain string, which no question's field takes.
    expect(isRegistered(String(prompt))).toBe(false);
  });
});
