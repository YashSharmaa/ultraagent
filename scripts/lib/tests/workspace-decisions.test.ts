/**
 * `test:e2e-workspace`'s fake Decisions (`scripts/lib/workspace/decisions.ts`). Once the lane could
 * make its fixtures again after v0.33.20's gate 3 (SXR3I-88), each code job it ran was refused at
 * its start as a voice note to make: AR1's question of what a job is asked to make
 * (`core/orchestration/picture-ask.ts`) took the fake's first option, `spoken_audio`, at full
 * confidence, so `start_task` started nothing, no machine was made, and no job handed back a file
 * (SXR3I-89). The other lanes' fakes answer it with its quiet choice (JC5, LNM1).
 */
import { describe, expect, it } from "vitest";
import {
  madeByTurnOf,
  madeByTurnQuestion,
} from "../../../core/orchestration/picture-ask.ts";
import type { MadeByTurn } from "../../../core/orchestration/picture-ask.ts";
import { seedPrompts } from "../../../tests/helpers/prompts.ts";
import { scriptedAnswers } from "../workspace/decisions.ts";

/** All a turn can make, as the lane's market has every one of them on. */
const offered: MadeByTurn[] = [
  "spoken_audio",
  "sound_or_music",
  "video",
  "file_from_chat",
];

/** A question's options as the Decisions request carries them. */
const choices = (...values: string[]) => values.map((value) => ({ value }));

describe("the workspace lane's fake Decisions", () => {
  it("leaves a code job a job: no job of the fourteen is something the turn makes itself (AR1, SXR3I-89)", () => {
    const question = madeByTurnQuestion(seedPrompts, offered);
    if (question.kind !== "choice")
      throw new Error(`${question.id} is a choice.`);
    // The question as the Decisions request carries it (`decisionBody`), with only what is read.
    const [answer] = scriptedAnswers([
      {
        name: question.id,
        type: "choice",
        choices: question.options.map(({ value }) => ({ value })),
      },
    ]);
    expect(answer).toEqual({
      type: "choice",
      name: question.id,
      choice: "something_else",
      confidence: 1,
    });
    // As the port reads it (`decisionResult`), start_task starts the job: no tool is named.
    const chose =
      answer?.type === "choice" && "choice" in answer ? answer : undefined;
    expect(
      madeByTurnOf(
        [
          {
            id: question.id,
            value: chose?.choice ?? "",
            probability: chose?.confidence,
          },
        ],
        offered
      )
    ).toBeUndefined();
  });

  it("answers every other question as before: the route by tools, the judge keeping what is backed, an offer taken up", () => {
    expect(
      scriptedAnswers([
        { name: "route", type: "choice", choices: choices("chat", "tools") },
        {
          name: "relation",
          type: "choice",
          choices: choices("contradicted", "supported"),
        },
        {
          name: "coverage",
          type: "choice",
          choices: choices("partial", "complete"),
        },
        {
          name: "takes_up_offer",
          type: "choice",
          choices: choices("accepts", "picks_another", "something_else"),
        },
        { name: "made_up", type: "choice", choices: choices("some", "none") },
        { name: "answers_what_was_asked", type: "predicate" },
        { name: "made_up_yes_or_no", type: "predicate" },
      ])
    ).toEqual([
      { type: "choice", name: "route", choice: "tools", confidence: 1 },
      { type: "choice", name: "relation", choice: "supported", confidence: 1 },
      { type: "choice", name: "coverage", choice: "complete", confidence: 1 },
      {
        type: "choice",
        name: "takes_up_offer",
        choice: "accepts",
        confidence: 1,
      },
      { type: "choice", name: "made_up", choice: "none", confidence: 1 },
      { type: "predicate", name: "answers_what_was_asked", probability: 0.97 },
      { type: "predicate", name: "made_up_yes_or_no", probability: 0.01 },
    ]);
  });
});
