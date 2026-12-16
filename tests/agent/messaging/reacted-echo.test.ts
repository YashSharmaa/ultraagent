/**
 * The party said twice (S22, ruling K11): a 🎉 went on "i got the job!!!" and the reply said
 * "Congrats 🎉". The placed reaction's own emoji comes out of the reply, read from the turn's
 * `reacted` tag at the send; with no tag nothing changes. Made-up words.
 */
import { describe, expect, it } from "vitest";
import { withoutReactedEmoji } from "@core/turn/delivery";

describe("a reply after a placed reaction", () => {
  it("does not say the party again, and keeps its sentences apart", () => {
    expect(
      withoutReactedEmoji(
        "You got the job! Congrats 🎉 When do you start?",
        "celebrate"
      )
    ).toBe("You got the job! Congrats! When do you start?");
    expect(withoutReactedEmoji("Congrats 🎉🎉", "celebrate")).toBe("Congrats");
    expect(withoutReactedEmoji("🥳 Congrats!", "celebrate")).toBe("Congrats!");
  });

  it("takes out only that tone's own emoji", () => {
    expect(
      withoutReactedEmoji("Congrats 🎉 Coffee on me ☕", "celebrate")
    ).toBe("Congrats! Coffee on me ☕");
    expect(withoutReactedEmoji("I'm so sorry ❤️", "love")).toBe("I'm so sorry");
    expect(withoutReactedEmoji("Congrats 🎉", "love")).toBe("Congrats 🎉");
  });

  it("keeps the lines it had", () => {
    expect(
      withoutReactedEmoji("Congrats 🎉\n\nWhen do you start?", "celebrate")
    ).toBe("Congrats\n\nWhen do you start?");
  });

  it("keeps a reply that was only the emoji: an empty reply is worse than the party said twice (KX21)", () => {
    expect(withoutReactedEmoji("🎉", "celebrate")).toBe("🎉");
  });

  it("keeps two sentences apart where the next starts small, and keeps a draft or code below as written (KX21)", () => {
    expect(
      withoutReactedEmoji("Big news 🎉 when do you start?", "celebrate")
    ).toBe("Big news, when do you start?");
    const draft =
      "Here's a note you can send:\n\n    Dear Lena,\n    Thanks ❤️ for the call 🎉.\n\n```\n  🎉  indented\n```";
    expect(withoutReactedEmoji(draft, "celebrate")).toBe(draft);
    expect(withoutReactedEmoji(draft, "thanks")).toBe(draft);
    // A line of the opening that is indented is left as it is.
    expect(withoutReactedEmoji("    Congrats 🎉", "celebrate")).toBe(
      "    Congrats 🎉"
    );
  });

  // Until KG11 every tone's emoji between two sentences became "!", grief's heart included, and a
  // Devanagari word ending in a vowel sign lost its break.
  it("keeps two sentences apart with the tone's own stop (KG11)", () => {
    expect(
      withoutReactedEmoji(
        "I'm so sorry about your dad ❤️ Take all the time you need.",
        "love"
      )
    ).toBe("I'm so sorry about your dad. Take all the time you need.");
    expect(
      withoutReactedEmoji("That's so hard 💔 Here if you want to talk.", "sad")
    ).toBe("That's so hard. Here if you want to talk.");
    expect(withoutReactedEmoji("बधाई हो 🎉 बहुत बढ़िया!", "celebrate")).toBe(
      "बधाई हो! बहुत बढ़िया!"
    );
    expect(withoutReactedEmoji("बहुत दुख हुआ 😢 मैं यहाँ हूँ", "sad")).toBe(
      "बहुत दुख हुआ। मैं यहाँ हूँ"
    );
  });

  it("takes out the heart a thank-you was given, not a different emoji (KX21)", () => {
    expect(withoutReactedEmoji("Anytime ❤️", "thanks")).toBe("Anytime");
    expect(withoutReactedEmoji("Anytime 🙏", "thanks")).toBe("Anytime 🙏");
  });
});
