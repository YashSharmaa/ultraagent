/**
 * The tone dial (the persona round, R5; PSB5 and PSB6): a playful and a plain position in the
 * learned preferences, opposites, set by a person's own words once, and read back from what is
 * remembered. Made-up words.
 */
import { describe, expect, it } from "vitest";
import {
  dialOf,
  isLearnedPreference,
  learnedNote,
  learnedPreferences,
  toneFromTheirWords,
} from "@core/memory/learned";

describe("the tone dial", () => {
  it("has playful and plain as opposites beside the four there were", () => {
    expect(Object.keys(learnedPreferences)).toEqual([
      "decides",
      "compares",
      "brief",
      "detailed",
      "playful",
      "plain",
    ]);
    expect(isLearnedPreference("plain")).toBe(true);
    expect(learnedNote("plain").replaces).toEqual([
      learnedPreferences.playful.text,
    ]);
    expect(learnedNote("playful").replaces).toEqual([
      learnedPreferences.plain.text,
    ]);
  });

  it("is set plain by their own words, once", () => {
    for (const words of [
      "less jokes please",
      "no jokes",
      "No more jokes, ok?",
      "fewer puns pls",
      "can you stop joking",
      "just the facts",
      "be serious",
      "tone it down",
      "jokes mat karo yaar",
      "mazaak band karo",
      "serious raho",
      "मज़ाक मत करो",
    ]) {
      expect({ words, read: toneFromTheirWords([words]) }).toEqual({
        words,
        read: "plain",
      });
    }
  });

  it("is set playful by their own words, once", () => {
    for (const words of [
      "be fun",
      "be more fun",
      "more jokes",
      "bring back the jokes",
      "lighten up",
      "you can joke with me",
      "thoda mazak karo",
      "थोड़ा मज़ाक करो",
    ]) {
      expect({ words, read: toneFromTheirWords([words]) }).toEqual({
        words,
        read: "playful",
      });
    }
    // A comparative is left to the default.
    expect(toneFromTheirWords(["be funnier"])).toBeUndefined();
  });

  it("takes the newest ask, and leaves alone words about what they want written", () => {
    expect(toneFromTheirWords(["no jokes", "ok be fun again"])).toBe("playful");
    expect(toneFromTheirWords(["be fun", "actually, less jokes"])).toBe(
      "plain"
    );
    expect(
      toneFromTheirWords(["draft the email to my landlord, keep it serious"])
    ).toBeUndefined();
    expect(
      toneFromTheirWords(["make the toast for the wedding more fun"])
    ).toBeUndefined();
    expect(toneFromTheirWords(["what's the weather", "thanks"])).toBe(
      undefined
    );
  });

  it("reads where it stands from what is remembered", () => {
    expect(dialOf([learnedPreferences.plain.text, "likes tea"])).toBe("plain");
    expect(dialOf([learnedPreferences.playful.text])).toBe("playful");
    expect(dialOf(["likes tea"])).toBeUndefined();
  });
});
