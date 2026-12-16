/**
 * The fifth check on the figures door (sb-fix-3), where code weighs a claim's figures against what
 * a job read: what is a source of a figure (a read of something, never words the worker wrote, a
 * working with its period), what a refused figure is taken out as, what a lead's clause or a
 * table's cell may say by the one reader, and what a gap may say. Each probe of the fifth check's
 * attackers is a case of its class here. Made-up pages and figures.
 */
import { describe, expect, it } from "vitest";
import {
  doubtStatesWhatWasRead,
  figureSourcesOf,
  figureTextsOf,
  gapsStated,
  leadTextsOf,
  rederivedPrefix,
  statesARefusedFigure,
  statesOnlyWhatStood,
  toReadOnTheDecisionLayer,
  workOutNotShownPrefix,
  workOutPrefix,
  workOutRefusedPrefix,
} from "../fan-in";
import type { EvidenceItem, WorkerClaim } from "../report";

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});
const pricing = page(
  "p1",
  "Pro plan: A$12.50 per user per month. Up to 50 users."
);
const ask = "What would Pro cost a year for our 25 users?";
const claim = (
  text: string,
  evidence: readonly string[] = ["p1"]
): WorkerClaim => ({ text, evidence: [...evidence] });

const workOut: EvidenceItem = {
  id: "w1",
  kind: "execution",
  source: "work_out",
  text: `${workOutPrefix}${JSON.stringify({
    operation: "product",
    inputs: [
      {
        is: "price per user each month",
        value: "A$12.50",
        per: "month",
        from: "p1",
      },
      { is: "their users", value: "25", from: "request" },
    ],
    worked: "A$12.50 a month × 25 × 12 = A$3,750 a year",
    result: {
      value: "A$3,750",
      is: "the yearly cost for their team",
      per: "year",
    },
    exact: { kind: "money", fraction: "3750/1", units: [] },
  })}`,
};
const rederived: EvidenceItem = {
  id: "r1",
  kind: "execution",
  source: "work_out_rederived",
  text: `${rederivedPrefix}${JSON.stringify({
    from: ["p1", "request"],
    worked: "A$12.50 a month × 25 = A$312.50 a month; × 12 = A$3,750 a year",
    result: "A$3,750",
    per: "year",
  })}`,
};

describe("what may be a source of a figure (the fifth check's highs)", () => {
  it("never takes a card's heading, words the worker wrote, as a read: only each offer's kept price", () => {
    const options: EvidenceItem = {
      id: "o1",
      kind: "options",
      source: "report_options",
      url: "https://pro.example/pricing",
      text: JSON.stringify({
        heading: "Pro for your 25 users, A$3,570 a year",
        vertical: "product",
        offers: [
          {
            id: "a",
            title: "Pro",
            supplier: "Pro",
            price: { amountMinor: 1250, currency: "AUD" },
            link: "https://pro.example/pricing",
          },
        ],
      }),
    };
    expect(figureTextsOf(options)).toEqual([
      "AUD 12.50",
      "https://pro.example/pricing",
    ]);
    const said = claim("For your 25 users Pro comes to A$3,570 a year.", [
      "p1",
      "o1",
    ]);
    expect(doubtStatesWhatWasRead(said, [pricing, options], ask)).toBe(false);
  });

  it("never takes a document the worker made, read back, nor a working's record, as a read", () => {
    // A lead may say a working's result with its period, and nothing else of its record.
    expect(leadTextsOf(workOut)).toEqual(["A$3,750 a year"]);
    const made: EvidenceItem = {
      id: "d1",
      kind: "file_readback",
      source: "make_document",
      text: "Pro budget\nPro for 25 users comes to A$3,570 a year.",
    };
    expect(figureTextsOf(made)).toEqual([]);
    expect(figureTextsOf(workOut)).toEqual([]);
    expect(figureTextsOf(rederived)).toEqual([]);
    expect(
      doubtStatesWhatWasRead(
        claim("Pro comes to A$3,570 a year.", ["d1"]),
        [made],
        ask
      )
    ).toBe(false);
  });

  it("states a working's result with its period, as the reader reads it back", () => {
    for (const working of [workOut, rederived]) {
      const said = claim("For your 25 users Pro comes to A$3,750 a year.", [
        "p1",
        working.id,
      ]);
      expect(doubtStatesWhatWasRead(said, [pricing, working], ask)).toBe(true);
    }
    // Said for another period, it is stated by nothing.
    expect(
      doubtStatesWhatWasRead(
        claim("Pro comes to A$3,750 a month.", ["p1", "w1"]),
        [pricing, workOut],
        ask
      )
    ).toBe(false);
  });

  it("counts on a research claim only the reads it cites, never one that happens to write its figure", () => {
    const news = page("p2", "Acme raised A$3,000 in its seed round.");
    const said = claim("For your 25 users Pro comes to A$3,000 for the year.");
    const texts = figureSourcesOf(said, [pricing, news], ask, "cited").map(
      ({ text }) => text
    );
    expect(texts.some((text) => text.includes("A$3,000"))).toBe(false);
    expect(
      figureSourcesOf(said, [pricing, news], ask).some(({ text }) =>
        text.includes("A$3,000")
      )
    ).toBe(true);
  });
});

const notShown = (result: string): EvidenceItem => ({
  id: "x1",
  kind: "tool_result",
  source: "work_out_refused",
  text: `${workOutNotShownPrefix}${JSON.stringify({ result, exact: "3750/1", places: ["p1:A$12.50"] })}`,
});
const notInRead = (value: string): EvidenceItem => ({
  id: "x2",
  kind: "tool_result",
  source: "work_out_refused",
  text: `${workOutRefusedPrefix}${JSON.stringify(value)}`,
});

describe("a refused figure is taken out in every form the reader leaves unread (the fifth check's medium)", () => {
  it.each([
    "A$3,750",
    "AUD 3,750",
    "A$3 750",
    "AUD 3.750",
    "A$3.750,00",
    "three thousand seven hundred and fifty dollars",
    "A$3.75 thousand",
    "3750 aud",
    "A$3,7 50",
    "A$3’750",
    "A$3.8k",
  ])("takes %s out for a refused A$3,750", (form) => {
    const said = claim(`For 25 users Pro comes to ${form} a year.`);
    expect(statesARefusedFigure(said, [pricing, notShown("A$3,750")])).toBe(
      true
    );
    expect(statesARefusedFigure(said, [pricing, notInRead("A$3,750")])).toBe(
      true
    );
  });

  it.each([
    "18.4%",
    "18,4 %",
    "18.4 per cent",
    "eighteen point four per cent",
    "18.4 pc",
    "18.4pct",
  ])("takes %s out for a refused 18.4%", (form) => {
    expect(
      statesARefusedFigure(claim(`The gap is ${form}.`), [
        pricing,
        notShown("18.4%"),
      ])
    ).toBe(true);
  });

  it("keeps what is no refused figure: another currency, a count, a figure the cited read writes", () => {
    const team = page("p1", "Team plan: A$4,000 a year. Up to 4,000 users.");
    for (const text of ["Up to 4,000 users.", "Team is US$4,000."]) {
      expect(
        statesARefusedFigure(claim(text), [team, notInRead("A$4,000")])
      ).toBe(false);
    }
    // Named from the wrong read, or worked wrong: the page's own figure still stands (the fifth
    // check's low, "remove only what is shown wrong").
    expect(
      statesARefusedFigure(claim("The Team plan is A$4,000 a year."), [
        team,
        notInRead("A$4,000"),
      ])
    ).toBe(false);
  });
});

describe("a lead's clause and a table's cell, held by the one reader (the fifth check's high)", () => {
  const sources = [
    "Compare Pro and Basic for our 25 users",
    "Pro plan: A$150 a year per user. Basic: A$12.50 per user per month. Team discount 20% for 25+ users. Rs 1.5 lakh setup.",
  ];
  it.each([
    "A$150 a month",
    "A$150/mo",
    "US$150",
    "150 USD",
    "A$150k",
    "-A$150",
    "A$12.50/yr",
    "Rs 1.5 crore",
    "A$150 per user per day",
    "20 pts",
    "-20%",
  ])("never says %s, which no source states", (cell) => {
    expect(statesOnlyWhatStood(cell, sources)).toBe(false);
  });

  it.each([
    "A$150 a year",
    "A$150",
    "A$12.50",
    "A$12.5",
    "20%",
    "Rs 1.5 lakh",
    "Rs 150,000",
  ])("says %s, which a source states", (cell) => {
    expect(statesOnlyWhatStood(cell, sources)).toBe(true);
  });

  it("says digits it cannot value only as a source writes them, under the same sign", () => {
    expect(
      statesOnlyWhatStood("21,400 providers", ["grew 14% to 21,400 in 2025"])
    ).toBe(true);
    expect(
      statesOnlyWhatStood("21,500 providers", ["grew 14% to 21,400 in 2025"])
    ).toBe(false);
    expect(statesOnlyWhatStood("3.570 AUD", ["3.570 EUR"])).toBe(false);
  });

  it("holds an amount in words to the sources, and lets a small count in words be ours", () => {
    expect(
      statesOnlyWhatStood("about three thousand dollars", ["A$12.50"])
    ).toBe(false);
    expect(
      statesOnlyWhatStood("ask each for two introductions", ["Leeds"])
    ).toBe(true);
  });

  it("says a link only where a source writes it whole", () => {
    expect(
      statesOnlyWhatStood("https://a.example/other", [
        "https://a.example/guide",
      ])
    ).toBe(false);
    expect(
      statesOnlyWhatStood("https://a.example/guide", [
        "https://a.example/guide",
      ])
    ).toBe(true);
  });
});

describe("a gap is held as a lead's words are (the fifth check's medium)", () => {
  it("leaves out a sentence of a gap with a figure nobody states, and keeps the rest", () => {
    expect(
      gapsStated(
        [
          "Couldn't confirm GST on the A$3,570 yearly total.",
          "Whether a 30 kg dog may stay. The A$3,570 total excludes GST.",
          "Whether Pro's price for 25 users includes GST.",
        ],
        ask,
        [pricing]
      )
    ).toEqual([]);
    // What changed (fd-close, OWN197): by form, the words a figure's sentence writes past its own
    // clause are its source's, so "25 users includes GST" no longer stands by form alone on their
    // "25 users?". It is read on the decision layer and said on its clear yes, as before in effect.
    const rests = "Whether Pro's price for 25 users includes GST.";
    expect(toReadOnTheDecisionLayer([rests], ask, [pricing])).toEqual([rests]);
    expect(gapsStated([rests], ask, [pricing], new Set([rests]))).toEqual([
      rests,
    ]);
    // The same (OWN197): "30 kg dog may stay" is not their "30 kg dog" word for word past the
    // figure's clause, so it is said on the decision layer's clear yes.
    const dog = "Whether a 30 kg dog may stay.";
    expect(gapsStated([dog], "with my 30 kg dog", [])).toEqual([]);
    expect(toReadOnTheDecisionLayer([dog], "with my 30 kg dog", [])).toEqual([
      dog,
    ]);
    expect(gapsStated([dog], "with my 30 kg dog", [], new Set([dog]))).toEqual([
      dog,
    ]);
    expect(
      gapsStated(["Whether a 30 kg dog may stay."], "a 30 kg dog may stay", [])
    ).toEqual(["Whether a 30 kg dog may stay."]);
  });
});
