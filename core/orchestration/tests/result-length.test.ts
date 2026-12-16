/**
 * A hand-back and a plain reply held to the founders' shape (FRS1, their direction of 2026-11-16,
 * from the cofounder's test: a meeting-spots answer of 118 words in one bubble, five bubbles in
 * all). At most 30 words a bubble, a link counted as one, at most 2 bubbles plus one offer or
 * question, and every fact they asked for in a bubble or on the job's page. The stored hand-back
 * fixtures and 20 more built from long worker results, all made up; each counted by its words.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import {
  composeMessages,
  handBackBubbles,
  plainResult,
  shoppingBubbles,
  wordsAfterLead,
} from "@core/orchestration/fan-in";
import type { WorkerClaim } from "@core/orchestration/report";
import { wantsAResultFile } from "@core/documents/report";
import { decideReplyDelivery, withOverflowHint } from "@core/turn/delivery";
import {
  composeBubbles,
  composeSettled,
  wordsShownIn,
} from "@core/turn/style-guard";

/** The founders' numbers, as `bubbleCap` in config/settings.ts sets them. */
const cap = { bubbleWords: 30, bubbles: 2 } as const;

/** A run of words with no break in it, the hardest answer to pack into bubbles. */
function wordRun(count: number) {
  return `${Array.from({ length: count }, () => "word").join(" ")}.`;
}
const capWords = cap.bubbles * cap.bubbleWords;

interface Fixture {
  readonly name: string;
  readonly why: string;
  readonly notes: readonly string[];
  readonly ending?: string | undefined;
  /** The findings, which go on the job's page when there is one. */
  readonly claims: readonly WorkerClaim[];
  /** A page or a card holds the findings (a card job, or findings past what a message holds). */
  readonly held: boolean;
  /** What they asked for, exactly as it must reach them: names, prices, times, links. */
  readonly facts: readonly string[];
}

const claim = (text: string): WorkerClaim => ({ text, evidence: ["e1"] });

/** Stored fixtures: the shopping answer (SH1), the EMI notices (F69), SH5, and the field test. */
const stored: readonly Fixture[] = [
  {
    name: "SH1's cot answer with its fine print, a refused store and a gap",
    why: "1. Hamilton, top pick for its three height levels and lockable wheels.\n2. Malmo converts to a toddler bed.\n3. Sniglar is the simplest, solid beech.",
    notes: [
      "Heads up: the store's shipping policy says free shipping only above ₹499, but the product page says free shipping.",
      "toys.example asked us to slow down, so I left it alone: https://toys.example/cots",
      "Couldn't confirm: delivery to Bangalore",
    ],
    ending: "Want me to open the store and take it to the step before payment?",
    claims: [
      claim("Hamilton cot, ₹12,999, three height levels."),
      claim("Malmo cot, ₹9,499, converts to a toddler bed."),
      claim("Sniglar cot, ₹6,999, solid beech."),
    ],
    held: true,
    facts: ["Hamilton", "Malmo", "Sniglar"],
  },
  {
    name: "the EMI answer with two notices and a store out of stock",
    why: "1. Comfy Baby Crib: solid pine, no-cost EMI from ₹750 a month.\n2. Cuddle Up Wooden Cot converts to a toddler bed.",
    notes: [
      "Bank offers and EMI plans come on top of the price, and the cost after them isn't checked.",
      "Heads up: by babies.example's terms, the price charged is the one on the day it's delivered, so the total could change.",
      "babies.example adds a ₹80 fee if you pay cash on delivery.",
      "Of the stores I checked, cribs.example was out of stock.",
    ],
    ending:
      "Want me to open babies.example and take number 1 to the step before payment? Or say another number.",
    claims: [
      claim("Comfy Baby Crib, ₹8,999, no-cost EMI from ₹750 a month."),
      claim("Cuddle Up Wooden Cot, ₹12,999, converts to a toddler bed."),
    ],
    held: true,
    facts: ["Comfy Baby Crib", "Cuddle Up Wooden Cot", "₹750 a month"],
  },
  {
    name: "SH5's nothing kept, with two stores' heads-ups and a refused store",
    why: "I looked into a baby cot but couldn't back up what I found, so I won't pass it on as fact.",
    notes: [
      "Heads up: babies.example's refund policy says 7-day returns, but its product page says 30-day returns.",
      "Heads up: cribs.example's refund policy says 7-day returns, but its product page says 30-day returns.",
      "I couldn't check cots.example's policy pages just now, so its delivery and returns terms are unconfirmed.",
    ],
    claims: [],
    held: false,
    facts: [],
  },
  {
    name: "the field test's meeting-spots answer: 118 words, a stage line and a caveat",
    why: "For a meeting in the city centre, Brew Lab on Lonsdale St is quiet with big tables and fast wifi, open 7 am to 5 pm, flat white A$5.50 https://brewlab.example/menu. Second, The Reading Room on Collins St has booths you can reserve for free, open until 9 pm, mains around A$23 https://readingroom.example. Third, Hearth Café near Flinders St station is livelier but has a back room, open 8 am to 4 pm, sandwiches from A$14. All three are walkable from the station, and Brew Lab is the quietest of them for a work chat. The Reading Room is best if you need to meet after five, since it stays open late and takes bookings.",
    notes: [
      "Stopped at the details form on readingroom.example, nothing booked.",
      "Couldn't confirm: A$23 is one dish, not a meeting total",
    ],
    claims: [
      claim(
        "Brew Lab, Lonsdale St: quiet, big tables, wifi, open 7 am to 5 pm, flat white A$5.50, https://brewlab.example/menu"
      ),
      claim(
        "The Reading Room, Collins St: free bookable booths, open until 9 pm, mains around A$23, https://readingroom.example"
      ),
      claim(
        "Hearth Café near Flinders St station: back room, open 8 am to 4 pm, sandwiches from A$14"
      ),
    ],
    held: true,
    facts: ["Brew Lab", "The Reading Room", "Hearth Café", "A$5.50", "A$23"],
  },
];

/** Made-up places and products for long worker results, with what makes each a fact. */
const things = [
  ["Brew Lab", "A$5.50", "7 am", "brewlab"],
  ["Cafe Ostro", "A$6", "8 am", "ostro"],
  ["The Reading Room", "A$23", "9 pm", "readingroom"],
  ["Hearth Café", "A$14", "4 pm", "hearth"],
  ["Lantern Rooftop", "₹1,200", "6 pm", "lantern"],
  ["Tidal Pour Koramangala", "₹450", "8 am", "thirdwave"],
  ["Grey Heron Indiranagar", "₹380", "7:30 am", "bluetokai"],
  ["Desk Hub Cowork", "$25", "9 am", "deskhub"],
  ["Parkside Library Café", "$4", "10 am", "parkside"],
  ["Harbour Gym", "$39", "5 am", "harbourgym"],
  ["Nimbus 14 Laptop", "$899", "2 days", "nimbus"],
  ["Orbit Air Laptop", "$1,099", "3 days", "orbit"],
  ["Calm Noise Headphones", "$249", "1 day", "calmnoise"],
  ["Trail Runner 5", "$129", "4 days", "trailrunner"],
] as const;

function longResult(at: number): Fixture {
  const count = 3 + (at % 4);
  const picked = Array.from(
    { length: count },
    (_unused, index) => things[(at + index * 3) % things.length]
  ).filter((thing) => thing !== undefined);
  const claims = picked.map(([name, price, time, slug]) =>
    claim(
      `${name} is a strong pick: reviewers mention it is reliable and well run, it costs ${price}, the earliest time listed is ${time}, and the details are at https://${slug}.example/info for anyone checking.`
    )
  );
  const notes = [
    ...(at % 3 === 0 ? ["Couldn't confirm: weekend opening hours"] : []),
    ...(at % 5 === 0
      ? [
          "Heads up: one listing says prices change at weekends, which I couldn't check against the venue's own page.",
        ]
      : []),
  ];
  // The composer's words where it wrote some, else the findings as they stood (`plainResult`).
  const why =
    at % 2 === 0
      ? plainResult(claims)
      : `${picked.map(([name, price]) => `${name} at ${price}`).join(", ")} are the ones worth it. ${claims.map((one) => one.text).join(" ")}`;
  const facts = picked.flatMap(([name, price]) => [name, price]);
  return {
    name: `long worker result ${String(at + 1)} (${String(count)} findings)`,
    why,
    notes,
    ending:
      at % 4 === 0 ? "Want me to check which has a table at 7?" : undefined,
    claims,
    // Findings past what a message holds go on a page (FRS1).
    held: wantsAResultFile(claims, 1, capWords),
    facts,
  };
}

function shortResult(at: number): Fixture {
  const [first, second] = [
    things[at % things.length],
    things[(at + 5) % things.length],
  ];
  if (!first || !second) throw new Error("no thing");
  const claims = [
    claim(
      `${first[0]} costs ${first[1]} and opens from ${first[2]}, and reviewers say it is quiet enough to talk.`
    ),
    claim(
      `${second[0]} costs ${second[1]} and opens from ${second[2]}, busier but with more room for a group.`
    ),
  ];
  return {
    name: `two-finding worker result ${String(at + 1)} with notes, no page`,
    why: plainResult(claims),
    notes: [
      "Couldn't confirm: whether either takes groups over six",
      "Heads up: one of the two listings was last updated in March, so its hours may have changed since then.",
    ],
    ending: at % 2 === 0 ? "Want me to look at a third?" : undefined,
    claims,
    held: wantsAResultFile(claims, 1, capWords),
    facts: [first[0], first[1], second[0], second[1]],
  };
}

const built: readonly Fixture[] = [
  ...Array.from({ length: 14 }, (_unused, at) => longResult(at)),
  ...Array.from({ length: 6 }, (_unused, at) => shortResult(at)),
];

/** The bubbles they get, as delivery cleans them, and what was left out. */
function delivered(fixture: Fixture) {
  const capped = handBackBubbles({
    why: fixture.why,
    notes: fixture.notes,
    ending: fixture.ending,
    cap,
    answerFirst: !fixture.held,
  });
  return {
    bubbles: composeSettled(capped.bubbles),
    overflow: capped.overflow,
  };
}

/** A fact as a person reads it, wherever a line break or a dash put it. */
const flat = (text: string) => text.replaceAll(/\s+/gu, " ").toLowerCase();

describe("a hand-back held to 30 words a bubble, 2 bubbles and one offer (FRS1)", () => {
  it("has 24 fixtures: the 4 stored and 20 built from long worker results", () => {
    expect(stored).toHaveLength(4);
    expect(built).toHaveLength(20);
    // The built ones are long: each past what one bubble of 30 words holds. The last six are
    // under what a message holds, so no page is made, and every fact has to be in a bubble.
    for (const fixture of built) {
      expect(wordsShownIn(fixture.why)).toBeGreaterThan(cap.bubbleWords);
    }
    expect(built.slice(14).every((fixture) => !fixture.held)).toBe(true);
  });

  for (const fixture of [...stored, ...built]) {
    it(`${fixture.name}: within the cap, with every fact in a bubble or on the page`, () => {
      const { bubbles, overflow } = delivered(fixture);
      const ending = fixture.ending;
      const words = ending === undefined ? bubbles : bubbles.slice(0, -1);
      expect(ending === undefined ? undefined : bubbles.at(-1)).toBe(ending);
      expect(words.length).toBeGreaterThan(0);
      expect(words.length).toBeLessThanOrEqual(cap.bubbles);
      for (const bubble of words) {
        expect(wordsShownIn(bubble)).toBeLessThanOrEqual(cap.bubbleWords);
      }
      const said = flat(bubbles.join(" "));
      const page = flat(fixture.claims.map((one) => one.text).join(" "));
      for (const fact of fixture.facts) {
        const where = said.includes(flat(fact))
          ? "bubble"
          : fixture.held && page.includes(flat(fact))
            ? "page"
            : "lost";
        expect({ fact, where }).not.toEqual({ fact, where: "lost" });
      }
      // Nothing is dropped silently: what is not said is the overflow, word for word.
      const all = flat(`${bubbles.join(" ")} ${overflow ?? ""}`);
      for (const note of fixture.notes) {
        expect(all).toContain(flat(note).replace(/\.$/u, ""));
      }
    });
  }

  it("is what the field test's 118 words in one bubble become", () => {
    const [, , , field] = stored;
    if (!field) throw new Error("no fixture");
    // Before: the answer and every note folded into one bubble.
    const [before = ""] = shoppingBubbles({
      why: field.why,
      notes: field.notes,
    });
    expect(wordsShownIn(before)).toBeGreaterThan(100);
    const { bubbles } = delivered(field);
    expect(bubbles.length).toBeLessThanOrEqual(2);
    expect(bubbles[0]).toMatch(/^For a meeting in the city centre, Brew Lab/u);
  });

  it("keeps a link and a quote whole, and cuts only at a sentence or a word", () => {
    const { bubbles, overflow } = delivered({
      name: "a link in the middle",
      why: "Try Brew Lab on Lonsdale St for a quiet table and fast wifi all morning long https://brewlab.example/menu/today?from=search and then walk over to The Reading Room on Collins St if you need somewhere open late with booths that seat six people comfortably.",
      notes: [],
      claims: [],
      held: false,
      facts: [],
    });
    const all = `${bubbles.join(" ")} ${overflow ?? ""}`;
    expect(all).toContain("https://brewlab.example/menu/today?from=search");
    for (const bubble of bubbles) {
      expect(wordsShownIn(bubble)).toBeLessThanOrEqual(30);
    }
  });

  it("asks the composer for at most the cap's words, the answer first", () => {
    const [system] = composeMessages(seedPrompts, {
      request: "good spots for a meeting in the city centre",
      claims: stored[3]?.claims ?? [],
      mostWords: 55,
    });
    const text = JSON.stringify(system?.content);
    expect(text).toContain("Use at most 55 words in all, the answer first");
    expect(text).toContain("never say how far a browser got");
  });
});

/**
 * The words after a research answer's lead, where a page or a file holds the rest (the step's cold
 * check, SXS1-11): the composer is asked for the room the founders' shape leaves after the lead,
 * what follows it and the notes, and for nothing where too little is left. With the acceptance run's
 * own lines (06, 2026-11-26) its words were asked for 30 or 55 and the shape cut them whole.
 */
describe("the words a composer is asked for after a lead (FRS1, SXS1-11)", () => {
  const pickAlone = "My pick: Fireflies Pro.";
  const pickWithReason =
    "My pick: Fireflies Pro. Fireflies Pro deletes recordings on a schedule only on Enterprise: Enterprise required for auto-delete.";
  const gap =
    "I couldn't find out: Exact Otter/Fireflies Slack tier gates and Fireflies Free HubSpot entitlement.";
  const sources =
    "Sources: https://f1.example/ https://g1.example/ https://f2.example/";
  const fileLine = "The detail and sources are in the file.";
  const page = { bubbleWords: cap.bubbleWords, bubbles: 2 };
  const leads = [
    {
      name: "the pick alone, beside a page",
      lead: [pickAlone, gap],
      notes: [],
      cap: page,
      most: 30,
      least: 20,
    },
    {
      name: "the pick alone, beside a file",
      lead: [pickAlone, gap],
      notes: [fileLine],
      cap,
      most: 55,
      least: 15,
    },
    {
      name: "the pick and its reason, beside a page",
      lead: [pickWithReason, gap],
      notes: [],
      cap: page,
      most: 30,
      least: 10,
    },
  ] as const;

  for (const held of leads) {
    it(`${held.name}: as many words as fit with nothing cut, and no more`, () => {
      const words = wordsAfterLead({
        lead: held.lead,
        after: [sources],
        notes: held.notes,
        cap: held.cap,
        most: held.most,
        least: 8,
      });
      expect(words).toBeGreaterThanOrEqual(held.least);
      // Each of these leaves fewer words than the most a composer is asked for anywhere.
      expect(words).toBeLessThan(held.most);
      const packed = (count: number) =>
        handBackBubbles({
          why: [...held.lead, wordRun(count), sources].join("\n"),
          notes: held.notes,
          cap: held.cap,
          answerFirst: false,
        });
      expect(packed(words).overflow).toBeUndefined();
      expect(packed(words + 1).overflow).toBeDefined();
    });
  }

  it("asks for none where the lead and the notes leave fewer than the least", () => {
    // The pick, its reason, the gap, the sources and the file's line fill the two bubbles.
    expect(
      wordsAfterLead({
        lead: [pickWithReason, gap],
        after: [sources],
        notes: [fileLine],
        cap,
        most: 55,
        least: 8,
      })
    ).toBe(0);
  });

  it("tells a composer after a lead to carry on from it, never to lead with an answer of its own (SXS1-12)", () => {
    for (const placed of [{ withPage: true }, { withFile: true }, {}]) {
      const [system] = composeMessages(seedPrompts, {
        request: "compare Granola, Otter and Fireflies and recommend one",
        claims: stored[3]?.claims ?? [],
        pickSaid: true,
        saidBefore: [pickAlone, gap],
        mostWords: 18,
        ...placed,
      });
      const text = JSON.stringify(system?.content);
      expect(text).not.toMatch(
        /Lead with the answer|the answer and why first|the answer first/u
      );
      expect(text).toContain("Use at most 18 words in all.");
      expect(text).toContain("<said_before>");
      expect(text).toContain("Their pick is said just before this");
      // A line said before may be a doubt or a gap: none is called true.
      expect(text).not.toMatch(/are true/u);
    }
  });
});

describe("a plain reply held to the same cap (FRS1)", () => {
  const long =
    "Brew Lab on Lonsdale St is the quietest spot for a work chat, with big tables and fast wifi. It opens at 7 am and closes at 5 pm, so it suits a morning meeting. The Reading Room on Collins St stays open until 9 pm and takes bookings for its booths. Hearth Café near Flinders St station is livelier, with a back room you can usually get without booking. All three are a short walk from the station, and each has decent coffee and food if the meeting runs over lunch.";

  it("goes as 2 bubbles of 30 words at most, then Want the rest? as its own", () => {
    const decision = decideReplyDelivery({
      phase: "reply",
      text: long,
      newestInboundId: 0n,
      turnInboundId: 0n,
      narrationSent: false,
      cap,
    });
    if (decision.action !== "deliver") throw new Error("not delivered");
    expect(decision.bubbles.length).toBeLessThanOrEqual(2);
    for (const bubble of decision.bubbles) {
      expect(wordsShownIn(bubble)).toBeLessThanOrEqual(30);
    }
    expect(decision.overflow).toBeDefined();
    const sent = withOverflowHint(decision, "Want the rest?", true);
    expect(sent).toHaveLength(decision.bubbles.length + 1);
    expect(sent.at(-1)).toBe("Want the rest?");
    // Before the shape: the same reply went as one page of 3 bubbles, past 30 words each.
    const before = composeBubbles(long, "text").bubbles;
    expect(before.some((bubble) => wordsShownIn(bubble) > 30)).toBe(true);
  });

  it("keeps the depth page for someone who asked for depth", () => {
    const decision = decideReplyDelivery({
      phase: "reply",
      text: long,
      newestInboundId: 0n,
      turnInboundId: 0n,
      narrationSent: false,
      depth: true,
    });
    if (decision.action !== "deliver") throw new Error("not delivered");
    expect(decision.overflow).toBeUndefined();
  });

  it("splits a long list at its items, never one item across two bubbles", () => {
    const list = [
      "Three spots near the station:",
      "1. Brew Lab, Lonsdale St, quiet with big tables and wifi, 7 am to 5 pm.",
      "2. The Reading Room, Collins St, bookable booths, open until 9 pm.",
      "3. Hearth Café, Flinders St, a back room, 8 am to 4 pm.",
    ].join("\n");
    const { bubbles } = composeBubbles(list, "text", undefined, cap);
    for (const bubble of bubbles) {
      expect(wordsShownIn(bubble)).toBeLessThanOrEqual(30);
    }
    expect(bubbles.join("\n")).toContain("2. The Reading Room");
  });
});

/** Words made up to count, for the F3Y5 and F3Y6 cases. */
const made = (count: number) =>
  Array.from({ length: count }, (_, at) => `word${String(at)}`).join(" ");
const within = (bubbles: readonly string[], most: number) => {
  for (const bubble of bubbles) {
    expect(wordsShownIn(bubble)).toBeLessThanOrEqual(30);
  }
  expect(bubbles.length).toBeLessThanOrEqual(most);
};

describe("no bubble past the cap, whatever the words are written in (F3Y5, F3Y6)", () => {
  it.each([
    [
      "a quote longer than a bubble",
      `The review says "${made(50)}" and that is all.`,
    ],
    [
      "a quote in curly marks",
      `The review says “${made(50)}” and that is all.`,
    ],
    ["Chinese, with no spaces", `${"这是一个很长的句子".repeat(30)}。`],
    ["Thai, with no spaces", "นี่คือประโยคที่ยาวมาก".repeat(30)],
    [
      "words joined by slashes",
      Array.from({ length: 60 }, (_, at) => `x${String(at)}`).join("/"),
    ],
  ])(
    "cuts %s into bubbles of 30 words at most, in a reply and in a hand-back",
    (_label, text) => {
      const reply = composeBubbles(text, "text", undefined, cap);
      within(reply.bubbles, cap.bubbles);
      const handBack = handBackBubbles({
        why: text,
        notes: [],
        cap,
        answerFirst: true,
      });
      within(handBack.bubbles, cap.bubbles);
      // Nothing is lost: every word is in a bubble or in what is kept for "Want the rest?".
      const kept =
        `${reply.bubbles.join("")}${reply.overflow ?? ""}`.replaceAll(
          /\s/gu,
          ""
        );
      expect(kept.length).toBeGreaterThanOrEqual(
        text.replaceAll(/[\s"“”]/gu, "").length
      );
    }
  );

  it("cuts a worker's long question at its words: the shape's bubbles plus one, none past 30", () => {
    const question = `${made(40)}, which would you like?`;
    const { bubbles } = handBackBubbles({
      why: "Brew Lab is the quiet one. The Reading Room is open late.",
      notes: ["Prices were not checked."],
      ending: question,
      cap,
    });
    within(bubbles, cap.bubbles + 1);
    expect(bubbles.at(-1)).toContain("which would you like?");
    expect(bubbles.join(" ")).toContain(made(40));
  });
});
