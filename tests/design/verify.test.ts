/**
 * The critique and verify pass (decisions DLT5 to DLT9): a hard finding blocks the send for at
 * most two rounds and then gives an honest message; copy tells never block on their own; an
 * invented figure fails the grounding check; and the look over a drawn picture decides only with
 * positive proof.
 */
import { describe, expect, it } from "vitest";
import { designLint, designVerify } from "@config/settings";
import {
  clearFixRounds,
  fixRoundsSoFar,
  noteFixRound,
} from "@agent/lib/design/rounds";
import {
  groundNumbers,
  groundingFindings,
  numbersIn,
} from "@core/design/grounding";
import type { NumberSources } from "@core/design/grounding";
import {
  copyTells,
  designLintSettingsSchema,
  finding,
  headingSkips,
} from "@core/design/lint";
import {
  designVerifySettingsSchema,
  fixNote,
  honestNote,
  lookVerdict,
  nextStep,
} from "@core/design/verify";
import type { LookAnswer } from "@core/design/verify";

const overflow = finding("overflow", "slide 2", "Too many words for the box.");

describe("the settings", () => {
  it("are what the lint and the pass read", () => {
    expect(designLintSettingsSchema.parse(designLint)).toEqual(designLint);
    expect(designVerifySettingsSchema.parse(designVerify)).toEqual(
      designVerify
    );
  });
});

describe("a hard failure", () => {
  it("blocks the send, gets at most 2 fix rounds, then an honest message", () => {
    const key = "conversation-1:pptx";
    clearFixRounds(key);
    const steps: ReturnType<typeof nextStep>[] = [];
    // Three tries at the same broken file, as make_document runs them.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const step = nextStep([overflow], fixRoundsSoFar(key), designVerify);
      steps.push(step);
      if (step.step === "fix") noteFixRound(key, step.round);
      if (step.step === "give_up") clearFixRounds(key);
    }
    const [first, second, third] = steps;
    expect(
      first?.step === "fix" ? fixNote(first, designVerify.fixRounds) : ""
    ).toContain("Nothing was sent");
    expect(
      first?.step === "fix" ? fixNote(first, designVerify.fixRounds) : ""
    ).toContain("round 1 of 2");
    expect(
      second?.step === "fix" ? fixNote(second, designVerify.fixRounds) : ""
    ).toContain("round 2 of 2");
    const honest = third?.step === "give_up" ? honestNote(third) : "";
    expect(honest).toContain("Nothing was sent, and do not try again now");
    expect(honest).toContain("Tell them plainly");
    expect(steps.map((step) => step.step)).toEqual(["fix", "fix", "give_up"]);
    expect(fixRoundsSoFar(key)).toBe(0);
  });

  it("names at most 8 fixes in a round", () => {
    const many = Array.from({ length: 12 }, (_, at) =>
      finding("overflow", `slide ${String(at + 1)}`, "Too long.")
    );
    const step = nextStep(many, 0, designVerify);
    expect(step).toMatchObject({ step: "fix", more: 4 });
    expect(step.step === "fix" ? step.fixes : []).toHaveLength(8);
    expect(step.step === "fix" ? fixNote(step, 2) : "").toContain("and 4 more");
  });

  it("is forgotten after a while", () => {
    const key = "conversation-2:pptx";
    noteFixRound(key, 2, 0);
    expect(fixRoundsSoFar(key, designVerify.roundsMinutes * 60_000 + 1)).toBe(
      0
    );
  });
});

describe("copy tells", () => {
  it("never block on their own", () => {
    const tells = copyTells(
      "It's not a tool. It's a partner — and more — always — for you. We leverage synergy to unlock seamless growth.",
      "the file",
      designLint
    );
    expect(tells.map((item) => item.code).toSorted()).toEqual([
      "copy_buzzwords",
      "copy_em_dashes",
      "copy_not_x_y",
    ]);
    expect(tells.every((item) => item.severity === "advisory")).toBe(true);
    const step = nextStep(tells, 0, designVerify);
    expect(step.step).toBe("ship");
    expect(step.step === "ship" ? step.advisory : []).toHaveLength(3);
  });

  it("stay quiet on plain copy", () => {
    expect(
      copyTells(
        "We visit every customer each week and write it up the same day.",
        "the file",
        designLint
      )
    ).toEqual([]);
  });
});

describe("heading levels", () => {
  it("find an h2 skipping to an h4, and nothing in a clean outline", () => {
    expect(headingSkips([1, 2, 4])).toEqual([{ from: 2, to: 4 }]);
    expect(headingSkips([0, 1, 2, 3, 2, 1, 2])).toEqual([]);
  });
});

const nothingRead = (own: string): NumberSources => ({
  own,
  forwarded: "",
  heard: "",
  inRead: () => false,
  readAnything: false,
  unseen: false,
});

describe("the grounding check", () => {
  it("fails a seeded invented number that is in no source", () => {
    const result = groundNumbers(
      [
        {
          where: 'the slide "Revenue"',
          texts: ["Revenue grew 37% to $4,210 a month"],
          values: [],
        },
      ],
      nothingRead("Make me a slide: revenue grew 37% this year.")
    );
    expect(result.invented.map((item) => item.shown)).toEqual(["$4,210"]);
    const found = groundingFindings(result);
    expect(found[0]?.code).toBe("invented_number");
    expect(found[0]?.severity).toBe("hard");
    expect(nextStep(found, 0, designVerify).step).toBe("fix");
  });

  it("passes figures they gave, figures worked out from them, and an illustrative slide", () => {
    const sources = nothingRead("Rent is 1,200, food 400 and transport 90.");
    const result = groundNumbers(
      [
        {
          where: "sheet Budget",
          texts: ["Rent", "Food", "Transport", "Total"],
          values: [1200, 400, 90, 1690],
        },
        {
          where: 'the slide "Example"',
          texts: ["Illustrative figures only", "Churn falls to 12%"],
        },
      ],
      sources
    );
    expect(result.invented).toEqual([]);
  });

  it("passes a long number a read handed over, and only says a short one is unchecked", () => {
    const read = new Set(["4210"]);
    const sources: NumberSources = {
      ...nothingRead("Make the slide"),
      inRead: (token) => read.has(token),
      readAnything: true,
    };
    const result = groundNumbers(
      [{ where: "slide", texts: ["$4,210 a month, up 37%"] }],
      sources
    );
    expect(result.invented).toEqual([]);
    expect(result.unchecked.map((item) => item.shown)).toEqual(["37%"]);
    const found = groundingFindings(result);
    expect(found.map((item) => item.severity)).toEqual(["advisory"]);
  });

  it("proves nothing after reading a photo with no words on record", () => {
    const result = groundNumbers([{ where: "slide", texts: ["$9,999"] }], {
      ...nothingRead(""),
      unseen: true,
      readAnything: true,
    });
    expect(result.invented).toEqual([]);
  });

  it("leaves years, small counts, dates and times alone", () => {
    expect(
      numbersIn("In 2026 we ran 3 events on 2026-11-15 at 10:30 for Q3").map(
        (item) => item.shown
      )
    ).toEqual([]);
  });
});

const answers = (yes: Partial<Record<string, number>>): LookAnswer[] =>
  ["cut_off", "overlap", "hard_to_read", "blank"].map((id) => ({
    id,
    yes: (yes[id] ?? 0.05) >= 0.5,
    // The chance of yes, as every site reads it (QQ1, FDY7).
    probability: yes[id] ?? 0.05,
  }));

describe("the look over a drawn picture", () => {
  it("finds something only with a sure yes, and clears only when every yes is unlikely", () => {
    expect(
      lookVerdict(answers({ cut_off: 0.9 }), 1, designVerify.look)
    ).toMatchObject({ verdict: "fix", looked: true });
    expect(lookVerdict(answers({}), 1, designVerify.look)).toMatchObject({
      verdict: "ship",
      looked: true,
    });
    expect(
      lookVerdict(answers({ blank: 0.95 }), 1, designVerify.look).verdict
    ).toBe("rebuild");
  });

  it("draws again once when unsure, then ships without claiming it was looked at", () => {
    expect(
      lookVerdict(answers({ overlap: 0.5 }), 1, designVerify.look).verdict
    ).toBe("recapture");
    expect(
      lookVerdict(answers({ overlap: 0.5 }), 0, designVerify.look)
    ).toMatchObject({ verdict: "ship", looked: false });
  });

  it("is no answer, never a finding, when the decision layer is down or refuses", () => {
    expect(lookVerdict(undefined, 1, designVerify.look)).toMatchObject({
      verdict: "ship",
      looked: false,
      findings: [],
    });
    expect(
      lookVerdict(
        [{ id: "cut_off", yes: true, refused: true }],
        0,
        designVerify.look
      )
    ).toMatchObject({ verdict: "ship", looked: false, findings: [] });
  });
});
