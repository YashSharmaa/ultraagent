/**
 * A planned comparison's rows and lead (decisions SXSY2-7, SXSY2-8): each option's worker's rows
 * settled against what stood, then one table an item from every option's rows, a cell nothing
 * stood behind said as not found, and the pick across options said only with its reason. The
 * acceptance run's research (06, 2026-11-26) had one table of two of the three products and
 * "My pick: Fireflies Pro." with nothing after it. Made-up pages and figures; the options are the
 * run's own.
 */
import { describe, expect, it } from "vitest";
import { jobLeadLines, leadLines } from "../../orchestration/pick";
import type { EvidenceItem, WorkerReport } from "../../orchestration/report";
import type { ResearchGrid } from "../grid/plan";
import { gridReasonOf, mentions, rowsOwed, settleGridRows } from "../grid/rows";
import type { SettledGridRow } from "../grid/rows";
import { carefulGrid } from "../../orchestration/tests/careful-reader";
import { gridLead } from "../grid/tables";
import { leadWordsFor } from "@tests/helpers/lead-words";

const grid: ResearchGrid = {
  options: ["Granola", "Otter", "Fireflies"],
  items: [
    { name: "Pricing per seat", columns: [] },
    { name: "Integrations", columns: ["Slack", "HubSpot"] },
  ],
};
const part = (option: string): ResearchGrid => ({
  options: [option],
  items: grid.items,
});

function page(id: string, text: string): EvidenceItem {
  return {
    id,
    kind: "page",
    source: "web_fetch",
    url: `https://${id}.example/`,
    text,
  };
}

const evidence = [
  page("pricing", "Business plan: $14 per user per month, billed yearly."),
  page("apps", "Granola connects to Slack and HubSpot on the Business plan."),
];

const report: WorkerReport = {
  claims: [
    {
      text: "Granola Business costs $14 per user per month.",
      evidence: ["pricing"],
    },
    {
      text: "Granola connects to Slack and HubSpot on Business.",
      evidence: ["apps"],
    },
    { text: "Granola keeps transcripts for 30 days.", evidence: [] },
  ],
  could_not_check: [],
  grid: [
    { item: 1, cells: ["$14 a user a month"], rests_on: [0] },
    { item: 2, cells: ["Yes", "On Business"], rests_on: [1] },
  ],
};

const settle = (
  stood: readonly number[],
  unconfirmed: readonly number[] = [],
  given: WorkerReport = report
) =>
  settleGridRows({
    grid: part("Granola"),
    report: given,
    stood: new Set(stood.map((at) => given.claims[at]?.text ?? "")),
    unconfirmed: new Set(unconfirmed.map((at) => given.claims[at]?.text ?? "")),
    evidence,
    request: "compare Granola, Otter and Fireflies",
    // A careful reader's answers to the row and fact questions (sb-fix-3).
    about: carefulGrid(
      part("Granola"),
      given,
      evidence,
      "compare Granola, Otter and Fireflies"
    ),
  });

describe("an option's rows, settled against what stood (SXSY2-7)", () => {
  it("keeps a row on facts that stood, its reason their own words, and blanks a figure no page states", () => {
    const rows = settle([0, 1]);
    expect(rows).toEqual([
      {
        item: 0,
        // "$14 a user a month" holds $14, which the page states.
        cells: ["$14 a user a month"],
        doubted: false,
        reason: "Granola Business costs $14 per user per month.",
        doubts: [],
      },
      {
        item: 1,
        cells: ["Yes", "On Business"],
        doubted: false,
        reason: "Granola connects to Slack and HubSpot on Business.",
        doubts: [],
      },
    ]);
    // A figure no page states is never said: the cell is the stood fact under it, as it stood, on
    // the decision layer's clear yes (CMD5), never the worker's "$16 a user".
    const priced = settle([0, 1], [], {
      ...report,
      grid: [{ item: 1, cells: ["$16 a user"], rests_on: [0] }],
    });
    expect(priced.map(({ item, cells }) => [item, cells])).toEqual([
      [0, ["Granola Business costs $14 per user per month."]],
    ]);
  });

  it("says a row on a fact nothing read confirmed with its marker, and drops one on a fact found wrong", () => {
    const doubted = settle([0], [1]);
    expect(doubted.find((row) => row.item === 1)).toEqual({
      item: 1,
      cells: ["Yes", "On Business"],
      doubted: true,
      reason: "",
      doubts: ["Granola connects to Slack and HubSpot on Business."],
    });
    // Claim 1 is in neither set: found wrong, so its row is not said.
    expect(settle([0]).map(({ item }) => item)).toEqual([0]);
  });

  it("never keeps a row whose facts do not name its option", () => {
    const other: WorkerReport = {
      ...report,
      claims: [
        {
          text: "Otter Pro costs $14 per user per month.",
          evidence: ["pricing"],
        },
      ],
      grid: [{ item: 1, cells: ["$14"], rests_on: [0] }],
    };
    expect(settle([0], [], other)).toEqual([]);
    expect(mentions("Otter", "Otter Business costs $20 a seat")).toBe(true);
    expect(mentions("Otter", "A notetaker called Otterly")).toBe(false);
  });
});

/**
 * Otter's worker found its Slack link alone, on no fact that stood as a reason; every other cell of
 * it is not found.
 */
const otter: readonly SettledGridRow[] = [
  { item: 1, cells: ["Yes", ""], doubted: false, reason: "", doubts: [] },
];
const rowsFor = (
  granola: readonly SettledGridRow[],
  fireflies: readonly SettledGridRow[] = [],
  otters: readonly SettledGridRow[] = otter
) => [granola, otters, fireflies];

const words = { option: "Option", notFound: "Not found" };
const leadWords = leadWordsFor({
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

describe("a planned comparison's lead (SXSY2-7, SXSY2-8)", () => {
  const granola = settle([0, 1]);
  const fireflies: readonly SettledGridRow[] = [
    {
      item: 0,
      cells: ["$10 a seat"],
      doubted: false,
      reason: "Fireflies Pro costs $10 per seat per month.",
      doubts: [],
    },
  ];

  it("has a table for each item, every option a row of it, a cell nothing stood behind said as not found", () => {
    const lead = gridLead({ grid, rows: rowsFor(granola, fireflies), words });
    expect(lead?.table).toEqual({
      caption: "Pricing per seat",
      columns: ["Option", "Pricing per seat"],
      rows: [
        ["Granola", "$14 a user a month"],
        ["Otter", "Not found"],
        ["Fireflies", "$10 a seat"],
      ],
      pickRow: undefined,
      // Otter's row has nothing in it: the table says it, a lead leaves it out (PBU9).
      saysNothing: [1],
    });
    expect(lead?.moreTables).toEqual([
      {
        caption: "Integrations",
        columns: ["Option", "Slack", "HubSpot"],
        rows: [
          ["Granola", "Yes", "On Business"],
          ["Otter", "Yes", "Not found"],
          ["Fireflies", "Not found", "Not found"],
        ],
        pickRow: undefined,
        saysNothing: [2],
      },
    ]);
  });

  it("names the pick with the stood facts on the item it turned on as its reason, and marks its row", () => {
    const lead = gridLead({
      grid,
      rows: rowsFor(granola, fireflies),
      words,
      pick: { option: 0, item: 1 },
    });
    expect(lead?.pick).toEqual({
      choice: "Granola",
      reason: "Granola connects to Slack and HubSpot on Business.",
      facts: ["Granola connects to Slack and HubSpot on Business."],
      doubts: [],
    });
    expect(lead?.table?.pickRow).toBe(0);
    expect(leadLines(lead ?? {}, leadWords)[0]).toBe(
      "My pick: Granola. Granola connects to Slack and HubSpot on Business."
    );
  });

  it("names no pick that has no reason: an option with no stood fact naming it", () => {
    // Otter, with no stood fact naming it, picked: no line names it.
    const lead = gridLead({
      grid,
      rows: rowsFor(granola, fireflies),
      words,
      pick: { option: 1 },
    });
    expect(lead?.pick).toBe(undefined);
    expect(lead?.table?.pickRow).toBe(undefined);
    const asked = gridLead({
      grid,
      rows: rowsFor(granola, fireflies),
      words,
      pick: { option: 1 },
      unsettled: true,
    });
    expect(asked?.pick).toBe("unsettled");
  });

  it("puts every table in the file's lines, each under what it compares", () => {
    const lead = gridLead({ grid, rows: rowsFor(granola, fireflies), words });
    expect(jobLeadLines([lead], leadWords)).toEqual([
      "Pricing per seat:",
      "• Granola · $14 a user a month",
      "• Fireflies · $10 a seat",
      "Integrations (Slack · HubSpot):",
      "• Granola · Yes · On Business",
      "• Otter · Yes · Not found",
    ]);
    // The table itself still says Fireflies' row, every cell of it not found (PBU9).
    expect(lead?.moreTables?.[0]?.rows[2]).toEqual([
      "Fireflies",
      "Not found",
      "Not found",
    ]);
  });

  it("says nothing where no option's worker found anything to stand behind", () => {
    expect(gridLead({ grid, rows: rowsFor([], [], []), words })).toBe(
      undefined
    );
  });
});

describe("no table where an option they asked about has nothing in it (PBU6)", () => {
  // The private copy of 2026-12-10: HubSpot CRM read "Not found" in every row, beside the facts its
  // worker found, while Pipedrive's cells were filled.
  const granola = settle([0, 1]);
  it("draws no table at all where one option's every cell is not found, so the findings stand alone", () => {
    const lead = gridLead({ grid, rows: rowsFor(granola, [], []), words });
    expect(lead).toBe(undefined);
    expect(jobLeadLines([lead], leadWords)).toEqual([]);
    // A worker's own "not found" says nothing either.
    const said = gridLead({
      grid,
      rows: rowsFor(
        granola,
        [],
        [
          {
            item: 0,
            cells: ["Not found."],
            doubted: false,
            reason: "",
            doubts: [],
          },
        ]
      ),
      words,
    });
    expect(said).toBe(undefined);
  });

  it("keeps the pick and its reason where one was made, with no table under it", () => {
    const lead = gridLead({
      grid,
      rows: rowsFor(granola, [], []),
      words,
      pick: { option: 0, item: 1 },
    });
    expect(lead?.table).toBe(undefined);
    expect(lead?.moreTables).toBe(undefined);
    expect(leadLines(lead ?? {}, leadWords)).toEqual([
      "My pick: Granola. Granola connects to Slack and HubSpot on Business.",
    ]);
  });

  it("keeps every table where each option has a cell in some table, though others say not found", () => {
    const fireflies: readonly SettledGridRow[] = [
      {
        item: 0,
        cells: ["$10 a seat"],
        doubted: false,
        reason: "",
        doubts: [],
      },
    ];
    const lead = gridLead({ grid, rows: rowsFor(granola, fireflies), words });
    expect(lead?.table?.rows).toEqual([
      ["Granola", "$14 a user a month"],
      ["Otter", "Not found"],
      ["Fireflies", "$10 a seat"],
    ]);
    expect(lead?.moreTables?.map(({ caption }) => caption)).toEqual([
      "Integrations",
    ]);
  });
});

/** The cold check's plan: three things asked, the last two with columns. */
const asked: ResearchGrid = {
  options: ["Granola", "Otter", "Fireflies"],
  items: [
    { name: "Pricing per seat", columns: [] },
    {
      name: "Recordings and transcripts",
      columns: ["Retention", "Trains on our data"],
    },
    { name: "Integrations", columns: ["Google Calendar", "Slack", "HubSpot"] },
  ],
};
const row = (item: number, cells: string[], reason: string) => ({
  item,
  cells,
  doubted: false,
  reason,
  doubts: [],
});

describe("a table for every thing some option's row fills (SXSY2-13, CMD6)", () => {
  it("draws no table for an item no option's row stood for, so the first screen opens on one that says something", () => {
    // The cold check's probe drew one table of three: the run's own "integrations not compared".
    // Since CMD6 a table that would say only "Not found" is not drawn: the founder's comparison of
    // 2026-12-10 opened its page on "HubSpot · Not found".
    const lead = gridLead({
      grid: asked,
      rows: [
        [row(0, ["$14 a seat"], "Granola Business costs $14 per user.")],
        [row(0, ["$16.99 a seat"], "Otter Pro costs $16.99 per user.")],
        [row(0, ["$10 a seat"], "Fireflies Pro costs $10 per seat.")],
      ],
      words,
    });
    const tables = [lead?.table, ...(lead?.moreTables ?? [])];
    expect(tables.map((table) => table?.caption)).toEqual(["Pricing per seat"]);
    expect(lead?.moreTables).toBe(undefined);
  });
});

/** Otter's worker, as the cold check's probe handed it back: facts that stood, and no rows. */
const otterPages = [
  page("o-price", "Otter Pro costs $16.99 per user per month."),
  page("o-apps", "Otter connects to Google Calendar, Slack and HubSpot."),
];
const otterReport: WorkerReport = {
  claims: [
    {
      text: "Otter Pro costs $16.99 per user per month.",
      evidence: ["o-price"],
    },
    {
      text: "Otter connects to Google Calendar, Slack and HubSpot.",
      evidence: ["o-apps"],
    },
  ],
  could_not_check: [],
};
const otterShare: ResearchGrid = { ...asked, part: 1 };
const owedOf = (handedBack: WorkerReport) =>
  rowsOwed({
    grid: otterShare,
    report: handedBack,
    evidence: otterPages,
    request: "compare Granola, Otter and Fireflies",
  });

describe("an option's rows are owed before its hand-back is taken (SXSY2-14)", () => {
  it("owes a row for each item where its facts gave none, or none that holds", () => {
    // No grid at all: every item is owed.
    expect(owedOf(otterReport)).toEqual([0, 1, 2]);
    // A figure written rounded, which no page states: its row would not stand, so it is owed.
    expect(
      owedOf({
        ...otterReport,
        grid: [
          { item: 1, cells: ["About $17 a seat"], rests_on: [0] },
          { item: 3, cells: ["Yes", "Yes", "Yes"], rests_on: [1] },
        ],
      })
    ).toEqual([0, 1]);
    // A fact under a row that does not name the option: owed the same way.
    expect(
      owedOf({
        claims: [
          {
            text: "Pro costs $16.99 per user per month.",
            evidence: ["o-price"],
          },
        ],
        could_not_check: [],
        grid: [{ item: 1, cells: ["$16.99 a user"], rests_on: [0] }],
      })
    ).toEqual([0, 1, 2]);
  });

  it("owes nothing where every item has a row that holds, or every fact is under one", () => {
    expect(
      rowsOwed({
        grid: otterShare,
        report: {
          claims: [
            ...otterReport.claims,
            {
              text: "Otter keeps recordings until you delete them and does not train on them.",
              evidence: ["o-data"],
            },
          ],
          could_not_check: [],
          grid: [
            { item: 1, cells: ["$16.99 a user a month"], rests_on: [0] },
            { item: 2, cells: ["Until deleted", "No"], rests_on: [2] },
            { item: 3, cells: ["Yes", "Yes", "Yes"], rests_on: [1] },
          ],
        },
        evidence: [
          ...otterPages,
          page(
            "o-data",
            "Otter keeps recordings until you delete them and does not train on them."
          ),
        ],
        request: "compare Granola, Otter and Fireflies",
      })
    ).toEqual([]);
    // Item 2 has no row and nothing it found stands outside the rows it gave: it found no more.
    expect(
      owedOf({
        ...otterReport,
        grid: [
          { item: 1, cells: ["$16.99 a user a month"], rests_on: [0] },
          { item: 3, cells: ["Yes", "Yes", "Yes"], rests_on: [1] },
        ],
      })
    ).toEqual([]);
    expect(
      owedOf({
        claims: [
          {
            text: "Otter Pro costs $16.99 per user per month.",
            evidence: ["o-price"],
          },
        ],
        could_not_check: ["Otter's retention", "Otter's integrations"],
        grid: [{ item: 1, cells: ["$16.99 a user a month"], rests_on: [0] }],
      })
    ).toEqual([]);
    // A worker with nothing to hand back owes no rows: the judge sends that one back.
    expect(owedOf({ claims: [], could_not_check: ["Nothing found"] })).toEqual(
      []
    );
  });
});

describe("a pick across options stands on any stood fact that names it (SXSY2-14)", () => {
  it("gives an option whose worker gave no rows the stood facts that name it as its reason", () => {
    const stood = new Set(otterReport.claims.map(({ text }) => text));
    const reason = gridReasonOf({
      grid: otterShare,
      report: otterReport,
      stood,
      evidence: otterPages,
      request: "compare Granola, Otter and Fireflies",
      about: carefulGrid(
        otterShare,
        otterReport,
        otterPages,
        "compare Granola, Otter and Fireflies"
      ),
    });
    expect(reason).toBe(
      "Otter Pro costs $16.99 per user per month. Otter connects to Google Calendar, Slack and HubSpot."
    );
    // Nothing stood, or nothing read backs it: no reason.
    expect(
      gridReasonOf({
        grid: otterShare,
        report: otterReport,
        stood: new Set(),
        evidence: otterPages,
        request: "",
      })
    ).toBe("");
    expect(
      gridReasonOf({
        grid: otterShare,
        report: otterReport,
        stood,
        evidence: [],
        request: "",
      })
    ).toBe("");
  });

  it("names the pick with that reason where no option has a row, and draws no table of nothing", () => {
    // The probe: with no rows from anyone, the line said nothing found backs a pick, while facts stood.
    const lead = gridLead({
      grid: asked,
      rows: [[], [], []],
      reasons: ["", "Otter Pro costs $16.99 per user per month.", ""],
      words,
      pick: { option: 1, item: 0 },
    });
    expect(lead?.pick).toEqual({
      choice: "Otter",
      reason: "Otter Pro costs $16.99 per user per month.",
      facts: ["Otter Pro costs $16.99 per user per month."],
      doubts: [],
    });
    expect(lead?.table).toBe(undefined);
    expect(lead?.moreTables).toBe(undefined);
    // A row's own reason for the item the pick turned on still comes first.
    const rowed = gridLead({
      grid: asked,
      rows: [
        [],
        [row(2, ["Yes", "Yes", "Yes"], "Otter connects to HubSpot.")],
        [],
      ],
      reasons: ["", "Otter Pro costs $16.99 per user per month.", ""],
      words,
      pick: { option: 1, item: 2 },
    });
    expect(rowed?.pick).toMatchObject({ reason: "Otter connects to HubSpot." });
  });
});

describe("what a pick turns on is said once (DDD5, CNX4)", () => {
  const reason =
    "Otter Pro costs $16.99 per user per month. Otter connects to HubSpot.";
  const leadOn = (condition: string) =>
    gridLead({
      grid: asked,
      rows: [[], [], []],
      reasons: ["", reason, ""],
      words,
      pick: { option: 1, item: 0, condition: 0 },
      condition,
    });

  it("never says a condition the reason already says, though the reason joins two facts", () => {
    const lead = leadOn("Otter connects to HubSpot.");
    expect(lead?.pick).toMatchObject({ reason, condition: undefined });
    const [line = ""] = leadLines(lead ?? {}, leadWords);
    expect(line.split("Otter connects to HubSpot.")).toHaveLength(2);
  });

  it("says a condition the reason does not say, after it, in its own words", () => {
    const lead = leadOn("Granola has no free plan.");
    expect(leadLines(lead ?? {}, leadWords)[0]).toBe(
      `My pick: Otter. ${reason} It turns on this: Granola has no free plan.`
    );
  });

  it("says a comparison none of what was read could call in the no-call words, not as no pick named (DDD6)", () => {
    const lead = gridLead({
      grid: asked,
      rows: [[], [], []],
      words,
      unsettled: true,
    });
    expect(leadLines(lead ?? {}, leadWords)).toEqual([leadWords.pickNoCall]);
  });
});

describe("items of ours are said to be ours (DDD1, CNX6)", () => {
  it("says once, after the pick, that the things compared were ours where they named none", () => {
    const lead = gridLead({
      grid: { ...asked, derived: true },
      rows: [[], [], []],
      reasons: ["", "Otter Pro costs $16.99 per user per month.", ""],
      words,
      pick: { option: 1, item: 0 },
    });
    expect(lead?.derived).toBe(true);
    expect(leadLines(lead ?? {}, leadWords)).toEqual([
      "My pick: Otter. Otter Pro costs $16.99 per user per month.",
      leadWords.pickDerived,
    ]);
    // Items they named are theirs: nothing is said of ours.
    const theirs = gridLead({
      grid: asked,
      rows: [[], [], []],
      reasons: ["", "Otter Pro costs $16.99 per user per month.", ""],
      words,
      pick: { option: 1, item: 0 },
    });
    expect(leadLines(theirs ?? {}, leadWords)).not.toContain(
      leadWords.pickDerived
    );
  });
});

/** One option's row of an item, its cells as given, nothing doubted. */
function itemRow(item: number, cells: string[]): SettledGridRow {
  return { item, cells, doubted: false, reason: "", doubts: [] };
}

/**
 * A lead or a summary says only a table's rows that say something (PBU9): the live private copies
 * of 2026-12-10 led with "• Microsoft 365 · Not found" and "• Freshsales · Not found" under their
 * titles, and a replay with "My pick: Xero ... • Xero · Not found". The table itself is unchanged:
 * a cell with nothing still reads not found under what was compared. The third pass's cold case 9,
 * kept. Made-up plans and figures.
 */
describe("a lead says only the table's rows that say something (PBU9)", () => {
  const mail: ResearchGrid = {
    options: ["Mailjet Essential", "Brevo Business"],
    items: [
      { name: "Price", columns: [] },
      { name: "Automation", columns: ["Triggers", "A/B tests"] },
    ],
  };

  it("leaves a row with nothing in it out of the lead's lines, and keeps it in the table (cold case 9)", () => {
    const lead = gridLead({
      grid: mail,
      rows: [
        [itemRow(0, ["€15/mo"]), itemRow(1, ["Yes", "Yes"])],
        [itemRow(1, ["Yes", "No"])],
      ],
      words,
    });
    expect(lead?.table?.rows).toEqual([
      ["Mailjet Essential", "€15/mo"],
      ["Brevo Business", "Not found"],
    ]);
    expect(lead?.table?.saysNothing).toEqual([1]);
    expect(jobLeadLines([lead], leadWords)).toEqual([
      "Price:",
      "• Mailjet Essential · €15/mo",
      "Automation (Triggers · A/B tests):",
      "• Mailjet Essential · Yes · Yes",
      "• Brevo Business · Yes · No",
    ]);
  });

  it("leaves out a row a worker wrote in the not-found wording, any casing or spacing", () => {
    const lead = gridLead({
      grid: mail,
      rows: [
        [itemRow(0, ["€15/mo"]), itemRow(1, ["NOT  FOUND.", "not found"])],
        [itemRow(0, ["Not Found"]), itemRow(1, ["Yes", ""])],
      ],
      words,
    });
    expect(lead?.table?.saysNothing).toEqual([1]);
    expect(lead?.moreTables?.[0]?.saysNothing).toEqual([0]);
    // A row that says something keeps its place, a cell with nothing in it said as not found.
    expect(jobLeadLines([lead], leadWords)).toEqual([
      "Price:",
      "• Mailjet Essential · €15/mo",
      "Automation (Triggers · A/B tests):",
      "• Brevo Business · Yes · Not found",
    ]);
  });

  it("says the pick's line and only the rows that say something, never the pick's own empty row", () => {
    const books: ResearchGrid = {
      options: ["Zoho Books", "Xero"],
      items: [
        { name: "Price", columns: [] },
        { name: "Firm features", columns: [] },
      ],
    };
    const lead = gridLead({
      grid: books,
      rows: [
        [
          itemRow(0, ["₹2,999 a month"]),
          itemRow(1, ["Client list in one place"]),
        ],
        [itemRow(1, ["Xero HQ"])],
      ],
      reasons: ["", "Xero HQ lists every client in one place."],
      words,
      pick: { option: 1, item: 1 },
    });
    expect(lead?.table?.rows[1]).toEqual(["Xero", "Not found"]);
    expect(jobLeadLines([lead], leadWords)).toEqual([
      "My pick: Xero. Xero HQ lists every client in one place.",
      "Price:",
      "• Zoho Books · ₹2,999 a month",
      "Firm features:",
      "• Zoho Books · Client list in one place",
      "• Xero · Xero HQ",
    ]);
  });
});

/**
 * A derived plan says it compared them on what such a choice usually turns on only over what was
 * compared: a table, or a pick's reason (PBU11). The third pass's cold case 8, kept: a held pick and
 * no table led with that line over nothing compared. Made-up plans and figures.
 */
describe("the derived plan's line stands only over what was compared (PBU11)", () => {
  const mail: ResearchGrid = {
    options: ["Mailjet Essential", "Brevo Business"],
    items: [{ name: "Price", columns: [] }],
    derived: true,
  };

  it("says nothing of having compared where the pick was held and no table is drawn (cold case 8)", () => {
    const lead = gridLead({
      grid: mail,
      rows: [[itemRow(0, ["€15/mo"])], []],
      held: true,
      words,
    });
    expect(lead?.pickHeld).toBe(true);
    expect(lead?.table).toBe(undefined);
    expect(leadLines(lead ?? {}, leadWords)).toEqual([]);
    expect(jobLeadLines([lead], leadWords)).toEqual([]);
  });

  it("says nothing of having compared over a pick with no table and no reason (unsettled)", () => {
    const lead = gridLead({
      grid: mail,
      rows: [[itemRow(0, ["€15/mo"])], []],
      words,
      unsettled: true,
    });
    expect(leadLines(lead ?? {}, leadWords)).not.toContain(
      leadWords.pickDerived
    );
  });

  it("says it once over a table drawn, with no pick", () => {
    const lead = gridLead({
      grid: mail,
      rows: [[itemRow(0, ["€15/mo"])], [itemRow(0, ["€18/mo"])]],
      held: true,
      words,
    });
    expect(jobLeadLines([lead], leadWords)).toEqual([
      leadWords.pickDerived,
      "• Mailjet Essential · €15/mo",
      "• Brevo Business · €18/mo",
    ]);
  });
});
