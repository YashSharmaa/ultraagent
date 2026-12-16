/**
 * The sign-up code's pure readings (SMS5): only a mobile number (or one its plan cannot tell from
 * one) is ever sent a code, so premium and odd ranges are refused before any vendor is asked; a
 * typed code reads as six digits or nothing; and the fifth wrong try is the last.
 */
import { describe, expect, it } from "vitest";
import { afterWrongTry, codeMayGoTo, typedCodeOf } from "../code";

/** As `signUpCode.numberTypes` in `config/settings.ts` has it. */
const allowed = ["MOBILE", "FIXED_LINE_OR_MOBILE"];
const tries = 5;

describe("which numbers get a code (the pumping guard)", () => {
  it("sends to a mobile number in India and Australia, and to a US number its plan cannot tell apart", () => {
    expect(codeMayGoTo("+919876543210", allowed)).toBe(true);
    expect(codeMayGoTo("+61412345678", allowed)).toBe(true);
    expect(codeMayGoTo("+14155550123", allowed)).toBe(true);
  });

  it("never sends to a premium, fixed-line or made-up number", () => {
    // Australia's 1900 and the US's 900 are premium rate.
    expect(codeMayGoTo("+611900123456", allowed)).toBe(false);
    expect(codeMayGoTo("+19005550123", allowed)).toBe(false);
    // A Sydney landline.
    expect(codeMayGoTo("+61299990000", allowed)).toBe(false);
    // Not a number any plan holds.
    expect(codeMayGoTo("+441632960000", allowed)).toBe(false);
    expect(codeMayGoTo("not a number", allowed)).toBe(false);
  });

  it("follows the settings' list, and an empty list sends to nobody", () => {
    expect(codeMayGoTo("+61412345678", [])).toBe(false);
    expect(codeMayGoTo("+61299990000", ["FIXED_LINE"])).toBe(true);
  });
});

describe("a typed code", () => {
  it("reads six digits, with the spaces and dashes a keyboard adds", () => {
    expect(typedCodeOf("042917")).toBe("042917");
    expect(typedCodeOf(" 042 917 ")).toBe("042917");
    expect(typedCodeOf("042-917")).toBe("042917");
  });

  it("reads nothing else as a code", () => {
    expect(typedCodeOf("04291")).toBeUndefined();
    expect(typedCodeOf("0429171")).toBeUndefined();
    expect(typedCodeOf("04291a")).toBeUndefined();
    expect(typedCodeOf(undefined)).toBeUndefined();
  });
});

describe("wrong tries", () => {
  it("leaves four, three, two and one, and the fifth wrong try locks the code", () => {
    expect(
      [0, 1, 2, 3, 4].map((misses) => afterWrongTry(misses, tries))
    ).toEqual([
      { outcome: "wrong", left: 4 },
      { outcome: "wrong", left: 3 },
      { outcome: "wrong", left: 2 },
      { outcome: "wrong", left: 1 },
      { outcome: "locked" },
    ]);
  });
});
