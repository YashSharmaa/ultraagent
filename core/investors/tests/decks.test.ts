import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  checkedFacts,
  deckAtRow,
  deckReadingSchema,
  drawDealCard,
  readDeckKey,
} from "../decks";
import type { DeckRow } from "../decks";
import { thesisCriteriaSchema } from "../thesis";

const deck = `Slide 1
Ledgerly
Invoicing and payments for Indian SMEs
Slide 2
Traction: MRR $40k, growing 15% month on month
Slide 3
We are raising a $1.5M seed round
Based in Bengaluru, India`;

const given = {
  company: "Ledgerly",
  oneLine: "Invoicing and payments for Indian SMEs",
  stage: "seed",
  stageQuote: "raising a $1.5M seed round",
  sectors: ["fintech", "b2b saas"],
  geography: "India",
  geographyQuote: "Bengaluru, India",
  round: { amount: 1_500_000, currency: "usd", quote: "a $1.5M seed round" },
  traction: [
    {
      claim: "$40k MRR, up 15% a month",
      quote: "MRR $40k, growing 15% month on month",
    },
    { claim: "100 paying customers", quote: "100 paying customers" },
  ],
};

/** A reading as the reader's answer is parsed, bare sectors and all. */
const answered = (answer: z.input<typeof deckReadingSchema>) =>
  deckReadingSchema.parse(answer);
const reading = answered(given);

describe("a deck's facts", () => {
  it("stand only where their words are in the deck, each with its slide", () => {
    const facts = checkedFacts({
      reading,
      deck,
      fileName: "ledgerly-seed.pptx",
      sender: "Rohan Das",
    });
    expect(facts).toEqual(
      expect.objectContaining({
        company: "Ledgerly",
        stage: "seed",
        geography: "India",
        round: {
          amount: 1_500_000,
          currency: "USD",
          said: "a $1.5M seed round",
          where: "slide 3",
        },
        traction: [{ claim: "$40k MRR, up 15% a month", where: "slide 2" }],
        dropped: 1,
      })
    );
  });

  it("keep a sector only where the deck's own words name it, and count the rest left out (XD4)", () => {
    const farm = `Slide 1
Tillwise
Hand tools and seed drills for smallholder farms
Slide 2
We sell through 40 village dealers`;
    const facts = checkedFacts({
      reading: answered({
        ...given,
        company: "Tillwise",
        stage: null,
        stageQuote: null,
        round: null,
        traction: [],
        geography: null,
        geographyQuote: null,
        sectors: ["fintech", "payments"],
      }),
      deck: farm,
      fileName: "tillwise.pdf",
      sender: "Asha",
    });
    expect(facts.sectors).toEqual([]);
    expect(facts.dropped).toBe(2);
    // With a quote, the quote has to be in the deck and name the sector; a family word counts.
    const quoted = checkedFacts({
      reading: answered({
        ...given,
        sectors: [
          { sector: "fintech", quote: "Invoicing and payments" },
          { sector: "climate", quote: "Invoicing and payments" },
          { sector: "b2b saas", quote: "software for every shop" },
        ],
      }),
      deck,
      fileName: "ledgerly-seed.pptx",
      sender: "Rohan Das",
    });
    expect(quoted.sectors).toEqual(["fintech"]);
    expect(quoted.dropped).toBe(3);
  });

  it("name the sender, not a model's guess, when the company's name is nowhere in the deck", () => {
    const facts = checkedFacts({
      reading: answered({ ...given, company: "Ledgerly AI" }),
      deck,
      fileName: "deck.pdf",
      sender: "Rohan Das (startup.example)",
    });
    expect(facts.company).toBe("a company from Rohan Das (startup.example)");
  });
});

const read = (
  id: string,
  company: string,
  over: Partial<NonNullable<DeckRow["facts"]>> = {}
): DeckRow => ({
  deckId: id,
  state: "read",
  receivedAt: 1,
  fileName: `${id}.pdf`,
  sender: id,
  facts: {
    company,
    oneLine: `${company} does things`,
    stage: "seed",
    sectors: ["fintech"],
    geography: "India",
    round: undefined,
    traction: [],
    dropped: 0,
    ...over,
  },
});

/** A deck a stopped run never read. */
const stopped = (id: string): DeckRow => ({
  deckId: id,
  state: "failed",
  receivedAt: 5,
  fileName: `${id}.pdf`,
  sender: id,
  failure: "stopped",
});

describe("the deal flow card", () => {
  const criteria = thesisCriteriaSchema.parse({
    stages: ["seed"],
    sectors: ["fintech"],
    geographies: ["india"],
    exclude: ["crypto"],
  });
  const rows: DeckRow[] = [
    read("d1", "Coinly", { sectors: ["crypto"] }),
    read("d2", "Ledgerly"),
    {
      deckId: "d3",
      state: "link",
      receivedAt: 2,
      fileName: "docsend",
      sender: "Asha (docsend.example)",
    },
    {
      deckId: "d4",
      state: "failed",
      receivedAt: 3,
      fileName: "big.pdf",
      sender: "Tom",
      failure: "too_large",
    },
  ];

  it("counts every deck, ranks the read ones by fit, and says the links and failures for what they are", () => {
    const card = drawDealCard({
      tag: "abc",
      rows,
      criteria,
      docsendAtInternal: true,
      buttons: true,
    });
    const lines = card.text.split("\n");
    expect(lines[0]).toBe(
      "Deal flow: 4 decks, 1 fit your thesis, 0 partly, 1 outside."
    );
    expect(card.text.indexOf("Ledgerly")).toBeLessThan(
      card.text.indexOf("Coinly")
    );
    expect(card.text).toContain(
      "1 came as DocSend links (Asha (docsend.example)): I can open those in your own browser"
    );
    expect(card.text).toContain("big.pdf from Tom: too big to read here.");
    expect(card.buttons[0]?.map((button) => button.label)).toEqual([
      "Pass kindly 1",
      "Ask for a call 1",
      "Log 1",
    ]);
    expect(readDeckKey(card.buttons[1]?.[0]?.value ?? "")).toEqual({
      tag: "abc",
      row: 2,
      action: "pass",
    });
    expect(deckAtRow(rows, criteria, 2)?.deckId).toBe("d1");
  });

  it("puts buttons under as many decks as one message may carry, and says the rest go by number", () => {
    const many = Array.from({ length: 9 }, (_, at) =>
      read(`m${String(at + 1)}`, `Company ${String(at + 1)}`)
    );
    const card = drawDealCard({
      tag: "abc",
      rows: many,
      criteria,
      docsendAtInternal: true,
      buttons: true,
      buttonsAtMost: 20,
    });
    expect(card.buttons).toHaveLength(6);
    expect(card.buttons.flat()).toHaveLength(18);
    expect(card.buttons.at(-1)?.[2]?.label).toBe("Log 6");
    expect(card.text).toContain(
      'For the others still open, say what to do by number, such as "pass kindly on 7 and 8".'
    );
    const roomy = drawDealCard({
      tag: "abc",
      rows: many,
      criteria,
      docsendAtInternal: true,
      buttons: true,
    });
    expect(roomy.buttons).toHaveLength(9);
    expect(roomy.text).not.toContain("For the others still open");
  });

  it("still counts what a stopped run never read, in one line", () => {
    const card = drawDealCard({
      tag: "abc",
      rows: [read("d2", "Ledgerly"), stopped("s1"), stopped("s2")],
      criteria,
      docsendAtInternal: true,
      buttons: true,
    });
    expect(card.text.split("\n")[0]).toBe(
      "Deal flow: 3 decks, 1 fit your thesis, 0 partly, 0 outside."
    );
    expect(card.text).toContain(
      '2 were not read, because the triage was stopped: say "triage my deal flow" to read them.'
    );
    expect(card.text).not.toContain("s1.pdf");
  });

  it("offers a PDF, not the browser, where the founders' browser is not theirs to use", () => {
    const card = drawDealCard({
      tag: "abc",
      rows,
      criteria,
      docsendAtInternal: false,
      buttons: true,
    });
    expect(card.text).toContain("say the word and I'll ask them for a PDF");
  });
});
