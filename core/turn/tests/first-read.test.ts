/**
 * The read a message needs first, triage's fifth part (the speed design's first round, step S2;
 * decision SXS2-S2-1): asked in both wordings apart from the other four parts, read as the likeliest
 * kind of those that may read ahead here with its chance, and nothing where no answer gave a chance
 * (fail closed). Its bar is the runner's; nothing here decides the route. Made-up answers.
 */
import { describe, expect, it } from "vitest";
import type { DecideResult } from "@core/ports/llm";
import {
  firstReadBundle,
  firstReadKinds,
  firstReadQuestionId,
  firstReadQuestions,
  laterMessageBundle,
  laterTriageQuestions,
  racedMessageBundle,
  racedTriageQuestions,
} from "../questions";
import { firstReadOf } from "../triage";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 };
const trials = { crisis: true, age: true, stop: true, eq: true };
const ids = (questions: readonly { readonly id: string }[]) =>
  questions.map(({ id }) => id);

describe("the read a message needs first", () => {
  it("is a part of its own, in both wordings, sharing no question with the other four", () => {
    const fifth = [
      ...ids(firstReadQuestions(seedPrompts)),
      ...ids(
        firstReadBundle(seedPrompts, [
          "weather",
          "public_lookup",
          "calendar_day",
          "calendar_free",
        ])
      ),
    ];
    const others = new Set([
      ...ids(racedTriageQuestions(seedPrompts)),
      ...ids(laterTriageQuestions(seedPrompts, trials)),
      ...ids(racedMessageBundle(seedPrompts, trials)),
      ...ids(laterMessageBundle(seedPrompts, trials)),
    ]);
    expect(fifth.filter((id) => others.has(id))).toEqual([]);
    expect(ids(firstReadQuestions(seedPrompts))).toEqual([firstReadQuestionId]);
    // One judgment to a question asks only the kinds that may read ahead here.
    expect(ids(firstReadBundle(seedPrompts, ["weather"]))).toEqual([
      firstReadKinds.weather.question,
    ]);
    expect(firstReadBundle(seedPrompts, [])).toEqual([]);
  });

  it("reads the likeliest kind that is on, with its chance, from the choice", () => {
    const choice: DecideResult = {
      answers: [
        {
          id: firstReadQuestionId,
          value: "calendar_day",
          options: {
            none: 0.05,
            weather: 0.2,
            public_lookup: 0.1,
            calendar_day: 0.6,
            calendar_free: 0.05,
          },
        },
      ],
      usage,
    };
    expect(
      firstReadOf(choice, ["weather", "public_lookup", "calendar_day"])
    ).toEqual({ kind: "calendar_day", chance: 0.6 });
    // With the calendar's kinds off, the likeliest of the rest, at its own chance for the bar.
    expect(firstReadOf(choice, ["weather", "public_lookup"])).toEqual({
      kind: "weather",
      chance: 0.2,
    });
  });

  it("reads each kind's own yes, one judgment to a question", () => {
    const quick: DecideResult = {
      answers: [
        { id: firstReadKinds.weather.question, value: true, probability: 0.92 },
        {
          id: firstReadKinds.public_lookup.question,
          value: false,
          probability: 0.3,
        },
      ],
      usage,
      asked: "one_judgment",
    };
    expect(firstReadOf(quick, ["weather", "public_lookup"])).toEqual({
      kind: "weather",
      chance: 0.92,
    });
  });

  it("reads nothing where no answer gave a chance (fail closed)", () => {
    expect(
      firstReadOf({ answers: [], usage }, ["weather", "public_lookup"])
    ).toBeUndefined();
    // A choice with no chances counts only for the option it chose, at its stated chance.
    const bare: DecideResult = {
      answers: [{ id: firstReadQuestionId, value: "weather" }],
      usage,
    };
    expect(firstReadOf(bare, ["weather"])).toBeUndefined();
    expect(
      firstReadOf(
        {
          answers: [
            { id: firstReadQuestionId, value: "weather", probability: 0.8 },
          ],
          usage,
        },
        ["weather", "public_lookup"]
      )
    ).toEqual({ kind: "weather", chance: 0.8 });
    expect(firstReadOf(bare, [])).toBeUndefined();
  });
});
