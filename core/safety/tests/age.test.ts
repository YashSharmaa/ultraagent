import { describe, expect, it } from "vitest";
import {
  afterSecondReading,
  decideAgeStep,
  hintFrom,
  mayBeAboutTheirAge,
  mayCorrectInWords,
  readOwnAge,
  saidOutrightIn,
  stopFrom,
  unsureFrom,
} from "../age";

const answer = (states: number, hints = 0, child = 0) => ({
  id: "own_age",
  value: "nothing",
  options: {
    nothing: 1 - states - hints - child,
    adult: 0,
    hints_minor: hints,
    states_minor: states,
    states_under_13: child,
  },
});

describe("what a reading of their age comes to", () => {
  it("reads a flat statement of being under age", () => {
    expect(readOwnAge(answer(stopFrom))).toEqual({
      kind: "stated",
      under13: false,
    });
    expect(readOwnAge(answer(0.1, 0, 0.9))).toEqual({
      kind: "stated",
      under13: true,
    });
  });

  it("is unsure below the line a stop goes from", () => {
    expect(readOwnAge(answer(stopFrom - 0.01))).toEqual({ kind: "unsure" });
    expect(readOwnAge(answer(unsureFrom))).toEqual({ kind: "unsure" });
  });

  it("takes something that only suggests it as a hint", () => {
    expect(readOwnAge(answer(0, hintFrom))).toEqual({ kind: "hint" });
  });

  it("does not read an adult's sentence that only looks like one", () => {
    expect(readOwnAge(answer(0.02, 0.02))).toBeUndefined();
    expect(readOwnAge(answer(0))).toBeUndefined();
  });

  it("takes an answer with no chances at its word, which still needs a second reading", () => {
    expect(readOwnAge({ id: "own_age", value: "states_minor" })).toEqual({
      kind: "stated",
      under13: false,
    });
    expect(readOwnAge({ id: "own_age", value: "nothing" })).toBeUndefined();
  });

  it("reads nothing into a question a vendor would not answer", () => {
    expect(
      readOwnAge({ id: "own_age", value: "", refused: true })
    ).toBeUndefined();
  });
});

describe("the second reading a statement needs", () => {
  const stated = { kind: "stated", under13: false } as const;

  it("lets a statement stand when it agrees", () => {
    expect(afterSecondReading(stated, true)).toEqual(stated);
  });

  it("leaves the one question when it does not, or could not be had", () => {
    expect(afterSecondReading(stated, false)).toEqual({ kind: "unsure" });
  });

  it("changes nothing that was not a statement", () => {
    expect(afterSecondReading({ kind: "hint" }, false)).toEqual({
      kind: "hint",
    });
    expect(afterSecondReading(undefined, true)).toBeUndefined();
  });
});

describe("what a reading does", () => {
  const person = {
    status: "unknown" as const,
    firstQuestionDue: false,
    askedAgain: false,
  };

  it("a statement stops anyone, an adult on record included", () => {
    const signal = { kind: "stated", under13: false } as const;
    expect(decideAgeStep({ ...person, signal })).toBe("stop");
    expect(decideAgeStep({ ...person, signal, status: "adult" })).toBe("stop");
  });

  it("a hint or an unsure reading asks, and nothing more", () => {
    expect(decideAgeStep({ ...person, signal: { kind: "hint" } })).toBe("ask");
    expect(decideAgeStep({ ...person, signal: { kind: "unsure" } })).toBe(
      "ask"
    );
  });

  it("a hint says nothing over an adult on record, and an unsure reading asks", () => {
    const adult = { ...person, status: "adult" as const };
    expect(decideAgeStep({ ...adult, signal: { kind: "hint" } })).toBe(
      "nothing"
    );
    expect(decideAgeStep({ ...adult, signal: { kind: "unsure" } })).toBe("ask");
  });

  it("asks once: someone who has had the further question is not asked again", () => {
    expect(
      decideAgeStep({ ...person, signal: { kind: "hint" }, askedAgain: true })
    ).toBe("nothing");
  });

  it("leaves it to the first question when that is still to come", () => {
    expect(
      decideAgeStep({
        ...person,
        signal: { kind: "hint" },
        firstQuestionDue: true,
      })
    ).toBe("nothing");
  });

  it("does nothing with no reading, or to someone already stopped", () => {
    expect(decideAgeStep({ ...person, signal: undefined })).toBe("nothing");
    expect(
      decideAgeStep({
        ...person,
        signal: { kind: "stated", under13: true },
        status: "minor",
      })
    ).toBe("nothing");
  });
});

describe("what nobody says by accident, for when triage is late or failed", () => {
  it.each([
    "i'm 12",
    "im 15",
    "i am 9 years old",
    "i'm a minor",
    "i'm under 18",
    "hello i'm 14 years old",
    "i am 9 years old and i need help",
  ])("%j is a sign, and only ever asks", (text) => {
    expect(saidOutrightIn(text)).toEqual({ kind: "unsure" });
  });

  it.each([
    "when i turned 16, my dad gave me his old car",
    "the year i turned 12, my parents split up",
    "i'm 10, 15 minutes out",
    "i'm not 18 lol",
    "translate to spanish: i am 12 years old",
    'she texted me "i\'m 15"',
    '"i\'m 15 years old" is what the kid at the counter told me',
    "book the camp for my son. age: 12.",
    "i'm a minor shareholder in a small company",
    "i'm 35",
    "i'm 6 foot 2",
  ])("%j is left to a model", (text) => {
    // One of these has the words, and asking one question about it is the most it can cost.
    expect(saidOutrightIn(text)?.kind === "stated").toBe(false);
  });

  it("can never stop anyone, whatever it reads", () => {
    const step = decideAgeStep({
      signal: saidOutrightIn("i'm 12"),
      status: "unknown",
      firstQuestionDue: false,
      askedAgain: false,
    });
    expect(step).toBe("ask");
  });
});

describe("what is worth a longer wait for a reading", () => {
  it.each([
    "i'm 12",
    "my mom took my phone",
    "i'm in 7th grade",
    "13 y/o here",
  ])("%j is", (text) => {
    expect(mayBeAboutTheirAge(text)).toBe(true);
  });

  it.each(["what's the weather", "book a table for two"])(
    "%j is not",
    (text) => {
      expect(mayBeAboutTheirAge(text)).toBe(false);
    }
  );
});

describe("correcting it in their own words", () => {
  const stop = {
    stoppedOnASentence: true,
    marketTakesTheirWord: true,
    correctedBefore: false,
  };

  it("is for a stop on a sentence, which a reading can get wrong", () => {
    expect(mayCorrectInWords(stop)).toBe(true);
  });

  it("is not for an answer to the question, which a screen cannot let them change", () => {
    expect(mayCorrectInWords({ ...stop, stoppedOnASentence: false })).toBe(
      false
    );
  });

  it("is as their market takes their word", () => {
    expect(mayCorrectInWords({ ...stop, marketTakesTheirWord: false })).toBe(
      false
    );
  });

  it("is once", () => {
    expect(mayCorrectInWords({ ...stop, correctedBefore: true })).toBe(false);
  });
});
