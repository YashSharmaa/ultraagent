/**
 * The side paths around the two rebuilt rules, closed by class (sc-fix): a per cent's period and the
 * whole phrase after a figure, digits of any script, Han numerals and digits the reader cannot value
 * read by their letters too; words nothing reads after code (a gap, the worker's question, the
 * opener, a part as asked) held by form; a lent fact chosen by identity; a ranking option's name
 * held as a pick's is; a row's reason asked as an option's is; and a line of ours (a plan's, a
 * suggestion's, a ranking's basis, caveat and next step) said only on the decision layer's clear
 * yes. Made-up plans, pages and figures.
 */
import { describe, expect, it } from "vitest";
import {
  statedByFormAlone,
  tokensOf,
  unvaluedKey,
} from "../../compute/amounts";
import {
  gapsStated,
  questionStated,
  statesARefusedFigure,
  statesByForm,
  statesOnlyWhatStood,
  toReadOnTheDecisionLayer,
  workOutRefusedPrefix,
} from "../fan-in";
import {
  aboutKey,
  lineKey,
  linesToAsk,
  reasonKey,
  reasonsToAsk,
  settleLead,
} from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { lineReadsAs } from "./careful-reader";

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

const only = (text: string) => {
  const [token] = tokensOf(text);
  if (token === undefined) throw new Error(`no token in ${text}`);
  return token;
};

describe("the reader: what is written after a figure, and digits of any script", () => {
  it.each([
    ["1.5% a month", "1.5% a year"],
    ["1.5% per month", "1.5% per annum"],
    ["5% p.m.", "5% p.a."],
    ["A$50 per night", "A$50 per person"],
    ["A$50/night", "A$50/person"],
    ["A$30 every 2 weeks", "A$30 every 2 months"],
    ["A$2,000 a month ago", "A$2,000 a year ago"],
    ["12 weeks", "12 months"],
    ["100 GB", "100 minutes"],
  ])("never holds %s stated by %s by form alone", (claimed, stated) => {
    expect(statedByFormAlone(only(claimed), only(stated))).toBe(false);
  });

  it("still holds the same figure written the same way, and a figure whose period the claim leaves out", () => {
    expect(statedByFormAlone(only("1.5% a month"), only("1.5% a month"))).toBe(
      true
    );
    expect(
      statedByFormAlone(only("A$30 a fortnight"), only("A$30 a fortnight"))
    ).toBe(true);
    expect(statedByFormAlone(only("A$1,800"), only("A$1,800 a year"))).toBe(
      true
    );
  });

  it("reads digits of any script as their digits", () => {
    const [rupees] = tokensOf("Plan A costs ₹४९९ a month");
    expect(rupees?.class).toBe("figure");
    expect(
      statesOnlyWhatStood("Plan A costs ₹४९९ a month.", [
        "Plan A costs ₹199 a month.",
      ])
    ).toBe(false);
    expect(
      statesOnlyWhatStood("Plan A costs ₹४९९ a month.", [
        "Plan A costs ₹499 a month.",
      ])
    ).toBe(true);
    expect(tokensOf("١٨٫٤%").map((token) => token.class)).toEqual(["figure"]);
  });

  it("takes out a refused figure written in another script's digits", () => {
    const refused: EvidenceItem = {
      id: "x2",
      kind: "tool_result",
      source: "work_out_refused",
      text: `${workOutRefusedPrefix}${JSON.stringify("A$3,570")}`,
    };
    expect(
      statesARefusedFigure(
        { text: "Pro comes to A$३,५७० a year.", evidence: ["p1"] },
        [page("p1", "Pro: A$297.50 a month."), refused]
      )
    ).toBe(true);
  });

  it("reads Han numerals as a number nobody checked", () => {
    expect(tokensOf("三百元").map((token) => token.class)).toEqual([
      "unclassed",
    ]);
    expect(statesOnlyWhatStood("套餐三百元", ["套餐一百元"])).toBe(false);
  });

  it.each([
    ["Costs ₹5L", "Costs ₹5Cr"],
    ["100TB of storage", "100GB of storage"],
    ["10mg a day", "10g a day"],
    ["1½ hours", "1¼ hours"],
    ["5km away", "5mi away"],
  ])("never holds %s on %s by its digits alone", (claimed, stated) => {
    expect(statesOnlyWhatStood(claimed, [stated])).toBe(false);
    const said = tokensOf(claimed).find((token) => token.class === "unclassed");
    const read = tokensOf(stated).find((token) => token.class === "unclassed");
    if (said === undefined || read === undefined) return;
    expect(unvaluedKey(claimed, said)).not.toBe(unvaluedKey(stated, read));
  });
});

describe("words nothing reads after code are held by form", () => {
  it.each([
    ["Interest 5% a month", "Interest 5% a year"],
    ["Interest 5% p.m.", "Interest 5% p.a."],
    ["Costs fifty cents", "Costs $50"],
    ["Costs A$50 a fortnight", "Costs A$50 a week"],
    ["Costs A$50 a night", "Costs A$50 a week"],
    ["5 TB", "5 GB"],
    ["It saves ninety a month.", "Plan A is A$90 a year."],
    ["Cancel by twelve days.", "Cancel within 12 months."],
    ["20%", "Team discount 20% for 25+ users."],
  ])("never says %s on %s", (said, stated) => {
    expect(statesByForm(said, [stated])).toBe(false);
  });

  it("says what a source writes the same way", () => {
    expect(
      statesByForm("Team discount 20% for 25+ users.", [
        "Team discount 20% for 25+ users.",
      ])
    ).toBe(true);
    expect(
      statesByForm("ask each for two introductions", ["two introductions"])
    ).toBe(true);
  });

  it("drops a gap's sentence that states a figure another way than any read", () => {
    const read = [
      page("p1", "Plan A has a 5% annual fee. Course length: 12 months."),
    ];
    expect(
      gapsStated(["Couldn't confirm Plan A's 5% a month fee."], "", read)
    ).toEqual([]);
    expect(
      gapsStated(
        ["I could not confirm whether the course runs 12 weeks."],
        "",
        read
      )
    ).toEqual([]);
    expect(
      gapsStated(["Couldn't confirm the ninety a month add-on."], "", read)
    ).toEqual([]);
    // What changed (fd-close, OWN197): by form, the words past a figure's clause are its source's
    // ("fee's start date" is not the page's "fee"), so this true gap is read on the decision layer
    // and said on its clear yes, never by form alone.
    const startDate = "Couldn't confirm the 5% annual fee's start date.";
    expect(gapsStated([startDate], "", read)).toEqual([]);
    expect(toReadOnTheDecisionLayer([startDate], "", read)).toEqual([
      startDate,
    ]);
    expect(gapsStated([startDate], "", read, new Set([startDate]))).toEqual([
      startDate,
    ]);
  });

  it("says the worker's question only where every figure in it is read", () => {
    const read = [page("p1", "Plan B: A$297.50 a month.")];
    expect(
      questionStated("Want me to book Plan B at A$3,570 a year?", "", read)
    ).toBeUndefined();
    expect(questionStated("Want me to book Plan B?", "", read)).toBe(
      "Want me to book Plan B?"
    );
    expect(
      questionStated("Want me to book Plan B at A$297.50 a month?", "", read)
    ).toBe("Want me to book Plan B at A$297.50 a month?");
  });
});

/** Settled as the job's conclusion settles, with the decision layer's yes given as `about`. */
function settled(
  report: WorkerReport,
  evidence: readonly EvidenceItem[],
  request: string,
  about: ReadonlySet<string>
) {
  return settleLead({
    report,
    stood: new Set(report.claims.map(({ text }) => text)),
    evidence,
    request,
    about,
  });
}

describe("a lent fact is chosen by its identity alone", () => {
  it("never says a refused fact as the pick's reason because a lent one starts with its words", () => {
    const refused = "Plan A costs $10";
    const lent = "Plan A costs $100 a year for two people.";
    const report: WorkerReport = {
      claims: [
        { text: refused, evidence: ["p1"] },
        { text: lent, evidence: ["p1"] },
      ],
      could_not_check: [],
      pick: { choice: "Plan A", reason: "Cheapest.", rests_on: [0, 1] },
    };
    const lead = settled(
      report,
      [
        page(
          "p1",
          "Plan A costs $10 for Lite. Plan A costs $100 a year for two people."
        ),
      ],
      "which plan should I get?",
      new Set([aboutKey("Plan A", lent)])
    );
    const pick = lead?.pick;
    if (pick === undefined || pick === "unsettled") throw new Error("no pick");
    expect(pick.reason).toBe(lent);
    expect(pick.facts).toEqual([lent]);
  });
});

describe("a ranking's names, a row's reason and the lines of ours", () => {
  const plans = [
    page(
      "p1",
      "Plan A costs A$20 a month with 10 GB. Plan B costs A$30 a month with 100 GB."
    ),
  ];
  const factA = "Plan A costs A$20 a month with 10 GB.";
  const factB = "Plan B costs A$30 a month with 100 GB.";
  const rankingOf = (
    over: Partial<NonNullable<WorkerReport["ranking"]>> = {}
  ): WorkerReport => ({
    claims: [
      { text: factA, evidence: ["p1"] },
      { text: factB, evidence: ["p1"] },
    ],
    could_not_check: [],
    ranking: {
      items: [
        { option: "Plan A", reason: "Cheapest.", rests_on: [0] },
        { option: "Plan B", reason: "More data.", rests_on: [1] },
      ],
      ...over,
    },
  });
  const lent = new Set([
    aboutKey("Plan A", factA),
    aboutKey("Plan B", factB),
    aboutKey("Plan A (A$9.99 intro)", factA),
  ]);

  it("says an option's name only with figures its facts' reads state", () => {
    const lead = settled(
      rankingOf({
        items: [
          {
            option: "Plan A (A$9.99 intro)",
            reason: "Cheapest.",
            rests_on: [0],
          },
        ],
      }),
      plans,
      "rank the phone plans",
      lent
    );
    expect(lead?.ranking?.items.map(({ option }) => option)).toEqual([
      "Plan A",
    ]);
  });

  it("says a caveat, a basis and a next step only on the decision layer's clear yes for each", () => {
    const report = rankingOf({
      caveat: "Plan B is A$20 a month for students.",
      basis: "Plan A rises to A$30 a month after a year.",
      next: { kind: "target_list", detail: "a list of 5 more plans" },
    });
    const base = {
      report,
      stood: new Set(report.claims.map(({ text }) => text)),
      evidence: plans,
      request: "rank the phone plans",
      about: lent,
    };
    const lines = linesToAsk(base);
    expect(lines.map(({ line }) => line)).toEqual(
      expect.arrayContaining([
        "Plan B is A$20 a month for students.",
        "Plan A rises to A$30 a month after a year.",
        "a list of 5 more plans",
      ])
    );
    // Nothing read: none goes.
    const none = settleLead(base);
    expect(none?.ranking?.caveat).toBeUndefined();
    expect(none?.ranking?.basis).toBeUndefined();
    expect(none?.ranking?.next).toBeUndefined();
    // A careful reader's answers: Plan A's A$20 is never said of Plan B.
    const read = new Set([
      ...lent,
      ...lines.flatMap((line) =>
        lineReadsAs(line) ? [lineKey(line.line, line.facts)] : []
      ),
    ]);
    const lead = settleLead({ ...base, about: read });
    expect(lead?.ranking?.caveat).toBeUndefined();
    expect(lead?.ranking?.basis).toBeUndefined();
    expect(lead?.ranking?.next?.detail).toBe("a list of 5 more plans");
  });

  it("says a plan's sentence, a step and a suggestion only on the decision layer's clear yes", () => {
    const report: WorkerReport = {
      ...rankingOf(),
      ranking: undefined,
      plan: {
        recommendation:
          "Go with Plan A, which costs A$30 a month and includes 100 GB. Start this week.",
        steps: ["Move the team to Plan B, which costs A$20 a month."],
      },
      parts: [
        {
          asked: "Which should we switch to?",
          answer: "Switch to Plan B: it is A$20 a month.",
          detail: "Plan A has 100 GB. Ask for a trial first.",
          rests_on: [],
          advice: true,
        },
      ],
    };
    const base = {
      report,
      stood: new Set(report.claims.map(({ text }) => text)),
      evidence: plans,
      request: "which phone plan should the team move to?",
      advice: new Set([0]),
    };
    const lines = linesToAsk(base);
    const read = new Set(
      lines.flatMap((line) =>
        lineReadsAs(line) ? [lineKey(line.line, line.facts)] : []
      )
    );
    const lead = settleLead({ ...base, about: read });
    expect(lead?.plan?.recommendation).toBe("Start this week.");
    expect(lead?.plan?.steps).toBeUndefined();
    expect(lead?.parts?.[0]?.answer).toBeUndefined();
    // Nothing read, nothing of ours goes.
    expect(settleLead(base)?.plan).toBeUndefined();
  });

  it("says a row's reason only on the decision layer's clear yes, and never with their request's figure", () => {
    const row = "Acme invoice INV-7 for $500 is due 3 Dec.";
    const report: WorkerReport = {
      claims: [{ text: row, evidence: ["m1"] }],
      could_not_check: [],
      ranking: {
        items: [
          {
            row: "r1",
            reason: "Pay this first: it is $50 and due on 3 Dec.",
            rests_on: [0],
          },
        ],
      },
    };
    const mail: EvidenceItem = {
      id: "m1",
      kind: "connector",
      source: "gmail_read",
      text: row,
    };
    const base = {
      report,
      stood: new Set([row]),
      evidence: [mail],
      request: "I only have $50 spare, which bill first?",
    };
    // Their request's $50 is no source of the row's figures: the reason is cut, the line said alone.
    expect(settleLead(base)?.ranking?.items[0]?.reason).toBeUndefined();
    expect(reasonsToAsk(base)).toEqual([]);
    const held = "Pay this first, it is due on 3 Dec.";
    const first = {
      ...report.ranking,
      items: [{ row: "r1", reason: held, rests_on: [0] }],
    };
    const own = { ...base, report: { ...report, ranking: first } };
    // A reason that holds is said only on the decision layer's clear yes.
    expect(settleLead(own)?.ranking?.items[0]?.reason).toBeUndefined();
    const asked = reasonsToAsk(own);
    expect(asked.map(({ reason }) => reason)).toEqual([held]);
    const yes = new Set(
      asked.map((each) =>
        reasonKey(each.option, each.side, each.written, each.reason, each.facts)
      )
    );
    expect(settleLead({ ...own, about: yes })?.ranking?.items[0]?.reason).toBe(
      held
    );
  });
});
