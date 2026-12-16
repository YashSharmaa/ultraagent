import { describe, expect, it } from "vitest";
import { fixedLineIn, isRomanisedHindi } from "../language";
import { languageNote } from "@tests/helpers/turn-notes";

describe("Hindi in Latin letters", () => {
  it.each([
    "invoice wala bhej do",
    "kya scene hai",
    "theek hai, kal dekhte hain",
    "yaar ye kaise karna hai",
    "mera invoice kitna tha",
    "accha ek reminder laga do kal ke liye, yaar",
  ])("%s", (words) => {
    expect(isRomanisedHindi(words)).toBe(true);
    expect(languageNote(words)).toContain("romanised Hinglish");
  });

  it.each([
    "what should i do",
    "send me the invoice",
    "do it to me",
    "no go on",
    "the invoice one",
    "pick a restaurant near me for friday",
    "kal",
    "",
  ])("not %s", (words) => {
    expect(isRomanisedHindi(words)).toBe(false);
    expect(languageNote(words)).toBeUndefined();
  });
});

describe("another script", () => {
  it.each([
    ["मुझे कल याद दिलाना", "Devanagari"],
    ["நாளை நினைவூட்டு", "Tamil"],
    ["কাল মনে করিয়ে দিও", "Bengali"],
    ["明日リマインドして", "Japanese"],
    ["напомни завтра", "Cyrillic"],
    ["ذكرني غدا", "Arabic"],
  ])("%s", (words, script) => {
    expect(languageNote(words)).toContain(`${script} script`);
  });

  it("goes by what most of it is written in", () => {
    expect(
      languageNote("please remind me about the मीटिंग tomorrow")
    ).toBeUndefined();
    expect(languageNote("मुझे invoice भेज दो")).toContain("Devanagari");
  });
});

describe("a fixed line in their language", () => {
  const lines = { hinglish: "ek sec.", Devanagari: "एक सेकंड।" };

  it("goes in the language they wrote in, where one is written", () => {
    expect(
      fixedLineIn("kal 6 baje yaad dila dena mujhe", lines, "one sec.")
    ).toBe("ek sec.");
    expect(fixedLineIn("कल मुझे याद दिलाना", lines, "one sec.")).toBe("एक सेकंड।");
  });

  it("falls back to the default where none is written or nothing is read", () => {
    expect(fixedLineIn("remind me at 6", lines, "one sec.")).toBe("one sec.");
    expect(fixedLineIn("明日リマインドして", lines, "one sec.")).toBe(
      "one sec."
    );
  });
});

describe("the fixed lines in every language we open in", () => {
  const lines = {
    hinglish: "ek sec.",
    es: "un segundo.",
    fr: "une seconde.",
    pt: "um segundo.",
    de: "einen moment.",
    it: "un secondo.",
    Odia: "ଗୋଟିଏ ସେକେଣ୍ଡ।",
    Urdu: "ایک سیکنڈ۔",
    Arabic: "لحظة.",
  };

  it.each([
    ["¿qué puedo cocinar con lentejas?", "un segundo."],
    ["recuérdame mañana a las 6 que tengo dentista", "un segundo."],
    ["peux-tu me rappeler demain pour le dentiste", "une seconde."],
    ["c'est quoi le total de cette facture", "une seconde."],
    ["você pode me lembrar amanhã do dentista", "um segundo."],
    ["kannst du mich morgen an den zahnarzt erinnern", "einen moment."],
    ["puoi ricordami domani il dentista", "un secondo."],
    ["କାଲି ମୋତେ ମନେ ପକାଇ ଦେବ", "ଗୋଟିଏ ସେକେଣ୍ଡ।"],
    ["مجھے کل یاد دلانا", "ایک سیکنڈ۔"],
    ["ذكرني غدا", "لحظة."],
    ["kal 3 baje dentist ka reminder laga do", "ek sec."],
  ])("%s", (words, line) => {
    expect(fixedLineIn(words, lines, "one sec.")).toBe(line);
  });

  it.each([
    "what can i cook with lentils",
    "remind me tomorrow at 6 about the dentist",
    "send me the invoice for la casa del sol",
    "is the menu at cafe de paris any good",
    "do it to me",
    "",
  ])("stays English for %s", (words) => {
    expect(fixedLineIn(words, lines, "one sec.")).toBe("one sec.");
  });
});

// W36: an English message after Hinglish gets English. In acceptance scenarios 25 and 28, English
// questions after a Hinglish stretch were answered in Hinglish: no note said otherwise.
describe("English after Hinglish (W36)", () => {
  const before = [
    "acha, kuch simple veg dishes batao jo 2 ghante mein ban jaayein",
    "Chaar logon ke liye simple menu: jeera rice, dal tadka, aloo gobhi aur dahi.",
  ];

  it.each([
    "make me a picture of a ginger cat drinking chai at a roadside tea stall, cartoon style",
    "show me the pic here inchat",
    "my neighbour forwarded this. I'm in Tower B. what's happening this week?",
  ])("tells the turn to answer %s in English", (words) => {
    expect(languageNote(words, before)).toMatch(/Answer in English/u);
  });

  it("says the same after another script", () => {
    expect(
      languageNote("what should I cook for them", [
        "मुझे इस शनिवार को घर पर डिनर प्लान करना है",
      ])
    ).toMatch(/Answer in English/u);
  });

  it("says nothing for English after English, or for a line too short to tell", () => {
    expect(
      languageNote("show me the pic here inchat", ["make me a picture"])
    ).toBeUndefined();
    expect(languageNote("ok thanks", before)).toBeUndefined();
    expect(languageNote("show me the pic here inchat")).toBeUndefined();
  });

  it("still answers Hinglish in Hinglish, whatever came before", () => {
    expect(
      languageNote("yaar aaj ka din bahut bekaar tha", ["make me a picture"])
    ).toMatch(/romanised Hinglish/u);
  });
});
