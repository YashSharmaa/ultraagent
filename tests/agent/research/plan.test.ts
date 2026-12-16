/**
 * A comparison's plan read off their words before its job starts (decision SXSY2-1): one call on the
 * coordinator's route with one tool, worded from the registry, whose answer code settles against
 * their own words. A plan that names an option they never named keeps only theirs; a failed call, a
 * late one or an answer that does not read is no plan. The ask is the acceptance run's (06,
 * 2026-11-26); the rest is made up.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CompleteRequest, DecideRequest } from "@core/ports/llm";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";

// No database: a read that cannot connect fails at once (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface Seen {
  readonly asked: CompleteRequest[];
  answer: unknown;
  /** The plan check's questions as they were asked. */
  readonly checked: DecideRequest[];
  /** Each check question's chance of yes, by its id; a question left out goes unanswered. */
  check: Readonly<Record<string, number>> | "down";
  /**
   * Where set, how the decision layer reads each entry (DDD1), by its words as the reading shows
   * them: a stand-in for the model, which these tests never are about.
   */
  dimensionOf: ((entry: string) => number) | undefined;
  /**
   * Where set, the chance the decision layer reads a thing they asked as left out, from the names in
   * `plan.items` as sent: a stand-in for the model, as `dimensionOf` is (PBU1).
   */
  leavesOutOf: ((items: readonly string[]) => number) | undefined;
  /**
   * Where set, the chance the decision layer reads their message as naming a thing to compare on
   * (`question/research.plan-names-nothing`, PBU3); unset, that question goes unanswered.
   */
  namesAThing: number | undefined;
  /** The arm of the chain that answered the check, as the gate names it: Jev, first in production. */
  arm: string | undefined;
  /**
   * Where set, each names-nothing call in turn (PBU8): a failed call, or a chance from an arm. A call
   * past the list goes as `namesAThing` and `arm` say.
   */
  namesTries: ("down" | { readonly chance: number; readonly arm: string })[];
}
const seen = vi.hoisted((): Seen => ({
  asked: [],
  answer: undefined,
  checked: [],
  check: {},
  dimensionOf: undefined,
  leavesOutOf: undefined,
  namesAThing: undefined,
  arm: "typesafe",
  namesTries: [],
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      llm: {
        decide: (request: DecideRequest) => {
          seen.checked.push(request);
          const check = seen.check;
          if (check === "down") return Promise.reject(new Error("down"));
          const names = request.questions.some(
            ({ id }) => id === "names_a_thing"
          );
          const tried = names ? seen.namesTries.shift() : undefined;
          if (tried === "down") return Promise.reject(new Error("no_response"));
          const [first] = request.input;
          const [part] = first?.content ?? [];
          const { entries, plan: sent } = z
            .object({
              entries: z.array(z.string()).catch([]),
              plan: z
                .object({ items: z.array(z.object({ name: z.string() })) })
                .catch({ items: [] }),
            })
            .catch({ entries: [], plan: { items: [] } })
            .parse(
              JSON.parse(part?.type === "text" ? String(part.text) : "{}")
            );
          const { dimensionOf, leavesOutOf, namesAThing } = seen;
          return Promise.resolve({
            answers: request.questions.flatMap(({ id }) => {
              const place = /^is_dimension_(\d+)$/u.exec(id)?.[1];
              const entry =
                place === undefined ? undefined : entries[Number(place)];
              const chance =
                id === "names_a_thing"
                  ? (tried?.chance ?? namesAThing)
                  : dimensionOf !== undefined && entry !== undefined
                    ? dimensionOf(entry)
                    : leavesOutOf !== undefined && id === "leaves_out_item"
                      ? leavesOutOf(sent.items.map(({ name }) => name))
                      : check[id];
              return chance === undefined
                ? []
                : [{ id, value: chance >= 0.5, probability: chance }];
            }),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            answeredBy: tried?.arm ?? seen.arm,
          });
        },
        complete: (request: CompleteRequest) => {
          seen.asked.push(request);
          return seen.answer === undefined
            ? Promise.reject(new Error("down"))
            : Promise.resolve({
                text: "",
                toolCalls: [
                  { id: "c1", name: "plan_comparison", input: seen.answer },
                ],
                finishReason: "tool_calls",
                usage: {
                  inputTokens: 0,
                  cachedInputTokens: 0,
                  outputTokens: 0,
                },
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

const { planOfAsk } = await import("@agent/lib/research/plan");

const ask =
  "compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Cover current pricing per seat and integrations with Google Calendar, Slack and HubSpot.";

const turn: TurnAttributes = {
  channel: "telegram",
  conversationId: "conversation-1",
  conversation: { channel: "telegram", conversationId: "chat-1" },
  market: "in",
  route: "work",
  turnKey: "turn-1",
  inboundId: 1n,
  subjectHash: "feedfacefeedface",
};

const plan = () => planOfAsk(turn, seedPrompts, ask);

/** The check's three questions, each read as leaving nothing out, and both items as dimensions. */
const holds = {
  leaves_out_option: 0.04,
  leaves_out_item: 0.06,
  options_pictured: 0.03,
  is_dimension_0: 0.93,
  is_dimension_1: 0.91,
};

beforeEach(() => {
  seen.asked.length = 0;
  seen.checked.length = 0;
  seen.check = holds;
  seen.dimensionOf = undefined;
  seen.leavesOutOf = undefined;
  seen.namesAThing = undefined;
  seen.arm = "typesafe";
  seen.namesTries.length = 0;
  seen.answer = {
    options: ["Granola", "Otter", "Fireflies"],
    items: [
      { name: "Pricing per seat" },
      {
        name: "Integrations",
        columns: ["Google Calendar", "Slack", "HubSpot"],
      },
    ],
  };
});

describe("a comparison's plan, read before the job starts (SXSY2-1)", () => {
  it("is asked on the coordinator's route with the registry's words and one tool", async () => {
    await plan();
    const [asked] = seen.asked;
    expect(asked?.route).toBe("coordinator");
    expect(asked?.inGroup).toBe(false);
    expect(asked?.tools?.map(({ name }) => name)).toEqual(["plan_comparison"]);
    // A tool's description is registered text (PRG214): the seed's words, word for word.
    expect(asked?.tools?.[0]?.description.text).toBe(
      seedPrompts.text("system/research-plan.tool").text
    );
    expect(JSON.stringify(asked?.messages[0])).toContain(
      "Name no option their message does not name."
    );
    // What they want done with the comparison is never a thing to compare on (DDD1).
    expect(JSON.stringify(asked?.messages[0])).toContain(
      "What they want done with the comparison is never an item"
    );
    // What the choice turns on is asked of every plan, not only one with no items: a planner that
    // took their instructions as items, as the live one did, still hands back things to compare on,
    // so the plan is never lost to its own mistake (DDD1).
    const parameters = z
      .object({ required: z.array(z.string()) })
      .parse(asked?.tools?.[0]?.parameters);
    expect(parameters.required).toContain("suggested");
    // Places and things to buy are no plan, so one worker shows them as a card (SXSY2-16), and an
    // option is written as they wrote it, so it settles (SXSY2-12).
    expect(JSON.stringify(asked?.messages[0])).toContain(
      "or the options are places, stays, venues, events or physical things to buy, give no options"
    );
    expect(JSON.stringify(asked?.messages[0])).toContain(
      "written exactly as they wrote it"
    );
    // Their own message alone goes beside our words: never what a model wrote for the job.
    expect(asked?.messages[1]).toEqual({
      role: "user",
      content: [{ type: "text", text: JSON.stringify({ request: ask }) }],
    });
  });

  it("keeps the options they named and the things they asked, once the decision layer reads it leaves nothing out", async () => {
    expect(await plan()).toEqual({
      options: ["Granola", "Otter", "Fireflies"],
      items: [
        { name: "Pricing per seat", columns: [] },
        {
          name: "Integrations",
          columns: ["Google Calendar", "Slack", "HubSpot"],
        },
      ],
    });
    // One reading of their own message and the settled plan, three questions, on the triage route.
    const [checked] = seen.checked;
    expect(checked?.route).toBe("triage");
    expect(checked?.questions.map(({ id }) => id)).toEqual([
      "leaves_out_option",
      "leaves_out_item",
      "options_pictured",
      "is_dimension_0",
      "is_dimension_1",
    ]);
    const [first] = checked?.input ?? [];
    const [part] = first?.content ?? [];
    // Their message and the plan go as our own JSON, a string, never a registry text.
    const read: unknown = JSON.parse(
      z.string().parse(part?.type === "text" ? part.text : "{}")
    );
    expect(read).toEqual({
      message: ask,
      plan: {
        options: ["Granola", "Otter", "Fireflies"],
        items: [
          { name: "Pricing per seat" },
          {
            name: "Integrations",
            columns: ["Google Calendar", "Slack", "HubSpot"],
          },
        ],
      },
      entries: ["Pricing per seat", "Integrations"],
    });
  });

  it("is no plan where it names an option they never named, asked of nobody (SXSY2-12)", async () => {
    seen.answer = {
      options: ["Granola", "Otter", "Fireflies", "Fathom"],
      items: [{ name: "Pricing per seat" }],
    };
    expect(await plan()).toBe(undefined);
    expect(seen.checked).toEqual([]);
  });

  it("is no plan where the decision layer reads it leaves out an option or a thing they asked (SXSY2-12)", async () => {
    // The cold check: a planner that leaves Otter out entirely settled, and its tables looked whole.
    seen.answer = {
      options: ["Granola", "Fireflies"],
      items: [{ name: "Pricing per seat" }],
    };
    seen.check = { ...holds, leaves_out_option: 0.93 };
    expect(await plan()).toBe(undefined);
    seen.check = { ...holds, leaves_out_item: 0.81 };
    expect(await plan()).toBe(undefined);
  });

  it("is no plan where only the failover read it, whose reading of a left-out thing counts for nothing (RTD3)", async () => {
    // Jev's reading stands, as in production.
    expect(await plan()).not.toBe(undefined);
    // On seed version 2 the failover read a plan leaving out a thing they asked as whole (the pool
    // of a gym 0.05): its answer is unread, so no plan stands, as with no answer.
    seen.arm = "openai";
    expect(await plan()).toBe(undefined);
    seen.arm = undefined;
    expect(await plan()).toBe(undefined);
  });

  it("is no plan where the options are places or things to buy, which one worker shows as a card (SXSY2-16)", async () => {
    seen.answer = {
      options: ["Granola", "Otter"],
      items: [{ name: "Pricing per seat" }],
    };
    seen.check = { ...holds, options_pictured: 0.88 };
    expect(await plan()).toBe(undefined);
  });

  it("is no plan where the check fails or a question of it goes unanswered: never a plan nothing read", async () => {
    seen.check = "down";
    expect(await plan()).toBe(undefined);
    seen.check = { leaves_out_option: 0.04, options_pictured: 0.03 };
    expect(await plan()).toBe(undefined);
  });

  it("is no plan where the call fails or its answer does not read", async () => {
    seen.answer = undefined;
    expect(await plan()).toBe(undefined);
    seen.answer = { options: "Granola, Otter" };
    expect(await plan()).toBe(undefined);
    seen.answer = { options: [], items: [] };
    expect(await plan()).toBe(undefined);
  });
});

/**
 * What the person wants done is never a thing to compare on (decision DDD1). The founder's live ask
 * of 2026-12-02 was planned as "Product Hunt and Hacker News, each checked for Decide and the
 * reasons". Asks as people word them, on unrelated subjects, with and without things named: the
 * planner's answer is scripted in the shape the real model gave, and the decision layer's reading of
 * each entry is the stand-in's. Code keeps what they named as they said it, drops what the reading
 * says is an instruction, and where nothing of theirs is left, takes the planner's suggestions as
 * ours, marked so the plan says so.
 */
const asks: readonly {
  readonly name: string;
  readonly ask: string;
  readonly plan: unknown;
  /** The entries the decision layer reads as what they want done, never a thing to measure. */
  readonly instructions: readonly string[];
  readonly items: readonly string[];
  readonly derived: boolean;
}[] = [
  {
    name: "the founder's live ask: decide, and give me the reasons",
    ask: "Deep dive: for a new AI agent that people message in their chat apps, should the launch go on Product Hunt first or Hacker News first? Decide, and give me the reasons.",
    plan: {
      options: ["Product Hunt", "Hacker News"],
      items: [{ name: "Decide" }, { name: "the reasons" }],
      suggested: [
        { name: "Audience fit" },
        { name: "Launch rules" },
        { name: "Effort to launch" },
        { name: "Risk" },
      ],
    },
    instructions: ["Decide", "the reasons"],
    items: ["Audience fit", "Launch rules", "Effort to launch", "Risk"],
    derived: true,
  },
  {
    name: "which should I pick and why, on note apps",
    ask: "Notion or Obsidian for my lab notes, which should I pick and why?",
    plan: {
      options: ["Notion", "Obsidian"],
      items: [{ name: "why" }, { name: "which to pick" }],
      suggested: [{ name: "Price" }, { name: "Offline use" }, { name: "Sync" }],
    },
    instructions: ["which to pick"],
    items: ["Price", "Offline use", "Sync"],
    derived: true,
  },
  {
    name: "compare X and Y on named things, recommend one, on payments",
    ask: "Compare Wise and Payoneer on fees and payout speed, and recommend one.",
    plan: {
      options: ["Wise", "Payoneer"],
      items: [
        { name: "fees" },
        { name: "payout speed" },
        { name: "recommend one" },
      ],
    },
    instructions: ["recommend one"],
    items: ["fees", "payout speed"],
    derived: false,
  },
  {
    name: "pros and cons, on hiring cities",
    ask: "Should we hire our first engineers in Lisbon or Berlin? Give me the pros and cons.",
    plan: {
      options: ["Lisbon", "Berlin"],
      items: [{ name: "pros and cons" }],
      suggested: [
        { name: "Salary costs" },
        { name: "Hiring pool" },
        { name: "Tax rules" },
      ],
    },
    instructions: ["pros and cons"],
    items: ["Salary costs", "Hiring pool", "Tax rules"],
    derived: true,
  },
  {
    name: "named things kept as they said them, on retirement accounts",
    ask: "Vanguard or Fidelity for a Roth IRA: compare the fund fees and the app, then tell me which.",
    plan: {
      options: ["Vanguard", "Fidelity"],
      items: [{ name: "the fund fees" }, { name: "the app" }],
      suggested: [{ name: "Customer service" }],
    },
    instructions: [],
    items: ["the fund fees", "the app"],
    derived: false,
  },
];

describe("things to compare on are things an option has, never what they want done (DDD1)", () => {
  it.each(asks)("$name", async (each) => {
    seen.answer = each.plan;
    seen.dimensionOf = (entry) =>
      each.instructions.includes(entry) ? 0.04 : 0.92;
    const grid = await planOfAsk(turn, seedPrompts, each.ask);
    expect(grid?.items.map(({ name }) => name)).toEqual(each.items);
    expect(grid?.derived === true).toBe(each.derived);
    // An instruction of theirs is never a thing to check each option for.
    for (const instruction of each.instructions) {
      expect(grid?.items.map(({ name }) => name)).not.toContain(instruction);
    }
  });

  it("is no plan where nothing left is a thing to measure, or an entry goes unread", async () => {
    seen.answer = {
      options: ["Product Hunt", "Hacker News"],
      items: [{ name: "Decide" }, { name: "the reasons" }],
    };
    seen.dimensionOf = () => 0.05;
    expect(
      await planOfAsk(
        turn,
        seedPrompts,
        "Product Hunt or Hacker News? Decide, and give me the reasons."
      )
    ).toBe(undefined);
    // An entry the reading leaves unanswered is no plan, never a guess either way.
    seen.dimensionOf = undefined;
    seen.check = {
      leaves_out_option: 0.04,
      leaves_out_item: 0.06,
      options_pictured: 0.03,
      is_dimension_0: 0.9,
    };
    expect(
      await planOfAsk(
        turn,
        seedPrompts,
        "Product Hunt or Hacker News? Decide, and give me the reasons."
      )
    ).toBe(undefined);
  });
});

/** Yes where `plan.items` is empty or lacks one of `asked`. */
const readsLeftOut = (asked: readonly string[]) => (items: readonly string[]) =>
  items.length === 0 || asked.some((thing) => !items.includes(thing))
    ? 0.9
    : 0.1;
/** The things `plan.items` held in the last plan check sent. */
const itemsSent = () => {
  const [first] = seen.checked.at(-1)?.input ?? [];
  const [part] = first?.content ?? [];
  return z
    .object({ plan: z.object({ items: z.array(z.unknown()) }) })
    .parse(JSON.parse(part?.type === "text" ? String(part.text) : "{}")).plan
    .items;
};

/**
 * A comparison whose words name nothing to compare (decision PBU1, from CMD15): the check reads the
 * things the plan covers, the planner's suggestions, as `plan.items`. Sent empty, the decision layer
 * read the plan as leaving out what they asked (9 of 10 live checks of 2026-12-10), so such an ask
 * never got its plan. The stand-in reads a thing they asked as left out where `plan.items` lacks it,
 * and an empty list as leaving everything out, as Jev read it; asks and products are made up.
 */
describe("a comparison that names nothing to compare is checked against what its plan covers (PBU1)", () => {
  const suggested = [
    { name: "Price per agent" },
    { name: "Ticketing features" },
    { name: "Integrations" },
  ];
  it("binds where they named nothing: the suggestions are sent as its items, and compared as ours", async () => {
    seen.answer = { options: ["Freshdesk", "Zendesk"], items: [], suggested };
    seen.leavesOutOf = readsLeftOut([]);
    seen.dimensionOf = () => 0.9;
    seen.namesAThing = 0.2;
    const grid = await planOfAsk(
      turn,
      seedPrompts,
      "Freshdesk vs Zendesk for our 3-person support team, which one?"
    );
    expect(itemsSent()).toEqual(suggested);
    expect(grid?.options).toEqual(["Freshdesk", "Zendesk"]);
    expect(grid?.items.map(({ name }) => name)).toEqual(
      suggested.map(({ name }) => name)
    );
    expect(grid?.derived).toBe(true);
  });

  it("still stops a plan whose suggestions leave out a thing they named that the planner dropped (RTD)", async () => {
    // Their "WhatsApp channel" settled into nothing of theirs, and their message reads clearly as
    // naming a thing (PBU3), so the check goes with no items, as before PBU1: no plan.
    seen.answer = {
      options: ["Freshdesk", "Zendesk"],
      items: [{ name: "omnichannel" }],
      suggested,
    };
    seen.leavesOutOf = readsLeftOut(["WhatsApp channel"]);
    seen.dimensionOf = () => 0.9;
    seen.namesAThing = 0.99;
    expect(
      await planOfAsk(
        turn,
        seedPrompts,
        "Freshdesk vs Zendesk for our 3-person support team, mainly whether they have a WhatsApp channel"
      )
    ).toBe(undefined);
    expect(itemsSent()).toEqual([]);
  });

  it("sends only what they named where they named something, never the suggestions beside it", async () => {
    seen.answer = {
      options: ["Freshdesk", "Zendesk"],
      items: [{ name: "price per agent" }],
      suggested: [{ name: "Ticketing features" }, { name: "Integrations" }],
    };
    seen.leavesOutOf = readsLeftOut(["price per agent", "WhatsApp channel"]);
    seen.dimensionOf = () => 0.9;
    expect(
      await planOfAsk(
        turn,
        seedPrompts,
        "Freshdesk vs Zendesk: the price per agent, and whether they have a WhatsApp channel"
      )
    ).toBe(undefined);
    expect(itemsSent()).toEqual([{ name: "price per agent" }]);
  });

  it("sends no items where a thing they named in another script did not settle as theirs, and the reading stops it", async () => {
    // The planner wrote their "GST return" in English, so no word of it is theirs and it settles
    // into nothing; their message reads as naming a thing, so no suggestion is sent as theirs.
    const four = [
      { name: "Price per user" },
      { name: "Bank feeds" },
      { name: "Invoicing" },
      { name: "Inventory" },
    ];
    seen.answer = {
      options: ["Tally", "Zoho Books"],
      items: [{ name: "GST return filing" }],
      suggested: four,
    };
    seen.leavesOutOf = readsLeftOut(["GST return filing"]);
    seen.dimensionOf = () => 0.9;
    seen.namesAThing = 0.99;
    expect(
      await planOfAsk(
        turn,
        seedPrompts,
        "Tally या Zoho Books, मुझे जीएसटी रिटर्न भरना सबसे ज़रूरी है"
      )
    ).toBe(undefined);
    expect(itemsSent()).toEqual([]);
  });

  it("never fills a thing of theirs the planner dropped with a suggestion: four named, three kept, three sent", async () => {
    const kept = [
      { name: "price" },
      { name: "bank feeds" },
      { name: "payroll" },
    ];
    seen.answer = {
      options: ["Xero", "MYOB"],
      items: kept,
      suggested: [{ name: "Customer support" }],
    };
    seen.leavesOutOf = readsLeftOut([
      "price",
      "bank feeds",
      "payroll",
      "support",
    ]);
    seen.dimensionOf = () => 0.9;
    expect(
      await planOfAsk(
        turn,
        seedPrompts,
        "Xero vs MYOB: price, bank feeds, payroll and support"
      )
    ).toBe(undefined);
    expect(itemsSent()).toEqual(kept);
  });
});

/**
 * The plan check's protection, kept where they may have named something (decision PBU3). The cold
 * check of PBU1 found a thing they named, dropped by the planner, read as covered by a suggestion
 * that only sounds near it (4 of 11 readings bound). The suggestions now stand in as `plan.items`
 * only on the decision layer's clear no to whether their message names a thing; anything else sends
 * the check as it was before PBU1. The stand-in reads a suggestion near their thing as covering it,
 * as Jev did; asks and products are made up.
 */
/** Reads their tracking as covered by "Email integration", and an empty list as leaving it out. */
const nearCovered = (items: readonly string[]) =>
  items.includes("Email integration") ? 0.2 : 0.9;

describe("the suggestions stand in for their items only where their message clearly names nothing (PBU3)", () => {
  const suggested = [
    { name: "Price per seat" },
    { name: "Email integration" },
    { name: "Pipeline views" },
  ];
  const near = "Copper or Close, mainly email open tracking";
  const nearAsk = async () => {
    seen.answer = { options: ["Copper", "Close"], items: [], suggested };
    seen.leavesOutOf = nearCovered;
    seen.dimensionOf = () => 0.9;
    return planOfAsk(turn, seedPrompts, near);
  };
  const askedIds = () =>
    seen.checked.map(({ questions }) => questions.map(({ id }) => id)[0]);

  it("stops a plan whose suggestion only sounds near a thing they named, once their message reads as naming one", async () => {
    seen.namesAThing = 0.99;
    expect(await nearAsk()).toBe(undefined);
    expect(itemsSent()).toEqual([]);
    expect(askedIds()).toEqual(["names_a_thing", "leaves_out_option"]);
  });

  it.each([
    ["unsure", 0.6, "typesafe"],
    ["unanswered", undefined, "typesafe"],
    ["the failover's", 0.1, "openai"],
  ] as const)(
    "sends the check as before where the reading is %s",
    async (_, chance, arm) => {
      seen.namesAThing = chance;
      seen.arm = arm;
      expect(await nearAsk()).toBe(undefined);
      expect(itemsSent()).toEqual([]);
    }
  );

  it("binds on the clear no, and never asks it where they named something that settled", async () => {
    seen.namesAThing = 0.1;
    expect((await nearAsk())?.items.map(({ name }) => name)).toEqual(
      suggested.map(({ name }) => name)
    );
    expect(itemsSent()).toEqual(suggested);
    seen.checked.length = 0;
    seen.answer = {
      options: ["Copper", "Close"],
      items: [{ name: "email open tracking" }],
      suggested,
    };
    await planOfAsk(turn, seedPrompts, near);
    expect(askedIds()).toEqual(["leaves_out_option"]);
    expect(itemsSent()).toEqual([{ name: "email open tracking" }]);
  });
});

describe("the names-nothing line, at its edge (PBU3, the second pass's cold check)", () => {
  const suggested = [{ name: "Price per seat" }, { name: "Ease of use" }];
  const setUp = (namesAThing: number) => {
    seen.answer = { options: ["Asana", "Trello"], items: [], suggested };
    seen.dimensionOf = () => 0.9;
    // A near-namesake: 'setup time' read as covered by 'Ease of use' once the suggestions are sent.
    seen.leavesOutOf = (items) => (items.includes("Ease of use") ? 0.2 : 0.9);
    seen.namesAThing = namesAThing;
  };

  it("sends the suggestions only under the line: at the line, the check goes as before and stops", async () => {
    setUp(0.49);
    expect(
      await planOfAsk(
        turn,
        seedPrompts,
        "compare Asana and Trello for 4 people"
      )
    ).not.toBe(undefined);
    expect(itemsSent()).toEqual(suggested);
    seen.checked.length = 0;
    setUp(0.5);
    expect(
      await planOfAsk(turn, seedPrompts, "Asana or Trello, setup time matters")
    ).toBe(undefined);
    expect(itemsSent()).toEqual([]);
  });
});

describe("a failed names-nothing reading is asked once more, within its own time (PBU8)", () => {
  const suggested = [{ name: "Price per seat" }, { name: "Ease of use" }];
  const ask8 = async () => {
    seen.answer = { options: ["Asana", "Trello"], items: [], suggested };
    seen.dimensionOf = () => 0.9;
    // Their message names nothing: the plan holds once the suggestions are sent.
    seen.leavesOutOf = (items) => (items.length === 0 ? 0.9 : 0.1);
    return planOfAsk(
      turn,
      seedPrompts,
      "compare Asana and Trello for 4 people"
    );
  };
  const namesAsked = () =>
    seen.checked.filter(({ questions }) =>
      questions.some(({ id }) => id === "names_a_thing")
    ).length;

  it.each([
    ["a failed call", "down" as const],
    [
      "the failover's answer, which counts for nothing",
      { chance: 0.1, arm: "openai" },
    ],
  ])(
    "binds the plan where the retry reads a clear no after %s",
    async (_, first) => {
      seen.namesTries.push(first, { chance: 0.1, arm: "typesafe" });
      expect((await ask8())?.items.map(({ name }) => name)).toEqual(
        suggested.map(({ name }) => name)
      );
      expect(namesAsked()).toBe(2);
      expect(itemsSent()).toEqual(suggested);
    }
  );

  it("stays no plan where the retry fails too, and never asks a third time", async () => {
    seen.namesTries.push("down", "down", { chance: 0.1, arm: "typesafe" });
    expect(await ask8()).toBe(undefined);
    expect(namesAsked()).toBe(2);
    expect(itemsSent()).toEqual([]);
  });

  it("never asks again after a reading that counts, a yes included", async () => {
    seen.namesTries.push(
      { chance: 0.97, arm: "typesafe" },
      { chance: 0.1, arm: "typesafe" }
    );
    expect(await ask8()).toBe(undefined);
    expect(namesAsked()).toBe(1);
  });
});
