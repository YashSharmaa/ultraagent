/**
 * A comparison's coded plan (decisions SXSY2-1 to SXSY2-3, SXSY2-9): the acceptance run's research ask
 * of 2026-11-26 (06) settled against its own words, one option's share of it, our mark on an
 * assignment, and what each option's worker is put aside. The ask is the run's own words; its pages
 * and figures in the other tests are made up.
 */
import { describe, expect, it } from "vitest";
import {
  boundPlanText,
  coverList,
  gridLimits,
  gridMark,
  gridOfAssignment,
  isDeepDive,
  ownOption,
  partBudgetMicros,
  partsOfGrid,
  planOfBound,
  settleGrid,
  withoutGridMark,
} from "../grid/plan";
import type { ResearchGrid } from "../grid/plan";
import { namesNothingOf } from "../grid/check";
import { searchCaps } from "../search-plan";
import { seedPrompts } from "@tests/helpers/prompts";

/** Scenario 06's message, as the tester sent it. */
const ask =
  "I need a proper deep dive, not a quick answer: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Cover current pricing per seat, what each does with our recordings and transcripts (retention, and whether they train on our data), and integrations with Google Calendar, Slack and HubSpot. Give me sources and a clear recommendation. Take the time you need and tell me when you're done.";

const planned = {
  options: ["Granola", "Otter", "Fireflies"],
  items: [
    { name: "Pricing per seat" },
    {
      name: "Recordings and transcripts",
      columns: ["Retention", "Trains on our data"],
    },
    {
      name: "Integrations",
      columns: ["Google Calendar", "Slack", "HubSpot"],
    },
  ],
};

describe("a comparison's plan, settled against their words (SXSY2-1)", () => {
  it("holds the acceptance run's three options and three things asked, the integrations as columns", () => {
    expect(settleGrid(planned, ask)).toEqual({
      options: ["Granola", "Otter", "Fireflies"],
      items: [
        { name: "Pricing per seat", columns: [] },
        {
          name: "Recordings and transcripts",
          columns: ["Retention", "Trains on our data"],
        },
        {
          name: "Integrations",
          columns: ["Google Calendar", "Slack", "HubSpot"],
        },
      ],
    });
  });

  it("leaves out an item nothing they wrote asks about", () => {
    const grid = settleGrid(
      {
        options: ["Granola", "Otter", "Fireflies"],
        items: [...planned.items, { name: "Accuracy benchmarks" }],
      },
      ask
    );
    expect(grid?.options).toEqual(["Granola", "Otter", "Fireflies"]);
    expect(grid?.items.map(({ name }) => name)).toEqual([
      "Pricing per seat",
      "Recordings and transcripts",
      "Integrations",
    ]);
  });

  it("is no plan where an option does not settle, never the plan with that option dropped (SXSY2-12)", () => {
    // Before, an option they never named went and the rest stood; a planner that wrote one of
    // theirs another way lost it the same way, and the job ran two workers with tables that looked
    // complete: the run's own "Otter is missing". Now any option that does not settle is no plan.
    expect(
      settleGrid(
        { ...planned, options: ["Granola", "Otter", "Fireflies", "Fathom"] },
        ask
      )
    ).toBe(undefined);
    // "MS Teams" is theirs; "Microsoft Teams" is not, so the job runs as one worker's, as before.
    expect(
      settleGrid(
        { options: ["Zoom", "Microsoft Teams"], items: [{ name: "Price" }] },
        "compare Zoom and MS Teams on price"
      )
    ).toBe(undefined);
  });

  it("takes a product's own name with a dotted suffix as the name they wrote: Otter.ai is their Otter", () => {
    // The cold check's probe: each of these settled to two options before.
    for (const options of [
      ["Granola", "Otter.ai", "Fireflies"],
      ["Granola", "Otter", "Fireflies.ai"],
      ["Granola", "Otter.ai", "Fireflies.ai"],
    ]) {
      expect(settleGrid({ ...planned, options }, ask)?.options).toEqual([
        "Granola",
        "Otter",
        "Fireflies",
      ]);
    }
    // Written with the suffix by them, it is kept as they wrote it.
    expect(
      settleGrid(
        { options: ["Otter.ai", "Notion"], items: [{ name: "Price" }] },
        "compare Otter.ai and Notion on price"
      )?.options
    ).toEqual(["Otter.ai", "Notion"]);
    // A suffix never stands for a word of a name that is not theirs.
    expect(
      settleGrid(
        { options: ["Otter.ai", "Fathom.video"], items: [{ name: "Price" }] },
        "compare Otter and Fireflies on price"
      )
    ).toBe(undefined);
  });

  it("is no plan with fewer than two options they named, so the job runs as one worker's", () => {
    expect(settleGrid({ ...planned, options: ["Granola"] }, ask)).toBe(
      undefined
    );
    expect(
      settleGrid({ ...planned, options: ["Granola", "granola"] }, ask)
    ).toBe(undefined);
    expect(settleGrid({ options: ["Granola", "Otter"], items: [] }, ask)).toBe(
      undefined
    );
  });

  it("is none, never cut, past what a worker each can cover: an option or a question dropped unsaid is the fault", () => {
    const many =
      "compare A1 tool, B2 tool, C3 tool, D4 tool, E5 tool, F6 tool and G7 tool on price";
    expect(
      settleGrid(
        {
          options: [
            "A1 tool",
            "B2 tool",
            "C3 tool",
            "D4 tool",
            "E5 tool",
            "F6 tool",
            "G7 tool",
          ],
          items: [{ name: "Price" }],
        },
        many
      )
    ).toBe(undefined);
    const asks =
      "compare Alpha and Beta on price, privacy, support, uptime and exports";
    expect(
      settleGrid(
        {
          options: ["Alpha", "Beta"],
          items: ["Price", "Privacy", "Support", "Uptime", "Exports"].map(
            (name) => ({ name })
          ),
        },
        asks
      )
    ).toBe(undefined);
  });

  it("keeps a heading's columns only where two to four of them were asked", () => {
    const grid = settleGrid(
      {
        options: ["Granola", "Otter"],
        items: [{ name: "Integrations", columns: ["Slack"] }],
      },
      ask
    );
    expect(grid?.items).toEqual([{ name: "Integrations", columns: [] }]);
  });
});

describe("one worker for each option (SXSY2-2, SXSY2-3, SXSY2-9)", () => {
  const grid = settleGrid(planned, ask);
  if (grid === undefined) throw new Error("The ask's plan did not settle.");

  it("gives each option its own share of the whole plan, the same items in the same order", () => {
    const parts = partsOfGrid(grid);
    expect(parts).toEqual(
      grid.options.map((_, part) => ({
        options: grid.options,
        items: grid.items,
        part,
      }))
    );
    expect(parts.map(ownOption)).toEqual(["Granola", "Otter", "Fireflies"]);
    // A plan of one option is that option's; the whole plan is nobody's own.
    expect(ownOption({ options: ["Otter"], items: grid.items })).toBe("Otter");
    expect(ownOption(grid)).toBe(undefined);
    expect(coverList(grid)).toBe(
      [
        "1. Pricing per seat",
        "2. Recordings and transcripts: Retention | Trains on our data",
        "3. Integrations: Google Calendar | Slack | HubSpot",
      ].join("\n")
    );
  });

  it("has two searches a cell at the least, since a worker keeps the job's own and covers at most half as many items", () => {
    expect(gridLimits.mostItems * 2).toBeLessThanOrEqual(searchCaps.perTask);
    for (const part of partsOfGrid(grid)) {
      expect(searchCaps.perTask / part.items.length).toBeGreaterThanOrEqual(2);
    }
    // The acceptance run's job had 8 searches for its 9 cells; planned, it has 8 for each option's 3.
    expect(grid.options.length * searchCaps.perTask).toBe(24);
  });

  it("is put aside what its cells need: about 90 cents for three options of three items", () => {
    const parts = partsOfGrid(grid);
    expect(parts.map(partBudgetMicros)).toEqual([300_000, 300_000, 300_000]);
    expect(parts.reduce((sum, part) => sum + partBudgetMicros(part), 0)).toBe(
      900_000
    );
    // An option with one item still has room to search, read and hand back once.
    expect(
      partBudgetMicros({
        options: grid.options,
        items: grid.items.slice(0, 1),
        part: 0,
      })
    ).toBe(gridLimits.leastPartMicros);
  });

  it("is a deep dive with two options and two things to cover", () => {
    expect(isDeepDive(grid)).toBe(true);
    expect(isDeepDive({ ...grid, items: grid.items.slice(0, 1) })).toBe(false);
  });
});

describe("our mark on an assignment (SXSY2-2)", () => {
  const grid = settleGrid(planned, ask);
  if (grid === undefined) throw new Error("The ask's plan did not settle.");
  const [part] = partsOfGrid(grid);
  if (part === undefined) throw new Error("No part.");

  it("reads back the plan code marked, from the first line or the last", () => {
    expect(gridOfAssignment(`${gridMark(part)}\nCover Granola.`)).toEqual(part);
    expect(gridOfAssignment(`Compare them.\n${gridMark(grid)}`)).toEqual(grid);
  });

  it("carries that the items were ours to each option's share and back off its mark (DDD1, CNX6)", () => {
    const ours = { ...grid, derived: true as const };
    const shares = partsOfGrid(ours);
    expect(shares.every((share) => share.derived === true)).toBe(true);
    const [share] = shares;
    if (share === undefined) throw new Error("No share.");
    expect(gridOfAssignment(`${gridMark(share)}\nCover Granola.`)).toEqual(
      share
    );
    // A plan of their own items says nothing of ours.
    expect(gridOfAssignment(gridMark(part))?.derived).toBe(undefined);
  });

  it("carries the cells by their places alone, and still reads the mark a job started before it carries (PRG307)", () => {
    expect(gridMark(part)).not.toMatch(
      /"(?:options|items|name|columns|part)"/u
    );
    expect(gridMark(part).startsWith("[grid [[")).toBe(true);
    // A job started before the fix round carries the plan under our names for its parts.
    expect(
      gridOfAssignment(`[grid ${JSON.stringify(part)}]\nCover Granola.`)
    ).toEqual(part);
    expect(gridOfAssignment(`[grid ${JSON.stringify(grid)}]`)).toEqual(grid);
    // Cells that do not hold a plan read as none.
    expect(gridOfAssignment('[grid [["Otter"],[]]]')).toBe(undefined);
    expect(
      gridOfAssignment('[grid [["Otter","Granola"],[["Pricing"]],0]]')
    ).toBe(undefined);
  });

  it("reads none where there is no mark, two of them, or one that does not hold a plan", () => {
    expect(gridOfAssignment("Compare Granola and Otter.")).toBe(undefined);
    expect(gridOfAssignment(`${gridMark(part)}\n${gridMark(grid)}`)).toBe(
      undefined
    );
    expect(gridOfAssignment('[grid {"options":[]}]')).toBe(undefined);
    expect(gridOfAssignment("[grid {not json}]")).toBe(undefined);
  });

  it("takes every line that could read as our mark out of what a model wrote", () => {
    const forged = `Compare them.\n  ${gridMark(grid)}\n[grid anything]\nThen pick one.`;
    expect(withoutGridMark(forged)).toBe("Compare them.\nThen pick one.");
    expect(gridOfAssignment(withoutGridMark(forged))).toBe(undefined);
  });
});

/** A name of quote marks, which JSON writes twice as long. */
const quoted = (at: number) => `${'"'.repeat(58)}${String(at)}`;

describe("the plan a scoping offer binds (SXSY2-15)", () => {
  const grid = settleGrid(planned, ask);
  if (grid === undefined) throw new Error("The ask's plan did not settle.");

  it("reads back exactly the plan that was shown, and nothing else", () => {
    const bound = boundPlanText(grid);
    expect(bound).toBeDefined();
    expect(planOfBound(bound)).toEqual(grid);
    // A share of a plan, one option, or what is not a plan binds nothing.
    expect(boundPlanText({ ...grid, part: 0 })).toBe(undefined);
    expect(planOfBound(JSON.stringify({ ...grid, part: 0 }))).toBe(undefined);
    expect(
      planOfBound(JSON.stringify({ options: ["Otter"], items: grid.items }))
    ).toBe(undefined);
    expect(planOfBound("{not json")).toBe(undefined);
    expect(planOfBound(7)).toBe(undefined);
    expect(planOfBound(undefined)).toBe(undefined);
  });

  it("binds no plan whose words would not fit in an offer's value, so none is shown", () => {
    // Names of quote marks, which JSON writes twice as long: six options of four items of four.
    const wide: ResearchGrid = {
      options: [1, 2, 3, 4, 5, 6].map(quoted),
      items: [1, 2, 3, 4].map((at) => ({
        name: quoted(at),
        columns: [1, 2, 3, 4].map(quoted),
      })),
    };
    expect(JSON.stringify(wide).length).toBeGreaterThan(2000);
    expect(boundPlanText(wide)).toBe(undefined);
  });
});

/**
 * The names-nothing reading's one retry keeps to its own time (PBU8): the first try gets at most
 * its first share, a try that fails is asked once more in what is left of the whole, and none is
 * asked once the whole has run out, so the person never waits longer than the reading alone did.
 */
/** Jev's answer to the names-nothing question at a chance. */
const namesAnswer = (probability: number) => ({
  answers: [{ id: "names_a_thing", value: probability >= 0.5, probability }],
  usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
  answeredBy: "typesafe",
});

describe("the names-nothing reading's retry, in time (PBU8)", () => {
  const input = {
    message: "compare Asana and Trello for 4 people",
    options: ["Asana", "Trello"],
    armsCounted: {
      "question/research.plan-names-nothing": { arms: ["typesafe"] },
    },
  };
  const run = async (tries: readonly ("fail" | number)[], spent: number) => {
    let clock = 0;
    const given: number[] = [];
    const read = await namesNothingOf(
      (_request, ms) => {
        given.push(ms);
        const next = tries[given.length - 1];
        clock += Math.min(ms, spent);
        return next === undefined || next === "fail"
          ? Promise.reject(new Error("no_response"))
          : Promise.resolve(namesAnswer(next));
      },
      seedPrompts,
      input,
      { firstMs: 850, wholeMs: 1500, now: () => clock }
    );
    return { read, given };
  };

  it("asks once more in what is left after a failed first try", async () => {
    expect(await run(["fail", 0.1], 850)).toEqual({
      read: true,
      given: [850, 650],
    });
    // A quick failure leaves the retry more.
    expect(await run(["fail", 0.1], 200)).toEqual({
      read: true,
      given: [850, 1300],
    });
  });

  it("is no clear no after two failures, and asks no third time", async () => {
    expect(await run(["fail", "fail", 0.1], 300)).toEqual({
      read: false,
      given: [850, 1200],
    });
  });

  it("asks once where the first try reads, yes or no", async () => {
    expect(await run([0.1], 300)).toEqual({ read: true, given: [850] });
    expect(await run([0.9, 0.1], 300)).toEqual({ read: false, given: [850] });
  });

  it("asks no retry once the whole time has run out", async () => {
    let clock = 0;
    let asked = 0;
    const read = await namesNothingOf(
      () => {
        asked += 1;
        clock += 1500;
        return Promise.reject(new Error("late"));
      },
      seedPrompts,
      input,
      { firstMs: 1500, wholeMs: 1500, now: () => clock }
    );
    expect({ read, asked }).toEqual({ read: false, asked: 1 });
  });
});
