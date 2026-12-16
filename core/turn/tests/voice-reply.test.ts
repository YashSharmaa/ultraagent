import { describe, expect, it } from "vitest";
import {
  asksToHear,
  saidByThem,
  speechLanguageOf,
  spokenForm,
  spokenMaxChars,
  voiceReplyReason,
} from "../voice-reply";

describe("asking to hear it", () => {
  it.each([
    "send me a voice note",
    "can you reply with a voice message?",
    "read it out loud",
    "say that out loud pls",
    "tell me in a voice note what the weather is",
    "I want to hear it",
    "voice note please",
    "explain it in audio",
    "bol ke batao kal ka plan",
    "suna do na",
    "voice note bhejo",
    "awaaz mein batao",
    "बोल कर बताओ",
    "आवाज़ में बताओ",
  ])("hears %j as asking", (words) => {
    expect(asksToHear(words)).toBe(true);
  });

  it.each([
    "what's the weather in Sydney",
    "remind me at 5",
    "did you get it?",
    "my voice is hoarse today",
    "don't send voice notes",
    "no voice messages please",
    "voice note mat bhejo",
    "आवाज़ में मत भेजो",
    "kal ka plan kya hai",
  ])("does not hear %j as asking", (words) => {
    expect(asksToHear(words)).toBe(false);
  });
});

describe("whether the answer goes as a voice note too", () => {
  it("answers a voice note with one, by default", () => {
    expect(
      voiceReplyReason({ setting: "auto", sentVoiceNote: true, words: "" })
    ).toBe("voice_in");
    expect(
      voiceReplyReason({ setting: "auto", sentVoiceNote: false, words: "hi" })
    ).toBeUndefined();
  });

  it("does what they set", () => {
    expect(
      voiceReplyReason({ setting: "always", sentVoiceNote: false, words: "hi" })
    ).toBe("always");
    expect(
      voiceReplyReason({ setting: "never", sentVoiceNote: true, words: "" })
    ).toBeUndefined();
  });

  it("lets what they say now win over what they set", () => {
    expect(
      voiceReplyReason({
        setting: "never",
        sentVoiceNote: false,
        words: "send me a voice note this once",
      })
    ).toBe("asked");
    expect(
      voiceReplyReason({
        setting: "always",
        sentVoiceNote: true,
        words: "no voice notes right now, I'm in a meeting",
      })
    ).toBeUndefined();
  });
});

describe("what the note says", () => {
  it("is the same words, without list marks, markup, links or emoji", () => {
    expect(
      spokenForm(
        "Here's the plan 🙂\n1. **Pick up** the keys\n- Drop the car at 5pm\nhttps://maps.example/abc\nMore: www.example.com/x"
      )
    ).toEqual({
      text: "Here's the plan. Pick up the keys. Drop the car at 5pm.",
      cut: false,
    });
  });

  it("leaves out a source line that is only a site's name", () => {
    expect(spokenForm("It's 21° and windy.\nbom.gov.au")).toEqual({
      text: "It's 21° and windy.",
      cut: false,
    });
  });

  it("has nothing to say for a reply that was only a link", () => {
    expect(spokenForm("https://example.com/page")).toBeUndefined();
    expect(spokenForm("👍")).toBeUndefined();
  });

  it("is cut on a sentence at about 30 seconds, and says so", () => {
    const sentence = "This is one short sentence about the trip.";
    const long = Array.from({ length: 30 }, () => sentence).join(" ");
    const spoken = spokenForm(long);
    expect(spoken?.cut).toBe(true);
    expect(spoken?.text.length).toBeLessThanOrEqual(spokenMaxChars);
    expect(spoken?.text.endsWith("trip.")).toBe(true);
  });

  it("cuts one endless sentence on a word", () => {
    const spoken = spokenForm("word ".repeat(200), 50);
    expect(spoken?.cut).toBe(true);
    expect(spoken?.text).toMatch(/^(?:word ){1,9}word…$/u);
  });

  it("pauses where an emoji stood between two sentences", () => {
    expect(
      spokenForm(
        "Haan bhai, kal yaad dila dunga 👍 Aur Meera ka birthday Friday ko hai"
      )?.text
    ).toBe(
      "Haan bhai, kal yaad dila dunga. Aur Meera ka birthday Friday ko hai."
    );
    expect(spokenForm("Love it 😍 so good")?.text).toBe("Love it so good.");
  });

  it("keeps Hindi and Hinglish as they were written", () => {
    expect(spokenForm("कल सुबह 9 बजे याद दिला दूँगा।")?.text).toBe(
      "कल सुबह 9 बजे याद दिला दूँगा।"
    );
    expect(spokenForm("Theek hai, subah 9 baje yaad dila dunga")?.text).toBe(
      "Theek hai, subah 9 baje yaad dila dunga."
    );
  });
});

describe("what language it is said in", () => {
  it("is read from the words: Hinglish, Hindi, another script, a Latin language, or English", () => {
    expect(
      speechLanguageOf("Haan bhai, kal subah 9 baje yaad dila dunga")
    ).toEqual({ code: "hi", romanised: true, mixedWithEnglish: true });
    expect(speechLanguageOf("कल सुबह 9 बजे याद दिला दूँगा।")).toEqual({
      code: "hi",
    });
    expect(speechLanguageOf("நாளை காலை நினைவூட்டுகிறேன்")).toEqual({
      code: "ta",
    });
    expect(
      speechLanguageOf("Hola, mañana te lo recuerdo por la tarde")
    ).toEqual({ code: "es" });
    expect(speechLanguageOf("I'll remind you at 9 tomorrow.")).toBeUndefined();
  });
});

describe("setting it", () => {
  it("holds to words they typed", () => {
    expect(
      saidByThem(
        "always reply in voice",
        "can you always reply in voice from now"
      )
    ).toBe(true);
    expect(
      saidByThem("voice notes mat bhejo", "yaar voice notes mat bhejo")
    ).toBe(true);
  });

  it("is not moved by someone else's words", () => {
    expect(saidByThem("always reply in voice", "what's on my calendar")).toBe(
      false
    );
    expect(saidByThem("", "always reply in voice")).toBe(false);
  });
});
