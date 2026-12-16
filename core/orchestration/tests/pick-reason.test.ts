/**
 * A pick goes only with its reason (decision SXSY2-8), and a report holds about 30 claims and an
 * option's rows (SXSY2-6, SXSY2-7). The acceptance run's research (06, 2026-11-26) said "My pick:
 * Fireflies Pro." with nothing after it: the facts under it named it, but none held up as said, so
 * its reason was left out and the pick went alone. Made-up pages and figures; the option is the
 * run's own.
 */
import { describe, expect, it } from "vitest";
import { leadLines } from "../pick";
import { workerReportSchema } from "../report";
import type { EvidenceItem, WorkerReport } from "../report";
import { carefulReader, settleCarefully } from "./careful-reader";
import { leadWordsFor } from "@tests/helpers/lead-words";

const words = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
  pickUnsettled:
    "I haven't named a pick, because nothing I found backs one over the others.",
  partNotFound: "{{part}}: I couldn't find this in what I read.",
  partDoubt:
    "{{part}} (I couldn't double-check this one a second way): {{answer}}",
  partAdvice: "{{part}} (my suggestion): {{answer}}",
  // A ranking's words (OWN4), as the copy has them.
  rankingLead: "Where I'd start, best first:",
  rankingItem: "{{n}}. {{option}}: {{reason}}",
  rankingItemDoubt:
    "{{n}}. {{option}} (I couldn't double-check this one a second way): {{reason}}",
  rankingRow: "{{n}}. {{line}} {{reason}}",
  rankingSkip: "I'd skip {{option}}: {{reason}}",
  rankingSkipDoubt:
    "I'd skip {{option}} (I couldn't double-check this one a second way): {{reason}}",
  caveatLine: "One thing I couldn't see: {{caveat}}",
  planLead: "Here's what I'd do: {{recommendation}}",
  planSteps: "The plan, step by step:",
  planStep: "{{n}}. {{step}}",
  adviceLead:
    "These are my own suggestions, from what I read and what you told me:",
});

const pricing: EvidenceItem = {
  id: "ff-pricing",
  kind: "page",
  source: "web_fetch",
  url: "https://fireflies.example/pricing",
  text: "Fireflies Pro: $10 per seat a month, billed yearly. Enterprise adds auto-delete.",
};

/** The pick's one fact names it and states a figure its page does not, so no clause of it holds. */
const report: WorkerReport = {
  claims: [
    {
      text: "Fireflies Pro costs $18 per seat a month.",
      evidence: ["ff-pricing"],
    },
    {
      text: "Fireflies Enterprise adds auto-delete.",
      evidence: ["ff-pricing"],
    },
  ],
  could_not_check: [],
  pick: {
    choice: "Fireflies Pro",
    reason: "Cheapest with every app.",
    rests_on: [0, 1],
  },
};

const settle = (
  stood: readonly number[],
  unconfirmed: readonly number[] = []
) =>
  settleCarefully({
    report,
    stood: new Set(stood.map((at) => report.claims[at]?.text ?? "")),
    unconfirmed: new Set(
      unconfirmed.map((at) => report.claims[at]?.text ?? "")
    ),
    evidence: [pricing],
    request: "compare the notetakers and give me a clear recommendation",
    // A careful reader's answers: every option is lent a fact only on the decision layer's clear
    // yes (sb-fix-2).
    about: carefulReader(
      report,
      "compare the notetakers and give me a clear recommendation"
    ),
  });

describe("a pick goes only with its reason (SXSY2-8)", () => {
  it('names no pick whose facts give no reason, where before it said "My pick: Fireflies Pro." alone', () => {
    const lead = settle([0, 1]);
    expect(lead?.pick).toBe("unsettled");
    expect(leadLines(lead ?? {}, words)).toEqual([
      "I haven't named a pick, because nothing I found backs one over the others.",
    ]);
  });

  it("names it with a fact naming it that nothing read confirmed, said beside it with the marker", () => {
    const lead = settle([1], [0]);
    expect(leadLines(lead ?? {}, words)).toEqual([
      "My pick: Fireflies Pro.",
      "I couldn't double-check this part a second way: Fireflies Pro costs $18 per seat a month.",
    ]);
  });

  it("names it with its reason where a stood fact naming it holds", () => {
    const held: WorkerReport = {
      ...report,
      claims: [
        {
          text: "Fireflies Pro costs $10 per seat a month.",
          evidence: ["ff-pricing"],
        },
        ...report.claims.slice(1),
      ],
    };
    const lead = settleCarefully({
      report: held,
      stood: new Set(held.claims.map(({ text }) => text)),
      evidence: [pricing],
      request: "which one?",
      about: carefulReader(held, "which one?"),
    });
    expect(leadLines(lead ?? {}, words)[0]).toBe(
      "My pick: Fireflies Pro. Fireflies Pro costs $10 per seat a month."
    );
  });
});

/**
 * The round-2 diagnosis's y2 fold-in (decision SXSF-1): a fact that opens with its source's link,
 * as every fact of the acceptance run's research did (06), is read as its link's label, so its
 * clauses hold where its figures do, and the pick goes with its reason, the link kept in its words.
 * Before, the address no page states cut the fact at its first clause, and SXSY2-8 named no pick.
 */
describe("a link in a fact is read as its label (the y2 fold-in)", () => {
  // The facts link the page they were read from, as the acceptance run's did (06), so the link is
  // said with them; a link to a page nobody read is said as its label alone (SXS2-P2-1, below).
  const page: EvidenceItem = {
    id: "ff-billing",
    kind: "page",
    source: "web_fetch",
    url: "https://fireflies.example/guide",
    text: "Fireflies billing: Pro $18 monthly or $10 on annual billing per seat.",
  };
  const linked = (
    text: string,
    request = "which one should we get?",
    noPickAsked?: boolean
  ) => {
    const held: WorkerReport = {
      claims: [{ text, evidence: ["ff-billing"] }],
      could_not_check: [],
      pick: { choice: "Fireflies Pro", reason: "Cheaper.", rests_on: [0] },
      // The worker's own answer is never said: the facts' own words are (CZ1).
      parts: [
        {
          asked: "What does Pro cost?",
          answer: "About $18.",
          rests_on: [0],
        },
      ],
    };
    return settleCarefully({
      report: held,
      stood: new Set(held.claims.map(({ text: claim }) => claim)),
      evidence: [page],
      request,
      noPickAsked,
      about: carefulReader(held, request),
    });
  };

  it("names the pick with the fact as its reason, its link in its words", () => {
    const fact =
      "[Fireflies billing guide](https://fireflies.example/guide): Pro $18 monthly or $10 on annual billing per seat.";
    expect(leadLines(linked(fact) ?? {}, words)).toEqual([
      `My pick: Fireflies Pro. ${fact}`,
      `What does Pro cost: ${fact}`,
    ]);
  });

  // As both of round 2's lanes merged (SXR2I-1): a link whose page nobody read goes as its label.
  it("says a link to a page nobody read as its label alone, the pick still named by the fact (SXS2-P2-1)", () => {
    const said =
      "Fireflies billing guide: Pro $18 monthly or $10 on annual billing per seat.";
    expect(
      leadLines(
        linked(
          "[Fireflies billing guide](https://fireflies.example/other): Pro $18 monthly or $10 on annual billing per seat."
        ) ?? {},
        words
      )
    ).toEqual([
      `My pick: Fireflies Pro. ${said}`,
      `What does Pro cost: ${said}`,
    ]);
  });

  // Its own words give the plan, so the pick is named by the fact (step F's cold check, SXSF-16)
  // and only the label's figure keeps it from going.
  it("still holds a figure in the link's label to what was read", () => {
    const lead = linked(
      "[Fireflies Pro at $16](https://fireflies.example/guide): Pro is billed per seat."
    );
    expect(lead?.pick).toBe("unsettled");
    expect(leadLines(lead ?? {}, words)).toEqual([
      words.pickUnsettled,
      "What does Pro cost: I couldn't find this in what I read.",
    ]);
  });

  it("never ends a clause inside the link's markup", () => {
    const fact =
      "[Fireflies Pro, billed yearly](https://fireflies.example/guide): Pro is $10 per seat, or $18 monthly.";
    const lead = linked(fact);
    expect(lead?.pick).toMatchObject({ choice: "Fireflies Pro", reason: fact });
  });

  it("cuts the fact after its last clause that holds, its link kept whole", () => {
    const lead = linked(
      "[Fireflies billing guide](https://fireflies.example/guide): Pro $10 on annual billing per seat, or $95 for a team."
    );
    expect(lead?.pick).toMatchObject({
      reason:
        "[Fireflies billing guide](https://fireflies.example/guide): Pro $10 on annual billing per seat",
    });
  });

  // As both of round 2's lanes merged (SXS2-P2-12 over SXSF-1's pattern, SXR2I-1): their words
  // asking for one always keep the line, and only the decision layer's clear no takes it away.
  it("says no pick is named wherever they asked for one, and leaves it out only on the decision layer's clear no", () => {
    const unbacked =
      "[Fireflies billing guide](https://fireflies.example/guide): Pro costs $16.";
    const notAsked =
      "What do we file so we don't pay IGST, how often, and where?";
    expect(linked(unbacked, "Which phone should I buy?")?.pick).toBe(
      "unsettled"
    );
    expect(linked(unbacked, "Which phone should I buy?", true)?.pick).toBe(
      "unsettled"
    );
    expect(linked(unbacked, notAsked, true)?.pick).toBeUndefined();
    expect(linked(unbacked, notAsked, true)?.pickHeld).toBe(true);
    // Unread, or late: the line stays (fails closed).
    expect(linked(unbacked, notAsked)?.pick).toBe("unsettled");
  });
});

/**
 * Step F's cold check (decision SXSF-16): once a fact's clauses were held with its links read as
 * labels, the pick's name was still matched in the whole markup, its address included, so a link
 * alone named the pick and a fact about the other option went as its reason: "My pick: Fireflies.
 * [Fireflies blog: Otter alternatives](...): Otter Pro costs $16.99 a month." A fact names the pick
 * in its own words; a link's label may give the maker beside a plan those words name, as the
 * acceptance run's 06 did, and a page's address names nothing.
 */
describe("a link never names the pick alone (step F's cold check)", () => {
  const page: EvidenceItem = {
    id: "alternatives",
    kind: "page",
    source: "web_fetch",
    url: "https://fireflies.example/blog/otter-alternatives",
    text: "Otter alternatives. Otter Pro costs $16.99 a month. Fireflies Pro is $10 per seat billed yearly.",
  };
  const settled = (choice: string, text: string, doubted = false) => {
    const held: WorkerReport = {
      claims: [{ text, evidence: ["alternatives"] }],
      could_not_check: [],
      pick: { choice, reason: "Cheaper.", rests_on: [0] },
    };
    return settleCarefully({
      report: held,
      stood: new Set(doubted ? [] : [text]),
      unconfirmed: new Set(doubted ? [text] : []),
      evidence: [page],
      request: "Which one should we get?",
      about: carefulReader(held, "Which one should we get?"),
    });
  };
  const aboutOtter =
    "[Fireflies blog: Otter alternatives](https://fireflies.example/blog/otter-alternatives): Otter Pro costs $16.99 a month.";

  it("names no pick that a link's label or address alone gives, under a fact about the other option", () => {
    for (const [choice, fact] of [
      ["Fireflies", aboutOtter],
      // Its "Pro" is Otter Pro's.
      ["Fireflies Pro", aboutOtter],
      [
        "Fireflies Pro",
        "[Notetakers compared](https://reviews.example/fireflies-vs-otter): Otter Pro costs $16.99 a month.",
      ],
      [
        "Fireflies Pro",
        "Otter Pro costs $16.99 a month, per https://reviews.example/fireflies-vs-otter",
      ],
    ] as const) {
      const lead = settled(choice, fact);
      expect(lead?.pick).toBe("unsettled");
      expect(leadLines(lead ?? {}, words)).toEqual([words.pickUnsettled]);
    }
  });

  it("names none beside the marker either, where nothing read confirmed that fact", () => {
    expect(settled("Fireflies", aboutOtter, true)?.pick).toBe("unsettled");
  });

  it("names the pick where the fact's own words give it, or a plan of it beside its maker's label", () => {
    const own =
      "[Fireflies blog: Otter alternatives](https://fireflies.example/blog/otter-alternatives): Fireflies Pro is $10 per seat billed yearly.";
    for (const [fact, said] of [
      [own, own],
      // The guide's page was not read, so its link goes as its label alone (SXS2-P2-1, SXR2I-1).
      [
        "[Fireflies billing guide](https://fireflies.example/guide): Pro is $10 per seat billed yearly.",
        "Fireflies billing guide: Pro is $10 per seat billed yearly.",
      ],
    ] as const) {
      expect(leadLines(settled("Fireflies Pro", fact) ?? {}, words)).toEqual([
        `My pick: Fireflies Pro. ${said}`,
      ]);
    }
  });

  // What is said of a fact is the clauses its sources state, so a fact cut before its own words
  // name the pick says nothing of it, and is no reason for it.
  it("names none where what holds of a fact is cut before its own words name the pick", () => {
    expect(
      settled(
        "Fireflies Pro",
        "[Notetakers compared](https://reviews.example/compared): Otter Pro costs $16.99 a month, and Fireflies Pro $25."
      )?.pick
    ).toBe("unsettled");
  });

  // A label that holds the whole name, over words that give none of it, cannot be told from one
  // maker's page about another's price, so it names nothing (fails closed).
  it("names none where only the label gives the name", () => {
    expect(
      settled(
        "Fireflies Pro",
        "[Fireflies Pro, billed yearly](https://fireflies.example/guide): $10 per seat billed yearly."
      )?.pick
    ).toBe("unsettled");
  });
});

/** So many small facts, each its own. */
const claims = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    text: `Fact ${String(at + 1)} about the options.`,
    evidence: [],
  }));

describe("a report holds about 30 claims and an option's rows (SXSY2-6, SXSY2-7)", () => {
  it("takes 30 claims, where it took 12, and a pick resting on the 30th", () => {
    const thirty = workerReportSchema.safeParse({
      claims: claims(30),
      pick: { choice: "Fireflies Pro", reason: "Fact 30.", rests_on: [29] },
    });
    expect(thirty.success).toBe(true);
    expect(workerReportSchema.safeParse({ claims: claims(31) }).success).toBe(
      false
    );
  });

  it("takes a row for each item of an option's list, a value for each of its columns", () => {
    const parsed = workerReportSchema.safeParse({
      claims: claims(3),
      grid: [
        { item: 1, cells: ["$10 a seat"], rests_on: [0] },
        { item: 3, cells: ["Yes", "Yes", "Business"], rests_on: [1, 2] },
      ],
    });
    expect(parsed.success).toBe(true);
    expect(
      workerReportSchema.safeParse({
        claims: claims(1),
        grid: [{ item: 5, cells: ["x"], rests_on: [0] }],
      }).success
    ).toBe(false);
  });
});
