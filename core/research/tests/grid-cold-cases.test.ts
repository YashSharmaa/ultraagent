/**
 * A comparison's cells from its facts, in shapes other than the live runs' (decisions CMD5, CMD6,
 * CMD2): an item of several columns, a fact found wrong under a row, a fact that names another
 * option, a figure its source does not state, a first table with nothing and a later one with a
 * cell, and the doubt mark on a row resting on what nothing confirmed. Through the real
 * `gridFactsToAsk`, `settleGridRows` and `gridLead`, with a stand-in decision layer that says yes to
 * exactly the pairs a case names. Every product and figure made up.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerReport } from "../../orchestration/report";
import { itemKey, rowKey } from "../../orchestration/pick";
import type { ResearchGrid } from "../grid/plan";
import { gridFactsToAsk, settleGridRows } from "../grid/rows";
import type { SettledGridRow } from "../grid/rows";
import { gridLead } from "../grid/tables";

const request =
  "compare Basecamp, Wrike and Teamwork for a 12-person agency: price per month, seats included";

const plan: ResearchGrid = {
  options: ["Basecamp", "Wrike", "Teamwork"],
  items: [
    { name: "price", columns: ["Monthly", "Annual"] },
    { name: "seats included", columns: [] },
  ],
};
const part = (at: number): ResearchGrid => ({ ...plan, part: at });
/** A monthly price alone, its annual not found. */
const priced = (monthly: string): SettledGridRow => ({
  item: 0,
  cells: [monthly, ""],
  doubted: false,
  reason: "",
  doubts: [],
});

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

const words = {
  option: "Option",
  notFound: "Not found",
  doubted: "{{option}} (unchecked)",
};

/** A decision layer that lends every single-fact row the job asks, and no joined row. */
function factRowsYes(
  grid: ResearchGrid,
  report: WorkerReport,
  evidence: readonly EvidenceItem[]
) {
  const pairs = gridFactsToAsk({ grid, report, evidence, request });
  return {
    pairs,
    about: new Set(
      pairs.flatMap((pair) => {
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
    ),
  };
}

describe("cells from facts, in other shapes (cold check)", () => {
  it("never fills an item of several columns from one fact, and leads with the first table that says something", () => {
    const pages = [
      page(
        "bc",
        "Basecamp Pro Unlimited costs $299 a month billed annually, unlimited users."
      ),
    ];
    const report: WorkerReport = {
      claims: [
        {
          text: "Basecamp Pro Unlimited costs $299 a month billed annually.",
          evidence: ["bc"],
        },
        {
          text: "Basecamp Pro Unlimited includes unlimited users.",
          evidence: ["bc"],
        },
      ],
      could_not_check: [],
      grid: [
        {
          item: 1,
          cells: ["$299 a month; annual only", "$299"],
          rests_on: [0],
        },
        { item: 2, cells: ["Unlimited users; Pro only"], rests_on: [1] },
      ],
    };
    const { pairs } = factRowsYes(part(0), report, pages);
    // The two-column price is asked only as the worker wrote it: a fact is no answer per column.
    expect(
      pairs.filter(
        ({ asks, cells }) => asks === "row" && (cells ?? []).length === 2
      )
    ).toHaveLength(1);
    expect(
      pairs.filter(
        ({ asks, cells, facts }) =>
          asks === "row" &&
          (cells ?? []).length === 1 &&
          facts?.[0] ===
            "Basecamp Pro Unlimited costs $299 a month billed annually."
      )
    ).toEqual([]);
  });

  it("draws no table where no cell says anything and leads with a later one", () => {
    const rows: SettledGridRow[][] = [
      [
        {
          item: 0,
          cells: ["", ""],
          doubted: false,
          reason: "",
          doubts: [],
        },
        {
          item: 1,
          cells: ["Unlimited users"],
          doubted: false,
          reason: "",
          doubts: [],
        },
      ],
      [
        {
          item: 0,
          cells: ["not found.", "NOT FOUND"],
          doubted: false,
          reason: "",
          doubts: [],
        },
      ],
      [
        {
          item: 1,
          cells: ["N/A"],
          doubted: true,
          reason: "",
          doubts: ["Teamwork may cap seats."],
        },
      ],
    ];
    // Wrike's every cell says not found: no table is drawn at all (PBU6).
    expect(gridLead({ grid: plan, rows, words })).toBe(undefined);
    const wrikeSeats: SettledGridRow = {
      item: 1,
      cells: ["Up to 15 users"],
      doubted: false,
      reason: "",
      doubts: [],
    };
    const lead = gridLead({
      grid: plan,
      rows: [rows[0] ?? [], [...(rows[1] ?? []), wrikeSeats], rows[2] ?? []],
      words,
    });
    expect(lead?.table?.caption).toBe("seats included");
    expect(lead?.table?.rows).toEqual([
      ["Basecamp", "Unlimited users"],
      ["Wrike", "Up to 15 users"],
      // A worker's own "N/A" still draws, and the doubted row carries the mark.
      ["Teamwork (unchecked)", "N/A"],
    ]);
    expect(lead?.moreTables ?? []).toEqual([]);
  });

  it("fills nothing from a fact found wrong, a fact of another option, or a figure its page does not state", () => {
    const pages = [
      page("wr", "Wrike Team: $10 per user per month. Up to 15 users."),
    ];
    const report: WorkerReport = {
      claims: [
        // Found wrong by the judge: in neither stood nor unconfirmed.
        { text: "Wrike Team allows up to 50 users.", evidence: ["wr"] },
        // Names another option only.
        { text: "Teamwork includes 5 seats.", evidence: ["wr"] },
        // States a figure the page does not.
        { text: "Wrike Team includes 25 seats.", evidence: ["wr"] },
      ],
      could_not_check: [],
      grid: [{ item: 2, cells: ["50 users"], rests_on: [0, 1, 2] }],
    };
    const { about } = factRowsYes(part(1), report, pages);
    const rows = settleGridRows({
      grid: part(1),
      report,
      stood: new Set([
        "Teamwork includes 5 seats.",
        "Wrike Team includes 25 seats.",
      ]),
      unconfirmed: new Set(),
      evidence: pages,
      request,
      about,
    });
    expect(rows).toEqual([]);
  });

  it("fills a cell from a stood fact beside one found wrong, and marks one from a hedged fact", () => {
    const pages = [
      page("wr", "Wrike Team: $10 per user per month. Up to 15 users."),
    ];
    const report: WorkerReport = {
      claims: [
        { text: "Wrike Team allows up to 50 users.", evidence: ["wr"] },
        { text: "Wrike Team allows up to 15 users.", evidence: ["wr"] },
      ],
      could_not_check: [],
      grid: [{ item: 2, cells: ["15 to 50 users"], rests_on: [0, 1] }],
    };
    const { about } = factRowsYes(part(1), report, pages);
    const stood = settleGridRows({
      grid: part(1),
      report,
      stood: new Set(["Wrike Team allows up to 15 users."]),
      unconfirmed: new Set(),
      evidence: pages,
      request,
      about,
    });
    expect(
      stood.map(({ item, cells, doubted }) => [item, cells, doubted])
    ).toEqual([[1, ["Wrike Team allows up to 15 users."], false]]);
    // Nothing read confirmed it: the cell stands only marked.
    const hedged = settleGridRows({
      grid: part(1),
      report,
      stood: new Set(),
      unconfirmed: new Set(["Wrike Team allows up to 15 users."]),
      evidence: pages,
      request,
      about,
    });
    expect(hedged.map(({ cells, doubted }) => [cells, doubted])).toEqual([
      [["Wrike Team allows up to 15 users."], true],
    ]);
    // Only Wrike says anything: no table (PBU6).
    expect(gridLead({ grid: plan, rows: [[], hedged, []], words })).toBe(
      undefined
    );
    const lead = gridLead({
      grid: plan,
      rows: [[priced("$15")], hedged, [priced("$10.99")]],
      words,
    });
    expect(lead?.moreTables?.[0]?.rows).toEqual([
      ["Basecamp", "Not found"],
      ["Wrike (unchecked)", "Wrike Team allows up to 15 users."],
      ["Teamwork", "Not found"],
    ]);
    // A decision layer that says no lends nothing.
    expect(
      settleGridRows({
        grid: part(1),
        report,
        stood: new Set(["Wrike Team allows up to 15 users."]),
        unconfirmed: new Set(),
        evidence: pages,
        request,
        about: new Set(),
      })
    ).toEqual([]);
  });
});
