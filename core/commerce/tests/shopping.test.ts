/**
 * A product search goes the shopping way (decision SC5): one typed question decides it, never a
 * word list, and anything but a clear yes keeps the coordinator's kind.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { framedFromModel } from "../../control-plane/registry/framed";
import { piecesText } from "../../orchestration/job-words";
import {
  foldedTold,
  readsAsShopping,
  shoppingQuestionId,
  shoppingQuestions,
  shoppingState,
} from "../shopping";
import { taskKindSchema, workerKinds } from "../../orchestration/kinds";

function answer(probability: number) {
  return [{ id: shoppingQuestionId, value: probability >= 0.5, probability }];
}

describe("whether a job is a product search", () => {
  it("asks one yes or no about the job and what they said", () => {
    const [question, ...rest] = shoppingQuestions(seedPrompts);
    expect(rest).toEqual([]);
    expect(question).toMatchObject({
      id: shoppingQuestionId,
      kind: "predicate",
    });
    expect(
      shoppingState({
        asked:
          "I want a baby cot for a newborn, under ₹15,000, delivered in Bangalore",
        label: "Baby cot options",
        assignment: "Find cots under ₹15,000.",
      })
    ).toEqual({
      person_asked:
        "I want a baby cot for a newborn, under ₹15,000, delivered in Bangalore",
      job: "Baby cot options\nFind cots under ₹15,000.",
    });
  });

  it("moves it only on a clear yes", () => {
    expect(readsAsShopping(answer(0.93))).toBe(true);
    expect(readsAsShopping(answer(0.7))).toBe(true);
    expect(readsAsShopping(answer(0.55))).toBe(false);
    expect(readsAsShopping(answer(0.1))).toBe(false);
    expect(readsAsShopping([])).toBe(false);
    expect(
      readsAsShopping([
        {
          id: shoppingQuestionId,
          value: true,
          probability: 0.99,
          refused: true,
        },
      ])
    ).toBe(false);
    // A value with no probability is unsure, so the coordinator's kind stands (decision QQ1). It
    // was read by its value, so the fallback's bare `true` moved a research job to shopping.
    expect(readsAsShopping([{ id: shoppingQuestionId, value: true }])).toBe(
      false
    );
  });

  it("is a kind the coordinator can name, and one worker holds every store", () => {
    expect(taskKindSchema.parse("shopping")).toBe("shopping");
    // SXSY3-1 revises SC5: the one worker holds the browser too, for a store that turns the reader
    // away (run 12), and so is no longer read-only.
    expect(workerKinds.shopping.tools).toContain("run_browser");
    expect(workerKinds.shopping.readOnly).toBe(false);
    const assignment = framedFromModel("Find baby cots under ₹15,000.");
    expect(piecesText(seedPrompts, foldedTold(assignment, undefined))).toBe(
      "Find baby cots under ₹15,000."
    );
    expect(
      piecesText(
        seedPrompts,
        foldedTold(assignment, [
          framedFromModel("Amazon India"),
          framedFromModel("FirstCry"),
        ])
      )
    ).toBe(
      [
        "Find baby cots under ₹15,000.",
        "Cover each of these, and compare them all in one card:",
        "- Amazon India",
        "- FirstCry",
      ].join("\n")
    );
  });
});
