import { truncationMarker } from "../../ports/llm";
import { describe, expect, it } from "vitest";
import { workSentinel } from "../../ports/llm";
import {
  asksForDepth,
  bubbleLimits,
  composeLine,
  composeBubbles,
  composeSettled,
  carriesOnSentence,
  settleCase,
  withSentencesWhole,
  withoutLeakedThinking,
  wordsIn,
} from "../style-guard";
import { handBackBubbles } from "../../orchestration/fan-in";
import { firstLineOf } from "../../orchestration/words";
import { taskCopySchema } from "../../control-plane/types";

describe("markdown", () => {
  it.each([
    ["**bold** and __strong__", "bold and strong"],
    ["*italic* text", "italic text"],
    ["# Heading\nbody", "Heading\nbody"],
    ["> quoted", "quoted"],
    ["`code` here", "code here"],
    ["```js\nconst a = 1;\n```", "const a = 1;"],
    ["[the docs](https://example.com/a)", "the docs https://example.com/a"],
    ["![pic](https://example.com/a.png)", "pic https://example.com/a.png"],
  ])("strips %j", (input, expected) => {
    expect(composeBubbles(input).bubbles.join("\n")).toBe(expected);
  });

  it("keeps a list in one bubble, each item on its own line with a bullet", () => {
    const { bubbles } = composeBubbles("- one\n- two\n- three");
    expect(bubbles).toEqual(["\u2022 one\n\u2022 two\n\u2022 three"]);
  });

  it("keeps a numbered list's numbers, and the line that leads into it", () => {
    const { bubbles } = composeBubbles(
      "Five things are off:\n1) one\n2. two\n3. three\nWant me to draft the email?"
    );
    expect(bubbles).toEqual([
      "Five things are off:\n1. one\n2. two\n3. three",
      "Want me to draft the email?",
    ]);
  });

  it("keeps underscores and asterisks inside words", () => {
    expect(composeBubbles("snake_case_name and 2*3*4").bubbles).toEqual([
      "snake_case_name and 2*3*4",
    ]);
  });

  // The acceptance run's flight link (28, 19): `__` pairs inside it were read as bold, so
  // `CP_______wGY` went out as `CP___wGY` and Google opened an empty search (C3).
  const flightLink =
    "https://www.google.com/travel/flights/search?tfs=CBwQAhooEgoyMDI2LTEyLTI1agwIAhIIL20vMDlmMDdyDAgDEggvbS8wNmY1MkABSAFwAYIBCwj___________AZgBAQ&tfu=CmxDalJJ__x_YV9CbHV3bnNRQUN__CP_______wGY&hl=en&curr=USD";

  it("sends a link with runs of underscores and asterisks byte for byte (C3)", () => {
    expect(composeSettled([`From google.com: ${flightLink}`])).toEqual([
      `From google.com: ${flightLink}`,
    ]);
    expect(
      composeSettled([`**Cheapest:** IndiGo at $421 ${flightLink} *today*`])
    ).toEqual([`Cheapest: IndiGo at $421 ${flightLink} today`]);
    expect(composeBubbles(`See ${flightLink}`).bubbles).toEqual([
      `See ${flightLink}`,
    ]);
  });

  it("keeps a code span's own words as they are, and still loses the marks round a whole link (C3)", () => {
    expect(composeSettled(["Run `__init__` and `a*b*c` once"])).toEqual([
      "Run __init__ and a*b*c once",
    ]);
    expect(composeSettled([`The page: **${flightLink}**`])).toEqual([
      `The page: ${flightLink}`,
    ]);
    expect(composeSettled([`[the search](${flightLink})`])).toEqual([
      `the search ${flightLink}`,
    ]);
  });

  // C3's cold check: the lift took the marks that close a bold or an italic with the link wherever
  // punctuation followed them, or the marks were underscores, so ** or __ went out stuck to the
  // link, which then opened another address.
  it.each([
    [
      "**Pick: IndiGo https://www.google.com/travel/flights?tfs=CP___x**,",
      "Pick: IndiGo https://www.google.com/travel/flights?tfs=CP___x,",
    ],
    [
      "**Book here: https://shop.example/p/123**.",
      "Book here: https://shop.example/p/123.",
    ],
    [
      "__Book here: https://shop.example/p/123__",
      "Book here: https://shop.example/p/123",
    ],
    ["_see https://shop.example/p/123_", "see https://shop.example/p/123"],
    ["*Note: https://shop.example/a*,", "Note: https://shop.example/a,"],
    [
      "(**see https://wiki.example/Foo_(bar)**)",
      "(see https://wiki.example/Foo_(bar))",
    ],
    [`Fares: *${flightLink}*.`, `Fares: ${flightLink}.`],
  ])(
    "loses the marks that close right after a link, whatever follows them: %j (C3)",
    (input, expected) => {
      expect(composeSettled([input])).toEqual([expected]);
    }
  );

  it("keeps a code span right after a link as its own words, with nothing of ours left in (C3)", () => {
    expect(composeSettled(["https://x.example/a`b`"])).toEqual([
      "https://x.example/ab",
    ]);
    expect(composeSettled([`See ${flightLink}\`__now__\` today`])).toEqual([
      `See ${flightLink}__now__ today`,
    ]);
  });

  it("keeps a link's own last marks where nothing on the line closes them (C3)", () => {
    for (const line of [
      "Two pages: https://a.example/x_ and https://b.example/y_",
      "https://a.example/x__ and https://b.example/y__",
      "Search https://shop.example/find?q=cab* now",
    ]) {
      expect(composeSettled([line])).toEqual([line]);
    }
  });
});

describe("dashes", () => {
  it("never lets an em dash through", () => {
    const { bubbles } = composeBubbles("sure — it's open – go now");
    expect(bubbles.join(" ")).not.toMatch(/[–—]/u);
    expect(bubbles).toEqual(["sure, it's open, go now"]);
  });

  it("keeps a numeric range readable", () => {
    expect(composeBubbles("open 9–5 today").bubbles).toEqual([
      "open 9-5 today",
    ]);
  });

  it("keeps a range of times readable, and does not turn it into a list", () => {
    expect(composeBubbles("dinner runs 7 pm–11:30 pm").bubbles).toEqual([
      "dinner runs 7 pm-11:30 pm",
    ]);
  });
});

describe("bubbles", () => {
  it("keeps a short reply as one bubble", () => {
    expect(composeBubbles("hey, all good. you?").bubbles).toEqual([
      "hey, all good. you?",
    ]);
  });

  it("treats a line break as a separate bubble", () => {
    expect(composeBubbles("got it\nanything else?").bubbles).toEqual([
      "got it",
      "anything else?",
    ]);
  });

  it("sends at most three, merging lines to stay in that", () => {
    const { bubbles, overflow } = composeBubbles("a\nb\nc\nd\ne");
    expect(bubbles.length).toBeLessThanOrEqual(bubbleLimits.maxBubbles);
    expect(bubbles.join("\n").split("\n")).toEqual(["a", "b", "c", "d", "e"]);
    expect(overflow).toBeUndefined();
  });

  it("splits a long line on sentence boundaries", () => {
    const sentence = "This sentence is about forty characters.";
    const { bubbles } = composeBubbles(Array(8).fill(sentence).join(" "));
    expect(bubbles.length).toBeGreaterThan(1);
    for (const bubble of bubbles) {
      expect(bubble.length).toBeLessThanOrEqual(bubbleLimits.softChars);
      expect(bubble.trim().endsWith(".")).toBe(true);
    }
  });

  it("never splits inside an address", () => {
    const url = `https://example.com/${"x".repeat(240)}`;
    const { bubbles } = composeBubbles(`here it is: ${url} ok`);
    expect(bubbles.join(" ")).toContain(url);
  });

  it("returns what did not fit instead of dropping it", () => {
    const sentence = "This sentence is about forty characters.";
    const text = Array(40).fill(sentence).join(" ");
    const { bubbles, overflow } = composeBubbles(text);
    expect(bubbles).toHaveLength(bubbleLimits.maxBubbles);
    expect(overflow?.length).toBeGreaterThan(0);
    const seen = `${bubbles.join(" ")} ${overflow ?? ""}`;
    expect(seen).toBe(text);
  });
});

describe("silence and control tokens", () => {
  it("treats empty and whitespace as silence", () => {
    expect(composeBubbles("").bubbles).toEqual([]);
    expect(composeBubbles(" \n\n ").bubbles).toEqual([]);
  });

  it("never lets the work sentinel through", () => {
    expect(composeBubbles(workSentinel).bubbles).toEqual([]);
    expect(composeBubbles(`on it ${workSentinel}`).bubbles).toEqual(["on it"]);
  });

  it("gives a single line for a status or failure message", () => {
    expect(composeLine("one\ntwo")).toEqual(["one"]);
  });
});

describe("control tokens, in every form a model writes them", () => {
  it.each([
    ["[[work]]", ""],
    ["[[WORK]]", ""],
    ["[[ work ]]", ""],
    ["[work]", ""],
    ["[[work]].", "."],
    ["sure [[Work]] thing", "sure thing"],
  ])("takes %s out of what a person sees", (given, expected) => {
    const { bubbles } = composeBubbles(given);
    expect(bubbles.join(" ")).toBe(expected);
  });

  it("leaves a word in brackets inside a sentence alone", () => {
    expect(composeBubbles("open the [Work] tab").bubbles).toEqual([
      "open the [Work] tab",
    ]);
  });

  it("hears that a reply was cut off, and does not show the marker", () => {
    const composed = composeBubbles(`this stops in the mid${truncationMarker}`);
    expect(composed.bubbles).toEqual(["this stops in the mid"]);
    expect(composed.overflow).toBeDefined();
  });
});

describe("citations", () => {
  it("does not spend a bubble on a source in brackets", () => {
    const { bubbles } = composeBubbles(
      "Perseverance found dust on the suits ([jpl.nasa.gov](https://jpl.nasa.gov/news?utm_source=openai))."
    );
    expect(bubbles).toEqual(["Perseverance found dust on the suits."]);
  });

  it("takes tracking off an address it keeps", () => {
    const { bubbles } = composeBubbles(
      "see https://example.com/page?utm_source=openai for more"
    );
    expect(bubbles).toEqual(["see https://example.com/page for more"]);
  });

  it("keeps the rest of a query string", () => {
    const { bubbles } = composeBubbles(
      "see https://example.com/page?utm_source=openai&id=7"
    );
    expect(bubbles).toEqual(["see https://example.com/page?id=7"]);
  });
});

describe("words", () => {
  it.each([
    ["gif. hard g, like gift.", 5],
    ["don't stop", 2],
    ["call +91 99999 00088", 4],
    ["", 0],
    [
      "\u092e\u0947\u0930\u0940 \u0928\u094c\u0915\u0930\u0940 \u0932\u0917 \u0917\u0908!",
      4,
    ],
  ])("counts %j as %i", (text, count) => {
    expect(wordsIn(text)).toBe(count);
  });

  it("finds words in a script written with no spaces", () => {
    expect(wordsIn("\u4eca\u5929\u5929\u6c14\u5f88\u597d")).toBeGreaterThan(1);
  });
});

/** What came back, in order, with nothing added: the way to check nothing was lost. */
function everything(composed: ReturnType<typeof composeBubbles>) {
  return [...composed.bubbles, composed.overflow ?? ""].join(" ").trim();
}

const romanEmpire =
  "Rome began as a city traditionally founded in 753 BCE, then became a republic in 509 BCE. Over centuries it conquered Italy and much of the Mediterranean. Civil wars ended the republic, and Augustus became the first emperor in 27 BCE.\n\nThe empire reached its greatest territorial extent under Trajan in 117 CE. It brought roads, cities and Roman law across a vast territory, but depended heavily on conquest and enslaved labor. In the third century, civil wars, invasions and economic troubles nearly tore it apart. Later emperors restored stability, and Christianity became the empire\u2019s dominant religion.\n\nThe western empire fell in 476 CE, when its last emperor in Italy was deposed. The eastern empire, based in Constantinople and now called Byzantine, survived for nearly another thousand years. It lost and regained territory before the Ottomans captured Constantinople in 1453, ending Roman imperial rule.";

describe("a wall of text", () => {
  it("never reaches a person: the founder's first test, as it was written", () => {
    const { bubbles, overflow } = composeBubbles(romanEmpire);
    expect(bubbles.length).toBeLessThanOrEqual(bubbleLimits.maxBubbles);
    for (const bubble of bubbles) {
      expect(bubble.length).toBeLessThanOrEqual(bubbleLimits.hardChars);
    }
    expect(wordsIn(bubbles.join(" "))).toBeLessThanOrEqual(100);
    expect(overflow).toContain("1453");
  });

  it("stops at a sentence, not part way through one", () => {
    const { bubbles } = composeBubbles(romanEmpire);
    expect(bubbles.at(-1)).toMatch(/[.!?]$/u);
  });

  it("loses nothing that did not fit", () => {
    expect(
      everything(composeBubbles(romanEmpire)).replaceAll(/\s+/gu, " ")
    ).toBe(romanEmpire.replaceAll(/\s+/gu, " "));
  });

  it("does not ask about the last few words of something nearly short enough", () => {
    const sentence =
      "Short enough sentence that runs about ten words long here.";
    const composed = composeBubbles(Array(9).fill(sentence).join(" "));
    expect(composed.overflow).toBeUndefined();
  });

  it("cuts a long answer before the words run out, whatever the bubbles could hold", () => {
    const line = "one two three four five six seven eight nine ten.";
    const composed = composeBubbles(Array(14).fill(line).join(" "));
    expect(wordsIn(composed.bubbles.join(" "))).toBeLessThanOrEqual(80);
    expect(composed.overflow).toBeDefined();
  });

  it("splits Hindi at its own full stop", () => {
    const sentence =
      "\u092f\u0939 \u090f\u0915 \u091b\u094b\u091f\u093e \u0935\u093e\u0915\u094d\u092f \u0939\u0948 \u091c\u094b \u0926\u0938 \u0936\u092c\u094d\u0926\u094b\u0902 \u0938\u0947 \u0925\u094b\u0921\u093c\u093e \u0932\u0902\u092c\u093e \u0939\u0948 \u0914\u0930 \u0906\u0917\u0947 \u091a\u0932\u0924\u093e \u0930\u0939\u0924\u093e \u0939\u0948\u0964";
    const { bubbles } = composeBubbles(Array(6).fill(sentence).join(" "));
    expect(bubbles.length).toBeGreaterThan(1);
    for (const bubble of bubbles) expect(bubble.endsWith("\u0964")).toBe(true);
  });
});

describe("an exact detail", () => {
  const filler =
    "This is a sentence of plain background that nobody needs to act on today.";
  const padded = (...tail: readonly string[]) =>
    [...Array.from({ length: 8 }, () => filler), ...tail].join(" ");

  it.each([
    ["a phone number", "Call +91 99999 00088 for a table."],
    ["a link", "Renew at https://www.passportindia.gov.in today."],
    ["a price", "The fee is \u20b91,500 for 36 pages."],
    ["a price in words", "The fee is Rs 1500 for 36 pages."],
    ["a time", "Be there by 6:45 am."],
    ["a time with no minutes", "Doors close at 8pm sharp."],
    ["a flight", "Your flight is AI 302 from terminal three."],
    ["a code", "Your code is K1234567 and it runs out soon."],
    ["a date", "It moves to 14 Nov at the latest."],
    ["an email address", "Write to help@example.com about it."],
  ])("carries %s past where the page would have ended", (_name, detail) => {
    const plain = composeBubbles(padded());
    expect(plain.overflow).toBeDefined();
    const { bubbles, overflow } = composeBubbles(padded(detail));
    expect(bubbles.join(" ")).toContain(detail);
    expect(bubbles.length).toBeLessThanOrEqual(bubbleLimits.maxBubbles);
    expect(overflow).toBeUndefined();
  });

  it.each([
    ["a year", "Constantinople fell in 1453."],
    ["a span of years", "The war ran from 1914-1918 across Europe."],
    ["the name of a galaxy", "The first black hole pictured sat in M87."],
    ["a number with a comma", "About 6,500 people lived there."],
  ])("does not take %s in a lesson for one", (_name, sentence) => {
    const composed = composeBubbles(padded(sentence));
    expect(composed.bubbles.join(" ")).not.toContain(sentence);
    expect(composed.overflow).toContain(sentence);
  });

  it.each([
    "Your gate is B12 today.",
    "The PNR is 6EX4Q2 for this one.",
    "Her room: 4B, on the left.",
  ])("reads %j as one", (detail) => {
    expect(composeBubbles(padded(detail)).bubbles.join(" ")).toContain(detail);
  });

  it("stops right after the detail, so what follows still waits", () => {
    const composed = composeBubbles(
      padded("Call +91 99999 00088 for a table.", filler, filler)
    );
    expect(composed.bubbles.join(" ")).toContain("00088");
    expect(composed.overflow).toContain("background");
  });

  it("has a limit too: past it, the rest waits and they are asked", () => {
    const composed = composeBubbles(
      [
        ...Array.from({ length: 40 }, () => filler),
        "Call +91 99999 00088 for a table.",
      ].join(" ")
    );
    expect(composed.bubbles.length).toBeLessThanOrEqual(
      bubbleLimits.maxBubbles
    );
    expect(composed.overflow).toContain("00088");
  });
});

describe("words in quotes", () => {
  it("keeps a draft in one message, so it can be copied", () => {
    const draft =
      "\u201cHi Mr Sharma, the kitchen tap has been leaking since Monday and it is getting worse every day. Could you please get it fixed by Friday? It is wasting a lot of water, and I would rather not call a plumber myself. Thanks, Asha\u201d";
    const { bubbles } = composeBubbles(`here's a draft:\n${draft}`, "depth");
    expect(bubbles).toEqual(["here's a draft:", draft]);
  });

  it("keeps its line breaks", () => {
    const draft =
      "\u201cHi Mr Sharma,\nThe tap is leaking.\nThanks, Asha\u201d";
    expect(composeBubbles(draft).bubbles).toEqual([draft]);
  });
});

describe("how much someone asked for", () => {
  const line = "one two three four five six seven eight nine ten.";

  it.each([
    "explain in detail how a mortgage works",
    "give me the long version",
    "step by step please",
    "i want a deep dive on this",
    "write me an email to my landlord",
    "draft a leave request",
    "write 500 words on this",
    "detail mein batao",
  ])("hears depth in %j", (words) => {
    expect(asksForDepth(words)).toBe(true);
  });

  it.each([
    "explain the entire history of the roman empire",
    "tell me everything about black holes",
    "how does the stock market work",
    "what's the capital of peru",
    "write",
  ])("does not hear it in %j", (words) => {
    expect(asksForDepth(words)).toBe(false);
  });

  it("gives depth a longer page, still in pieces", () => {
    const text = Array(20).fill(line).join(" ");
    expect(composeBubbles(text).overflow).toBeDefined();
    const { bubbles, overflow } = composeBubbles(text, "depth");
    expect(overflow).toBeUndefined();
    expect(bubbles.length).toBeGreaterThan(1);
    expect(bubbles.length).toBeLessThanOrEqual(5);
    for (const bubble of bubbles)
      expect(bubble.length).toBeLessThanOrEqual(420);
  });

  it("still has an end, however much they asked for", () => {
    const composed = composeBubbles(Array(60).fill(line).join(" "), "depth");
    expect(composed.overflow).toBeDefined();
    expect(wordsIn(composed.bubbles.join(" "))).toBeLessThanOrEqual(260);
  });

  it("never leaves part of a question out, however long it runs", () => {
    const text = Array(60).fill(line).join(" ");
    const { bubbles, overflow } = composeBubbles(text, "whole");
    expect(overflow).toBeUndefined();
    expect(bubbles.join(" ")).toBe(text);
  });
});

describe("one convention for case: sentence case (decision WV1)", () => {
  it.each([
    ["the empire fell in 476.", "The empire fell in 476."],
    ["it works. it really does.", "It works. It really does."],
    ["i can't send emails from here.", "I can't send emails from here."],
    ["i\u2019m so sorry.", "I\u2019m so sorry."],
    ["so i can't and i won't.", "So I can't and I won't."],
    ["line one\nthe second line", "Line one\nThe second line"],
    ["sure.", "Sure."],
    ["done! want the rest?", "Done! Want the rest?"],
    ["1. one\n2. two", "1. One\n2. Two"],
    ["theek hai, kal subah 9 baje.", "Theek hai, kal subah 9 baje."],
    ["doors open at 6 p.m. today.", "Doors open at 6 p.m. today."],
    ["so do i.", "So do I."],
    ["**sure** here you go", "**Sure** here you go"],
    ["- one\n- two", "- One\n- Two"],
  ])("settles %j", (given, expected) => {
    expect(settleCase(given)).toBe(expected);
  });

  it.each([
    "The Martian by Andy Weir.",
    "iPhone 17 is out.",
    "eBay has it.",
    "3pm works.",
    "amazon.in has it cheaper.",
    "AI 302 leaves at 6:45.",
    "Fwd: from accounts@vendor.example",
    "That's a no from me, even for you \ud83d\ude04",
    "\u092e\u0947\u0930\u0940 \u0928\u094c\u0915\u0930\u0940 \u0932\u0917 \u0917\u0908!",
    "i.e. this one.",
  ])("leaves %j as it is", (given) => {
    expect(settleCase(given)).toBe(given);
  });

  it("leaves words in quotes and addresses alone", () => {
    expect(
      settleCase("you could send: \u201cthe tap leaks. i need it fixed.\u201d")
    ).toBe("You could send: \u201cthe tap leaks. i need it fixed.\u201d");
    expect(settleCase("see https://example.com/the/page now.")).toBe(
      "See https://example.com/the/page now."
    );
    expect(settleCase('tell them "i am sick today" and stop.')).toBe(
      'Tell them "i am sick today" and stop.'
    );
  });
});

describe("an answer like an invoice check (decision WV3)", () => {
  const answer = [
    "Yes, five things are off:",
    "1. Templates: 3 x $450 is $1,350, not $1,250.",
    "2. The landing page is billed twice, at $1,650 each.",
    "3. The subtotal should be $8,270, not $8,720.",
    "4. GST is labelled 18% but $1,744 is 20%. At 18% it is $1,569.60.",
    "5. Net 30 from 3 November is 3 December, not 13 November.",
    "The corrected total is $7,752.60, so you'd be overcharged $2,711.40.",
    "Want me to draft a note to Northwind asking for a corrected invoice?",
  ].join("\n");

  it("goes in three bubbles at most, the list in one, with every cent and the offer", () => {
    const { bubbles, overflow } = composeBubbles(answer);
    expect(bubbles.length).toBeLessThanOrEqual(3);
    expect(bubbles[0]).toContain("1. Templates");
    expect(bubbles[0]).toContain("5. Net 30");
    expect(bubbles.join("\n")).toContain("$7,752.60");
    expect(bubbles.join("\n")).toContain("$2,711.40");
    expect(bubbles.at(-1)).toContain("Northwind");
    expect(overflow).toBeUndefined();
  });
});

describe("a model's thinking, leaked into its words (the EQ round, section 2.4)", () => {
  it("goes whole, wherever the block stands, and says so for the count", () => {
    expect(
      withoutLeakedThinking(
        "<thinking>They sound upset. Keep it short.</thinking>\nUgh, that's rough. Want me to move the 3pm?"
      )
    ).toEqual({
      text: "Ugh, that's rough. Want me to move the 3pm?",
      leaked: true,
    });
    expect(
      withoutLeakedThinking(
        'Sure. <thinking type="plan">check the calendar</thinking>Done.'
      ).text
    ).toBe("Sure. Done.");
  });

  it("takes everything after one left open at the start, and everything before a stray close", () => {
    expect(withoutLeakedThinking("<thinking>half a thought").text).toBe("");
    expect(withoutLeakedThinking("half a thought</thinking> Here.").text).toBe(
      "Here."
    );
  });

  it("leaves a reply with none as it was, byte for byte", () => {
    const text = "Your <b>table</b> is booked for 8.";
    expect(withoutLeakedThinking(text)).toEqual({ text, leaked: false });
  });

  it("never reaches a bubble, on any path", () => {
    expect(
      composeBubbles("<thinking>plan it</thinking>Your flight is at 9.").bubbles
    ).toEqual(["Your flight is at 9."]);
  });
});

describe("a job's first line, said for a bare acknowledgement (CV-5, decision KB6)", () => {
  const tasks = taskCopySchema.parse({});

  it.each([
    [
      "flight",
      "Looking into flights to Goa now, checking fares, times and bags.",
    ],
    [
      "shopping",
      "Looking into flights to Goa now, checking prices, stock and delivery.",
    ],
    [
      "research",
      "Looking into flights to Goa now, checking a few sources against each other.",
    ],
  ])(
    "names what a %s job will check, and keeps it whole through the guard",
    (kind, said) => {
      const line = firstLineOf("on it", "flights to Goa", tasks, kind);
      expect(line).toBe(said);
      expect(composeBubbles(settleCase(line)).bubbles).toEqual([said]);
    }
  );

  it("names the subject alone for a kind with no checks, and keeps a model's own line", () => {
    expect(firstLineOf("ok", "the lease", tasks, "made-up")).toBe(
      "Looking into the lease now."
    );
    expect(firstLineOf(undefined, "the lease", tasks)).toBe(
      "Looking into the lease now."
    );
    expect(
      firstLineOf(
        "Reading the lease for the break clause.",
        "the lease",
        tasks,
        "research"
      )
    ).toBe("Reading the lease for the break clause.");
  });
});

// W33 (ruling R14): blank lines survive the filter. Before it, `normalize` folded every run of
// line breaks into one, so a draft written in paragraphs reached the chat as one block (S14, S26).
describe("blank lines survive (W33)", () => {
  it("keeps a quoted note's paragraphs inside its one bubble (S26)", () => {
    const note =
      "“Dear Mr. Mehta,\n\nWe would be delighted if you could join us for dinner at our home this Saturday at 8 pm.\n\nWarm regards”";
    expect(composeBubbles(note).bubbles).toEqual([note]);
  });

  it("keeps a quoted draft's paragraphs after a list, with no empty bubble (S14)", () => {
    const draft =
      "“Hi Lena,\n\nThanks for the call. We’re planning for the 15-user pilot to start on 8 December.\n\nWe’ll follow up with the security answers.\n\nBest,\nYash”";
    const { bubbles } = composeBubbles(
      `Actions\n• Sam, security answers by 23 Nov.\n• Dhruv, pricing one-pager by 24 Nov.\n\nDraft to Lena (not sent):\n\n${draft}`,
      "depth"
    );
    expect(bubbles).toContain(draft);
    expect(bubbles.every((bubble) => bubble.trim() !== "")).toBe(true);
  });

  it("never makes an empty bubble out of a blank line", () => {
    expect(composeBubbles("One thing.\n\nAnother thing.").bubbles).toEqual([
      "One thing.",
      "Another thing.",
    ]);
  });

  it("keeps a paragraph break where two lines share a bubble", () => {
    expect(
      composeBubbles("First.\n\nSecond.\nThird.\nFourth.").bubbles
    ).toEqual(["First.\n\nSecond.", "Third.", "Fourth."]);
  });

  it("folds three or more line breaks to one blank line, never more", () => {
    const { bubbles } = composeBubbles("“Hi Sam,\n\n\n\nSee you at 6.”");
    expect(bubbles).toEqual(["“Hi Sam,\n\nSee you at 6.”"]);
  });

  it("keeps a single line break as one", () => {
    expect(composeBubbles("- one\n- two").bubbles).toEqual(["• one\n• two"]);
  });
});

// OS-1 (the o15 round): one piece is one bubble. A line ending ":" keeps the plain lines it leads
// into in its bubble until a blank line, and a line left open on a comma takes the line after it,
// by the lines' shape alone. The replay's S12 sent a fee's lead-in and its three yearly lines as
// three bubbles; the variants are far from it.
describe("one piece, one bubble (OS-1)", () => {
  it("keeps a breakdown with the line that leads into it (the replay's S12, as it was sent)", () => {
    const answer = [
      "Licence fee alone over the 36-month lock-in is ₹75,00,600, excluding GST:",
      "Year 1: ₹1,80,000/month × 12 = ₹21,60,000",
      "Year 2: ₹2,07,000/month × 12 = ₹24,84,000",
      "Year 3: ₹2,38,050/month × 12 = ₹28,56,600",
      "",
      "Before signing, push back on:",
      "1. Lock-in and termination: you owe the remaining fee if you leave.",
      "2. Renewal and notice: renewal is at a fee the licensor alone sets.",
      "",
      "Which matters most to your company: flexibility to exit early, or certainty of staying?",
    ].join("\n");
    const { bubbles, overflow } = composeBubbles(answer, "depth");
    expect(overflow).toBeUndefined();
    expect(bubbles).toEqual([
      answer.split("\n\n")[0],
      answer.split("\n\n")[1],
      answer.split("\n\n")[2],
    ]);
  });

  it("does the same in Devanagari, on the shaped text page", () => {
    const answer =
      "कुल खर्च:\nपहला महीना: ₹12,000\nदूसरा महीना: ₹14,500\nतीसरा महीना: ₹9,800";
    const { bubbles } = composeBubbles(answer, "text", undefined, {
      bubbleWords: 30,
      bubbles: 2,
    });
    expect(bubbles).toEqual([answer]);
  });

  it("stops at a blank line, at a line that leads into its own, and before a question", () => {
    const answer = [
      "Ihr Tag sieht so aus:",
      "Abflug 07:15 ab Wien",
      "Ankunft 09:40 in Lissabon",
      "Hotel ab 15:00:",
      "Rua Augusta 12",
      "Soll ich das Taxi buchen?",
    ].join("\n");
    expect(composeBubbles(answer, "depth").bubbles).toEqual([
      "Ihr Tag sieht so aus:\nAbflug 07:15 ab Wien\nAnkunft 09:40 in Lissabon",
      "Hotel ab 15:00:\nRua Augusta 12",
      "Soll ich das Taxi buchen?",
    ]);
  });

  it("keeps a lead-in's lines whole on a shaped page only while they fit one bubble", () => {
    const line = "one two three four five six seven eight nine ten";
    const { bubbles } = composeBubbles(
      `Three things:\n${line}\n${line}\n${line}`,
      "text",
      undefined,
      { bubbleWords: 30, bubbles: 2 }
    );
    for (const bubble of bubbles)
      expect(wordsIn(bubble)).toBeLessThanOrEqual(30);
    expect(bubbles[0]).toBe(`Three things:\n${line}\n${line}`);
  });

  it("never leaves a sign-off or a greeting on its own", () => {
    expect(
      composeBubbles("Thanks for the help today.\nWarm regards,\nNoor").bubbles
    ).toEqual(["Thanks for the help today.", "Warm regards,\nNoor"]);
    expect(composeBubbles("सादर,\nअनन्या").bubbles).toEqual(["सादर,\nअनन्या"]);
  });

  it("leaves lines with no lead-in as they were", () => {
    expect(composeBubbles("got it\nanything else?").bubbles).toEqual([
      "got it",
      "anything else?",
    ]);
    expect(composeBubbles("First.\n\nSecond.\nThird.").bubbles).toEqual([
      "First.",
      "Second.",
      "Third.",
    ]);
  });
});

// OS-3 and ruling E4 (the o15 round): a draft is one bubble with its paragraphs, a lead-in before it
// and at most one offer after, found by its shape: a short greeting left open on a comma, its body,
// a short sign-off left open on a comma and the name under it. The replay's S26 and S14 sent letters
// as four bubbles each.
describe("a draft is one bubble (OS-3, E4)", () => {
  it("sends the replay's S26 note as one bubble", () => {
    const note = [
      "Dear Mr. Raghav Mehta,",
      "We would be delighted if you could join us for dinner at our home this Saturday at 8 pm. Please let us know if you can attend.",
      "Warm regards,",
      "Kabir",
    ].join("\n");
    expect(composeBubbles(note, "depth").bubbles).toEqual([note]);
  });

  it("keeps an email's header lines, its paragraphs and its name together, apart from the lead-in and the offer (the replay's S14 shape)", () => {
    const email = [
      "To: tomas.berg@example.org",
      "Subject: Next steps on the warehouse lease",
      "",
      "Hej Tomas,",
      "",
      "Thank you for walking us through the site on Tuesday. We would like to move ahead with the two-year option, starting in March, once your legal team has shared the final draft.",
      "",
      "Could you also confirm whether the loading bay is included in the monthly rate? It was not clear from the plan we were given, and it changes our numbers.",
      "",
      "Best,",
      "Ines",
    ].join("\n");
    const { bubbles, overflow } = composeBubbles(
      `Draft, not sent:\n${email}\n\nWant me to send it from your mail?`,
      "depth"
    );
    expect(overflow).toBeUndefined();
    expect(bubbles).toEqual([
      "Draft, not sent:",
      email,
      "Want me to send it from your mail?",
    ]);
  });

  it("finds a letter in Devanagari, with a slot for the name still in it", () => {
    const letter =
      "प्रिय सुनीता जी,\nशनिवार शाम सात बजे हमारे घर खाने पर आइए। आपका आना हमें बहुत अच्छा लगेगा।\nसादर,\n[Your name]";
    expect(composeBubbles(letter, "depth").bubbles).toEqual([letter]);
  });

  it('goes whole on the founders\' shaped page too, rather than behind "Want the rest?"', () => {
    const body = Array(4)
      .fill("We are looking forward to seeing you there and hearing your news.")
      .join(" ");
    const letter = `Hi Priyanka,\n${body}\nCheers,\nOmar`;
    const { bubbles, overflow } = composeBubbles(
      `Here it is:\n${letter}`,
      "text",
      undefined,
      { bubbleWords: 30, bubbles: 2 }
    );
    expect(bubbles).toEqual(["Here it is:", letter]);
    expect(overflow).toBeUndefined();
  });

  it("reads no letter into lines that only look like one at the start", () => {
    expect(
      composeBubbles(
        "Sure,\nthe shop opens at 9 and closes at 6.\nWant the address?"
      ).bubbles
    ).toEqual([
      "Sure,\nthe shop opens at 9 and closes at 6.",
      "Want the address?",
    ]);
  });
});

// OX9 (the o15 fix stage): the same pieces in other shapes. A lead-in written ":-" or with a
// full-width colon, or with a blank line before its lines; a letter whose sign-off has no comma, and
// one with a title under the name.
describe("one piece, one bubble, in other shapes (OX9)", () => {
  it.each([
    "Payment details:-\nAccount: 004512\nIFSC: KKBK0000123\nName: Meher Traders",
    "支払いの内訳：\n家賃 80,000円\n光熱費 12,000円\n合計 92,000円",
    "Here's the breakdown:\n\nRent 1,200\nUtilities 180\nTotal 1,380",
  ])("keeps %j as one bubble", (text) => {
    expect(composeBubbles(text, "depth").bubbles).toEqual([text]);
  });

  it("still ends a lead-in's block at the next blank line", () => {
    expect(
      composeBubbles(
        "Here's the breakdown:\n\nRent 1,200\nUtilities 180\n\nPay it by Friday.",
        "depth"
      ).bubbles
    ).toEqual([
      "Here's the breakdown:\n\nRent 1,200\nUtilities 180",
      "Pay it by Friday.",
    ]);
  });

  it.each([
    "Hi Ana,\nThe venue is booked for the 14th and the deposit is paid.\nThanks\nRohan",
    "नमस्ते रीना जी,\nकल की बैठक दो बजे होगी।\nधन्यवाद\nअर्जुन",
    "Dear Ms Halloran,\nPlease find the signed lease attached.\nRegards,\nArjun Nair\nOps lead",
  ])("keeps the letter %j whole", (letter) => {
    expect(composeBubbles(letter, "depth").bubbles).toEqual([letter]);
  });
});

// QM3: one piece of writing is one bubble. A draft held in quotes keeps its header lines, and a
// title of a few words goes with the list under it, by the shape of the lines alone.
describe("a quoted draft and a titled list stay whole (QM3)", () => {
  it("keeps the header lines of a draft written in quotes with it, apart from the lead-in", () => {
    const draft = [
      "Para: compras@ejemplo.es",
      "Asunto: Pedido de sillas para la sala",
      "",
      "“Hola Marta,",
      "",
      "Te escribo para confirmar el pedido de doce sillas para la sala de reuniones. ¿Podrías enviarme la factura proforma antes del viernes?",
      "",
      "Un saludo,",
      "Jordi”",
    ].join("\n");
    const { bubbles } = composeBubbles(
      `Here's the email, not sent:\n\n${draft}`,
      "depth"
    );
    expect(bubbles).toEqual(["Here's the email, not sent:", draft]);
  });

  it("keeps a quoted message with only a subject line whole, in another script", () => {
    const draft =
      "विषय: कल की बैठक\n\n“नमस्ते सुरेश जी,\n\nकल की बैठक दोपहर तीन बजे होगी। कृपया पिछली रिपोर्ट साथ लाइए।\n\nधन्यवाद,\nअनीता”";
    expect(composeBubbles(draft, "depth").bubbles).toEqual([draft]);
  });

  it("sends a one-word title with the numbered list under it, in one bubble", () => {
    const list =
      "Steps\n1. Unplug the router for thirty seconds.\n2. Plug it back in and wait for the light.\n3. Run the speed test again.";
    expect(composeBubbles(list, "depth").bubbles).toEqual([list]);
  });

  it("sends a title over a bulleted list in Spanish with it too", () => {
    const list =
      "Pendientes\n• Pagar la luz\n• Llamar al casero\n• Renovar el seguro";
    expect(composeBubbles(list, "depth").bubbles).toEqual([list]);
  });

  it("leaves a short line that ends a sentence, or a question, apart from a list", () => {
    const { bubbles } = composeBubbles(
      "Done.\n1. Moved the dentist to Friday.\n2. Kept the gym on Monday.",
      "depth"
    );
    expect(bubbles[0]).toBe("Done.");
    const asked = composeBubbles(
      "Which one?\n1. The blue one\n2. The green one",
      "depth"
    ).bubbles;
    expect(asked[0]).toBe("Which one?");
  });

  it("joins no title to plain sentences under it", () => {
    const { bubbles } = composeBubbles(
      "Quick update\nThe parcel left the depot this morning and should reach you by six.",
      "depth"
    );
    expect(bubbles).toHaveLength(2);
  });
});

// Acceptance scenario 07 of 2026-11-26: "the deck isn't done and I've slept maybe 4 hours" is best
// met with an offer to take the deck off their hands and the two questions its plan needs. Held to
// the founders' shape, a reply like that lost its second question behind "Want the rest?". Up to
// `asks` short questions it ends on now go after the shaped bubbles, a bubble of their own,
// wherever the answer before them fits (SXS2-2).
describe("the short questions a shaped reply ends on (SXS2-2)", () => {
  const cap = { bubbleWords: 30, bubbles: 2, asks: 2, askWords: 15 };
  const offer = [
    "Rough night, and a moved call: let's make this smaller.",
    "Send me what you have, slides, an outline or a few bullet points, and I'll turn it into a clean deck while you sleep.",
    "What time is the call tomorrow?",
    "What's the one thing the deck has to land?",
  ].join("\n");

  it("carries both questions after the answer, where the old shape cut the second one", () => {
    const { bubbles, overflow } = composeBubbles(offer, "text", undefined, cap);
    expect(overflow).toBeUndefined();
    expect(bubbles).toEqual([
      "Rough night, and a moved call: let's make this smaller.",
      "Send me what you have, slides, an outline or a few bullet points, and I'll turn it into a clean deck while you sleep.",
      "What time is the call tomorrow?\nWhat's the one thing the deck has to land?",
    ]);
    // Without `asks`, the shape is as it was: the second question goes behind "Want the rest?".
    const before = composeBubbles(offer, "text", undefined, {
      bubbleWords: 30,
      bubbles: 2,
    });
    expect(before.overflow).toBe("What's the one thing the deck has to land?");
  });

  it("carries no more than `asks` of them, and no long one", () => {
    const three = `${offer}\nAnd who will be on it?`;
    expect(
      composeBubbles(three, "text", undefined, cap).overflow
    ).toBeDefined();
    const long = offer.replace(
      "What's the one thing the deck has to land?",
      "What is the single most important thing that this deck absolutely has to land with the investors tomorrow?"
    );
    expect(composeBubbles(long, "text", undefined, cap).overflow).toBeDefined();
  });

  it("carries nothing apart where the answer before the questions does not fit", () => {
    const long = [
      "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.",
      "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.",
      "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.",
      "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.",
      "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.",
      "What time is the call tomorrow?",
    ].join("\n");
    const { bubbles, overflow } = composeBubbles(long, "text", undefined, cap);
    expect(overflow).toBeDefined();
    expect(bubbles.join("\n")).not.toContain("What time is the call tomorrow?");
  });

  it("leaves a question inside the answer where it stands, and a draft's lines alone", () => {
    const { bubbles } = composeBubbles(
      "Want the short version?\nThe call moved to 9am tomorrow.",
      "text",
      undefined,
      cap
    );
    expect(bubbles).toEqual([
      "Want the short version?",
      "The call moved to 9am tomorrow.",
    ]);
  });
});

describe("a sentence the shape cuts at its words is whole again in one message (JDG16)", () => {
  // 49's variant: its first part, with its marker, is one sentence of 31 words, which the shape
  // cuts at its 30th (F3Y5); in one message the cut was a paragraph, its last words capitalised.
  const why = [
    "When is the VAT return due (I couldn't double-check this one a second way): Form VAT3 is filed every two months, by the 23rd day of the month after the period.",
    "Where do I file it: The VAT3 return is filed on the Revenue Online Service.",
  ].join("\n");
  const cap = {
    bubbleWords: 30,
    bubbles: 2,
    composeWords: 55,
    leastComposeWords: 8,
    asks: 2,
    askWords: 15,
  };

  it("joins the cut sentence on its line, and its words keep their case", () => {
    const { bubbles } = handBackBubbles({
      why,
      notes: [],
      cap,
      answerFirst: true,
    });
    // The shape still cuts it (F3Y5): this is what goes as one message.
    expect(bubbles).toHaveLength(2);
    const whole = withSentencesWhole(bubbles).map(settleCase);
    expect(whole).toEqual([why]);
    expect(whole.join("\n")).not.toMatch(/\nThe period\./u);
  });

  it("leaves bubbles that end a sentence, or open one, as they were", () => {
    const bubbles = [
      "Brew Lab is the quiet one.",
      "the Reading Room is open late",
      "",
      "and it has booths.",
      "Prices:",
      "a flat white is A$5.",
    ];
    expect(withSentencesWhole(bubbles)).toEqual(bubbles);
    expect(carriesOnSentence("open late, by the", "the period.")).toBe(true);
    expect(carriesOnSentence("open late.", "the period.")).toBe(false);
    expect(carriesOnSentence("open late", "The period.")).toBe(false);
  });
});
