/**
 * The words step C2 of the acceptance run's second round put in the registry (SXS2-C2-12 to C2-14),
 * read as a turn reads them, from the deployed seeds: the founders' answer to "which AI model are
 * you?" word for word (decision F7), what a scan's note says of a misread figure, and the line
 * that says their own AI apps can hand errands over, with the address it is given.
 */
import { describe, expect, it } from "vitest";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { questionWords } from "@core/ports/llm";
import { seedPrompts } from "@tests/helpers/prompts";

describe("the registry's words for step C2 (SXS2-C2-12 to C2-14)", () => {
  it("answers which AI model in the founders' approved words, naming no company (F7)", () => {
    const { text } = seedPrompts.text("note/identity.model");
    expect(text).toContain(
      '"I use a few AI models and pick the right one for each job. I don\'t name the companies behind them. Your messages are never used to train them."'
    );
    expect(text).not.toMatch(/openai|anthropic|google|gpt|claude|gemini/iu);
  });

  // Its cold check: the floor once heard "which model do you recommend for a laptop?", and the
  // note told the model as a fact that they had asked which AI is behind it.
  it("never says as a fact that they asked, and leaves a question about another thing's model alone", () => {
    const { text } = seedPrompts.text("note/identity.model");
    expect(text).not.toMatch(/^They asked/u);
    expect(text).toContain(
      "Where their message asks which AI model or company is behind you"
    );
    expect(text).toContain(
      "A question about the model or maker of anything else"
    );
  });

  it("asks whether a routine only looks about its steps alone, and says a routine that runs with reads alone back as one (SXS2-C2-10's cold check)", () => {
    const question = asDecideQuestion(
      seedPrompts.question("question/taint.only-looks")
    );
    expect(question.id).toBe("only_looks_and_tells");
    const words = questionWords(question);
    if (words.kind !== "predicate") throw new Error("Not a yes or no.");
    expect(words.prompt).toContain("`steps`");
    expect(words.whenFalse).toMatch(/sends/u);
    expect(words.whenFalse).toContain("even something of their own");
    const { text } = seedPrompts.text("note/schedules.reads-only");
    expect(text).toContain(
      "it can send, share, pay for or change nothing, and messages nobody else"
    );
  });

  it("settles a misread figure from the document's own sums, and asks only where they cannot", () => {
    const photo = seedPrompts.text("note/media.scan-misread", {
      source: "the photo",
    }).text;
    const page = seedPrompts.text("note/media.scan-misread", {
      source: "a page",
    }).text;
    expect(photo).toContain("Where its words and the photo disagree");
    expect(page).toContain("Where its words and a page disagree");
    for (const words of [photo, page]) {
      expect(words).toContain("settle it from the document's own sums");
      expect(words).toContain(
        "Never ask about a figure your answer does not use."
      );
    }
  });

  it("says their own AI apps can hand errands over at the address it is given", () => {
    const { text } = seedPrompts.text("note/abilities.agent-apps", {
      address: "https://app.example/mcp",
    });
    expect(text).toContain("https://app.example/mcp");
    expect(text).toContain(
      "it can never say yes for them: anything that sends, books, buys or changes something is still asked in this chat."
    );
  });
});
