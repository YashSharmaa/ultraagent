import { describe, expect, it } from "vitest";
import { decideStep } from "../act-ask";
import { actAskThresholds } from "../questions";

const step = (over: Partial<Parameters<typeof decideStep>[0]> = {}) =>
  decideStep({
    weight: "reversible",
    rightChance: 0.97,
    askFixes: true,
    asked: 0,
    ...over,
  });

describe("act, ask or hand off (KA2)", () => {
  it("acts on the research's worked example: 'the 9' read at 0.97 against a wrong step at 20", () => {
    expect(step()).toEqual({ call: "act", assumed: false });
  });

  it("asks when the party size is read at 0.88 and a question fixes it", () => {
    expect(step({ rightChance: 0.88 })).toEqual({ call: "ask" });
  });

  it("puts the line at 1 in 21 for a reversible step", () => {
    const line = 1 - 1 / (1 + actAskThresholds.wrongCost.reversible);
    expect(step({ rightChance: line + 0.001 }).call).toBe("act");
    expect(step({ rightChance: line - 0.001 }).call).toBe("ask");
  });

  it.each(["pays", "books_with_fee", "irreversible", "crisis"] as const)(
    "always hands a step that %s to the person, however sure",
    (weight) => {
      expect(step({ weight, rightChance: 1 })).toEqual({ call: "hand_off" });
    }
  );

  it("fails closed on a reading that never came back", () => {
    expect(step({ rightChance: undefined })).toEqual({ call: "ask" });
    expect(step({ rightChance: Number.NaN, askFixes: false })).toEqual({
      call: "hand_off",
    });
  });

  it("never nags: past the cap it goes on its best guess and says so", () => {
    expect(
      step({ rightChance: 0.6, asked: actAskThresholds.questionsAtMost })
    ).toEqual({ call: "act", assumed: true });
  });

  it("hands off what no question would fix", () => {
    expect(step({ rightChance: 0.6, askFixes: false })).toEqual({
      call: "hand_off",
    });
  });

  it("acts more readily on a light step than a lasting one", () => {
    expect(step({ weight: "light", rightChance: 0.9 }).call).toBe("act");
    expect(step({ weight: "lasting", rightChance: 0.9 }).call).toBe("ask");
  });

  it("never acts unasked under a certified line, and at the cap hands off rather than guess under it (WVR6)", () => {
    expect(step({ rightChance: 0.99, line: 0.995 })).toEqual({ call: "ask" });
    expect(step({ rightChance: 0.99, statedChance: 0.9, line: 0.85 })).toEqual({
      call: "act",
      assumed: false,
    });
    expect(step({ rightChance: 0.99, statedChance: 0.8, line: 0.85 })).toEqual({
      call: "ask",
    });
    expect(step({ rightChance: 0.99, line: 1.01, asked: 2 })).toEqual({
      call: "hand_off",
    });
    expect(step({ rightChance: 0.9, line: 0.5, asked: 2 })).toEqual({
      call: "act",
      assumed: true,
    });
  });
});
