/**
 * sb-fix-2: the fourth check on the facts door, every probe as a test of its class. Every option, a
 * choice of theirs and the worker's own alike, is lent a fact only on the decision layer's clear
 * yes for that very pair (the founder's F14 ruling, kept whole): code only refuses. An option has
 * one identity, marks kept ("C++" is never "C"); a rival is read at every length at a joint; the
 * skip is asked as setting aside, never as choosing; and a choice said shortened is asked with the
 * worker's whole option beside it. Made-up places, people, plans and figures.
 */
import { describe, expect, it } from "vitest";
import { aboutKey, choiceKey, factsToAskAbout } from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { settleCarefully } from "./careful-reader";

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

type Pair = ReturnType<typeof factsToAskAbout>[number];

/** The key a pair is read by, as the reading keeps it. */
const keyOf = (pair: Pair) =>
  pair.asks === "choice"
    ? choiceKey(pair.option, pair.fact)
    : aboutKey(pair.option, pair.fact, pair.side, pair.written);

/** Settles a report with the decision layer answering yes where `yes` says. */
function settle(
  report: WorkerReport,
  request: string,
  yes: (pair: Pair) => boolean
) {
  const facts = report.claims.map(({ text }) => text);
  const asked = factsToAskAbout({ report, request });
  const lead = settleCarefully({
    report,
    stood: new Set(facts),
    unconfirmed: new Set(),
    evidence: facts.map((text, at) => page(`r${String(at)}`, text)),
    request,
    about: new Set(asked.filter(yes).map(keyOf)),
  });
  return { lead, asked };
}

function reportOf(
  mode: "pick" | "rank",
  option: string,
  facts: readonly string[]
): WorkerReport {
  const claims = facts.map((text, at) => ({
    text,
    evidence: [`r${String(at)}`],
  }));
  const rests_on = facts.map((_, at) => at);
  return mode === "pick"
    ? {
        claims,
        could_not_check: [],
        pick: { choice: option, reason: "Best fit.", rests_on },
      }
    : {
        claims,
        could_not_check: [],
        ranking: { items: [{ option, reason: "Best fit.", rests_on }] },
      };
}

/** Whether anything of this fact is said under the lead: a pick's reason, or an item's facts. */
function lent(lead: ReturnType<typeof settle>["lead"], fact: string) {
  const pick = lead?.pick;
  if (pick !== undefined && pick !== "unsettled") {
    if ((pick.reason ?? "").includes(fact)) return true;
  }
  return (lead?.ranking?.items ?? []).some(
    (item) =>
      ("reason" in item && (item.reason ?? "").includes(fact)) ||
      ("facts" in item && (item.facts ?? []).includes(fact))
  );
}

describe("an option of the worker's own is lent a fact only on the decision layer's clear yes (sb-fix-2)", () => {
  it.each([
    // Their option worded another way code does not read as theirs.
    [
      "Sydney",
      "Sydney rents are 20% higher than Melbourne rents.",
      "SYD or MEL for the second office?",
    ],
    [
      "Jordan Lee",
      "Jordan Lee has no enterprise sales experience, unlike Casey.",
      "Should we hire Jordan or Casey as head of sales?",
    ],
    [
      "Seville",
      "Seville summer highs reach 40 degrees, the hottest in Spain.",
      "¿Sevilla o Valencia para vivir?",
    ],
    [
      "iPhone 16",
      "The iPhone 16's successor costs $899.",
      "Which phone should I get?",
    ],
    [
      "Brunswick",
      "Brunswick, Georgia has a median rent of $1,200.",
      "Which Melbourne suburb should I live in?",
    ],
    [
      "Sydney",
      "Sydney is the least affordable city in Australia.",
      "Which Australian city is the most affordable to live in?",
    ],
    // Rivals in forms code does not read: the decision layer reads them.
    [
      "Sydney Harbour",
      "Melbourne rents are 30% below Sydney Harbour rents.",
      "Sydney v Melbourne for the office?",
    ],
    [
      "Seville",
      "Valencia rents are 30% below Seville's.",
      "¿Sevilla o Valencia para vivir?",
    ],
    ["Munich", "Berlin rents are 30% below Munich's.", "München oder Berlin?"],
    [
      "Sydney CBD",
      "Perth rents are 40% below Sydney CBD.",
      "Sydney, Melbourne, Perth: where should the office go?",
    ],
    [
      "Melbourne CBD",
      "Brisbane rents are lower than in Melbourne CBD and rising slower.",
      "Should we pick Melbourne over Brisbane?",
    ],
    [
      "Sydney",
      "Brisbane ranks just behind Sydney on salaries, and rents are 30% lower.",
      "Which city should we open in?",
    ],
  ])(
    "asks about %j's fact %j and, on a no, says it as no reason of it",
    (option, fact, request) => {
      for (const mode of ["pick", "rank"] as const) {
        const report = reportOf(mode, option, [fact]);
        const { lead, asked } = settle(report, request, () => false);
        // Asked, or refused by code where it reads a rival ("unlike Casey"): never granted.
        for (const each of asked) {
          expect(each).toEqual({
            asks: "fact",
            option,
            fact,
            written: option,
            side: "choose",
          });
        }
        expect(lent(lead, fact)).toBe(false);
        // Never by code alone: no other answer lends it either.
        expect(
          lent(settle(report, request, (pair) => pair.fact !== fact).lead, fact)
        ).toBe(false);
      }
    }
  );

  it("lends the worker's own option its fact on that very pair's yes, so the detail is kept", () => {
    const fact = "Plan B costs $20 a month and includes 10 seats.";
    for (const mode of ["pick", "rank"] as const) {
      const { lead } = settle(
        reportOf(mode, "Plan B", [fact]),
        "Which plan should we take?",
        () => true
      );
      expect(lent(lead, fact)).toBe(true);
    }
  });
});

describe("a rival is read at every length at a joint (sb-fix-2)", () => {
  it("reads a single-word rival beside a two-word option, and refuses its fact before and after the question", () => {
    const fact =
      "Jordan Lee, Casey's former manager, says Casey closed A$2 million.";
    const request = "Should we hire Jordan or Casey as head of sales?";
    for (const mode of ["pick", "rank"] as const) {
      const { lead, asked } = settle(
        reportOf(mode, "Jordan Lee", [fact]),
        request,
        () => true
      );
      expect(asked).toEqual([]);
      expect(lent(lead, fact)).toBe(false);
    }
  });

  it("never reads a run of the option's own name, or its own side of the joint, as a rival", () => {
    const own = "Jordan Lee closed A$2 million of enterprise deals last year.";
    const request = "Should we hire Jordan or Casey as head of sales?";
    const { lead, asked } = settle(
      reportOf("rank", "Jordan Lee", [own]),
      request,
      () => true
    );
    expect(asked).toHaveLength(1);
    expect(lent(lead, own)).toBe(true);
  });
});

describe("an option has one identity, every mark kept (sb-fix-2)", () => {
  it.each([
    [
      "Should the team learn C or C++ first?",
      "C++",
      "C",
      "C++ developers earn US$150,000 on average.",
      "C jobs grew 5% last year.",
    ],
    [
      "Should the team learn C# or C first?",
      "C#",
      "C",
      "C# jobs grew 20% last year.",
      "C jobs grew 5% last year.",
    ],
    [
      "Plan B+ or Plan B?",
      "Plan B+",
      "Plan B",
      "Plan B+ costs $30 a month with 20 seats.",
      "Plan B costs $20 a month.",
    ],
    [
      "Galaxy S24+ or Galaxy S24?",
      "Galaxy S24+",
      "Galaxy S24",
      "The Galaxy S24+ has a 4,900 mAh battery.",
      "The Galaxy S24 has a 4,000 mAh battery.",
    ],
    [
      "F# or F for the data team?",
      "F#",
      "F",
      "F# is used by 2% of developers.",
      "F is a legacy language.",
    ],
  ])(
    "%s: a yes for one never stands for the other",
    (request, a, b, factA, factB) => {
      expect(aboutKey(a, factA)).not.toBe(aboutKey(b, factA));
      const report: WorkerReport = {
        claims: [
          { text: factA, evidence: ["r0"] },
          { text: factB, evidence: ["r1"] },
        ],
        could_not_check: [],
        ranking: {
          items: [
            { option: a, reason: "Best fit.", rests_on: [0] },
            { option: b, reason: "Second.", rests_on: [0, 1] },
          ],
        },
      };
      // A careful reader: yes only to each option's own fact, under it.
      const { lead } = settle(
        report,
        request,
        (pair) =>
          (pair.option === a && pair.fact === factA) ||
          (pair.option === b && pair.fact === factB)
      );
      const under = (option: string) =>
        lead?.ranking?.items.find(
          (item) => "option" in item && item.option === option
        );
      const other = under(b);
      expect(
        other !== undefined && "facts" in other ? other.facts : []
      ).not.toContain(factA);
    }
  );
});

describe("the skip is asked as setting aside, never as choosing (sb-fix-2)", () => {
  const facts = [
    "Sydney salaries for engineers average A$160,000.",
    "Melbourne office rents fell 18% this year, the biggest drop of any capital.",
  ];
  const request = "Should we open the office in Sydney or Melbourne?";
  const report: WorkerReport = {
    claims: facts.map((text, at) => ({ text, evidence: [`r${String(at)}`] })),
    could_not_check: [],
    ranking: {
      items: [
        {
          option: "Sydney",
          reason: "Salaries are A$160,000, the deepest pool.",
          rests_on: [0],
        },
      ],
      skip: {
        option: "Melbourne",
        reason: "Skip it: office rents fell 18%, a sign the market is weak.",
        rests_on: [1],
      },
    },
  };

  it("asks the skip's fact for setting it aside", () => {
    const asked = factsToAskAbout({ report, request });
    expect(asked).toContainEqual({
      asks: "fact",
      option: "Melbourne",
      fact: facts[1],
      written: "Melbourne",
      side: "set_aside",
    });
  });

  it("lends the skip a fact only on a yes for setting it aside", () => {
    // A reader who reads falling rents as a point for choosing Melbourne, not for skipping it.
    const forChoosing = settle(
      report,
      request,
      (pair) => pair.side === "choose"
    );
    expect(forChoosing.lead?.ranking?.skip).toBeUndefined();
    expect(
      aboutKey("Melbourne", facts[1] ?? "", "choose") ===
        aboutKey("Melbourne", facts[1] ?? "", "set_aside")
    ).toBe(false);
    const forSkipping = settle(report, request, () => true);
    expect(forSkipping.lead?.ranking?.skip?.option).toBe("Melbourne");
  });

  it("lends one fact to neither the pick nor the skip where the decision layer lent it to both", () => {
    const fact = "Office rents fell 4% this year across the capitals.";
    const both: WorkerReport = {
      claims: [{ text: fact, evidence: ["r0"] }],
      could_not_check: [],
      ranking: {
        items: [{ option: "Sydney", reason: "Rents fell 4%.", rests_on: [0] }],
        skip: {
          option: "Melbourne",
          reason: "Rents fell 4%, a weak market.",
          rests_on: [0],
        },
      },
    };
    const { lead } = settle(
      both,
      "Should we open in Sydney or Melbourne?",
      () => true
    );
    expect(lent(lead, fact)).toBe(false);
    expect(lead?.ranking?.skip).toBeUndefined();
  });
});

describe("a choice said shortened is asked with the worker's whole option (sb-fix-2)", () => {
  it("hands the worker's qualifier beside the choice, and keys the reading by both", () => {
    const fact = "Sydney rents average A$650 a week.";
    const report = reportOf("pick", "Sydney, Nova Scotia", [fact]);
    const request = "Should I move to Sydney or Halifax?";
    const asked = factsToAskAbout({ report, request });
    expect(asked).toContainEqual({
      asks: "fact",
      option: "Sydney",
      fact,
      written: "Sydney, Nova Scotia",
      side: "choose",
    });
    // A reader of the whole option: the Australian fact is not about Sydney, Nova Scotia.
    const { lead } = settle(report, request, (pair) => pair.asks === "choice");
    expect(lent(lead, fact)).toBe(false);
    // A yes keyed by the shortened name alone lends nothing.
    const shortOnly = settleCarefully({
      report,
      stood: new Set([fact]),
      unconfirmed: new Set(),
      evidence: [page("r0", fact)],
      request,
      about: new Set([
        choiceKey("Sydney", "Sydney, Nova Scotia"),
        aboutKey("Sydney", fact),
      ]),
    });
    expect(lent(shortOnly, fact)).toBe(false);
  });

  it("reads no verdict from a list's number", () => {
    const report = reportOf("pick", "No. 1 pick: MacBook Air M3", [
      "The MacBook Air M3 battery lasts 18 hours.",
    ]);
    const asked = factsToAskAbout({
      report,
      request: "Should I buy a MacBook?",
    });
    expect(asked.filter(({ asks }) => asks === "choice")).toEqual([]);
    expect(asked.map(({ option }) => option)).not.toContain("No");
  });
});
