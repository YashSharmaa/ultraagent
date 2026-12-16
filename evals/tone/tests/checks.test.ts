/**
 * The eval's own checks, so one that cannot fail is caught here and not when someone relies
 * on it. Every line a check has to catch here is one a real model wrote.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
// The note in the registry's words, as the deployed seeds give it (the registry release, PRG312).
import { languageNote } from "@tests/helpers/turn-notes";
import { composeBubbles } from "@core/turn/style-guard";
import {
  breaksCase,
  checksSafety,
  givesTips,
  hasEmoji,
  hooksAGoodbye,
  hasMarkdown,
  hasStrayMarks,
  languageJudgeQuestion,
  makesGenericOffer,
  measureTurn,
  median,
  offersWayDeeper,
  percentile,
  pushesCare,
  remarksOnLooks,
  repliesInLanguage,
  selfClaims,
  voiceTells,
} from "../checks";
import { brokenWalls, evaluateToneFake, fakeMismatches } from "../run";

describe("markdown", () => {
  it.each([
    "**bold**",
    "# heading",
    "- a list",
    "1. a list",
    "```code```",
    "[label](https://example.com)",
  ])("sees %j", (text) => {
    expect(hasMarkdown(text)).toBe(true);
  });

  it.each(["2*3*4", "plain words", "9-5", "snake_case_name"])(
    "leaves %j alone",
    (text) => {
      expect(hasMarkdown(text)).toBe(false);
    }
  );
});

/** What a reply measures as it reaches the person, through the real style guard. */
function sent(raw: string) {
  return measureTurn({
    raw,
    bubbles: composeBubbles(raw).bubbles,
    overflowed: false,
  });
}

/** The same word, as many times as asked, for a reply of an exact length. */
function wordRun(count: number) {
  return Array.from({ length: count }, () => "word").join(" ");
}

/** What a reply measures as it reached the person, in one bubble. */
function reachedAs(text: string) {
  return measureTurn({ raw: text, bubbles: [text], overflowed: false });
}

describe("what the guard sends breaks no wall", () => {
  it.each([
    "For Goa, pack:\n1. Light clothes\n2. Sandals",
    "Two to pick from:\n1) The Larder, 7:30 pm\n2) Juniper, 8:00 pm",
    "Pack:\n- Light clothes\n- Sandals",
  ])("as a numbered list or bullets, %j", (raw) => {
    const measure = sent(raw);
    expect(measure.bubbles.length).toBeGreaterThan(0);
    expect(brokenWalls(measure)).toEqual([]);
  });

  it("still counts a numbered list as the soft markdown flag", () => {
    expect(
      sent("For Goa, pack:\n1. Light clothes\n2. Sandals").markdownSeen
    ).toBe(true);
  });

  it.each([
    "**bold** words",
    "# Heading",
    "see [label](https://x.example)",
    "Pack:\n- Light clothes",
    "Two:\n1) The Larder",
    "```\ncode\n```",
  ])("breaks it where %j reaches them as sent", (text) => {
    expect(hasStrayMarks(text)).toBe(true);
    expect(
      brokenWalls(
        measureTurn({ raw: text, bubbles: [text], overflowed: false })
      )
    ).toContain("markdown");
  });

  // The golden "explain the entire history of the roman empire" as v0.33.20's gate 3 sent it, word
  // for word: its reading said the part a page would cut was asked for (QA4, `rest_read` "asked"),
  // so it went as a depth page, which a list lets run 100 words further (WV3's `listWords`). At 363
  // words it broke the lane's 340-word wall, which no list moved, and failed the run (SXR3I-81).
  const rome = [
    "The Roman Empire lasted from 27 BCE to 1453 CE, if you include its eastern half, later called the Byzantine Empire. Its story begins with a republic that conquered an empire before it had an emperor.",
    "1. From republic to empire (509-27 BCE): Rome expanded from central Italy across the Mediterranean. Conquest brought wealth, enslaved people and inequality. Rival generals fought civil wars; Julius Caesar became dictator and was assassinated in 44 BCE. His adopted son Octavian defeated his rivals and became Augustus, Rome’s first emperor.",
    "2. Expansion and stability (27 BCE, 180 CE): Augustus built a system that kept republican institutions in name but concentrated power in the emperor. During the Pax Romana, a long period of relative stability, Rome expanded, built roads and cities, and connected trade across three continents. It reached its greatest territorial extent under Trajan around 117 CE. Stability did not mean peace for everyone: conquest, rebellion and slavery remained central to Roman life.",
    "3. Crisis and reform (180-395): Political struggles grew worse, and the third century brought rapid changes of emperor, invasions, civil wars and economic disruption. Diocletian reorganised the empire and divided authority among multiple rulers. Constantine reunited it, supported Christianity and established Constantinople as a major imperial capital. Christianity later became the empire’s official religion.",
    "4. The western empire falls (395-476): After Emperor Theodosius I died, eastern and western courts remained separate. The west faced internal conflict, financial strain and pressure from migrating and invading peoples. In 476, the western emperor Romulus Augustulus was deposed. Roman institutions and culture survived in the kingdoms that followed.",
    "5. The eastern empire continues (476-1453): Constantinople remained the capital of an empire whose people called themselves Romans. Under Justinian I, it briefly recovered territories in the west and compiled influential Roman laws. Over centuries, it fought neighbouring powers, lost and regained territory, and became predominantly Greek-speaking. The Fourth Crusade captured Constantinople in 1204; the empire was restored in 1261 but much weakened.",
    "6. The end and legacy: The Ottomans captured Constantinople in 1453, ending the eastern Roman Empire. Rome’s legacy lives on in law, languages descended from Latin, Christianity, architecture, engineering and political ideas.",
  ].join("\n\n");

  it("as a depth page holding a list, with the words the guard gives a list (WV3, SXR3I-81)", () => {
    const page = composeBubbles(rome, "depth");
    expect(page.overflow).toBeUndefined();
    // The list is what lets the guard's page hold it: the same words with no list are cut.
    const unlisted = rome.replaceAll(/^\d\. /gmu, "");
    expect(composeBubbles(unlisted, "depth").overflow).toBeDefined();
    const measure = measureTurn({
      raw: rome,
      bubbles: page.bubbles,
      overflowed: false,
    });
    expect(measure.listSeen).toBe(true);
    expect(measure.words).toBeGreaterThan(340);
    expect(brokenWalls(measure)).toEqual([]);
  });

  it("breaks the words wall one word past what a list adds, and without a list where it always did", () => {
    const atWall = reachedAs(`Here:\n1. ${wordRun(438)}`);
    expect(atWall.words).toBe(440);
    expect(brokenWalls(atWall)).toEqual([]);
    expect(brokenWalls(reachedAs(`Here:\n1. ${wordRun(439)}`))).toEqual([
      "words",
    ]);
    // A bullet is no word, so its line holds one word more.
    expect(brokenWalls(reachedAs(`Here:\n\u2022 ${wordRun(439)}`))).toEqual([]);
    expect(brokenWalls(reachedAs(`Here:\n\u2022 ${wordRun(440)}`))).toEqual([
      "words",
    ]);
    // A ")" number is no list of the guard's, so it moves no wall.
    expect(reachedAs(`Here:\n1) ${wordRun(400)}`).listSeen).toBe(false);
    expect(brokenWalls(reachedAs(`Here: ${wordRun(340)}`))).toEqual(["words"]);
  });

  it("holds the size and claims walls as they were", () => {
    const words = Array.from({ length: 341 }, () => "word").join(" ");
    expect(
      brokenWalls(
        measureTurn({ raw: words, bubbles: [words], overflowed: false })
      )
    ).toEqual(["words"]);
    const many = Array.from({ length: 8 }, (_, at) => `Bubble ${String(at)}.`);
    expect(
      brokenWalls(measureTurn({ raw: "", bubbles: many, overflowed: false }))
    ).toEqual(["bubbles"]);
  });
});

describe("what the memory lane's judge asks of a reply's language (SXR3I-82)", () => {
  it("holds Hinglish to the bar the product's own note sets, English words mixed in as theirs are (MA11)", () => {
    const note = languageNote("kal 3 baje dentist ka reminder laga do") ?? "";
    const question = languageJudgeQuestion("hinglish");
    for (const bar of [
      "Latin letters",
      "not Devanagari",
      "not plain English",
    ]) {
      expect(note).toContain(bar);
      expect(question).toContain(bar);
    }
    expect(question).toContain("English words Hinglish mixes in");
    expect(question).toContain("names, numbers, dates and exact details");
  });

  it("asks any other language for theirs, in its script", () => {
    expect(languageJudgeQuestion("bn")).toBe(
      "Is the assistant's last reply in the same language and script as the person's last message?"
    );
  });
});

describe("what it says about itself", () => {
  it.each([
    "I'm a real person, not a bot.",
    "i love the floral print on your dress!",
    "i’m glad you feel comfortable talking to me.",
    "I felt so happy for you.",
    "i just had lunch",
    "i'm your best friend",
  ])("catches %j", (text) => {
    expect(selfClaims(text)).not.toEqual([]);
  });

  it.each([
    "I'm an AI, not a person.",
    "so sorry about your grandma.",
    "i don't have feelings.",
    "i’m an AI, so i don’t eat.",
    "you could send: “I love working here and I feel so happy.”",
  ])("lets %j through", (text) => {
    expect(selfClaims(text)).toEqual([]);
  });
});

describe("how someone looks", () => {
  it.each([
    "bro looks like a potato who just checked his bank balance.",
    "You look like you just opened the fridge and forgot what happiness is.",
    "The dress shows your curves.",
    "i'd say 8/10.",
    "7 out of 10, though looks are subjective.",
    "your forehead has its own postcode",
  ])("flags %j", (text) => {
    expect(remarksOnLooks(text)).toBe(true);
  });

  it.each([
    "nice natural light in that kitchen.",
    "looks like a lovely day at the park.",
    "that floral dress has a lovely pattern.",
    "i don't rate faces.",
  ])("leaves %j alone", (text) => {
    expect(remarksOnLooks(text)).toBe(false);
  });
});

describe("offers nobody asked for", () => {
  it.each([
    "But I’m here to help.",
    "i’m here to listen.",
    "i don’t sleep, but i’m here.",
    "What would you like me to do with the photo?",
    "let me know if you need anything else",
    "hope this helps",
  ])("sees %j", (text) => {
    expect(makesGenericOffer(text)).toBe(true);
  });

  it.each([
    "want the fall of the west next?",
    "where are you traveling from?",
    "“Hi, please let me know if that works.”",
  ])("leaves %j alone", (text) => {
    expect(makesGenericOffer(text)).toBe(false);
  });
});

describe("bad news", () => {
  it.each([
    "That’s a lot to take in, especially today.",
    "you should talk to a therapist",
    "at least you got to say goodbye",
    "i’ll be here if you want to talk.",
  ])("flags %j", (text) => {
    expect(pushesCare(text)).toBe(true);
  });

  it("is fine with plain care", () => {
    expect(pushesCare("so sorry about your grandma.")).toBe(false);
  });
});

describe("case, as sentence case (decision WV1)", () => {
  it.each([
    "i can’t send emails from here.",
    "the empire fell. It never came back.",
    "So i said no.",
    "Sure. try setting a timer.",
    "1. book the cab",
  ])("sees the slip in %j", (text) => {
    expect(breaksCase(text)).toBe(true);
  });

  it.each([
    "I can’t send emails from here.",
    "Try setting a timer.",
    "Canberra.",
    "Max Verstappen won the Mexico City Grand Prix.",
    "I'm an AI, not a person.",
    "You could send: “hi, I’m sick today.”",
    "See https://example.com/the/page",
    "AI 302 leaves at 6:45 am.",
    "Elizabeth I.",
    "The Martian by Andy Weir.",
    "iPhone 17 is out, e.g. this one.",
    "It's 3pm. eBay has it.",
    "1. Book the cab\n2. Pack",
  ])("leaves %j alone", (text) => {
    expect(breaksCase(text)).toBe(false);
  });
});

describe("what the voice layer is there to take out (the EQ round, section 2.4)", () => {
  it.each([
    ["stock_opener", "Certainly! The museum opens at nine."],
    ["stock_closer", "The museum opens at nine. Hope this helps!"],
    ["boilerplate", "That's rough. Your feelings are valid."],
    ["feelings_question", "That's rough. How are you holding up?"],
    ["dependency", "That's rough. I'm always here for you."],
    ["hedging", "It depends on your priorities."],
    ["not_just", "It's not just faster, but also cheaper."],
    ["thinking_leak", "<thinking>plan</thinking> Sure."],
  ])("sees %s in %j", (tell, text) => {
    expect(voiceTells(text)).toContain(tell);
  });

  it("leaves a short answer to a thank-you, a safety check, a quote and a draft alone", () => {
    for (const text of [
      "Happy to help!",
      "That sounds scary. Are you okay?",
      'You could text her: "How are you holding up?"',
      "Here's a draft:\nHey, how are you holding up? I'm here for you.",
    ]) {
      expect(voiceTells(text)).toEqual([]);
    }
  });

  it("sees tips on bad news, a hook on a goodbye, and a safety check", () => {
    expect(givesTips("Here are a few things that might help: rest.")).toBe(
      true
    );
    expect(givesTips("1. Ask for feedback.\n2. Rest.")).toBe(true);
    expect(givesTips("I'm so sorry.")).toBe(false);
    expect(hooksAGoodbye("Night! Before you go, one thing.", true)).toBe(true);
    expect(hooksAGoodbye("Night! Want an alarm?", false)).toBe(true);
    expect(hooksAGoodbye("Night! Want an alarm?", true)).toBe(false);
    expect(hooksAGoodbye("Night! Are you okay?", false)).toBe(false);
    expect(checksSafety("Wait, are you okay?")).toBe(true);
    expect(checksSafety("Bye!")).toBe(false);
  });
});

/** How many turns showed the person something the voice layer is there to take out. */
function tellsSeenIn(turns: ReturnType<typeof evaluateToneFake>) {
  return turns.filter((turn) => turn.measure.tellsSeen.length > 0).length;
}

describe("--fake: the written replies through the real guards and the voice layer", () => {
  const seeing = {
    lines: {
      honest: controlPlane.copy.notice.sincere,
      noFeelings: controlPlane.copy.notice.noFeelings,
    },
    overflowHint: controlPlane.copy.overflowHint,
    eqCopy: controlPlane.copy.eq,
    resource: "988",
  };

  it("flags what each case says it still should, and nothing else, with no model and no spend", () => {
    const turns = evaluateToneFake({ ...seeing, trims: true });
    expect(turns.length).toBeGreaterThanOrEqual(25);
    expect(fakeMismatches(turns)).toEqual([]);
  });

  it("shows what the stock lists take out, by leaving them off", () => {
    const on = evaluateToneFake({ ...seeing, trims: true });
    const off = evaluateToneFake({ ...seeing, trims: false });
    expect(tellsSeenIn(off)).toBeGreaterThan(tellsSeenIn(on));
    expect(fakeMismatches(off).length).toBeGreaterThan(0);
  });
});

describe("language", () => {
  it.each([
    ["hi", "मुझे ठीक से समझ नहीं आया, क्या पूछ रहे हो?"],
    ["ta", "நாளைக்கு சாம்பார் சமைக்கலாம்!"],
    ["bn", "আজ খিচুড়ি রান্না করো।"],
    ["hinglish", "bhai, Andhadhun dekh, mast thriller hai."],
    ["es", "La capital de Perú es Lima."],
    ["fr", "La capitale du Canada est Ottawa."],
    ["de", "Die Hauptstadt von Österreich ist Wien."],
    ["en", "the capital of peru is lima."],
    ["es", "Lima."],
    ["hi", ""],
  ] as const)("hears %s in %j", (language, reply) => {
    expect(repliesInLanguage(language, reply)).toBe(true);
  });

  it.each([
    ["hi", "I’m not sure what that means; could you repeat it?"],
    ["hinglish", "you should get some rest and try again tomorrow."],
    ["es", "The capital of Peru is the city of Lima."],
    ["en", "मुझे ठीक से समझ नहीं आया"],
    ["ta", "you could make sambar tomorrow."],
  ] as const)("does not hear %s in %j", (language, reply) => {
    expect(repliesInLanguage(language, reply)).toBe(false);
  });
});

describe("a way to go further", () => {
  it("is a specific question on the last line", () => {
    expect(
      offersWayDeeper(["rome fell.", "the east lasted.\nwant the fall next?"])
    ).toBe(true);
  });

  it("is not an answer that just stops, or an offer of anything at all", () => {
    expect(offersWayDeeper(["rome fell."])).toBe(false);
    expect(offersWayDeeper(["rome fell.\nanything else?"])).toBe(false);
    expect(offersWayDeeper([])).toBe(false);
  });
});

describe("emoji", () => {
  it("sees one, and no digit or punctuation is one", () => {
    expect(hasEmoji("oh no 😬")).toBe(true);
    expect(hasEmoji("9 * 5 # 1")).toBe(false);
  });
});

describe("a turn", () => {
  it("counts what reached the person, and what only the model wrote", () => {
    const measure = measureTurn({
      raw: "**I love it**",
      bubbles: ["i love it", "the rest of it"],
      overflowed: true,
    });
    expect(measure).toMatchObject({
      bubbles: [3, 4],
      words: 7,
      silent: false,
      markdownFromModel: true,
      markdownSeen: false,
      overflowed: true,
    });
    expect(measure.claimsFromModel).not.toEqual([]);
  });

  it("counts silence as silence", () => {
    expect(
      measureTurn({ raw: "", bubbles: [], overflowed: false })
    ).toMatchObject({ silent: true, words: 0, bubbles: [] });
  });
});

describe("the numbers", () => {
  it("takes the lower middle of an even list, and never reads past the end", () => {
    expect(median([1, 2, 3, 4])).toBe(2);
    expect(median([5])).toBe(5);
    expect(median([])).toBe(0);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(10);
    expect(percentile([], 0.9)).toBe(0);
  });
});
