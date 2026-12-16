/**
 * fx-final: the final verifier's open closures and the final triage's code-level over-cuts, each by
 * its class, each with the true case kept and the invented one held. Made-up plans, prices and
 * records.
 */
import { describe, expect, it } from "vitest";
import { unitOf, unitsAhead } from "../../compute/amounts";
import type { EvidenceItem, WorkerReport } from "../report";
import { lineKey, linesToAsk, settleLead } from "../pick";
import { carefulReader, settleCarefully } from "./careful-reader";
import {
  gapsStated,
  openerHolds,
  questionStated,
  statesByForm,
  statesOnlyWhatStood,
  toReadOnTheDecisionLayer,
} from "../fan-in";

describe("a plan's own count in words is no currency (fx-final)", () => {
  const request = [
    "give me one strategy for our first closed beta users",
    "The Small Employers Circle is a community of 8,000 owners.",
  ];

  it("reads 'three are' as a count, not three of a currency 'ARE', so the step stands for the line question", () => {
    expect(
      statesOnlyWhatStood(
        "Post a short launch note in the Small Employers Circle newsletter once the first three are live.",
        request
      )
    ).toBe(true);
  });

  it("still holds a number in words beside a currency code the reader knows", () => {
    expect(statesOnlyWhatStood("It costs ninety AUD a month.", request)).toBe(
      false
    );
    expect(statesOnlyWhatStood("It costs ninety dollars.", request)).toBe(
      false
    );
  });
});

describe("what follows a figure is read to its clause's end, where nothing reads it after code (fx-final)", () => {
  it.each([
    ["3-year warranty", "3-month warranty"],
    ["12-week trial", "12-month trial"],
    ["12 full weeks", "12 full months"],
    ["3 more days", "3 more weeks"],
    ["$20 billed monthly", "$20 billed annually"],
    ["20% off for the first month", "20% off for the first year"],
    ["$20 per seat monthly", "$20 per seat annually"],
    ["$20 a month per user", "$20 a month"],
    ["Want me to book it at $20 billed monthly?", "Pro: $20 billed annually"],
  ])("holds %s against a source's %s", (said, source) => {
    expect(statesByForm(said, [source])).toBe(false);
  });

  it("names a unit by one word whatever its form, and reads past joining words to it", () => {
    expect(unitOf("annually")).toBe("year");
    expect(unitOf("Weeks")).toBe("week");
    expect(unitOf("warranty")).toBeUndefined();
    expect(unitsAhead(" for the first month")).toBe("month");
    expect(unitsAhead(" users includes GST")).toBe("user");
    expect(unitsAhead(" price includes GST")).toBeUndefined();
  });

  it("keeps the same words after the same figure", () => {
    expect(statesByForm("3-year warranty", ["3-year warranty"])).toBe(true);
    expect(statesByForm("$20 a month", ["Pro is $20 a month."])).toBe(true);
  });
});

describe("a figure the reader cannot value carries its period and its word (fx-final)", () => {
  it.each([
    ["9,90 € a month", "9,90 € a year"],
    ["₹5L per annum", "₹5L per month"],
    ["₹5L CTC", "₹5L in hand"],
    ["1.299,00 € incl. VAT", "1.299,00 € excl. VAT"],
  ])("holds %s against %s", (said, source) => {
    expect(statesByForm(said, [source])).toBe(false);
  });

  it("holds a period that differs in value mode too, and keeps the very same words", () => {
    expect(statesOnlyWhatStood("9,90 € a month", ["9,90 € a year"])).toBe(
      false
    );
    expect(statesByForm("9,90 € a month", ["Basis: 9,90 € a month"])).toBe(
      true
    );
  });
});

describe("money named in words with no figure is held where nothing reads it after code (fx-final)", () => {
  it.each([
    "Plan B costs पाँच सौ रुपये a month.",
    "Couldn't confirm the dreihundert Euro fee.",
  ])("holds %s", (said) => {
    expect(
      statesByForm(said, ["Plan A ₹499 a month, Plan B ₹999 a month"])
    ).toBe(false);
  });
});

const opener = (said: string) =>
  openerHolds({
    opener: said,
    lines: ["Harbour Inn is 2 km from the venue."],
    request: "find me hotels in sydney near the venue",
    mostWords: 30,
    counts: {
      ranked: 3,
      listed: 0,
      skipped: 0,
      rows: 0,
      facts: 5,
      parts: 2,
      from: "what was read for them",
    },
  });

describe("the opener's count stands only beside what it counts (fx-final)", () => {
  it("keeps 'Here are 3 hotels near the venue.' and holds an invented stay, distance or party", () => {
    expect(opener("Here are 3 hotels near the venue.")).toBe(true);
    expect(opener("Here are 3 hotels for your 5 nights in Sydney.")).toBe(
      false
    );
    expect(opener("All 3 are within 5 km of the venue.")).toBe(false);
    expect(opener("I found 3 hotels for 2 adults.")).toBe(false);
  });
});

describe("a footnote's raised digit is no digit of its figure (fx-final)", () => {
  it("never stands $491 on a page's footnoted $49", () => {
    expect(statesByForm("$491", ["Pro $49¹ a month"])).toBe(false);
    expect(statesOnlyWhatStood("$491", ["Pro $49¹ a month"])).toBe(false);
  });
});

describe("a gap or the worker's question whose figures are the same values goes to the decision layer, never silence (fx-final)", () => {
  const read: EvidenceItem = {
    id: "page",
    kind: "page",
    source: "web_fetch",
    text: "MacBook Air $1,299. Booking fee: A$89. Amount due: $450",
  };
  const caveat = "Couldn't confirm if the $1,299 price includes GST.";
  const invented = "Couldn't confirm the $1,499 price.";
  const question = "Want me to pay the $450 invoice?";

  it("asks the true caveat and question on the decision layer, never one with a figure nothing states", () => {
    expect(
      toReadOnTheDecisionLayer([caveat, invented, question], "", [read])
    ).toEqual([caveat, question]);
  });

  it("says them on its clear yes, and leaves them out without it", () => {
    expect(gapsStated([caveat], "", [read])).toEqual([]);
    expect(gapsStated([caveat], "", [read], new Set([caveat]))).toEqual([
      caveat,
    ]);
    expect(questionStated(question, "", [read])).toBeUndefined();
    expect(questionStated(question, "", [read], new Set([question]))).toBe(
      question
    );
    expect(gapsStated([invented], "", [read], new Set())).toEqual([]);
  });
});

const partOf = (asked: string): WorkerReport => ({
  claims: [
    {
      text: "Pro costs $49 a month and includes up to 5 users.",
      evidence: ["p1"],
    },
  ],
  could_not_check: [],
  parts: [{ asked, answer: "Pro includes up to 5 users.", rests_on: [0] }],
});

describe("a part of their own question is kept on the line question's yes, never lost for a word (fx-final)", () => {
  const page: EvidenceItem = {
    id: "p1",
    kind: "page",
    source: "web_fetch",
    text: "Pro costs $49 a month and includes up to 5 users.",
  };
  const base = (asked: string) => {
    const report = partOf(asked);
    return {
      report,
      stood: new Set(report.claims.map(({ text }) => text)),
      evidence: [page],
      request: "is the $49 plan enough for my team of 3?",
    };
  };

  it("asks a part whose figures are their values with other words, and keeps it with its facts on a yes", () => {
    const asked = "Is the $49 plan enough for 3 users?";
    const lines = linesToAsk(base(asked));
    expect(lines.map(({ line }) => line)).toContain(asked);
    const yes = new Set(lines.map(({ line, facts }) => lineKey(line, facts)));
    const lead = settleLead({ ...base(asked), about: yes });
    expect(lead?.parts?.[0]?.asked).toBe(asked);
    expect(lead?.parts?.[0]?.answer).toContain("5 users");
  });

  it("never keeps a part with a figure nothing states, yes or not", () => {
    const asked = "Is the $59 plan enough for 3 users?";
    const lines = linesToAsk(base(asked));
    expect(lines.map(({ line }) => line)).not.toContain(asked);
    const yes = new Set(lines.map(({ line, facts }) => lineKey(line, facts)));
    expect(
      settleLead({ ...base(asked), about: yes })?.parts?.[0]?.asked ?? ""
    ).toBe("");
  });
});

describe("a name joined by hyphens is a compound, never a negation (fx-final)", () => {
  const facts = [
    "Not-for-profits in Australia employ 1.4 million paid staff across 60,000 employing charities",
    "Childcare operators in Australia run 9,000 centres employing 210,000 educators",
  ];
  const evidence: EvidenceItem[] = facts.map((text, at) => ({
    id: `p${String(at)}`,
    kind: "page",
    source: "web_fetch",
    text,
  }));
  const report: WorkerReport = {
    claims: facts.map((text) => ({ text, evidence: ["p0", "p1"] })),
    could_not_check: [],
    ranking: {
      items: [
        {
          option: "Not-for-profits",
          reason: "1.4 million staff across 60,000 charities.",
          rests_on: [0],
        },
        {
          option: "Childcare operators",
          reason: "9,000 centres.",
          rests_on: [1],
        },
      ],
    },
  };
  const request = "which industries in australia should we go after first?";

  it("ranks Not-for-profits on its own fact, in its place", () => {
    const lead = settleCarefully({
      report,
      stood: new Set(facts),
      evidence,
      request,
      about: carefulReader(report, request, evidence),
    });
    expect(lead?.ranking?.items.map(({ option }) => option)).toEqual([
      "Not-for-profits",
      "Childcare operators",
    ]);
  });
});
