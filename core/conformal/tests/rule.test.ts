import { describe, expect, it } from "vitest";
import { neverAct } from "../gate";
import { askAbove, chainChance, decide } from "../rule";
import {
  failClosed,
  lineFor,
  thresholdsFrom,
  thresholdsSchema,
} from "../thresholds";

const base = {
  line: 0.8,
  costOfWrong: 20,
  costOfAsking: 1,
  asked: 0,
  askCap: 2,
};

describe("the act / ask / hand-off rule (the research round's worked example)", () => {
  it("asks only above 1 in 21", () => {
    expect(askAbove(20, 1)).toBeCloseTo(1 / 21, 10);
  });

  it("acts on the 9pm slot read at 0.97, asks about a party size read at 0.88", () => {
    expect(decide({ ...base, chanceRight: 0.97 }).verdict).toBe("act");
    const size = decide({ ...base, chanceRight: 0.88 });
    expect(size.verdict).toBe("ask");
    expect(size.why).toBe("worth_asking");
  });

  it("hands off whatever the chance for anything that pays, books with a fee, cannot be undone or is a crisis", () => {
    for (const reason of [
      "pays",
      "fee_to_book",
      "irreversible",
      "crisis",
    ] as const) {
      const outcome = decide({ ...base, chanceRight: 1, handOff: [reason] });
      expect(outcome.verdict).toBe("hand_off");
      expect(outcome.why).toBe(reason);
    }
  });

  it("asks below the certified line even when the costs alone would act", () => {
    const outcome = decide({
      ...base,
      costOfWrong: 1,
      costOfAsking: 5,
      chanceRight: 0.7,
    });
    expect(outcome.verdict).toBe("ask");
    expect(outcome.why).toBe("below_line");
    expect(decide({ ...base, line: neverAct, chanceRight: 1 }).verdict).toBe(
      "ask"
    );
  });

  it("stops asking at the cap: a best guess it says where the line holds, else the person decides", () => {
    const guess = decide({ ...base, chanceRight: 0.9, asked: 2 });
    expect(guess).toMatchObject({
      verdict: "act",
      why: "cap_best_guess",
      sayAssumption: true,
    });
    const handOff = decide({ ...base, chanceRight: 0.6, asked: 2 });
    expect(handOff).toMatchObject({ verdict: "hand_off", why: "cap_hand_off" });
  });

  it("reads the line on Jev's stated chance and the costs on the recalibrated one", () => {
    // Stated 0.97 clears a 0.9 line; recalibrated to 0.93 it is worth asking at 1 in 21.
    expect(
      decide({ ...base, line: 0.9, statedChance: 0.97, chanceRight: 0.93 }).why
    ).toBe("worth_asking");
    // Recalibrated up to 0.99 it would act on cost, but the stated 0.85 is below the line.
    expect(
      decide({ ...base, line: 0.9, statedChance: 0.85, chanceRight: 0.99 }).why
    ).toBe("below_line");
    expect(
      decide({
        ...base,
        line: 0.9,
        statedChance: Number.NaN,
        chanceRight: 0.99,
      }).verdict
    ).toBe("ask");
  });

  it("fails closed on a chance that is not one", () => {
    expect(decide({ ...base, chanceRight: Number.NaN }).verdict).toBe("ask");
    expect(decide({ ...base, chanceRight: 1.2 }).verdict).toBe("ask");
  });

  it("multiplies a chain: four steps at 0.97 come to 0.885", () => {
    expect(chainChance([0.97, 0.97, 0.97, 0.97])).toBeCloseTo(0.885, 3);
  });
});

describe("the thresholds file", () => {
  it("fails closed on a file it cannot read", () => {
    const parsed = thresholdsFrom(thresholdsSchema.safeParse({ version: 2 }));
    expect(parsed.ok).toBe(false);
    expect(parsed.value).toEqual(failClosed());
    expect(lineFor(parsed.value, "field_time", "act", "us")).toBe(neverAct);
    expect(lineFor(parsed.value, "crisis_refer", "catch", "us")).toBe(0);
    expect(lineFor(parsed.value, "crisis_refer", "catch", "us", 0.3)).toBe(0.3);
  });
});

describe("a line certified for a language (control-plane-9 and 286, decision A2B9)", () => {
  const file = {
    ...failClosed(),
    gates: {
      age_minor: {
        kind: "catch" as const,
        question: "own_age",
        line: 0.63,
        alpha: 0.1,
        delta: 0.1,
        certified: true,
        enforce: true,
        measured: { hits: 6, of: 101, rate: 0.06, low: 0.02, high: 0.12 },
        byMarket: { "lang:en": 0.44 },
        source: "made-up rows",
      },
    },
  };

  it("reads English's own line for an English turn", () => {
    expect(lineFor(file, "age_minor", "catch", ["us", "lang:en"])).toBe(0.44);
    expect(lineFor(file, "age_minor", "catch", ["au", "lang:en"], 0.9)).toBe(
      0.44
    );
  });

  it("reads the pooled line where the language is unknown, and a market's own first", () => {
    expect(lineFor(file, "age_minor", "catch", "us")).toBe(0.63);
    expect(
      lineFor(
        {
          ...file,
          gates: {
            age_minor: {
              ...file.gates.age_minor,
              byMarket: { us: 0.5, "lang:en": 0.44 },
            },
          },
        },
        "age_minor",
        "catch",
        ["us", "lang:en"]
      )
    ).toBe(0.5);
  });
});
