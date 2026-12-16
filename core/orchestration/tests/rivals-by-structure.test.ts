/**
 * nx-screen: what a request sets against an option, read by its structure (OWN220, OWN221).
 *
 * - A name joined by hyphens is a name like any other: a negation that opens it ("Not-Plan-C",
 *   "All-but-Sydney") still sets aside what it negates, so a fact about the thing set aside is
 *   refused by code before any question. A rival is a mention only where it stands outside the
 *   option's own name: "Not-for-profits employ 1.4 million" names not-for-profits, never the
 *   for-profits their request weighs, so it is asked about; "For-profits employ 2 million" is not.
 * - A rival named only by its link is still a rival (OWN221): "https://notion.so or
 *   https://coda.io" sets Coda against Notion, by the link's registrable name, while a path's own
 *   words ("rooms", "menu") set nothing.
 *
 * Made-up plans, places and figures. Code only refuses here: what is asked still needs the
 * decision layer's clear yes to be lent.
 */
import { describe, expect, it } from "vitest";
import type { WorkerReport } from "../report";
import { factsToAskAbout } from "../pick";

/** The facts the decision layer is asked about for one ranked option, the others beside it. */
function asked(
  option: string,
  facts: readonly string[],
  request: string,
  others: readonly string[] = []
) {
  const claims = [...facts, ...others.map((other) => `${other} is listed.`)];
  const report: WorkerReport = {
    claims: claims.map((text) => ({ text, evidence: [] })),
    could_not_check: [],
    ranking: {
      items: [
        { option, reason: "As found.", rests_on: facts.map((_, at) => at) },
        ...others.map((other, at) => ({
          option: other,
          reason: "As found.",
          rests_on: [facts.length + at],
        })),
      ],
    },
  };
  return factsToAskAbout({ report, request })
    .filter((pair) => pair.asks === "fact" && pair.written === option)
    .map(({ fact }) => fact);
}

describe("a negation joined by hyphens still sets aside what it negates (OWN220)", () => {
  it("refuses a fact about Plan C under 'Not-Plan-C', and asks about its own", () => {
    const facts = [
      "Plan C costs $40 a month.",
      "Not-Plan-C saves $40 a month.",
    ];
    expect(
      asked("Not-Plan-C", facts, "Which plan should we take, Plan B or Plan C?")
    ).toEqual(["Not-Plan-C saves $40 a month."]);
  });

  it("refuses a fact about Sydney under 'All-but-Sydney'", () => {
    const facts = [
      "Sydney rents are A$900 a week.",
      "All-but-Sydney rents average A$600 a week.",
    ];
    expect(
      asked("All-but-Sydney", facts, "Where should we open the next office?")
    ).toEqual(["All-but-Sydney rents average A$600 a week."]);
  });

  it("keeps Not-for-profits' own fact where their request names for-profits, and refuses the for-profits' fact", () => {
    const facts = [
      "Not-for-profits in Australia employ 1.4 million paid staff.",
      "For-profits employ 2 million staff.",
    ];
    expect(
      asked(
        "Not-for-profits",
        facts,
        "Should we go after for-profits or not-for-profits first?"
      )
    ).toEqual(["Not-for-profits in Australia employ 1.4 million paid staff."]);
    expect(
      asked(
        "Not-for-profits",
        facts,
        "Which industries in australia should we go after first?"
      )
    ).toEqual(["Not-for-profits in Australia employ 1.4 million paid staff."]);
  });

  it("still refuses a fact naming a rival beside the option's own name", () => {
    expect(
      asked(
        "Not-for-profits",
        [
          "Not-for-profits employ fewer staff than for-profits, which employ 2 million.",
        ],
        "Should we go after for-profits or not-for-profits first?"
      )
    ).toEqual([]);
  });

  it("never reads a shorter name of ours as hiding a longer rival", () => {
    expect(
      asked(
        "Plan",
        ["Plan B costs $40 a month."],
        "Should we take Plan or Plan B?"
      )
    ).toEqual([]);
  });
});

describe("a rival named only by its link is still a rival (OWN221)", () => {
  const facts = [
    "Notion has a free plan for one person.",
    "Coda has unlimited docs on its free plan.",
  ];

  it.each([
    "Should we use https://notion.so or https://coda.io for our wiki?",
    "Should we use https://www.notion.so/pricing or https://coda.io/pricing for our wiki?",
    "Should we use www.notion.so or www.coda.io for our wiki?",
    "Should we use notion.so or coda.io for our wiki?",
    "Should we use Notion or Coda for our wiki?",
  ])("refuses Coda's fact under Notion for: %s", (request) => {
    expect(asked("Notion", facts, request)).toEqual([
      "Notion has a free plan for one person.",
    ]);
  });

  it("reads the registrable name under a country's second level: https://bbc.co.uk sets 'bbc'", () => {
    expect(
      asked(
        "Guardian",
        ["Guardian has 3 free articles.", "BBC has no paywall."],
        "Should we read https://www.theguardian.com or https://www.bbc.co.uk?"
      )
    ).toEqual(["Guardian has 3 free articles."]);
  });

  it.each([
    [
      "Sony WH-1000XM5",
      [
        "Sony WH-1000XM5 has 30 hours of battery.",
        "Sony WH-1000XM5 is ₹24,990 on Amazon.",
      ],
      "Which is better, https://www.amazon.in/dp/B09XS7JWHH or https://www.amazon.in/dp/B0B4F3ZJGG ?",
    ],
    [
      "Bondi flat",
      ["Bondi flat sleeps four.", "Bondi flat is A$210 a night on Airbnb."],
      "Which should we book, https://www.airbnb.com.au/rooms/123 or https://www.airbnb.com.au/rooms/456?",
    ],
  ])(
    "sets no site against the pick where two links of one clause are on that site (OWN231): %s",
    (option, own, request) => {
      expect(asked(option, own, request)).toEqual(own);
    }
  );

  it("still sets two sites apart where one clause links each (OWN231's other half)", () => {
    expect(
      asked(
        "Notion",
        [
          "Notion has a free plan for one person.",
          "Coda has unlimited docs on its free plan.",
        ],
        "Should we use https://notion.so/a or https://coda.io/b, or https://notion.so/c?"
      )
    ).toEqual(["Notion has a free plan for one person."]);
  });

  it("sets nothing by a path's own words", () => {
    expect(
      asked(
        "Rooms",
        ["Rooms start at $120 a night.", "The menu lists 12 mains."],
        "Compare https://harbour.example/rooms or https://harbour.example/menu for me"
      )
    ).toEqual(["Rooms start at $120 a night.", "The menu lists 12 mains."]);
  });
});
