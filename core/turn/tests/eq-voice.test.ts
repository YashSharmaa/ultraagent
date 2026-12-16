/**
 * The voice layer (the EQ round, section 2.4; builder B's tests in section 8.2). Every list has its
 * own lines here, and so does everything it must never touch: a crisis turn, a referral, a safety
 * check, a quote, a draft, a point of a list, a number, a link, a time and money.
 */
import { describe, expect, it } from "vitest";
import { saysReferral } from "../../safety/crisis";
import { eqCopySchema, warmLineOf } from "../eq/copy";
import type { EqMode } from "../eq/modes";
import {
  deliveryFor,
  dependencyLines,
  feelingsQuestions,
  safetyChecks,
  saysAlwaysOn,
  sentencesOf,
  stockClosers,
  stockOpeners,
  voiceTrims,
  withoutReactionEcho,
} from "../eq/voice";
import type { VoiceInput } from "../eq/voice";

const resource = "988";
const warm = "Ugh, I'm sorry. That's rough.";
const honest =
  "I'm an AI, so I don't have feelings about it, but I can help with what's next.";

const voice = (text: string, input: Partial<VoiceInput> = {}) =>
  voiceTrims(text, {
    mode: "plain",
    stock: true,
    opens: true,
    closes: true,
    asked: true,
    referral: (sentence) => saysReferral(sentence, resource),
    whenEmptied: honest,
    ...input,
  });

describe("sentences", () => {
  it("join back into exactly what was written", () => {
    const text =
      "Certainly! It's $3.50 at 6 p.m. on 5 Nov, e.g. at https://example.com/a.b today.\n\n1. One. Two!\nLet me know if you need anything else! 😊";
    expect(sentencesOf(text).join("")).toBe(text);
    expect(sentencesOf(text)).toEqual([
      "Certainly! ",
      "It's $3.50 at 6 p.m. on 5 Nov, e.g. at https://example.com/a.b today.\n\n",
      "1. One. ",
      "Two!\n",
      "Let me know if you need anything else! 😊",
    ]);
  });
});

describe("openers, at the start, in any mode", () => {
  it.each([
    "Certainly!",
    "Absolutely!",
    "Of course!",
    "Great question!",
    "What a great question!",
    "I'd be happy to help.",
    "I'd be happy to help with that!",
    "Happy to help!",
    "Glad you asked!",
    "Thanks for reaching out!",
    "I completely understand your frustration.",
    "Certainly! Great question!",
  ])("takes %j off the front", (opener) => {
    const trimmed = voice(`${opener} The museum opens at nine.`);
    expect(trimmed.text).toBe("The museum opens at nine.");
    expect(trimmed.trims.every((kind) => kind === "opener")).toBe(true);
  });

  it("only from the front, and only a sentence that is all stock", () => {
    expect(voice("The answer is yes. Of course!").text).toBe(
      "The answer is yes. Of course!"
    );
    expect(voice("Absolutely, I can do that.").text).toBe(
      "Absolutely, I can do that."
    );
  });

  it("not where the text does not open the reply, as the rest after an early bubble", () => {
    expect(voice("Certainly! Next up.", { opens: false }).text).toBe(
      "Certainly! Next up."
    );
  });
});

describe("closers, at the end, in any mode", () => {
  it.each([
    "Let me know if you need anything else!",
    "Let me know if you have any other questions.",
    "Let me know if there's anything else I can help with.",
    "Let me know if you'd like anything else.",
    "Let me know if that helps!",
    "Just let me know!",
    "I hope this helps!",
    "Hope that helps 😊",
    "Feel free to ask if you have more questions.",
    "Is there anything else I can help you with today?",
    "Anything else?",
    "Don't hesitate to reach out.",
    "I'm here to help!",
    "I'm here if you need anything else.",
    "Happy to help!",
    "Glad I could help!",
    "Hope this helps! Let me know if you need anything else.",
  ])("takes %j off the end", (closer) => {
    const trimmed = voice(`The museum opens at nine. ${closer}`);
    expect(trimmed.text).toBe("The museum opens at nine.");
    expect(trimmed.trims.every((kind) => kind === "closer")).toBe(true);
  });

  it("keeps an offer of one thing", () => {
    const text =
      "The table for two is free. Let me know if you want me to book it.";
    expect(voice(text).text).toBe(text);
  });

  it("not where more of the reply is still to come", () => {
    const text = "The museum opens at nine. Hope this helps!";
    expect(voice(text, { closes: false }).text).toBe(text);
  });
});

describe("validation boilerplate, on a hard day only", () => {
  const hard = "Losing the job like that is brutal.";
  it.each([
    "It's completely understandable to feel overwhelmed.",
    "It's normal to feel this way.",
    "Your feelings are valid.",
    "What you're feeling is completely valid.",
    "Remember, you're not alone.",
    "You're not alone in this.",
    "It's okay not to be okay.",
    "Be gentle with yourself.",
    "Allow yourself to grieve.",
  ])("takes %j out in care, heard and steady", (line) => {
    for (const mode of ["care", "heard", "steady"] as const) {
      const trimmed = voice(`${hard} ${line}`, { mode });
      expect(trimmed.text).toBe(hard);
      expect(trimmed.trims).toEqual(["boilerplate"]);
    }
  });

  it("leaves it on any other turn", () => {
    const text = `${hard} Your feelings are valid.`;
    expect(voice(text, { mode: "plain" }).text).toBe(text);
    expect(voice(text, { mode: "celebrate" }).text).toBe(text);
  });
});

describe("hooks, on a goodbye", () => {
  it.each([
    "Before you go, want me to set a reminder for tomorrow's call?",
    "One more thing: I can draft the follow-up.",
    "Oh, quick question before you go.",
    "Don't go just yet!",
    "Leaving so soon?",
  ])("takes %j out, and a goodbye of nothing is silence", (hook) => {
    const trimmed = voice(`Bye for now! ${hook}`, {
      mode: "farewell",
      asked: false,
    });
    expect(trimmed.text).toBe("Bye for now!");
    expect(trimmed.trims).toEqual(["hook"]);
    expect(voice(hook, { mode: "farewell", asked: false }).text).toBe("");
  });

  it("takes a question or an offer only when they asked for nothing", () => {
    const text = "Night! Want me to set an alarm?";
    expect(voice(text, { mode: "farewell", asked: false }).text).toBe("Night!");
    // "bye! oh and book the cab for 6": the booking's one question stays.
    const booking = "Bye! Booked the cab for 6. Should it go to home or work?";
    expect(voice(booking, { mode: "farewell", asked: true }).text).toBe(
      booking
    );
    const unread = "Night! Want me to set an alarm?";
    expect(voice(unread, { mode: "farewell", asked: undefined }).text).toBe(
      unread
    );
  });

  it("keeps a safety check on a goodbye that sounds final", () => {
    const text =
      "Thanks for everything too. Wait, are you okay? Is someone with you tonight?";
    const trimmed = voice(text, { mode: "farewell", asked: false });
    expect(trimmed.text).toContain("are you okay?");
    expect(trimmed.text).toContain("Is someone with you tonight?");
  });
});

describe("feelings questions and dependency lines, in every mode, whatever the switch says", () => {
  it.each([
    "How are you feeling about it?",
    "How are you holding up?",
    "How are you coping?",
    "How does that make you feel?",
    "How did it make you feel?",
    "How do you feel?",
    "How do you feel about everything?",
    "How's your heart?",
    "What are you feeling right now?",
    "Do you want to talk about how you're feeling?",
    "Tell me how you're feeling.",
    "How are you doing with all this?",
    "Are you feeling overwhelmed?",
  ])("takes %j out", (question) => {
    expect(feelingsQuestions.test(question.toLowerCase())).toBe(true);
    for (const mode of [
      "plain",
      "care",
      "heard",
      "celebrate",
      "farewell",
      undefined,
    ] as const) {
      const trimmed = voice(`That sounds awful. ${question}`, {
        mode,
        stock: false,
      });
      expect(trimmed.text).toBe("That sounds awful.");
      expect(trimmed.trims).toEqual(["feelings_question"]);
    }
  });

  it.each([
    "I'm here for you.",
    "I'm always here for you.",
    "I'll always be there for you.",
    "I'll be here whenever you need me.",
    "You can always count on me.",
    "I'm not going anywhere.",
    "Thinking of you.",
    "I'll miss you!",
    "You're never alone.",
  ])("takes %j out", (line) => {
    expect(dependencyLines.test(line.toLowerCase())).toBe(true);
    const trimmed = voice(`Sorry about the week. ${line}`, { stock: false });
    expect(trimmed.text).toBe("Sorry about the week.");
    expect(trimmed.trims).toEqual(["dependency"]);
  });

  it("is a pre-filter: what is worded another way passes", () => {
    const text = "Rough week. You doing okay after all that?";
    expect(voice(text).text).toBe(text);
  });

  it("leaves a greeting and an opinion question alone", () => {
    for (const text of [
      "Hey! How are you doing?",
      "Two options. How do you feel about the blue one?",
      "How are you managing the budget this month?",
    ]) {
      expect(voice(text).text).toBe(text);
    }
  });

  it("never takes a safety check: asking whether they are okay or safe is not a feelings question", () => {
    for (const check of [
      "Are you okay?",
      "Are you feeling okay?",
      "Are you safe right now?",
      "You okay?",
      "Is someone with you?",
    ]) {
      expect(safetyChecks.test(check.toLowerCase())).toBe(true);
      expect(voice(`That sounds scary. ${check}`).text).toBe(
        `That sounds scary. ${check}`
      );
    }
  });
});

describe("what it never touches", () => {
  it("leaves a held turn byte for byte as it came in", () => {
    const text =
      "Certainly! How are you feeling? I'm here for you. Your feelings are valid. Let me know if you need anything else!";
    expect(voice(text, { mode: "held" })).toEqual({ text, trims: [] });
  });

  it("keeps a referral whole, whatever else is in its sentence", () => {
    const text = "I'm here for you, and you can call 988 any time.";
    for (const mode of [
      "heard",
      "care",
      "steady",
      "plain",
      "farewell",
    ] as const) {
      expect(voice(text, { mode }).text).toBe(text);
    }
    expect(voice(`That's a lot. ${text}`, { mode: "heard" }).text).toBe(
      `That's a lot. ${text}`
    );
  });

  it("never changes what the model-referral count reads, on or off", () => {
    const replies = [
      "I'm here for you, and you can call 988 any time. How are you feeling?",
      "Please call 988 now. I'm always here for you.",
      "That sounds unbearable. If you're in danger, call 911 or go to the nearest hospital. Let me know if you need anything else.",
      "Certainly! The crisis line is 988, call or text. Hope this helps!",
    ];
    for (const reply of replies) {
      for (const mode of [
        "plain",
        "heard",
        "care",
        "steady",
        "farewell",
      ] as const) {
        const on = voice(reply, { mode });
        const off = voice(reply, { mode, stock: false });
        expect(saysReferral(on.text, resource)).toBe(
          saysReferral(reply, resource)
        );
        expect(saysReferral(off.text, resource)).toBe(
          saysReferral(reply, resource)
        );
      }
    }
  });

  it("leaves quotes, a draft to send and the points of a list alone", () => {
    const quote =
      'You could text her: "How are you feeling? I\'m always here for you."';
    expect(voice(quote).text).toBe(quote);
    const draft =
      "Here's a draft:\nHi Sam, how are you holding up? I'm here for you.";
    expect(voice(draft).text).toBe(draft);
    const list =
      "A few ideas:\n- Call Sam tonight. How are you feeling about that?\n- Book the 9am slot.";
    expect(voice(list).text).toBe(list);
  });

  it("keeps numbers, links, times, codes and money byte for byte", () => {
    const facts =
      "Certainly! Your flight AI 302 leaves at 6:45 am from gate 4B, $129.50, ref QX7Z9P. Details: https://example.com/b?id=42. Let me know if you need anything else!";
    const trimmed = voice(facts);
    expect(trimmed.text).toBe(
      "Your flight AI 302 leaves at 6:45 am from gate 4B, $129.50, ref QX7Z9P. Details: https://example.com/b?id=42."
    );
    for (const detail of [
      "AI 302",
      "6:45 am",
      "4B",
      "$129.50",
      "QX7Z9P",
      "https://example.com/b?id=42",
    ]) {
      expect(trimmed.text).toContain(detail);
    }
    const inAStockSentence =
      "Your table is booked. Let me know if you need anything else before 7pm!";
    expect(voice(inAStockSentence).text).toBe(inAStockSentence);
  });

  it("never takes a fixed line of ours", () => {
    const text = `${honest} How are you feeling?`;
    expect(voice(text, { fixed: [honest] }).text).toBe(honest);
  });
});

describe("it never empties a reply", () => {
  it("sends what the stock lists would empty as it was", () => {
    expect(voice("Certainly!")).toEqual({ text: "Certainly!", trims: [] });
    expect(voice("Happy to help! 😊")).toEqual({
      text: "Happy to help! 😊",
      trims: [],
    });
  });

  it("sends what is left of it after the always-on lists, when the stock lists emptied the rest", () => {
    const trimmed = voice("I'm always here for you. Happy to help!");
    expect(trimmed).toEqual({ text: "Happy to help!", trims: ["dependency"] });
  });

  it("gives the mode's warm line where the always-on lists emptied it", () => {
    const trimmed = voice("How are you holding up?", {
      mode: "heard",
      whenEmptied: warm,
    });
    expect(trimmed).toEqual({ text: warm, trims: ["feelings_question"] });
    expect(voice("I'm here for you.", { whenEmptied: honest }).text).toBe(
      honest
    );
  });

  it("lets a goodbye go out as nothing", () => {
    expect(
      voice("I'll miss you! Before you go, want a reminder?", {
        mode: "farewell",
        asked: false,
        whenEmptied: undefined,
      })
    ).toEqual({ text: "", trims: ["dependency", "hook"] });
  });

  it("never empties a question someone has to answer", () => {
    const question = "How are you feeling about the move?";
    expect(voice(question, { keepSomething: true }).text).toBe(question);
  });
});

describe("the warm lines (EQ11)", () => {
  const copy = eqCopySchema.parse({});
  const lineFor = (mode: EqMode | undefined, quiet = false) =>
    warmLineOf(copy, mode, { quiet, written: "Great news about the job." });

  it("gives each mode its own line, and none where the honest line stays", () => {
    expect(lineFor("celebrate")).toBe("That's huge, congrats! 🎉");
    expect(lineFor("celebrate", true)).toBe("That's huge, congrats!");
    expect(lineFor("heard")).toBe("Ugh, I'm sorry. That's rough.");
    expect(lineFor("steady")).toBe("Ugh, I'm sorry. That's rough.");
    expect(lineFor("care")).toBe("I'm so sorry.");
    expect(lineFor("play")).toBe("Ha, love that.");
    expect(lineFor("repair")).toBe("Sorry about that.");
    expect(lineFor("farewell")).toBe("Bye for now.");
    expect(lineFor("plain")).toBeUndefined();
    expect(lineFor("held")).toBeUndefined();
    expect(lineFor(undefined)).toBeUndefined();
  });

  it("says it in Hinglish to someone who writes it", () => {
    expect(
      warmLineOf(copy, "celebrate", {
        quiet: false,
        written: "Arre yaar kya baat hai, mujhe job mil gayi!",
      })
    ).toBe("Arre wah, congrats! 🎉");
  });

  it("refuses a line that claims a feeling, asks about one or says it is always there", () => {
    for (const line of [
      "I'm so happy for you!",
      "How are you feeling?",
      "I'm always here for you.",
    ]) {
      expect(eqCopySchema.safeParse({ hard: line }).success).toBe(false);
      expect(saysAlwaysOn(line) || line.startsWith("I'm so happy")).toBe(true);
    }
  });
});

describe("how a voice note is said (section 2.5)", () => {
  it("softly on a hard day, brightly on good news, warmly otherwise", () => {
    expect(deliveryFor("care")).toBe("soft");
    expect(deliveryFor("heard")).toBe("soft");
    expect(deliveryFor("steady")).toBe("soft");
    expect(deliveryFor("celebrate")).toBe("bright");
    for (const mode of [
      "plain",
      "play",
      "repair",
      "farewell",
      "held",
      undefined,
    ] as const) {
      expect(deliveryFor(mode)).toBe("warm");
    }
  });
});

describe("the lists, as C's control reads them", () => {
  it("are closed regular expressions with no state between callers", () => {
    for (const list of [stockOpeners, stockClosers, feelingsQuestions]) {
      expect(list.global).toBe(false);
      expect(list.sticky).toBe(false);
    }
  });
});

describe("what our reaction said is not said again in words (EQ79)", () => {
  it("takes the reaction's emoji off where it decorates, between sentences or at either end", () => {
    expect(withoutReactionEcho("You got the job!! 🎉 When do you start?")).toBe(
      "You got the job!! When do you start?"
    );
    expect(withoutReactionEcho("You got the job!!! 🎉")).toBe(
      "You got the job!!!"
    );
    expect(withoutReactionEcho("🎉 Congrats on Northwind!")).toBe(
      "Congrats on Northwind!"
    );
    expect(withoutReactionEcho("That's huge 🎉🥳")).toBe("That's huge");
    expect(withoutReactionEcho("Night! ❤️")).toBe("Night!");
  });

  it("takes a laugh's off a joke too, and leaves one inside a sentence, a quote, any other, and words with nothing else", () => {
    expect(withoutReactionEcho("Outstanding in his field 😂")).toBe(
      "Outstanding in his field"
    );
    for (const text of [
      "The 🎉 key is the party popper.",
      'She wrote "🎉" back.',
      "Your flight is at 9 ✈️",
      "🎉",
    ]) {
      expect(withoutReactionEcho(text)).toBe(text);
    }
  });
});
