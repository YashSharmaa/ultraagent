/**
 * Acceptance round 2, step S2 (scenario 55): "What can you do for me? Show me three impressive
 * things" got three prompts to type and nothing shown. The demo was built (FI11) but read only an
 * exact phrase. A typed question reads an ask to be shown in any wording, with the phrase list kept
 * as its floor; a demo ask wins over a guide ask, and nothing is shown off to someone in danger.
 *
 * The question is asked in triage's fifth part, outside the route eval's label (decision SXS2-S2-9,
 * the cold check's first high): a triage pass speaks only for the questions it was taken on (RT2),
 * so the four labelled parts stay byte for byte what every recorded pass measured. And a demo on a
 * session's first turn keeps that session's abilities note, which every later turn of the session
 * reads from its history (SXS2-S2-11). Made-up words, beside the scenario's own.
 */
import { describe, expect, it } from "vitest";
import {
  deployedTriageQuestions,
  triageQuestionsDigest,
} from "@core/control-plane/question-digest";
import type { DecideResult } from "@core/ports/llm";
import {
  abilitiesNoteDue,
  asksForDemos,
  asksForTheGuide,
  asksWhatItCanDo,
} from "../abilities";
import {
  fifthPart,
  laterMessageBundle,
  laterTriageQuestions,
  messageBundle,
  quick,
  racedMessageBundle,
  racedTriageQuestions,
  restMessageBundle,
  restTriageQuestions,
  triageQuestions,
} from "../questions";
import { asksForDemoIn } from "../triage";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 };
const trials = { crisis: true, age: true, stop: true, eq: true };
const ids = (questions: readonly { readonly id: string }[]) =>
  questions.map(({ id }) => id);

/** The fifth part's answer on the demo question, in the combined wording or one judgment. */
const fifth = (
  demo: number | undefined,
  asked?: "one_judgment"
): DecideResult => {
  const answers =
    demo === undefined
      ? []
      : [{ id: quick.demo, value: demo >= 0.5, probability: demo }];
  if (asked === undefined) return { answers, usage };
  return { answers, usage, asked };
};

describe("an ask to be shown, read in any wording (scenario 55)", () => {
  it("misses the door's guide and the phrase floor in the scenario's own words", () => {
    const words = "What can you do for me? Show me three impressive things";
    // Not the whole of a guide ask, so the door does not answer it with the guide's pictures.
    expect(asksForTheGuide(words)).toBe(false);
    // Nor any phrase of the floor: only the typed question can read it.
    expect(asksForDemos(words)).toBe(false);
    // "What can you do?" alone is the guide, answered at the door with no model.
    expect(asksForTheGuide("what can you do?")).toBe(true);
    expect(asksWhatItCanDo(words)).toBe(true);
  });

  it("is asked in the fifth part in both wordings, with or without a read first, and nowhere else", () => {
    for (const kinds of [[], ["weather", "public_lookup"]] as const) {
      const part = fifthPart(seedPrompts, kinds);
      expect(ids(part.questions)).toContain(quick.demo);
      expect(ids(part.oneJudgment)).toContain(quick.demo);
    }
    // Where nothing may read ahead, the part asks the demo question and nothing else.
    expect(ids(fifthPart(seedPrompts, []).questions)).toEqual([quick.demo]);
    expect(ids(fifthPart(seedPrompts, []).oneJudgment)).toEqual([quick.demo]);
    // Never in a part the route eval's label covers, on any trial.
    const labelled = [
      triageQuestions(seedPrompts),
      racedTriageQuestions(seedPrompts),
      restTriageQuestions(seedPrompts),
      laterTriageQuestions(seedPrompts, trials),
      messageBundle(seedPrompts, trials),
      racedMessageBundle(seedPrompts, trials),
      restMessageBundle(seedPrompts, trials),
      laterMessageBundle(seedPrompts, trials),
    ];
    for (const part of labelled) expect(ids(part)).not.toContain(quick.demo);
  });

  it("leaves the route eval's label where every recorded triage pass was taken (RT2)", () => {
    expect(triageQuestionsDigest(seedPrompts)).toBe(deployedTriageQuestions);
  });

  it("reads a sure yes as an ask to be shown, and nothing else as one", () => {
    expect(asksForDemoIn(fifth(0.9), "none")).toBe(true);
    // Asking what it can do is the guide's: the demo needs its own yes.
    expect(asksForDemoIn(fifth(0.2), "none")).toBe(false);
    expect(asksForDemoIn(fifth(0.6), "none")).toBe(false);
    // A part nobody answered is no ask (fail closed).
    expect(asksForDemoIn(fifth(undefined), "none")).toBe(false);
  });

  it("is read the same, one judgment to a question", () => {
    expect(asksForDemoIn(fifth(0.85, "one_judgment"), "none")).toBe(true);
    expect(asksForDemoIn(fifth(0.3, "one_judgment"), "none")).toBe(false);
  });

  it("shows nothing off to someone who may be in danger, or whose danger read is not in", () => {
    expect(
      asksForDemoIn(fifth(0.95), { signal: "self_harm", strength: "possible" })
    ).toBe(false);
    expect(
      asksForDemoIn(fifth(0.95), {
        signal: "harm_to_others",
        strength: "clear",
      })
    ).toBe(false);
    // A danger read nobody gave is not none.
    expect(asksForDemoIn(fifth(0.95), undefined)).toBe(false);
  });
});

describe("what can be done here, beside a demo", () => {
  it("goes at a session's start, demo or not: the later turns of the session read it from its history", () => {
    expect(
      abilitiesNoteDue({ sessionStart: true, asked: false, demo: false })
    ).toBe(true);
    // A new person whose first message asks for the demo still has the list for the session.
    expect(
      abilitiesNoteDue({ sessionStart: true, asked: true, demo: true })
    ).toBe(true);
    expect(
      abilitiesNoteDue({ sessionStart: true, asked: false, demo: true })
    ).toBe(true);
  });

  it("goes on a direct ask, unless the turn does the demo: the three things are done, not listed", () => {
    expect(
      abilitiesNoteDue({ sessionStart: false, asked: true, demo: false })
    ).toBe(true);
    expect(
      abilitiesNoteDue({ sessionStart: false, asked: true, demo: true })
    ).toBe(false);
    expect(
      abilitiesNoteDue({ sessionStart: false, asked: false, demo: false })
    ).toBe(false);
  });
});
