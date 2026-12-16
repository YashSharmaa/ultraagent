import { describe, expect, it } from "vitest";
import { voiceLanguageHints } from "../language-hints";

describe("what a voice note is likely to be in", () => {
  it("knows nothing about most of the world, and says so", () => {
    expect(voiceLanguageHints({ recentWords: [] })).toBeUndefined();
    expect(
      voiceLanguageHints({ recentWords: ["hey", "what's the weather"] })
    ).toBeUndefined();
  });

  it("goes by the market when that is all there is", () => {
    expect(
      voiceLanguageHints({ market: ["hi", "en"], recentWords: ["hey"] })
    ).toEqual(["hi", "en"]);
  });

  it("puts what they actually wrote first", () => {
    expect(
      voiceLanguageHints({
        market: ["hi", "en"],
        recentWords: ["நாளைக்கு என்ன சமைக்கலாம்?"],
      })
    ).toEqual(["ta", "hi", "en"]);
  });

  it("reads Hindi in either script", () => {
    expect(voiceLanguageHints({ recentWords: ["मेरी नौकरी लग गई"] })).toEqual([
      "hi",
    ]);
    expect(
      voiceLanguageHints({ recentWords: ["yaar aaj bahut thak gaya hu"] })
    ).toEqual(["hi"]);
  });

  it("does not take one word that happens to be Hindi for a language", () => {
    expect(voiceLanguageHints({ recentWords: ["the yaar is a fish"] })).toBe(
      undefined
    );
  });

  it("does not list a language twice, and stops at three", () => {
    expect(
      voiceLanguageHints({
        market: ["hi", "en"],
        recentWords: ["मेरी नौकरी", "ஆம்", "అవును", "হ্যাঁ"],
      })
    ).toHaveLength(3);
    expect(
      voiceLanguageHints({ market: ["hi", "en"], recentWords: ["मेरी नौकरी"] })
    ).toEqual(["hi", "en"]);
  });

  it("never names a language the transcriber refused when asked", () => {
    const hints = voiceLanguageHints({
      recentWords: ["ਤੁਸੀਂ ਕਿਵੇਂ ਹੋ", "କେମିତି ଅଛନ୍ତି", "আপুনি কেনে আছে"],
    });
    expect(hints ?? []).not.toContain("pa");
    expect(hints ?? []).not.toContain("or");
    expect(hints ?? []).not.toContain("as");
  });
});
