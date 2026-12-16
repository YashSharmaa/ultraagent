/**
 * R5 (figr5): the one figure reader's recorded lows. On the composer's path (its written answer,
 * its opening line, a pick line asked on its own), a figure is said plainly only where the words
 * ahead of it are its source's too (the Medium of CF47-2 and F4); a composed sentence whose words
 * ahead differ is read and said only on its clear yes. Everywhere else (a gap, the worker's
 * question, an errand's gist, the opener, a pick's fallbacks) and by value, the words ahead are
 * compared nowhere, pinned here from both sides. And the lows beside it: a word on the next line
 * still a figure's own (FR5-10 withdrawn), a sentence's stop after a figure's word, "3-to-5" as an id,
 * period words in other languages, a short form's stop still ending nothing (FR5-5 withdrawn); and two the reader
 * already holds, pinned. Made-up figures and pages.
 */
import { describe, expect, it } from "vitest";
import {
  moneyInWords,
  numberPhrasesIn,
  tokensOf,
  unitOf,
} from "../../compute/amounts";
import type { EvidenceItem } from "../report";
import {
  answerAsAsked,
  composedToRead,
  gapsStated,
  questionStated,
  statesByForm,
  statesOnlyWhatStood,
  toReadOnTheDecisionLayer,
  wordsAheadDiffer,
} from "../fan-in";

/** Pairs whose figure is the same value and form after it, of a different thing or the opposite. */
const otherThings: readonly (readonly [string, string])[] = [
  ["Up to $500.", "From $500."],
  ["Over $500.", "Under $500."],
  ["About $500.", "Exactly $500."],
  ["Order 48213.", "Ref 48213."],
  ["The monthly fee is A$50.", "Setup fee: A$50."],
  ["Monthly fee: A$20.", "Annual fee: A$20."],
  ["Applications open 3 Dec.", "Applications close 3 Dec."],
  ["It opens at 9 pm.", "Open until 9 pm."],
  ["Check-in from 10 am.", "Check-out by 10 am."],
  [
    "Check-in at 3 pm, check-out at 11 am.",
    "Check-in at 11 am, check-out at 3 pm.",
  ],
  ["Maximum stay 3 nights.", "Minimum stay 3 nights."],
  ["The sale starts 3 Dec.", "The sale ends 3 Dec."],
  ["Rooms are A$180 a night.", "Rooms from A$180 a night."],
];

describe("the words ahead of a figure decide what is read (CF47-2 and F4, the Medium)", () => {
  it.each(otherThings)(
    "finds the words ahead of %j differ from %j, either way round, and leaves the by-form verdict as it was",
    (one, other) => {
      expect(wordsAheadDiffer(one, [other])).toBe(true);
      expect(wordsAheadDiffer(other, [one])).toBe(true);
      // A path with no reading behind it (an opener, a pick's fallback) keeps its verdict.
      expect(statesByForm(one, [other])).toBe(true);
      expect(statesByForm(other, [one])).toBe(true);
    }
  );

  it.each(otherThings)(
    "says composed %j on %j only on the reading's clear yes",
    (one, other) => {
      const asked = (read: ReadonlySet<string>) =>
        answerAsAsked({
          written: one,
          stood: [other],
          claims: [{ text: other, evidence: ["e1"] }],
          fallback: `• ${other}`,
          request: "what does it cost",
          read,
        });
      expect(asked(new Set())).toBe(`• ${other}`);
      expect(asked(new Set([one]))).toBe(one);
    }
  );

  it.each(otherThings)(
    "keeps value mode as it was for %j on %j, and sends it to the reading",
    (one, other) => {
      // Value mode keeps its meaning for every caller that uses it alone (the brief's rule).
      expect(statesOnlyWhatStood(one, [other])).toBe(true);
      expect(composedToRead([one], [other])).toContain(one);
      expect(composedToRead([other], [one])).toContain(other);
    }
  );

  it("stands a figure whose words ahead are its source's, in any case, with nothing read", () => {
    expect(wordsAheadDiffer("Up to $500.", ["Up to $500."])).toBe(false);
    expect(wordsAheadDiffer("up to $500.", ["Up to $500."])).toBe(false);
    expect(statesByForm("Up to $500.", ["Up to $500."])).toBe(true);
    expect(statesByForm("up to $500.", ["Up to $500."])).toBe(true);
    expect(
      statesByForm("Monthly fee: A$20.", [
        "Plans. Monthly fee: A$20. Annual fee: A$200.",
      ])
    ).toBe(true);
    expect(
      statesByForm("Check-in at 3 pm, check-out at 11 am.", [
        "Check-in at 3 pm, check-out at 11 am.",
      ])
    ).toBe(true);
    expect(statesByForm("A$180 a night.", ["A$180 a night."])).toBe(true);
    expect(composedToRead(["Up to $500."], ["Up to $500."])).toEqual([]);
  });

  it("leaves a gap and the worker's question as the base says them, words ahead aside: the comparison is the composer's path's alone", () => {
    const page: EvidenceItem = {
      id: "page",
      kind: "page",
      source: "web_fetch",
      text: "Setup fee: A$50. Delivery from A$12",
    };
    const gap = "Couldn't confirm the monthly fee is A$50.";
    const question = "Want me to pay the monthly fee of A$50?";
    // Their words ahead differ from the page's ...
    expect(wordsAheadDiffer(gap, ["", page.text])).toBe(true);
    expect(wordsAheadDiffer(question, ["", page.text])).toBe(true);
    // ... and still, as on the base, each holds by form: not sent to the reading, and said, with
    // a read set or without one.
    expect(toReadOnTheDecisionLayer([gap, question], "", [page])).toEqual([]);
    expect(gapsStated([gap], "", [page])).toEqual([gap]);
    expect(gapsStated([gap], "", [page], new Set())).toEqual([gap]);
    expect(questionStated(question, "", [page])).toBe(question);
    expect(questionStated(question, "", [page], new Set())).toBe(question);
    // The same words composed are read, and said only on the reading's yes.
    expect(composedToRead([gap], ["", page.text])).toEqual([gap]);
  });

  it("keeps every gap and question that holds by form, and never one with a figure no source states", () => {
    const page: EvidenceItem = {
      id: "page",
      kind: "page",
      source: "web_fetch",
      text: "Deposit: A$200. Setup fee: A$50",
    };
    const gaps = [
      "Couldn't confirm the setup fee is A$50.",
      "Couldn't confirm the deposit is A$200.",
      "Couldn't confirm the delivery date.",
    ];
    expect(gapsStated(gaps, "", [page])).toEqual(gaps);
    const question = "Want me to pay the setup fee of A$50?";
    expect(questionStated(question, "", [page])).toBe(question);
    expect(
      gapsStated(["Couldn't confirm the setup fee is A$55."], "", [page])
    ).toEqual([]);
  });

  it("compares the words ahead of numbers in words, unvalued tokens, past abbreviations and line breaks (the cold check's FR5-CC-3)", () => {
    expect(
      wordsAheadDiffer("Up to three nights.", ["From three nights."])
    ).toBe(true);
    expect(
      wordsAheadDiffer("Up to three nights.", ["Up to three nights."])
    ).toBe(false);
    // A number in words on a figure, and on a number in words, both ways (the cold check's
    // FR5-C2-2: each pair fails with its own comparison taken out).
    expect(wordsAheadDiffer("Up to three nights.", ["From 3 nights."])).toBe(
      true
    );
    expect(wordsAheadDiffer("Up to three nights.", ["Up to 3 nights."])).toBe(
      false
    );
    expect(wordsAheadDiffer("Over a dozen.", ["Under a dozen."])).toBe(true);
    expect(wordsAheadDiffer("Over a dozen.", ["Over a dozen."])).toBe(false);
    expect(wordsAheadDiffer("Up to ₹5L.", ["From ₹5L."])).toBe(true);
    expect(wordsAheadDiffer("Up to ₹5L.", ["Up to ₹5L."])).toBe(false);
    // An abbreviation's stop ends no sentence, so "Mr" is a word ahead of the figure.
    expect(wordsAheadDiffer("Mr. Smith pays $50.", ["Smith pays $50."])).toBe(
      true
    );
    // A line break ends what is ahead, as a sentence's stop does.
    expect(wordsAheadDiffer("Total $50.", ["Shipping\nTotal $50."])).toBe(
      false
    );
    // A sentence's stop after a number word, a phrase read as a figure, or an unvalued token.
    expect(statesByForm("three nights.", ["three nights"])).toBe(true);
    expect(statesByForm("three nights.", ["3 nights"])).toBe(true);
    expect(statesByForm("₹5L off.", ["₹5L off"])).toBe(true);
    expect(statesByForm("₹5L off.", ["₹5L on"])).toBe(false);
  });

  it("reads a bound written as a mark ahead of a figure as a word of its own (FR5-16, the cold check's FR5-C2-5 and CC2-2)", () => {
    for (const [written, stood] of [
      ["Price ≤ $500.", "Price ≥ $500."],
      ["Price < $500.", "Price > $500."],
      ["Shipping is >$50.", "Shipping is <$50."],
      ["Price ~$500.", "Price $500."],
      ["Price $500.", "Price ~$500."],
      ["Price ±$5.", "Price $5."],
    ] as const) {
      expect(wordsAheadDiffer(written, [stood])).toBe(true);
      expect(composedToRead([written], [stood])).toEqual([written]);
      expect(
        answerAsAsked({
          written,
          stood: [stood],
          claims: [],
          fallback: "FALLBACK",
          request: "",
        })
      ).toBe("FALLBACK");
    }
    // The very same mark is the same bound, said with nothing read.
    expect(wordsAheadDiffer("Price ≥ $500.", ["Price ≥ $500."])).toBe(false);
    expect(wordsAheadDiffer("Shipping is <$50.", ["Shipping is <$50."])).toBe(
      false
    );
    expect(composedToRead(["Takes 3~5 days."], ["Takes 3~5 days."])).toEqual(
      []
    );
  });

  it("reads exactly the sentences whose words ahead differ, and leaves the by-form verdict alone (a property over made-up words)", () => {
    let seed = 48;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const letters = "bcdfghjklmnprstvz";
    const vowels = "aeiou";
    // A made-up word: consonant and vowel in turn, never a number, a unit or money in words.
    const word = (): string => {
      const length = 3 + Math.floor(random() * 5);
      let made = "";
      for (let at = 0; at < length; at += 1) {
        const from = at % 2 === 0 ? letters : vowels;
        made += from[Math.floor(random() * from.length)] ?? "b";
      }
      return numberPhrasesIn(made).length > 0 ||
        unitOf(made) !== undefined ||
        moneyInWords(made)
        ? word()
        : made;
    };
    const lead = () =>
      Array.from({ length: 1 + Math.floor(random() * 3) }, word).join(" ");
    const oneChanged = (words: string) => {
      const each = words.split(" ");
      const at = Math.floor(random() * each.length);
      let other = word();
      while (other === each[at]) other = word();
      return each.map((one, place) => (place === at ? other : one)).join(" ");
    };
    // Each round as it came out, and as the rule says it must: by form and by value every one
    // stands; equal words ahead need no reading, and any that differ are read.
    const came: unknown[] = [];
    const owed: unknown[] = [];
    let sames = 0;
    for (let round = 0; round < 300; round += 1) {
      const amount = `$${String(1 + Math.floor(random() * 9000))}`;
      const theirs = lead();
      // The same words, all new ones, or theirs with one word changed, often not the last, so a
      // rule that read only the word next to the figure fails (the cold check's CF48-E5).
      const draw = random();
      const ours =
        draw < 0.4 ? theirs : draw < 0.7 ? oneChanged(theirs) : lead();
      const capital = (text: string) =>
        `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
      // Either side in small letters some of the time: case is no part of the words ahead.
      const claim = `${random() < 0.3 ? ours : capital(ours)} ${amount}.`;
      const source = `${random() < 0.3 ? theirs : capital(theirs)} ${amount}.`;
      const same = ours === theirs;
      if (same) sames += 1;
      came.push([
        claim,
        statesOnlyWhatStood(claim, [source]),
        statesByForm(claim, [source]),
        wordsAheadDiffer(claim, [source]),
        composedToRead([claim], [source]),
      ]);
      owed.push([claim, true, true, !same, same ? [] : [claim]]);
    }
    expect(came).toEqual(owed);
    expect(sames).toBeGreaterThan(50);
    expect(owed.length - sames).toBeGreaterThan(50);
  });
});

describe("a figure's word on the next line is still its own (figr5-fix1, FR5-11; FR5-10 withdrawn)", () => {
  it.each([
    ["A$50", "A$50 per person", "A$50\nper person"],
    ["$499", "$499 each", "$499\neach"],
    ["$20", "$20 per user", "$20\nper user"],
    ["₹12,999", "₹12,999/night", "₹12,999\n/night"],
    ["$40", "$40 off", "$40\noff"],
    ["40", "40 kg", "40\nkg"],
    ["A$50.", "A$50 per night.", "A$50\nper night"],
  ])(
    "refuses bare %j by form on a source whose qualifier is on the next line, and stands %j",
    (bare, full, source) => {
      expect(statesByForm(bare, [source])).toBe(false);
      expect(statesByForm(full, [source])).toBe(true);
    }
  );

  it.each([
    ["Tour: A$50.", "Tour: A$50\nper person"],
    ["Room A$180.", "Room A$180\nper night"],
    ["Tickets: A$80.", "Tickets: A$80\nper person"],
    ["Total: $1,299.", "Hi,\nTotal: $1,299\nexcl. GST\nThanks"],
  ])(
    "reads composed %j on %j, and says it only on the reading's yes",
    (said, source) => {
      expect(composedToRead([said], [source])).toContain(said);
      const asked = (read: ReadonlySet<string>) =>
        answerAsAsked({
          written: said,
          stood: [source],
          claims: [{ text: source, evidence: ["e1"] }],
          fallback: "• fallback",
          request: "what does it cost",
          read,
        });
      expect(asked(new Set())).toBe("• fallback");
      expect(asked(new Set([said]))).toBe(said);
    }
  );

  it("still refuses a bare price on a next line's other item by form, failing closed (open, FR5-11)", () => {
    expect(statesByForm("₹12,999", ["₹12,999\nIn stock"])).toBe(false);
    expect(
      composedToRead(["It is ₹12,999."], ["It is ₹12,999\nIn stock"])
    ).toEqual(["It is ₹12,999."]);
  });

  it("keeps a period on the next line read as before, neither gained nor lost", () => {
    // The tree reads "A$50\na month" as A$50 a month, before this change and after it.
    const [english] = tokensOf("A$50\na month");
    expect(english?.class === "figure" ? english.figure.per : "none").toBe(
      "month"
    );
    expect(statesByForm("A$50 a month", ["A$50\na month"])).toBe(true);
    expect(statesOnlyWhatStood("A$50 a year", ["A$50\na month"])).toBe(false);
    // And a period word of another language on the next line, as the English one is read.
    const [german] = tokensOf("20 €\npro Monat");
    expect(german?.class === "figure" ? german.figure.per : "none").toBe(
      "month"
    );
    expect(
      statesOnlyWhatStood("It costs €20 a month.", ["20 €\npro Monat"])
    ).toBe(true);
    expect(
      statesOnlyWhatStood("It costs €20 a year.", ["20 €\npro Monat"])
    ).toBe(false);
  });
});

describe("the figures verifier's lows beside it", () => {
  it("(b) reads a sentence's full stop after a figure's word as no part of that word", () => {
    expect(statesByForm("10% off.", ["10% off"])).toBe(true);
    expect(statesByForm("10% off", ["10% off."])).toBe(true);
    expect(statesByForm("10% off.", ["10% on"])).toBe(false);
    // The cold check's lanes F3: a finding restated with its closing stop.
    expect(statesByForm("Plan B: A$20 total.", ["Plan B: A$20 total"])).toBe(
      true
    );
    expect(statesByForm("Seats are A$12 each.", ["Seats are A$12 each"])).toBe(
      true
    );
  });

  it("(e) reads '3-to-5' as a range of two figures, never an id", () => {
    expect(
      tokensOf("Delivery takes 3-to-5 days.").map((token) => token.class)
    ).toEqual(["range_end", "range_end"]);
    expect(
      statesOnlyWhatStood("It takes 3-to-5 days.", [
        "Delivery takes 3 to 5 days",
      ])
    ).toBe(true);
    expect(statesByForm("Takes 3-to-5 days.", ["Takes 3-to-5 weeks."])).toBe(
      false
    );
    expect(statesByForm("Takes 3-to-5 days.", ["Takes 3-to-5 days."])).toBe(
      true
    );
  });

  it("(f) reads period words in other languages as the figure's period", () => {
    const [monat] = tokensOf("Preis: 20 € pro Monat");
    expect(monat?.class === "figure" ? monat.figure.per : undefined).toBe(
      "month"
    );
    expect(
      statesOnlyWhatStood("It costs €20 a month.", ["Preis: 20 € pro Monat"])
    ).toBe(true);
    expect(
      statesOnlyWhatStood("It costs €20 a year.", ["Preis: 20 € pro Monat"])
    ).toBe(false);
    expect(
      statesOnlyWhatStood("It costs €20 a year.", ["Tarif : 20 € par an"])
    ).toBe(true);
    expect(
      statesOnlyWhatStood("It costs €20 a month.", ["Tarif : 20 € par an"])
    ).toBe(false);
    expect(statesByForm("20 € pro Monat.", ["20 € pro Jahr."])).toBe(false);
  });

  it("(f) reads the hourly adverb and a slashed month in Spanish (the cold check's FR5-CC-4 and CF48-E4)", () => {
    const [hourly] = tokensOf("20 € stündlich");
    expect(hourly?.class === "figure" ? hourly.figure.per : undefined).toBe(
      "hour"
    );
    expect(statesOnlyWhatStood("€20 an hour", ["20 € stündlich"])).toBe(true);
    expect(statesOnlyWhatStood("€20 a month", ["20 € stündlich"])).toBe(false);
    const [monthly] = tokensOf("20 € monatlich");
    expect(monthly?.class === "figure" ? monthly.figure.per : undefined).toBe(
      "month"
    );
    const [mes] = tokensOf("$20/mes");
    expect(mes?.class === "figure" ? mes.figure.per : undefined).toBe("month");
    expect(statesOnlyWhatStood("$20/mes", ["$20/año"])).toBe(false);
    expect(statesOnlyWhatStood("$20 a month", ["$20/mes"])).toBe(true);
  });

  it("(e) reads '-to-' after an id's letters and digits as the id's, never a range (the cold check's CF48-E2)", () => {
    expect(statesByForm("5", ["Flight QF1-to-5"])).toBe(false);
    expect(statesOnlyWhatStood("5", ["Flight QF1-to-5"])).toBe(false);
    expect(
      tokensOf("Delivery takes 3-to-5 days.").map((token) => token.class)
    ).toEqual(["range_end", "range_end"]);
  });

  it("(h) withdrawn (FR5-15): a short form's stop before a capital ends nothing, so a flipped billing after it is never said with no reading at all", () => {
    // The sentence after the stop would go uncompared (the cold check's CC2-1 and FR5-C2-1): the
    // composed figure's sentence is read and, with no reading, the findings go as they stood.
    const asAsked = (written: string, stood: string) =>
      answerAsAsked({
        written,
        stood: [stood],
        claims: [],
        fallback: "FALLBACK",
        request: "",
      });
    for (const [written, stood] of [
      ["Plan B: $20/mo. Billed monthly.", "Plan B: $20/mo. Billed annually."],
      ["Plan B: $20/mo. Excl. GST.", "Plan B: $20/mo. Incl. GST."],
      ["Plan B: $20/mo. Per team.", "Plan B: $20/mo. Per user."],
      ["Plan B: $20/mo. Including GST.", "Plan B: $20/mo. Plus GST."],
      [
        "Plans start at $20/mo. Billed monthly.",
        "Plans start at $20/mo. Billed annually.",
      ],
    ] as const) {
      expect(composedToRead([written], [stood])).toEqual([
        written.slice(0, written.indexOf("mo.") + 3),
      ]);
      expect(asAsked(written, stood)).toBe("FALLBACK");
      expect(
        statesByForm(written.slice(0, written.indexOf("mo.") + 3), [stood])
      ).toBe(false);
    }
    // An exact copy is read too, as on the base (open beside FL3): a true line held, never a wrong one said.
    expect(
      asAsked(
        "Plan B: $20/mo. Billed annually.",
        "Plan B: $20/mo. Billed annually."
      )
    ).toBe("FALLBACK");
    // A stop before a word in small letters ends nothing: the period read after it is the figure's.
    const [lower] = tokensOf("$20/mo. incl. GST");
    expect(lower?.class === "figure" ? lower.figure.ahead : undefined).toBe(
      "month incl gst"
    );
  });

  it("(d) holds a lower-case code after a number in words as the digit reader holds one, and stands it where its source writes it", () => {
    expect(
      statesOnlyWhatStood("It has two PHP endpoints.", [
        "It has two PHP endpoints",
      ])
    ).toBe(true);
    expect(
      statesOnlyWhatStood("It has two php endpoints.", [
        "It has 2 php endpoints",
      ])
    ).toBe(false);
  });

  it("(g) the reader stands a date with no year on its dated source, and never adds a year", () => {
    expect(statesByForm("Check-in 3 Dec.", ["Check-in 3 Dec 2026."])).toBe(
      true
    );
    expect(statesByForm("Check-in 3 Dec 2026.", ["Check-in Thu 3 Dec."])).toBe(
      false
    );
  });
});
