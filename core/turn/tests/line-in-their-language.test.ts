import { describe, expect, it } from "vitest";
import {
  frameFilled,
  frameLanguage,
  frameChecked,
  slotsOf,
} from "../line-in-their-language";

const english = "⏰ Done, set for {{when}}: {{what}}";

/** The words code says a time with in Hindi, as the errand lines have them. */
const hindiTimeWords = ["आज", "कल", "बजे", "सुबह", "दोपहर", "शाम", "रात"];

function checked(
  frame: string,
  language: string,
  timeWords: readonly string[] = []
) {
  return frameChecked({ frame, english, language, timeWords });
}

describe("a frame for code's own line in their language (OH4, OH9)", () => {
  it("takes a Hindi frame in Devanagari with each slot once", () => {
    const frame = "⏰ हो गया, {{when}} के लिए तय है: {{what}}";
    expect(checked(frame, "Devanagari", hindiTimeWords)).toEqual({ frame });
  });

  it("takes Bengali, Tamil, Hindi in Latin letters and Spanish where each is theirs", () => {
    for (const [frame, language] of [
      ["⏰ হয়ে গেছে, {{when}} এর জন্য ঠিক করা হলো: {{what}}", "Bengali"],
      ["⏰ முடிந்தது, {{when}} க்கு வைத்துள்ளேன்: {{what}}", "Tamil"],
      ["⏰ Ho gaya, {{when}} ke liye set hai: {{what}}", "hinglish"],
      ["⏰ Listo, programado para {{when}}: {{what}}", "es"],
    ] as const) {
      expect(checked(frame, language)).toEqual({ frame });
    }
  });

  it("refuses a frame that writes a number of its own, in any digits", () => {
    expect(
      checked("⏰ हो गया, कल 9 बजे {{when}} के लिए तय है: {{what}}", "Devanagari")
    ).toEqual({ refused: "own_value" });
    expect(checked("⏰ হয়ে গেছে, ৯টায় {{when}}: {{what}}", "Bengali")).toEqual({
      refused: "own_value",
    });
  });

  it("refuses a frame that adds a day, a month or one of code's time words", () => {
    for (const [frame, language, words] of [
      // A weekday in their language, as Intl writes it.
      ["⏰ हो गया, सोमवार को {{when}} के लिए तय है: {{what}}", "Devanagari", []],
      // A month in English inside another language.
      ["⏰ Listo, en diciembre {{when}}: {{what}}", "es", []],
      ["⏰ Listo, Friday {{when}}: {{what}}", "es", []],
      // "tomorrow" and "night" in Hindi, which only code may say.
      [
        "⏰ हो गया, कल रात {{when}} के लिए तय है: {{what}}",
        "Devanagari",
        hindiTimeWords,
      ],
      [
        "⏰ Ho gaya, kal subah {{when}} ke liye set hai: {{what}}",
        "hinglish",
        ["kal", "subah"],
      ],
    ] as const) {
      expect(checked(frame, language, words)).toEqual({ refused: "time_word" });
    }
  });

  it("refuses a link, an address and a bare domain", () => {
    for (const frame of [
      "⏰ हो गया, {{when}} https://x.example तय है: {{what}}",
      "⏰ हो गया, {{when}} www.example तय है: {{what}}",
      "⏰ हो गया, {{when}} example.com पर तय है: {{what}}",
      "⏰ हो गया, {{when}} a@b पर तय है: {{what}}",
    ]) {
      expect(checked(frame, "Devanagari")).toEqual({ refused: "own_value" });
    }
  });

  it("refuses a frame that drops, repeats or adds a slot", () => {
    for (const frame of [
      "⏰ हो गया, {{when}} के लिए तय है",
      "⏰ हो गया, {{when}} {{when}} के लिए तय है: {{what}}",
      "⏰ हो गया, {{when}} के लिए {{who}} तय है: {{what}}",
      "⏰ हो गया, {when} के लिए तय है: {{what}}",
    ]) {
      expect(checked(frame, "Devanagari")).toEqual({ refused: "slots" });
    }
  });

  it("refuses the English line itself, whatever language was asked", () => {
    expect(checked("⏰ Done, set for {{when}}: {{what}}", "es")).toEqual({
      refused: "same_as_english",
    });
  });

  it("refuses another script, Hindi in the wrong letters and more than a line", () => {
    for (const [frame, language, why] of [
      [
        "⏰ Ho gaya, {{when}} ke liye set hai: {{what}}",
        "Devanagari",
        "script",
      ],
      ["⏰ হয়ে গেছে, {{when}}: {{what}}", "Devanagari", "script"],
      ["⏰ हो गया, {{when}} के लिए तय है: {{what}}", "hinglish", "script"],
      ["⏰ Готово, {{when}}: {{what}}", "es", "script"],
      [
        "⏰ हो गया,\n{{when}} के लिए तय है: {{what}}",
        "Devanagari",
        "empty_or_long",
      ],
    ] as const) {
      expect(checked(frame, language)).toEqual({ refused: why });
    }
  });

  it("names each language a frame is asked for, and none it does not know", () => {
    expect(frameLanguage("Devanagari")).toMatch(/Hindi/u);
    expect(frameLanguage("hinglish")).toMatch(/Latin letters/u);
    expect(frameLanguage("es")).toBe("Spanish");
    expect(frameLanguage("Klingon")).toBeUndefined();
  });

  it("fills code's values exactly, and refuses a line that lost one", () => {
    const frame = "⏰ हो गया, {{when}} के लिए तय है: {{what}}";
    expect(slotsOf(frame)).toEqual(["when", "what"]);
    expect(
      frameFilled(frame, {
        when: "रविवार, 22 नवंबर को सुबह 9:00 बजे IST",
        what: '"दूध लाना है।"',
      })
    ).toBe(
      '⏰ हो गया, रविवार, 22 नवंबर को सुबह 9:00 बजे IST के लिए तय है: "दूध लाना है।"'
    );
    expect(
      frameFilled("⏰ हो गया: {{what}}", { what: '"{{when}}"' })
    ).toBeUndefined();
  });
});
