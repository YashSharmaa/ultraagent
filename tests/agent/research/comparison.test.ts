/**
 * A planned comparison put together once every option's worker has ended (decisions SXSY2-2,
 * SXSY2-7 and SXSY2-8): each option's brief standalone, our mark first; the lead on one worker
 * alone, its tables one an item with every option a row, and the pick the decision layer chose,
 * said with the stood facts that are its reason, or none. The options are the acceptance run's
 * (06, 2026-11-26); every fact, figure and page is made up.
 */
import { piecesText } from "@core/orchestration/job-words";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { DecideRequest } from "@core/ports/llm";
import { tableLines } from "@core/orchestration/pick";
import { gridOfAssignment, partsOfGrid } from "@core/research/grid/plan";
import type { ResearchGrid } from "@core/research/grid/plan";
import type { SettledGridRow } from "@core/research/grid/rows";
import type { TaskRow } from "@db/services/tasks";

// No database: a read that cannot connect fails at once (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface Seen {
  readonly asked: DecideRequest[];
  /** The pick's answer, or a failed call. */
  pick: { readonly value: string; readonly probability: number } | undefined;
  turnsOn: string | undefined;
}
const seen = vi.hoisted((): Seen => ({
  asked: [],
  pick: undefined,
  turnsOn: undefined,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    stackFor: () => ({
      llm: {
        decide: (request: DecideRequest) => {
          seen.asked.push(request);
          const pick = seen.pick;
          if (pick === undefined) return Promise.reject(new Error("down"));
          return Promise.resolve({
            answers: request.questions.flatMap(({ id }) =>
              id === "pick"
                ? [
                    {
                      id,
                      value: pick.value,
                      probability: pick.probability,
                      options: { [pick.value]: pick.probability },
                    },
                  ]
                : id === "turns_on" && seen.turnsOn !== undefined
                  ? [{ id, value: seen.turnsOn, probability: 0.8 }]
                  : []
            ),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          });
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
}));

const { partBriefs, withGridLead } =
  await import("@agent/lib/research/comparison");

/** Each option's brief as its worker reads it: the pieces worded from the deployed seeds (PRG297). */
const briefsOf = (grid: Parameters<typeof partBriefs>[0], assignment: string) =>
  partBriefs(grid, [
    { framed: framedFromModel(assignment), read: "start_task" },
  ]).map((brief) => piecesText(seedPrompts, brief));

const grid: ResearchGrid = {
  options: ["Granola", "Otter", "Fireflies"],
  items: [
    { name: "Pricing per seat", columns: [] },
    { name: "Integrations", columns: ["Slack", "HubSpot"] },
  ],
};
const ask =
  "compare Granola, Otter and Fireflies for a 10-person startup, pricing per seat and integrations with Slack and HubSpot, and give me a clear recommendation";

const briefs = briefsOf(grid, "Compare the three notetakers.");

function rowOf(fields: Partial<TaskRow>): TaskRow {
  // SAFETY: only the fields the comparison's lead reads are set; the rest are never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial row for a lead.
  return {
    kind: "research",
    market: "in",
    subjectHash: "feedfacefeedface",
    traceId: "e".repeat(32),
    request: ask,
    ...fields,
  } as TaskRow;
}

function worker(
  at: number,
  rows: readonly SettledGridRow[] | undefined,
  /** The share it kept as it ended; `null` for a job with no plan of ours. */
  share: ResearchGrid | null = partsOfGrid(grid)[at] ?? null
): TaskRow {
  return rowOf({
    id: `00000000-0000-4000-8000-00000000000${String(at + 1)}`,
    rootId: "00000000-0000-4000-8000-000000000000",
    parentId: "00000000-0000-4000-8000-000000000000",
    status: "done",
    assignment: briefs[at] ?? "",
    judged:
      rows === undefined
        ? null
        : {
            kept: rows.map(({ reason }) => ({ text: reason, evidence: [] })),
            hedged: [],
            marked: false,
            incomplete: false,
            couldNotCheck: [],
            honest: false,
            gridRows: rows,
            grid: share ?? undefined,
          },
  });
}

const root = rowOf({
  id: "00000000-0000-4000-8000-000000000000",
  assignment: "",
});

const granola: readonly SettledGridRow[] = [
  {
    item: 0,
    cells: ["$14 a seat"],
    doubted: false,
    reason: "Granola Business costs $14 per user per month.",
    doubts: [],
  },
  {
    item: 1,
    cells: ["Yes", "Yes"],
    doubted: false,
    reason: "Granola connects to Slack and HubSpot on Business.",
    doubts: [],
  },
];
const fireflies: readonly SettledGridRow[] = [
  {
    item: 0,
    cells: ["$10 a seat"],
    doubted: false,
    reason: "Fireflies Pro costs $10 per seat per month.",
    doubts: [],
  },
];

/**
 * Otter's worker found its Slack link alone, on a fact that did not stand by itself as a reason: a
 * cell in one table, every other cell of it not found (an option with no cell in any table draws no
 * table at all, PBU6).
 */
const otterSlack: readonly SettledGridRow[] = [
  { item: 1, cells: ["Yes", ""], doubted: false, reason: "", doubts: [] },
];

beforeEach(() => {
  seen.asked.length = 0;
  seen.pick = { value: "option_1", probability: 0.8 };
  seen.turnsOn = "item_2";
});

describe("each option's brief (SXSY2-2)", () => {
  it("is standalone: our mark of its one option first, the registry's words, its items and the whole job", () => {
    expect(briefs).toHaveLength(3);
    const [first = ""] = briefs;
    // The mark's own words are its seed's, and what stands in its framed slot is the plan's cells by
    // their places, with no name of ours among them (PRG307): `[grid {"options": ...}]` framed our
    // `[grid ` and the plan's keys as the model's words.
    const mark = first.split("\n")[0] ?? "";
    expect(mark).toMatch(/^\[grid \[/u);
    expect(mark).not.toMatch(/"(?:options|items|name|columns|part)"/u);
    expect(mark).toBe(
      '[grid [["Granola","Otter","Fireflies"],[["Pricing per seat",[]],["Integrations",["Slack","HubSpot"]]],0]]'
    );
    expect(gridOfAssignment(first)).toEqual(partsOfGrid(grid)[0]);
    expect(first).toContain("<option>\nGranola\n</option>");
    expect(first).toContain("2. Integrations: Slack | HubSpot");
    expect(first).toContain(
      "<whole_job>\nCompare the three notetakers.\n</whole_job>"
    );
    // The registry's words for what an option's worker does, in its brief's own seed (PRG297).
    expect(first).toContain(
      "This is one option of a comparison. Cover the option in option alone"
    );
  });
});

describe("the comparison's lead, put together (SXSY2-7, SXSY2-8)", () => {
  const workers = [
    worker(0, granola),
    worker(1, otterSlack),
    worker(2, fireflies),
  ];

  it("carries that the things compared were ours, from the shares' marks to the one lead (DDD1, CNX6)", async () => {
    const ours = partsOfGrid({ ...grid, derived: true });
    const led = await withGridLead(root, [
      worker(0, granola, ours[0] ?? null),
      worker(1, undefined, ours[1] ?? null),
      worker(2, fireflies, ours[2] ?? null),
    ]);
    expect(led[0]?.judged?.lead?.derived).toBe(true);
    // Shares of a plan of their own items: nothing of ours is said.
    const theirs = await withGridLead(root, workers);
    expect(theirs[0]?.judged?.lead?.derived).toBe(undefined);
  });

  it("leads with the tables and the pick on one worker alone, Otter's price said as not found", async () => {
    const led = await withGridLead(root, workers);
    const lead = led[0]?.judged?.lead;
    expect(lead?.pick).toEqual({
      choice: "Granola",
      reason: "Granola connects to Slack and HubSpot on Business.",
      facts: ["Granola connects to Slack and HubSpot on Business."],
      doubts: [],
    });
    expect(lead?.table?.rows).toEqual([
      ["Granola", "$14 a seat"],
      ["Otter", "Not found"],
      ["Fireflies", "$10 a seat"],
    ]);
    expect(lead?.table?.pickRow).toBe(0);
    expect(lead?.moreTables?.[0]?.columns).toEqual([
      "Option",
      "Slack",
      "HubSpot",
    ]);
    expect(led[2]?.judged?.lead).toBe(undefined);
    // Only options with a stood fact naming them could be picked: Otter was never offered.
    const pick = seen.asked[0]?.questions.find(({ id }) => id === "pick");
    expect(
      pick?.kind === "choice" ? pick.options.map(({ value }) => value) : []
    ).toEqual(["option_1", "option_3", "none"]);
  });

  it("offers and names an option whose rows did not stand, with the stood facts that name it (SXSY2-14)", async () => {
    // The cold check's probe: Otter's facts stood and it gave no rows, so it could never be picked.
    const otter = worker(1, []);
    const said: TaskRow = {
      ...otter,
      judged:
        otter.judged === null
          ? null
          : {
              ...otter.judged,
              kept: [
                {
                  text: "Otter Pro costs $16.99 per user per month.",
                  evidence: [],
                },
              ],
              gridRows: undefined,
              gridReason: "Otter Pro costs $16.99 per user per month.",
            },
    };
    seen.pick = { value: "option_2", probability: 0.8 };
    seen.turnsOn = "item_1";
    const led = await withGridLead(root, [
      worker(0, granola),
      said,
      worker(2, fireflies),
    ]);
    const pick = seen.asked[0]?.questions.find(({ id }) => id === "pick");
    expect(
      pick?.kind === "choice" ? pick.options.map(({ value }) => value) : []
    ).toEqual(["option_1", "option_2", "option_3", "none"]);
    expect(led[0]?.judged?.lead?.pick).toEqual({
      choice: "Otter",
      reason: "Otter Pro costs $16.99 per user per month.",
      facts: ["Otter Pro costs $16.99 per user per month."],
      doubts: [],
    });
    // Otter has no cell in any table: the pick and its reason stand, with no table (PBU6).
    expect(led[0]?.judged?.lead?.table).toBe(undefined);
    expect(led[0]?.judged?.lead?.moreTables).toBe(undefined);
    // With a cell of its own, its row is the pick's.
    const celled = await withGridLead(root, [
      worker(0, granola),
      {
        ...said,
        judged: said.judged && { ...said.judged, gridRows: otterSlack },
      },
      worker(2, fireflies),
    ]);
    expect(celled[0]?.judged?.lead?.table?.pickRow).toBe(1);
  });

  it("names no pick on an unsure reading, and says so where they asked for one", async () => {
    seen.pick = { value: "option_1", probability: 0.3 };
    const led = await withGridLead(root, workers);
    expect(led[0]?.judged?.lead?.pick).toBe("unsettled");
    expect(led[0]?.judged?.lead?.table?.pickRow).toBe(undefined);
    seen.pick = { value: "none", probability: 0.9 };
    const none = await withGridLead(root, workers);
    expect(none[0]?.judged?.lead?.pick).toBe("unsettled");
  });

  it("says nothing of a pick where the reading failed, which says nothing about the options, and still gives the tables", async () => {
    seen.pick = undefined;
    const failed = await withGridLead(root, workers);
    expect(failed[0]?.judged?.lead?.pick).toBe(undefined);
    expect(failed[0]?.judged?.lead?.table).toBeDefined();
  });

  it("goes as it came for a job with no plan of ours on its workers, or shares of two plans", async () => {
    const plain = [worker(0, granola, null), worker(1, fireflies, null)];
    expect(await withGridLead(root, plain)).toBe(plain);
    const [one, two] = workers;
    const other = worker(2, fireflies, {
      options: ["Granola", "Otter", "Fathom"],
      items: grid.items,
      part: 2,
    });
    const mixed = [one, two, other].flatMap((row) =>
      row === undefined ? [] : [row]
    );
    expect(await withGridLead(root, mixed)).toBe(mixed);
    expect(seen.asked).toEqual([]);
  });
});

/** Rows that stood with nothing in them but the words our empty cell says. */
const empty = (reason: string): readonly SettledGridRow[] => [
  { item: 0, cells: ["Not found"], doubted: false, reason, doubts: [] },
  {
    item: 1,
    cells: ["not found.", "NOT FOUND"],
    doubted: false,
    reason,
    doubts: [],
  },
];

/**
 * The founder's comparison of 2026-12-10 (CMD1, CMD2): the page under its title said
 * "HubSpot · Not found" and "Pipedrive · Not found", and every table of "What I compared" said
 * "Not found" for both, while the findings below it held the answers. A table's cells show what the
 * job holds; where no cell of any table would say anything but "not found", no table is drawn and
 * the findings stand on their own. A row resting on a fact nothing read could confirm is said with
 * the one mark such a fact carries everywhere. The options and figures here are made up.
 */
describe("a grid that says what the job holds (CMD1, CMD2)", () => {
  it("marks an option's row that rests on a fact nothing read could confirm, with the fact's own mark", async () => {
    const doubtedFireflies: readonly SettledGridRow[] = [
      {
        item: 0,
        cells: ["$10 a seat"],
        doubted: true,
        reason: "",
        doubts: ["Fireflies Pro costs $10 per seat per month."],
      },
    ];
    const led = await withGridLead(root, [
      worker(0, granola),
      worker(1, otterSlack),
      worker(2, doubtedFireflies),
    ]);
    const lead = led[0]?.judged?.lead;
    expect(lead?.table?.rows).toEqual([
      ["Granola", "$14 a seat"],
      ["Otter", "Not found"],
      [
        "Fireflies (I couldn't double-check this one a second way)",
        "$10 a seat",
      ],
    ]);
    expect(lead?.tableDoubts).toEqual([
      "Fireflies Pro costs $10 per seat per month.",
    ]);
  });

  it("draws no table where every cell would say not found, a worker's own 'not found' included", async () => {
    seen.pick = undefined;
    const led = await withGridLead(root, [
      worker(0, empty("Granola has a Business plan.")),
      worker(1, undefined),
      worker(2, empty("Fireflies has a Pro plan.")),
    ]);
    const lead = led[0]?.judged?.lead;
    expect(lead?.table).toBe(undefined);
    expect(lead?.moreTables).toBe(undefined);
    // One option's cells alone say something: a comparison with the others empty draws no table
    // (PBU6).
    const one = await withGridLead(root, [
      worker(0, empty("Granola has a Business plan.")),
      worker(1, undefined),
      worker(2, fireflies),
    ]);
    expect(one[0]?.judged?.lead?.table).toBe(undefined);
    expect(one[0]?.judged?.lead?.moreTables).toBe(undefined);
    // With a cell of every option's in some table, each table that says something is drawn, its
    // empty cells not found.
    const every = await withGridLead(root, [
      worker(0, [
        ...empty("Granola has a Business plan.").slice(0, 1),
        ...granola.slice(1),
      ]),
      worker(1, otterSlack),
      worker(2, fireflies),
    ]);
    expect(every[0]?.judged?.lead?.table?.rows).toEqual([
      ["Granola", "Not found"],
      ["Otter", "Not found"],
      ["Fireflies", "$10 a seat"],
    ]);
    expect(every[0]?.judged?.lead?.moreTables?.[0]?.rows).toEqual([
      ["Granola", "Yes", "Yes"],
      ["Otter", "Yes", "Not found"],
      ["Fireflies", "Not found", "Not found"],
    ]);
  });
});

/**
 * The page's first screen and the chat card's caption are drawn from the lead's first table
 * (`tableLines(lead.table)`, core/pages/research.ts): where the first item is not found for every
 * option and a later one holds a cell, they opened "Granola · Not found", "Otter · Not found"
 * (CMD6). A table that says nothing is not drawn, so the first table is the first that holds a cell.
 */
describe("the first table is one that says something (CMD6)", () => {
  it("leads with the integrations where no option's price was found", async () => {
    seen.pick = undefined;
    const integrationsOnly: readonly SettledGridRow[] = [
      {
        item: 1,
        cells: ["Yes", "Yes"],
        doubted: false,
        reason: "Granola connects to Slack and HubSpot on Business.",
        doubts: [],
      },
    ];
    const firefliesHubSpot: readonly SettledGridRow[] = [
      { item: 1, cells: ["", "Yes"], doubted: false, reason: "", doubts: [] },
    ];
    const led = await withGridLead(root, [
      worker(0, integrationsOnly),
      worker(1, otterSlack),
      worker(2, firefliesHubSpot),
    ]);
    const lead = led[0]?.judged?.lead;
    expect(lead?.table?.caption).toBe("Integrations");
    expect(lead?.table?.rows).toEqual([
      ["Granola", "Yes", "Yes"],
      ["Otter", "Yes", "Not found"],
      ["Fireflies", "Not found", "Yes"],
    ]);
    expect(lead?.moreTables).toBe(undefined);
    expect(
      tableLines(lead?.table ?? { caption: "", columns: [], rows: [] })
    ).toEqual([
      "• Granola · Yes · Yes",
      "• Otter · Yes · Not found",
      "• Fireflies · Not found · Yes",
    ]);
  });
});
