/** The see chain's rules (wave 3c K, decision SE2): when a reading moves on, and its trace code. */
import { describe, expect, it } from "vitest";
import {
  emptyTextChars,
  fellBack,
  seeFallbackCode,
  seeTrace,
  seesMore,
  thinElements,
  thinTextChars,
  thinness,
} from "../browser-page";

describe("the see chain's rules", () => {
  it("calls a reading with nothing to use and next to no text empty", () => {
    expect(thinness({ elements: 0, textChars: 0 })).toBe("empty");
    expect(thinness({ elements: 0, textChars: emptyTextChars - 1 })).toBe(
      "empty"
    );
  });

  it("calls text with nothing to use, or a long page with almost nothing to use, thin", () => {
    expect(thinness({ elements: 0, textChars: emptyTextChars })).toBe("thin");
    expect(
      thinness({ elements: thinElements - 1, textChars: thinTextChars })
    ).toBe("thin");
  });

  it("leaves a short page with a control or two alone, and any page with enough to use", () => {
    expect(thinness({ elements: 1, textChars: 300 })).toBeUndefined();
    expect(
      thinness({ elements: thinElements, textChars: 50_000 })
    ).toBeUndefined();
  });

  it("moves to the next channel only when it sees more", () => {
    expect(
      seesMore({ elements: 4, textChars: 10 }, { elements: 0, textChars: 900 })
    ).toBe(true);
    expect(
      seesMore({ elements: 2, textChars: 10 }, { elements: 2, textChars: 900 })
    ).toBe(false);
    expect(
      seesMore({ elements: 0, textChars: 90 }, { elements: 0, textChars: 10 })
    ).toBe(true);
    expect(
      seesMore({ elements: 1, textChars: 90 }, { elements: 3, textChars: 10 })
    ).toBe(false);
  });

  it("codes what fell back for the trace in names and reasons only", () => {
    const trace = seeTrace(
      "screenshot",
      [fellBack("dom", "empty"), fellBack("ax", "no-better")],
      0
    );
    expect(seeFallbackCode(trace)).toBe("dom.empty:ax.no-better");
    expect(seeFallbackCode(seeTrace("dom", [], 12))).toBe("none");
    expect(
      /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(seeFallbackCode(trace))
    ).toBe(true);
  });
});
