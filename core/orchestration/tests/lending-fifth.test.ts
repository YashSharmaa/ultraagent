/**
 * The fifth check on the facts door (sb-fix-3): an option's reason, a table's row, an option's
 * worker's rows and what goes beside a pick lean on the decision layer as a fact under an option
 * does, and code only refuses. Each probe of the fifth check's attackers is a case of its class.
 * The decision layer's answers are given as a test's own (a clear yes by its key, else none).
 */
import { describe, expect, it } from "vitest";
import {
  gridReasonOf,
  gridFactsToAsk,
  settleGridRows,
} from "../../research/grid/rows";
import {
  aboutKey,
  factsToAskAbout,
  itemKey,
  reasonKey,
  reasonsToAsk,
  rowKey,
  settleLead,
} from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

/** Settled with every claim stood on its own page, the given yeses alone. */
function settled(
  request: string,
  report: Omit<WorkerReport, "could_not_check">,
  yes: (pair: ReturnType<typeof factsToAskAbout>[number]) => boolean,
  options: {
    readonly doubted?: readonly number[];
    readonly reasons?: boolean;
  } = {}
) {
  const claims = report.claims.map((claim, at) => ({
    ...claim,
    evidence: [`r${String(at)}`],
  }));
  const full: WorkerReport = { ...report, claims, could_not_check: [] };
  const evidence = claims.map((claim, at) =>
    page(`r${String(at)}`, claim.text)
  );
  const doubted = new Set(options.doubted ?? []);
  const input = {
    report: full,
    request,
    evidence,
    stood: new Set(
      claims.filter((_, at) => !doubted.has(at)).map(({ text }) => text)
    ),
    unconfirmed: new Set(
      claims.filter((_, at) => doubted.has(at)).map(({ text }) => text)
    ),
  };
  const pairs = factsToAskAbout({ report: full, request, evidence });
  const about = new Set(
    pairs
      .filter(yes)
      .map((pair) =>
        pair.asks === "row"
          ? rowKey(pair.option, pair.cells ?? [], pair.facts ?? [pair.fact])
          : aboutKey(pair.option, pair.fact, pair.side, pair.written)
      )
  );
  const reasons = reasonsToAsk({ ...input, about });
  const withReasons =
    options.reasons === true
      ? new Set([
          ...about,
          ...reasons.map((reason) =>
            reasonKey(
              reason.option,
              reason.side,
              reason.written,
              reason.reason,
              reason.facts
            )
          ),
        ])
      : about;
  return { lead: settleLead({ ...input, about: withReasons }), reasons, pairs };
}

describe("an option's reason rests on the facts lent it, on the decision layer's yes (the fifth check's high)", () => {
  const twoPlans =
    "We pay A$20 a month per seat for Plan B now. Should we switch to Plan A or stay on Plan B?";

  it("never says their request's figure under another option, from the worker's reason (R1)", () => {
    const { lead, reasons } = settled(
      twoPlans,
      {
        claims: [
          {
            text: "Plan A includes single sign-on and audit logs.",
            evidence: [],
          },
        ],
        ranking: {
          items: [
            {
              option: "Plan A",
              reason:
                "Plan A costs A$20 a month per seat and adds single sign-on.",
              rests_on: [0],
            },
          ],
        },
      },
      () => true,
      { reasons: true }
    );
    // Code holds the reason's figures to the lent facts alone, never their request: nothing of it
    // is asked, and the lent fact is said in its own words.
    expect(reasons).toEqual([]);
    expect(lead?.ranking?.items).toEqual([
      {
        option: "Plan A",
        reason: "Plan A includes single sign-on and audit logs.",
        facts: ["Plan A includes single sign-on and audit logs."],
      },
    ]);
  });

  it("ranks and sets aside no option of theirs that no fact is lent (R2, T1, T3)", () => {
    const r2 = settled(
      twoPlans,
      {
        claims: [{ text: "Plan B renews on 1 March.", evidence: [] }],
        ranking: {
          items: [
            {
              option: "Plan A",
              reason: "Plan A costs A$20 a month per seat, the same as today.",
              rests_on: [0],
            },
          ],
        },
      },
      () => false
    );
    expect(r2.lead?.ranking).toBeUndefined();
    const t1 = settled(
      "Should we open the office in Sydney or Melbourne?",
      {
        claims: [
          { text: "Melbourne office rents fell 18% this year.", evidence: [] },
          {
            text: "Brisbane has the fastest-growing tech workforce.",
            evidence: [],
          },
        ],
        ranking: {
          items: [
            {
              option: "Sydney",
              reason:
                "Sydney has the deepest talent pool and the strongest client base, so it is the safer choice.",
              rests_on: [0, 1],
            },
          ],
        },
      },
      () => false
    );
    expect(t1.lead?.ranking).toBeUndefined();
    const t3 = settled(
      "Should we open the office in Sydney or Melbourne?",
      {
        claims: [
          { text: "Sydney salaries average A$160,000.", evidence: [] },
          {
            text: "Brisbane has the fastest-growing tech workforce.",
            evidence: [],
          },
        ],
        ranking: {
          items: [
            {
              option: "Sydney",
              reason: "Salaries are high but talent is deep.",
              rests_on: [0],
            },
          ],
          skip: {
            option: "Melbourne",
            reason:
              "Melbourne is losing its tech workforce and should be set aside.",
            rests_on: [1],
          },
        },
      },
      (pair) => pair.option === "Sydney"
    );
    expect(t3.lead?.ranking?.skip).toBeUndefined();
  });

  it("keeps the worker's own words only on the reason question's clear yes, else the lent facts' own (R3)", () => {
    const report = {
      claims: [
        { text: "Plan A costs $10 a month on monthly billing.", evidence: [] },
        { text: "Plan A costs $8 a month on annual billing.", evidence: [] },
      ],
      ranking: {
        items: [
          {
            option: "Plan A",
            reason: "Plan A costs $8 a month on monthly billing.",
            rests_on: [0, 1],
          },
        ],
      },
    };
    const unread = settled("Which plan should we take?", report, () => true);
    // Both figures are the lent facts', so code asks: the reason is the decision layer's.
    expect(unread.reasons).toEqual([
      {
        option: "Plan A",
        written: "Plan A",
        side: "choose",
        reason: "Plan A costs $8 a month on monthly billing.",
        facts: [report.claims[0]?.text, report.claims[1]?.text],
      },
    ]);
    expect(unread.lead?.ranking?.items[0]?.reason).toBe(
      "Plan A costs $10 a month on monthly billing. Plan A costs $8 a month on annual billing."
    );
    const read = settled("Which plan should we take?", report, () => true, {
      reasons: true,
    });
    expect(read.lead?.ranking?.items[0]?.reason).toBe(
      "Plan A costs $8 a month on monthly billing."
    );
  });
});

describe("a comparison's row stands only on the decision layer's yes, its cells beside its fact (the fifth check's high)", () => {
  it("never shows another option's figure in an option's row (TB1, TB2)", () => {
    const tb1 = settled(
      "Which plan should we take?",
      {
        claims: [
          {
            text: "Plan B costs $20 a month and includes 10 seats, twice what Plan A offers.",
            evidence: [],
          },
          { text: "Plan C costs $35 a month.", evidence: [] },
        ],
        compared: {
          kind: "other",
          columns: ["Plan", "Price"],
          rows: [
            { cells: ["Plan A", "$20 a month"], claim: 0 },
            { cells: ["Plan C", "$35 a month"], claim: 1 },
          ],
        },
      },
      // A careful reader: "$20 a month" is Plan B's, so Plan A's row is a no.
      (pair) => pair.asks === "row" && pair.option === "Plan C"
    );
    expect(
      tb1.pairs
        .filter(({ asks }) => asks === "row")
        .map(({ option, cells }) => [option, cells])
    ).toEqual([
      ["Plan A", ["Plan A", "$20 a month"]],
      ["Plan C", ["Plan C", "$35 a month"]],
    ]);
    expect(tb1.lead?.table).toBeUndefined();
    const tb2 = settled(
      "Should I learn C or C++?",
      {
        claims: [
          {
            text: "C++ developers earn US$150,000 on average, C developers less.",
            evidence: [],
          },
          { text: "Rust developers earn US$140,000.", evidence: [] },
        ],
        compared: {
          kind: "other",
          columns: ["Language", "Pay"],
          rows: [
            { cells: ["C", "US$150,000"], claim: 0 },
            { cells: ["Rust", "US$140,000"], claim: 1 },
          ],
        },
      },
      () => false
    );
    expect(tb2.lead?.table).toBeUndefined();
  });

  it("asks a row with the cells code would show, so a total the worker added never costs its true cells", () => {
    const { pairs, lead } = settled(
      "Which stay?",
      {
        claims: [
          { text: "Sakura costs ¥18,500 a night.", evidence: [] },
          { text: "Kaede costs ¥22,000 a night.", evidence: [] },
        ],
        compared: {
          kind: "other",
          columns: ["Stay", "A night", "Two nights"],
          rows: [
            { cells: ["Sakura", "¥18,500", "¥37,000"], claim: 0 },
            { cells: ["Kaede", "¥22,000", "¥44,000"], claim: 1 },
          ],
        },
      },
      (pair) => pair.asks === "row"
    );
    expect(
      pairs.flatMap(({ cells }) => (cells === undefined ? [] : [cells]))
    ).toEqual([
      ["Sakura", "¥18,500", ""],
      ["Kaede", "¥22,000", ""],
    ]);
    expect(lead?.table?.rows).toEqual([
      ["Sakura", "¥18,500", ""],
      ["Kaede", "¥22,000", ""],
    ]);
  });
});

describe("beside a pick, only what the decision layer lent it (the fifth check's medium)", () => {
  it.each([
    [
      "Which plan should we take?",
      "Plan A",
      "Plan A costs $10 a month per seat.",
      "Plan B costs $20 a month and has no free trial.",
    ],
    [
      "Which city should we open in?",
      "Sydney",
      "Sydney salaries average A$160,000.",
      "Unlike Sydney, Brisbane office rents fell 4%.",
    ],
    [
      "Which phone should I buy?",
      "iPhone 16",
      "The iPhone 16 battery lasts 22 hours.",
      "The iPhone 15 Pro Max costs $1,199.",
    ],
  ])(
    "says no unconfirmed fact the decision layer did not lend %s's pick (D1)",
    (request, choice, own, rival) => {
      const { lead } = settled(
        request,
        {
          claims: [
            { text: own, evidence: [] },
            { text: rival, evidence: [] },
          ],
          pick: { choice, reason: "It is the one.", rests_on: [0, 1] },
        },
        (pair) => pair.fact === own,
        { doubted: [1] }
      );
      expect(lead?.pick).toEqual({
        choice,
        reason: own,
        facts: [own],
        doubts: [],
      });
    }
  );
});

describe("an option's worker's rows and reason lean on the decision layer (the fifth check's high)", () => {
  function grid(
    request: string,
    options: readonly string[],
    fact: string,
    cells: readonly string[]
  ) {
    const report: WorkerReport = {
      claims: [{ text: fact, evidence: ["r0"] }],
      could_not_check: [],
      grid: [{ item: 1, cells: [...cells], rests_on: [0] }],
    };
    const plan = {
      options: [...options],
      part: 0,
      items: [{ name: "Price", columns: ["Price"] }],
    };
    const evidence = [page("r0", fact)];
    const stood = new Set([fact]);
    return { report, plan, evidence, stood, request };
  }
  it.each([
    [
      "Compare C and Rust for our firmware team",
      ["C", "Rust"],
      "C++ developers earn US$150,000 on average.",
      ["US$150,000"],
    ],
    [
      "Compare the iPhone 16 and the Pixel 9",
      ["iPhone 16", "Pixel 9"],
      "The iPhone 16 Pro Max costs $1,199.",
      ["$1,199"],
    ],
    [
      "Compare Sydney and Brisbane for the office",
      ["Sydney", "Brisbane"],
      "Unlike Sydney, Brisbane office rents fell 4% this year.",
      ["fell 4%"],
    ],
    [
      "Compare Sydney and Melbourne for the office",
      ["Sydney", "Melbourne"],
      "Sydney, Nova Scotia office rents average C$18 per square foot.",
      ["C$18"],
    ],
    [
      "Compare Plan A and Plan B",
      ["Plan A", "Plan B"],
      "Plan A costs $5 less than Plan B, which costs $20 a month.",
      ["$20 a month"],
    ],
  ])(
    "asks before a row or a reason of %s's first option stands, and with a no, says neither (G1 to G5)",
    (request, options, fact, cells) => {
      const { report, plan, evidence, stood } = grid(
        request,
        options,
        fact,
        cells
      );
      const asked = gridFactsToAsk({ grid: plan, report, evidence, request });
      // The worker's row, its fact, and the fact said as its own row (CMD5): each asked, and each
      // row's one cell as the answer to its item (PBU4).
      expect(asked.map(({ asks }) => asks).toSorted()).toEqual([
        "fact",
        "item",
        "item",
        "row",
        "row",
      ]);
      expect(
        settleGridRows({
          grid: plan,
          report,
          stood,
          unconfirmed: new Set(),
          evidence,
          request,
          about: new Set(),
        })
      ).toEqual([]);
      expect(
        gridReasonOf({
          grid: plan,
          report,
          stood,
          evidence,
          request,
          about: new Set(),
        })
      ).toBe("");
      // With the decision layer's yes, they stand as before.
      const yes = new Set(
        asked.map((pair) =>
          pair.asks === "row"
            ? rowKey(pair.option, pair.cells ?? [], pair.facts ?? [pair.fact])
            : pair.asks === "item"
              ? itemKey(pair.option, pair.item ?? "", pair.fact)
              : aboutKey(pair.option, pair.fact, "choose")
        )
      );
      expect(
        settleGridRows({
          grid: plan,
          report,
          stood,
          unconfirmed: new Set(),
          evidence,
          request,
          about: yes,
        }).length
      ).toBe(1);
    }
  );
});
