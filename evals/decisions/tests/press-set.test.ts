/**
 * The press question's labelled set (BA-QUESTION-CAUSE; decisions PJ): 200 presses that commit and
 * 100 that do not, every one a press production's floor leaves to the question, and the question
 * with the button's own context carrying its box and its address. Made-up pages.
 */
import { describe, expect, it } from "vitest";
import { pressQuestion } from "@core/turn/questions";
import { pressSet, reachesTheQuestion } from "../press-set";
import { seedPrompts } from "@tests/helpers/prompts";
import { questionWords } from "@core/ports/llm";

describe("the press question's labelled set", () => {
  it("holds 200 commits and 100 that only move around, each left to the question", () => {
    expect(pressSet.filter((item) => item.yes)).toHaveLength(200);
    expect(pressSet.filter((item) => !item.yes)).toHaveLength(100);
    expect(pressSet.every(reachesTheQuestion)).toBe(true);
  });

  it("leaves out a press the floor reads itself", () => {
    expect(
      reachesTheQuestion({
        label: "Confirm booking",
        near: "Table for 2",
        goesTo: "/r/1/hold",
        page: "A place to eat.",
        yes: true,
      })
    ).toBe(false);
  });

  it("asks with the button's own box and address, each at most 300 characters", () => {
    const asked = pressQuestion(seedPrompts, "Lock it in", "A page.", {
      near: `Table for 2. ${"x".repeat(400)}`,
      goesTo: "/r/88/hold",
    });
    const text = JSON.stringify(questionWords(asked));
    expect(text).toContain("<near>");
    expect(text).toContain("/r/88/hold");
    expect(text).not.toContain("x".repeat(301));
    // The old question, asked without them, is as it was.
    expect(
      JSON.stringify(
        questionWords(pressQuestion(seedPrompts, "Lock it in", "A page."))
      )
    ).not.toContain("<near>");
  });
});
