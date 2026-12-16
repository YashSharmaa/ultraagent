/**
 * A comparison's cells carry what its findings hold (decision CMD5). Two live runs of a planned
 * comparison on a private copy (2026-12-10) gave each option's worker three rows whose cells joined
 * two or three facts ("Free: 2 users; Starter: ₹35,100/yr for 5, before tax"); the decision layer read
 * 11 of those 12 rows under its line, so no row stood, and every table said "Not found" (or, after
 * CMD1, no table was drawn) while the findings below held the prices, the features and the counts.
 * The same facts, each said as it stood as its own row, read over the line for 11 of the 12 cells.
 * Here a stand-in decision layer reads as the live one did: a clear yes for a row whose one cell is
 * its one fact, and no clear yes for a cell joined from several. Other products than the runs', and
 * every figure made up.
 */
import { describe, expect, it } from "vitest";
import { personFacingClaims } from "../../orchestration/report";
import type { EvidenceItem, WorkerReport } from "../../orchestration/report";
import { itemKey, rowKey } from "../../orchestration/pick";
import type { ResearchGrid } from "../grid/plan";
import { gridFactsToAsk, settleGridRows } from "../grid/rows";
import type { SettledGridRow } from "../grid/rows";
import { gridLead } from "../grid/tables";

const request =
  "make me a one-page PDF comparing Zoho CRM and Freshsales for a 5-person team: price, features and integrations";

const plan: ResearchGrid = {
  options: ["Zoho CRM", "Freshsales"],
  items: [
    { name: "price", columns: [] },
    { name: "features", columns: [] },
    { name: "integrations", columns: [] },
  ],
};
const part = (at: number): ResearchGrid => ({ ...plan, part: at });

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

const zohoPages = [
  page(
    "zoho-pricing",
    "Standard ₹800 per user per month billed annually. Professional ₹1,400 per user per month. Free edition for up to 3 users. Standard includes pipelines, workflow rules and sales forecasting."
  ),
  page("zoho-apps", "Zoho CRM Marketplace: 900+ integrations."),
];
const zoho: WorkerReport = {
  claims: [
    {
      text: "Zoho CRM Standard costs ₹800 per user per month billed annually.",
      evidence: ["zoho-pricing"],
    },
    {
      text: "Zoho CRM has a free edition for up to 3 users.",
      evidence: ["zoho-pricing"],
    },
    {
      text: "Zoho CRM Standard includes pipelines, workflow rules and sales forecasting.",
      evidence: ["zoho-pricing"],
    },
    {
      text: "Zoho CRM lists 900+ integrations in its Marketplace.",
      evidence: ["zoho-apps"],
    },
  ],
  could_not_check: [],
  // A worker's own rows, each cell joined from what it read, as the live runs' were.
  grid: [
    {
      item: 1,
      cells: ["Free for 3 users; Standard ₹800/user/mo"],
      rests_on: [0, 1],
    },
    {
      item: 2,
      cells: ["Pipelines, workflow rules, forecasting"],
      rests_on: [2],
    },
    { item: 3, cells: ["900+ apps"], rests_on: [3] },
  ],
};

const freshPages = [
  page(
    "fresh-pricing",
    "Growth US$9 per user per month billed annually. Pro US$39 per user per month. Free trial for 21 days."
  ),
];
const freshsales: WorkerReport = {
  claims: [
    {
      text: "Freshsales Growth costs US$9 per user per month billed annually.",
      evidence: ["fresh-pricing"],
    },
    {
      text: "Freshsales offers a free trial for 21 days.",
      evidence: ["fresh-pricing"],
    },
  ],
  could_not_check: [],
  grid: [
    {
      item: 1,
      cells: ["Growth: US$9/user/mo; 21-day trial"],
      rests_on: [0, 1],
    },
  ],
};

/** As the live decision layer read rows: a clear yes only where the one cell is its one fact. */
function liveLike(
  grid: ResearchGrid,
  report: WorkerReport,
  evidence: readonly EvidenceItem[]
): ReadonlySet<string> {
  return new Set(
    gridFactsToAsk({ grid, report, evidence, request }).flatMap((pair) => {
      // Each cell is taken as the answer to its item (PBU4); rows are read as the live layer did.
      if (pair.asks === "item") {
        return [itemKey(pair.option, pair.item ?? "", pair.fact)];
      }
      const facts = pair.facts ?? [pair.fact];
      const cells = pair.cells ?? [];
      return pair.asks === "row" &&
        facts.length === 1 &&
        cells.length === 1 &&
        cells[0] === facts[0]
        ? [rowKey(pair.option, cells, facts)]
        : [];
    })
  );
}

function rowsOf(
  at: number,
  report: WorkerReport,
  evidence: readonly EvidenceItem[]
): readonly SettledGridRow[] {
  return settleGridRows({
    grid: part(at),
    report,
    stood: new Set(report.claims.map(({ text }) => text)),
    unconfirmed: new Set(),
    evidence,
    request,
    about: liveLike(part(at), report, evidence),
  });
}

describe("a comparison's cells carry what its findings hold (CMD5)", () => {
  it("fills each item from a fact under the worker's row where its own row is read as no", () => {
    const rows = [
      rowsOf(0, zoho, zohoPages),
      rowsOf(1, freshsales, freshPages),
    ];
    expect(rows[0]?.map(({ item, cells }) => [item, cells])).toEqual([
      [0, ["Zoho CRM Standard costs ₹800 per user per month billed annually."]],
      [
        1,
        [
          "Zoho CRM Standard includes pipelines, workflow rules and sales forecasting.",
        ],
      ],
      [2, ["Zoho CRM lists 900+ integrations in its Marketplace."]],
    ]);
    expect(rows[1]?.map(({ item, cells }) => [item, cells])).toEqual([
      [0, ["Freshsales Growth costs US$9 per user per month billed annually."]],
    ]);
    const lead = gridLead({
      grid: plan,
      rows,
      words: { option: "Option", notFound: "Not found" },
    });
    // The first screen leads with the prices, never "Zoho CRM · Not found".
    expect(lead?.table?.rows).toEqual([
      [
        "Zoho CRM",
        "Zoho CRM Standard costs ₹800 per user per month billed annually.",
      ],
      [
        "Freshsales",
        "Freshsales Growth costs US$9 per user per month billed annually.",
      ],
    ]);
    expect(lead?.moreTables?.map(({ caption }) => caption)).toEqual([
      "features",
      "integrations",
    ]);
  });

  it("keeps the worker's own row where the decision layer reads it clearly", () => {
    const about = new Set([
      ...liveLike(part(0), zoho, zohoPages),
      rowKey(
        "Zoho CRM",
        ["900+ apps"],
        ["Zoho CRM lists 900+ integrations in its Marketplace."]
      ),
    ]);
    const rows = settleGridRows({
      grid: part(0),
      report: zoho,
      stood: new Set(zoho.claims.map(({ text }) => text)),
      unconfirmed: new Set(),
      evidence: zohoPages,
      request,
      about,
    });
    expect(rows.find(({ item }) => item === 2)?.cells).toEqual(["900+ apps"]);
  });

  it("lends no fact's row without the decision layer's clear yes, nor one of a fact found wrong", () => {
    expect(
      settleGridRows({
        grid: part(0),
        report: zoho,
        stood: new Set(zoho.claims.map(({ text }) => text)),
        unconfirmed: new Set(),
        evidence: zohoPages,
        request,
        about: new Set(),
      })
    ).toEqual([]);
    // The price fact found wrong: the price is filled from the free edition's fact, never from it.
    const rows = settleGridRows({
      grid: part(0),
      report: zoho,
      stood: new Set(zoho.claims.slice(1).map(({ text }) => text)),
      unconfirmed: new Set(),
      evidence: zohoPages,
      request,
      about: liveLike(part(0), zoho, zohoPages),
    });
    expect(rows.find(({ item }) => item === 0)?.cells).toEqual([
      "Zoho CRM has a free edition for up to 3 users.",
    ]);
  });
});

/**
 * A row on a fact nothing read could confirm is found under it in the fact's words as said (CMD10):
 * what is kept as unconfirmed is those words, and a claim whose source sentence they leave out was
 * never found, so a private copy's run of 2026-12-10 said "Notion · Not found" for price over the
 * hedged "Notion Plus is $10 per seat / month ...; official source https://... (accessed ...)".
 */
/** A claim's words as a person reads them, as the judging says a row's facts (`saidToThem`). */
const said = (claim: { readonly text: string }) =>
  personFacingClaims([{ text: claim.text, evidence: [] }])[0]?.text ?? "";

describe("a row on a fact said in other words than it was handed back (CMD10)", () => {
  it("stands on the hedged fact as said, with its mark", () => {
    const handed =
      "Zoho CRM Standard is ₹800 per user per month billed annually; official source https://zoho-pricing.example/?utm_source=openai (accessed 10 December 2026).";
    const report: WorkerReport = {
      claims: [{ text: handed, evidence: ["zoho-pricing"] }],
      could_not_check: [],
      grid: [{ item: 1, cells: ["₹800 per user per month"], rests_on: [0] }],
    };
    const asSaid = said(report.claims[0] ?? { text: "" });
    // The words as said leave the source sentence out.
    expect(asSaid).not.toBe(handed);
    const about = new Set([
      rowKey("Zoho CRM", ["₹800 per user per month"], [asSaid]),
      itemKey("Zoho CRM", "price", "₹800 per user per month"),
    ]);
    const rows = settleGridRows({
      grid: part(0),
      report,
      stood: new Set(),
      unconfirmed: new Set([asSaid]),
      evidence: zohoPages,
      request,
      said,
      about,
    });
    expect(
      rows.map(({ item, cells, doubted }) => [item, cells, doubted])
    ).toEqual([[0, ["₹800 per user per month"], true]]);
  });
});

/**
 * A cell answers its item (decision PBU4). Two private copies of 2026-12-10 drew a cost cell from a
 * billing currency, a price cell and a features cell from an account rule, and an ease-of-use cell
 * from a support channel: each a fact filed under its row as its support, read clearly as about its
 * option, and taken as the row's value because it came first. A stand-in decision layer reads each
 * row as the live one did, and a cell as answering its item only where the cell states it. Another
 * product than the runs', every figure made up.
 */
describe("a cell answers its item (PBU4)", () => {
  const pages = [
    page(
      "kommo-pricing",
      "Basic US$49 a month for 5 users billed annually. Customers in India are billed in US dollars. 24/7 chat support on every plan."
    ),
  ];
  const report: WorkerReport = {
    claims: [
      {
        text: "Kommo bills customers in India in US dollars.",
        evidence: ["kommo-pricing"],
      },
      {
        text: "Kommo Basic costs US$49 a month for 5 users billed annually.",
        evidence: ["kommo-pricing"],
      },
      {
        text: "Kommo offers 24/7 chat support on every plan.",
        evidence: ["kommo-pricing"],
      },
    ],
    could_not_check: [],
    grid: [
      { item: 1, cells: ["USD; Basic US$49/mo for 5"], rests_on: [0, 1] },
      { item: 2, cells: ["24/7 chat support"], rests_on: [2] },
    ],
  };
  const grid: ResearchGrid = {
    options: ["Kommo", "Zoho CRM"],
    items: [
      { name: "price", columns: [] },
      { name: "ease of use", columns: [] },
    ],
    part: 0,
  };
  /** Rows as the live layer read them; a cell as an answer only where it states a price. */
  const reader = (answers: (item: string, cell: string) => boolean) =>
    new Set(
      gridFactsToAsk({ grid, report, evidence: pages, request }).flatMap(
        (pair) => {
          if (pair.asks === "item") {
            return answers(pair.item ?? "", pair.fact)
              ? [itemKey(pair.option, pair.item ?? "", pair.fact)]
              : [];
          }
          return pair.asks === "row"
            ? [rowKey(pair.option, pair.cells ?? [], pair.facts ?? [])]
            : [];
        }
      )
    );
  const settle = (about: ReadonlySet<string>) =>
    settleGridRows({
      grid,
      report,
      stood: new Set(report.claims.map(({ text }) => text)),
      unconfirmed: new Set(),
      evidence: pages,
      request,
      about,
    }).map(({ item, cells }) => [item, cells]);

  it("asks of each cell that may stand whether it answers its item", () => {
    const asked = gridFactsToAsk({ grid, report, evidence: pages, request })
      .filter(({ asks }) => asks === "item")
      .map(({ item, fact }) => [item, fact]);
    // Each item's first way to a cell before any item's second, and so on (RRQ4).
    expect(asked).toEqual([
      ["price", "USD; Basic US$49/mo for 5"],
      ["ease of use", "24/7 chat support"],
      ["price", "Kommo bills customers in India in US dollars."],
      ["ease of use", "Kommo offers 24/7 chat support on every plan."],
      ["price", "Kommo Basic costs US$49 a month for 5 users billed annually."],
    ]);
  });

  it("takes the first fact under a row that answers its item, never merely the first, and leaves an item no cell answers not found", () => {
    const rows = settle(
      reader(
        (item, cell) => item === "price" && cell.startsWith("Kommo Basic costs")
      )
    );
    expect(rows).toEqual([
      [0, ["Kommo Basic costs US$49 a month for 5 users billed annually."]],
    ]);
  });

  it("keeps the worker's own cell where it answers its item, and only then", () => {
    const own = settle(reader(() => true));
    expect(own).toEqual([
      [0, ["USD; Basic US$49/mo for 5"]],
      [1, ["24/7 chat support"]],
    ]);
    expect(settle(reader(() => false))).toEqual([]);
  });
});

/**
 * The item reading's reach (PBU4, the second pass's cold check): an item of columns is held cell by
 * cell by the row reading alone, so no item pair is asked; and a fact that names the option another
 * way is never asked, so its item is not found, never shown on a reading nobody made.
 */
describe("what the item reading is asked of, and what it never is (PBU4)", () => {
  it("asks no item pair for an item of columns", () => {
    const fact = "Slack integrates with Jira and Gmail.";
    const pairs = gridFactsToAsk({
      grid: {
        options: ["Slack", "Teams"],
        items: [{ name: "Integrations", columns: ["Jira", "Gmail"] }],
        part: 0,
      },
      report: {
        claims: [{ text: fact, evidence: ["sl"] }],
        could_not_check: [],
        grid: [{ item: 1, cells: ["Yes", "Yes"], rests_on: [0] }],
      },
      evidence: [page("sl", fact)],
      request: "Slack or Teams",
    });
    expect(pairs.filter(({ asks }) => asks === "row")).not.toEqual([]);
    expect(pairs.filter(({ asks }) => asks === "item")).toEqual([]);
  });

  it("asks nothing of a fact naming the option another way, and its item is not found", () => {
    const fact = "Books by Zoho costs ₹749 a month.";
    const input = {
      grid: {
        options: ["Zoho Books", "Tally"],
        items: [{ name: "Price", columns: [] }],
        part: 0,
      },
      report: {
        claims: [{ text: fact, evidence: ["zb"] }],
        could_not_check: [],
        grid: [{ item: 1, cells: ["₹749 a month"], rests_on: [0] }],
      },
      evidence: [page("zb", fact)],
      request: "Zoho Books or Tally",
    } satisfies Parameters<typeof gridFactsToAsk>[0];
    expect(gridFactsToAsk(input)).toEqual([]);
    expect(
      settleGridRows({
        ...input,
        stood: new Set([fact]),
        unconfirmed: new Set(),
        about: new Set([
          rowKey("Zoho Books", ["₹749 a month"], [fact]),
          itemKey("Zoho Books", "Price", "₹749 a month"),
        ]),
      })
    ).toEqual([]);
  });
});
