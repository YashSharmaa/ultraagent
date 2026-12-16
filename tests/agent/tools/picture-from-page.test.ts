/**
 * The picture on a page named in the chat is the turn's own, never a job's (decision PPR3): the
 * same typed reading at a job's start that sends a voice or a video to the turn's own tool offers
 * `picture_from_page`, and on a clear choice of it the job is refused with `show_photo` named and
 * the page's address asked for. A code machine has no network, and the live run of 7 December 2026
 * sent "the picture from that article" to one. Scripted answers, never a live model.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import {
  madeByTurn,
  madeByTurnOf,
  madeByTurnQuestion,
  madeByTurnRefusal,
} from "@core/orchestration/picture-ask";

/** A scripted answer choosing the page's picture, at this chance. */
function answer(probability: number) {
  return [
    {
      id: "what_the_job_is_asked_to_make",
      value: "picture_from_page",
      probability,
    },
  ];
}

describe("the picture on a named page at a job's start (PPR3)", () => {
  it("is the turn's show_photo", () => {
    expect(madeByTurn.picture_from_page).toEqual(["show_photo"]);
  });

  it("is offered by the seed's own words, before something else", () => {
    const question = madeByTurnQuestion(seedPrompts, [
      "video",
      "picture_from_page",
    ]);
    if (question.kind !== "choice") throw new Error("not a choice");
    expect(question.options.map(({ value }) => value)).toEqual([
      "video",
      "picture_from_page",
      "something_else",
    ]);
    expect(
      JSON.stringify(
        question.options.find(({ value }) => value === "picture_from_page")
          ?.description
      )
    ).toMatch(/web page/u);
  });

  it("is read on a clear choice only", () => {
    const offered = ["picture_from_page"] as const;
    expect(madeByTurnOf(answer(0.9), offered)).toBe("picture_from_page");
    expect(madeByTurnOf(answer(0.5), offered)).toBeUndefined();
  });

  it("refuses the job with show_photo named, and what it shows or the page's address asked for (PIC7)", () => {
    const refusal = madeByTurnRefusal("picture_from_page");
    expect(refusal.started).toBe(false);
    expect(refusal.brings_back).toEqual(["show_photo"]);
    expect(refusal.note).toContain("Call show_photo now");
    expect(refusal.note).toContain("full address of the one page");
    expect(refusal.note).toContain("with of, what it shows");
  });
});
