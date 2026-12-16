/**
 * OWN58 and OWN85 to OWN88 through the real tool: a job's worker names one operation over figures,
 * each from a read of the job, their request or an earlier result by its id, and says what each is
 * and what the result is. Our code reads each figure by the one reader, works the operation out,
 * and only on the decision layer's clear yes that each read states its figure as that, and that
 * the working comes to what the result is said to be, keeps the result as a read of the job's own,
 * with the labels beside the working. The decision layer is stood in for at its boundary
 * (`workOutReading`). The second attack round's p1 and p5 are cases: no plain number can be typed
 * in, and a kept result is built on by its id and its exact value, never its words. Made-up pages.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceItem } from "@core/orchestration/report";
import { statesOnlyWhatStood } from "@core/orchestration/fan-in";
import type * as FigureReadings from "@agent/lib/orchestration/figure-readings";
import type * as Worker from "@agent/lib/orchestration/worker";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Kept {
  readonly kind: string;
  readonly source: string;
  readonly text: string;
}

interface Asked {
  readonly inputs: readonly {
    readonly figure: string;
    readonly is: string;
    readonly exactly?: string | undefined;
    readonly per?: string | undefined;
  }[];
  readonly result: { readonly is: string; readonly written: string };
  /** Their request, as the reading is handed it (sb-fix-2). */
  readonly request?: string | undefined;
}

interface State {
  /** Their time zone, as their conversation stands in it; undefined where it is unknown. */
  zone: string | undefined;
  evidence: EvidenceItem[];
  kept: Kept[];
  request: string;
  asked: Asked[];
  /** The decision layer's reading: undefined is no reading at all. */
  reading:
    | ((asked: Asked) => { inputs: ReadonlySet<number>; result: boolean })
    | undefined;
}

const state = vi.hoisted((): State => ({
  zone: undefined,
  evidence: [],
  kept: [],
  request: "",
  asked: [],
  reading: undefined,
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  evidenceOfTask: () => Promise.resolve(state.evidence),
  readTask: () => Promise.resolve({ request: state.request }),
  // The person's own words of the job (sb-fix-3): here, the whole request the test gives, unless
  // it names a planner's step the person never wrote.
  personWordsOf: (row: { readonly request: string }) =>
    row.request === "" ? undefined : row.request.split("\n[plan]")[0],
}));
vi.mock("@agent/lib/pages/zone", () => ({
  pageZoneOf: () => Promise.resolve(state.zone),
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({
    taskId: "task-1",
    market: "au",
    channel: "telegram",
    subjectHash: "h",
    traceId: "t",
  }),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: Parameters<typeof Worker.recordEvidence>[0],
    item: Kept
  ) => {
    state.kept.push(item);
    state.evidence.push({
      id: `w${String(state.kept.length)}`,
      kind: item.kind === "execution" ? "execution" : "tool_result",
      source: item.source,
      text: item.text,
    });
    return Promise.resolve(`w${String(state.kept.length)}`);
  },
}));
vi.mock("@agent/lib/orchestration/figure-readings", () => ({
  workOutReading: (
    ...[job, inputs, result]: Parameters<typeof FigureReadings.workOutReading>
  ) => {
    const asked = { inputs, result, request: job.request };
    state.asked.push(asked);
    return Promise.resolve(state.reading?.(asked));
  },
}));

const { workOutTool } = await import("@agent/tools/work_out");

async function run(input: Parameters<typeof workOutTool.execute>[0]) {
  const result = await workOutTool.execute(input, toolContextFor());
  if (Symbol.asyncIterator in result) throw new Error("A stream came back.");
  return result;
}

/** A reader that says yes to every input and the result. */
const allYes = (asked: Asked) => ({
  inputs: new Set(asked.inputs.map((_, at) => at)),
  result: true,
});

beforeEach(() => {
  state.zone = undefined;
  state.kept = [];
  state.asked = [];
  state.reading = allYes;
  state.request = "What would Pro cost us a year for our 25 users?";
  state.evidence = [
    {
      id: "p1",
      kind: "page",
      source: "web_fetch",
      url: "https://pricing.example/",
      text: "Pro costs A$12.50 per user a month. © 2026 Pricing Example. Call 1300 123 456.",
    },
    {
      id: "s1",
      kind: "search",
      source: "web_search",
      text: "Pro A$99 a month",
    },
  ];
});

const price = {
  name: "price",
  value: "A$12.50",
  evidence_id: "p1",
  is: "Pro's price per user per month",
  per: "month" as const,
};
const users = {
  name: "users",
  value: "25",
  evidence_id: "request",
  is: "how many users they have",
};

describe("work-out, one named operation over figures read, worked by our code (OWN86)", () => {
  it("works a year for 25 users out in two steps, the second built on the first by its id, and keeps each with its labels", async () => {
    const month = await run({
      inputs: [price, users],
      operation: "product",
      result_is: "Pro for all their users a month",
      result_per: "month",
    });
    expect(month).toMatchObject({
      worked: true,
      result: "A$312.50",
      per: "month",
      evidence_id: "w1",
    });
    const year = await run({
      inputs: [
        {
          name: "month",
          value: "A$312.50",
          evidence_id: "w1",
          is: "Pro for all their users a month",
        },
      ],
      operation: "convert",
      to: "year",
      result_is: "Pro for all their users a year",
    });
    expect(year).toMatchObject({
      worked: true,
      result: "A$3,750",
      per: "year",
    });
    expect(state.kept.map(({ kind, source }) => [kind, source])).toEqual([
      ["execution", "work_out"],
      ["execution", "work_out"],
    ]);
    const first: unknown = JSON.parse(
      state.kept[0]?.text.replace("Worked out by our code, exactly: ", "") ?? ""
    );
    expect(first).toMatchObject({
      operation: "product",
      from: ["p1", "request"],
      inputs: [
        {
          name: "price",
          is: "Pro's price per user per month",
          value: "A$12.50",
          per: "month",
          from: "p1",
        },
        {
          name: "users",
          is: "how many users they have",
          value: "25",
          from: "request",
        },
      ],
      worked: "A$12.50 a month × 25 = A$312.50 a month",
      result: {
        value: "A$312.50",
        is: "Pro for all their users a month",
        per: "month",
      },
    });
    // The chained result is asked about too: the worker's words for it now, against what it was
    // worked out as, with its period and working (sb-fix-1, F5).
    expect(
      state.asked.map(({ inputs }) => inputs.map(({ figure }) => figure))
    ).toEqual([["A$12.50", "25"], ["A$312.50"]]);
    expect(JSON.stringify(state.asked[1]?.inputs)).toContain(
      "What our code worked out earlier: Pro for all their users a month, for each month. Its working: A$12.50 a month × 25 = A$312.50 a month"
    );
    expect(state.asked[1]?.result).toMatchObject({
      is: "Pro for all their users a year",
      written: "A$3,750 a year",
    });
    expect(
      statesOnlyWhatStood("A year for 25 users costs A$3,750.", [
        state.kept[0]?.text ?? "",
        state.kept[1]?.text ?? "",
      ])
    ).toBe(true);
  });

  it("refuses a figure from a search listing, from no read, or one its read does not write, and keeps only the refusal of that last", async () => {
    const unread = await Promise.all(
      ["s1", "nope"].map((evidence_id) =>
        run({
          inputs: [{ ...price, value: "A$99", evidence_id }, users],
          operation: "product",
          result_is: "Pro for all their users a month",
        })
      )
    );
    for (const result of unread) {
      expect(result).toMatchObject({
        worked: false,
        why: "no_read",
        input: "price",
      });
    }
    expect(
      await run({
        inputs: [{ ...price, value: "A$15" }, users],
        operation: "product",
        result_is: "Pro for all their users a month",
      })
    ).toMatchObject({ worked: false, why: "not_in_read", input: "price" });
    expect(state.kept).toEqual([
      {
        kind: "tool_result",
        source: "work_out_refused",
        text: 'Refused by our code, not in the read named: "A$15"',
      },
    ]);
    expect(state.asked).toEqual([]);
  });

  it("takes no number the worker types in: a constant no read writes, a year, a phone's piece, a scale it leaves off (p1)", async () => {
    const typed = await Promise.all(
      ["360", "1000", "12", "1300", "A$12.50 million", "$12.50", "12.50"].map(
        (value) =>
          run({
            inputs: [price, { ...users, name: "n", value, evidence_id: "p1" }],
            operation: "product",
            result_is: "Pro for all their users a month",
          })
      )
    );
    for (const result of typed) {
      expect(result).toMatchObject({ worked: false });
    }
    // "© 2026" is a figure the page writes, but not as how many users they have: no yes, no result.
    state.reading = (asked) => ({
      inputs: new Set(
        asked.inputs.flatMap((each, at) => (each.figure === "2026" ? [] : [at]))
      ),
      result: true,
    });
    expect(
      await run({
        inputs: [price, { ...users, value: "2026", evidence_id: "p1" }],
        operation: "product",
        result_is: "Pro for all their users a month",
      })
    ).toMatchObject({ worked: false, why: "not_shown_as", input: "users" });
    expect(state.kept.filter(({ kind }) => kind === "execution")).toEqual([]);
  });

  it("builds on a kept result only by its id and its own value, never a number in its words (p5)", async () => {
    const step = await run({
      inputs: [price, users],
      operation: "product",
      result_is: "Pro for all their users a month",
      result_per: "month",
    });
    expect(step).toMatchObject({ worked: true, evidence_id: "w1" });
    const misquoted = await Promise.all(
      ["25", "A$12.50", "312.50", "US$312.50", "A$360"].map((value) =>
        run({
          inputs: [
            {
              name: "kept",
              value,
              evidence_id: "w1",
              is: "Pro for all their users a month",
            },
          ],
          operation: "convert",
          to: "year",
          result_is: "Pro for all their users a year",
        })
      )
    );
    for (const result of misquoted) {
      expect(result).toMatchObject({ worked: false });
    }
  });

  it("refuses on a no, an unsure or no reading, of an input or of what the result is said to be, and keeps nothing", async () => {
    state.reading = (asked) => ({
      inputs: new Set(asked.inputs.map((_, at) => at).filter((at) => at !== 0)),
      result: true,
    });
    expect(
      await run({
        inputs: [price, users],
        operation: "product",
        result_is: "Pro for all their users a month",
      })
    ).toMatchObject({ worked: false, why: "not_shown_as", input: "price" });
    state.reading = (asked) => ({
      inputs: new Set(asked.inputs.map((_, at) => at)),
      result: false,
    });
    expect(
      await run({
        inputs: [price, users],
        operation: "product",
        result_is: "the competitor's price in Australian dollars",
      })
    ).toMatchObject({ worked: false, why: "not_shown_as", input: "result_is" });
    // A clear no binds for the job (sb-fix-1, F8): kept as a refusal, never as a result.
    expect(state.kept.map(({ kind, source }) => [kind, source])).toEqual([
      ["tool_result", "work_out_refused"],
    ]);
    state.kept = [];
    state.evidence = state.evidence.filter(
      ({ source }) => source !== "work_out_refused"
    );
    state.reading = undefined;
    expect(
      await run({
        inputs: [price, users],
        operation: "product",
        result_is: "Pro for all their users a month",
      })
    ).toMatchObject({ worked: false, why: "unchecked" });
    // No reading is not a no: nothing is kept, not even a refusal.
    expect(state.kept).toEqual([]);
  });

  it("refuses the operation's own faults before asking anything", async () => {
    const results = [
      await run({
        inputs: [price, { ...price, name: "again" }],
        operation: "sum",
        result_is: "Pro twice",
      }),
      await run({
        inputs: [users],
        operation: "convert",
        to: "year",
        result_is: "their users a year",
      }),
      await run({
        inputs: [price, users],
        operation: "sum",
        result_is: "nonsense",
      }),
    ];
    // The page writes A$12.50 once, so it binds one input only (sb-fix-1).
    expect(results.map((each) => each.worked)).toEqual([false, false, false]);
    expect(results).toMatchObject([
      { why: "not_in_read", input: "again" },
      { why: "no_period" },
      { why: "mixed_units" },
    ]);
    expect(state.asked).toHaveLength(0);
  });

  it("takes an amount from their own request with its mark and scale, so the result carries its currency (OWN70)", async () => {
    state.request =
      "Which processor is cheapest at my volume of A$2 million a year?";
    state.evidence.push({
      id: "p2",
      kind: "page",
      source: "web_fetch",
      url: "https://fees.example/",
      text: "Card payments cost 1.7% of each sale.",
    });
    const rate = {
      name: "rate",
      value: "1.7%",
      evidence_id: "p2",
      is: "the card fee on each sale",
    };
    expect(
      await run({
        inputs: [
          rate,
          {
            name: "volume",
            value: "A$2 million",
            evidence_id: "request",
            is: "their sales a year",
            per: "year",
          },
        ],
        operation: "product",
        result_is: "their card fees a year",
        result_per: "year",
      })
    ).toMatchObject({ worked: true, result: "A$34,000", per: "year" });
    const unwritten = await Promise.all(
      ["A$2", "$2 million"].map((value) =>
        run({
          inputs: [
            rate,
            {
              name: "volume",
              value,
              evidence_id: "request",
              is: "their sales a year",
            },
          ],
          operation: "product",
          result_is: "their card fees a year",
        })
      )
    );
    for (const result of unwritten) {
      expect(result).toMatchObject({ worked: false, input: "volume" });
    }
  });
});

describe("the third attack round, through the tool (sb-fix-1)", () => {
  it("takes the result's period from the worker, only one an input has, and shows it to the decision layer (F5)", async () => {
    state.evidence.push({
      id: "p3",
      kind: "page",
      source: "web_fetch",
      text: "Pay A$12.50 for each of 12 monthly payments.",
    });
    const instalment = {
      name: "each",
      value: "A$12.50",
      evidence_id: "p3",
      is: "each monthly payment",
      per: "month" as const,
    };
    const count = {
      name: "payments",
      value: "12",
      evidence_id: "p3",
      is: "how many monthly payments",
    };
    expect(
      await run({
        inputs: [instalment, count],
        operation: "product",
        result_is: "all the payments together",
        result_per: "year",
      })
    ).toMatchObject({ worked: false, why: "mixed_periods" });
    const total = await run({
      inputs: [instalment, count],
      operation: "product",
      result_is: "all the payments together",
    });
    expect(total).toMatchObject({ worked: true, result: "A$150", per: null });
    // With no period it cannot be taken to a year, twelve times over.
    expect(
      await run({
        inputs: [
          {
            name: "total",
            value: "A$150",
            evidence_id: "w1",
            is: "all the payments together",
          },
        ],
        operation: "convert",
        to: "year",
        result_is: "the payments a year",
      })
    ).toMatchObject({ worked: false, why: "no_period" });
    expect(state.asked[0]?.result.written).toBe("A$150");
  });

  it("keeps a clear no for the job: the same result from the same places is refused unasked, and a claim of it is found wrong (F8)", async () => {
    state.reading = (asked) => ({
      inputs: new Set(asked.inputs.map((_, at) => at)),
      result: false,
    });
    expect(
      await run({
        inputs: [price, users],
        operation: "product",
        result_is: "the competitor's price for all their users",
      })
    ).toMatchObject({ worked: false, why: "not_shown_as" });
    expect(state.kept.map(({ source }) => source)).toEqual([
      "work_out_refused",
    ]);
    expect(state.kept[0]?.text).toContain('"result":"A$312.50"');
    state.reading = allYes;
    const asked = state.asked.length;
    expect(
      await run({
        inputs: [
          { ...price, is: "Pro's own price for one user a month" },
          users,
        ],
        operation: "product",
        result_is: "Pro for all their users",
      })
    ).toMatchObject({ worked: false, why: "not_shown_as" });
    expect(state.asked).toHaveLength(asked);
  });

  it("divides two currencies only as a rate a read states as one, and chains a rate by its own words (F10)", async () => {
    state.evidence.push(
      {
        id: "fx",
        kind: "page",
        source: "web_fetch",
        text: "Today US$1 = A$1.52.",
      },
      {
        id: "p4",
        kind: "page",
        source: "web_fetch",
        text: "Pro is A$15, or US$10 in the US store.",
      }
    );
    expect(
      await run({
        inputs: [
          {
            name: "a",
            value: "A$15",
            evidence_id: "p4",
            is: "Pro's Australian price",
          },
          {
            name: "u",
            value: "US$10",
            evidence_id: "p4",
            is: "Pro's US price",
          },
        ],
        operation: "ratio",
        result_is: "Australian dollars per US dollar",
      })
    ).toMatchObject({ worked: false, why: "rate_not_one_read" });
    const rate = await run({
      inputs: [
        { name: "u", value: "US$1", evidence_id: "fx", is: "one US dollar" },
        {
          name: "a",
          value: "A$1.52",
          evidence_id: "fx",
          is: "its worth in Australian dollars",
        },
      ],
      operation: "ratio",
      result_is: "US dollars per Australian dollar",
    });
    expect(rate).toMatchObject({ worked: true, result: "0.6579 USD per AUD" });
    const id = rate.worked ? rate.evidence_id : undefined;
    expect(
      await run({
        inputs: [
          {
            name: "a",
            value: "A$15",
            evidence_id: "p4",
            is: "Pro's Australian price",
          },
          {
            name: "r",
            value: "0.6579 USD per AUD",
            evidence_id: id ?? "",
            is: "US dollars per Australian dollar",
          },
        ],
        operation: "product",
        result_is: "Pro's Australian price in US dollars",
      })
    ).toMatchObject({ worked: true, result: "USD 9.87" });
  });
});

describe("the fourth attack round, through the tool (sb-fix-2)", () => {
  const yearly: EvidenceItem = {
    id: "p9",
    kind: "page",
    source: "web_fetch",
    text: "Pro plan: A$150 a year per user.",
  };

  it("holds an amount's period to the one its read writes, and keeps the worker's other one as refused", async () => {
    state.evidence.push(yearly);
    const result = await run({
      inputs: [
        {
          name: "price",
          value: "A$150",
          evidence_id: "p9",
          is: "Pro's price per user per month",
          per: "month",
        },
      ],
      operation: "convert",
      to: "year",
      result_is: "Pro's price per user for the year",
    });
    expect(result).toMatchObject({ worked: false, why: "mixed_periods" });
    // Refused before any model is asked, and what it would have come to kept as refused.
    expect(state.asked).toEqual([]);
    expect(state.kept.at(-1)?.text).toContain('"result":"A$1,800"');
  });

  it("takes the read's period where the worker says none, and shows it to the decision layer", async () => {
    state.evidence.push(yearly);
    const result = await run({
      inputs: [
        {
          name: "price",
          value: "A$150",
          evidence_id: "p9",
          is: "Pro's price per user",
        },
      ],
      operation: "convert",
      to: "month",
      result_is: "Pro's price per user each month",
    });
    expect(result).toMatchObject({
      worked: true,
      result: "A$12.50",
      per: "month",
    });
    expect(state.asked[0]?.inputs[0]).toMatchObject({
      per: "year",
      exactly: "exactly 150 AUD",
    });
  });

  it("hands their request to the reading, so a result is read as the figure for what they asked", async () => {
    await run({
      inputs: [price],
      operation: "convert",
      to: "year",
      result_is: "Pro's price per user for the year",
    });
    expect(state.asked[0]?.request).toBe(state.request);
  });
});

describe("the fifth attack round, through the tool (sb-fix-3)", () => {
  it("takes no figure from a planner's words beside theirs as their request", async () => {
    // An errand's leg: their words, then the plan's own step, which a planner wrote.
    state.request =
      "Book us somewhere in Hobart for 3 nights.\n[plan] Stays: A$600 for 3 nights at most";
    expect(
      await run({
        inputs: [
          {
            name: "cap",
            value: "A$600",
            evidence_id: "request",
            is: "their cap for the stay",
          },
          users,
        ],
        operation: "sum",
        result_is: "the cap and the users together",
      })
    ).toMatchObject({ worked: false, why: "not_in_read", input: "cap" });
  });

  it("takes no figure from a card's heading, a document the worker made, or a re-derivation's record", async () => {
    state.evidence.push(
      {
        id: "o1",
        kind: "options",
        source: "report_options",
        text: JSON.stringify({
          heading: "Pro for your 25 users, A$3,570 a year",
          vertical: "product",
          offers: [
            {
              id: "a",
              title: "Pro",
              supplier: "Pro",
              price: { amountMinor: 1250, currency: "AUD" },
            },
          ],
        }),
      },
      {
        id: "d1",
        kind: "file_readback",
        source: "make_document",
        text: "Budget\nPro is A$3,570 a year.",
      },
      {
        id: "r1",
        kind: "execution",
        source: "work_out_rederived",
        text: `Worked out again by our code, exactly: ${JSON.stringify({ from: ["p1"], worked: "A$12.50 × 25 = A$312.50", result: "A$312.50" })}`,
      }
    );
    for (const [evidence, value] of [
      ["o1", "A$3,570"],
      ["d1", "A$3,570"],
      ["r1", "A$312.50"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each source, one after the other.
      const result = await run({
        inputs: [
          {
            name: "total",
            value,
            evidence_id: evidence,
            is: "the yearly total",
          },
          users,
        ],
        operation: "ratio",
        result_is: "the yearly total for each user",
      });
      expect(result).toMatchObject({ worked: false });
      expect(state.asked).toEqual([]);
    }
    // An offer's own price, as our code kept it from its page, is a read.
    expect(
      await run({
        inputs: [
          {
            name: "price",
            value: "AUD 12.50",
            evidence_id: "o1",
            is: "Pro's price per user",
          },
          users,
        ],
        operation: "product",
        result_is: "Pro for all their users",
      })
    ).toMatchObject({ worked: true });
  });

  it("takes no period for an amount whose read writes one it cannot read, and keeps the worker's as refused", async () => {
    state.evidence = [
      {
        id: "p1",
        kind: "page",
        source: "web_fetch",
        text: "Pro is A$99 for 3 months.",
      },
    ];
    const result = await run({
      inputs: [
        {
          name: "price",
          value: "A$99",
          evidence_id: "p1",
          is: "Pro's price",
          per: "month",
        },
      ],
      operation: "convert",
      to: "year",
      result_is: "Pro for a year",
    });
    expect(result).toMatchObject({ worked: false });
    expect(state.asked).toEqual([]);
  });
});

describe("count and days_between, through the tool (fd-fix, OWN195)", () => {
  const event = JSON.stringify({
    // Our connector door's own word that these lists are whole (fd-close, OWN196).
    listed_whole: ["events", "events.*.attendees"],
    events: [
      {
        title: "Friday offsite",
        attendees: [
          { email: "ana@northwind.example", responseStatus: "accepted" },
          { email: "ben@northwind.example", responseStatus: "accepted" },
          { email: "cy@northwind.example", responseStatus: "declined" },
          { email: "di@northwind.example", responseStatus: "accepted" },
          { email: "ed@northwind.example", responseStatus: "needsAction" },
        ],
      },
    ],
  });
  const accepted = {
    inputs: [],
    operation: "count" as const,
    list: {
      evidence_id: "c1",
      path: "events.0.attendees",
      is: "the people invited to Friday's offsite",
      where: { field: "responseStatus", is: "accepted" },
    },
    result_is: "how many accepted Friday's offsite",
  };

  beforeEach(() => {
    state.request =
      "How many people accepted Friday's offsite, and how long until it?";
    state.evidence = [
      { id: "c1", kind: "connector", source: "connector_read", text: event },
      {
        id: "p1",
        kind: "page",
        source: "web_fetch",
        text: "The offsite runs from 3 Dec 2026 to 2026-12-07 at the lodge.",
      },
      {
        id: "p2",
        kind: "page",
        source: "web_fetch",
        text: "Check-in Thu 3 Dec, check-out 7 Dec.",
      },
    ];
  });

  it("counts the records a connector's own list holds by our code, asks what they are, and keeps it as a working", async () => {
    const result = await run(accepted);
    expect(result).toMatchObject({
      worked: true,
      result: "3",
      evidence_id: "w1",
    });
    expect(state.asked).toHaveLength(1);
    expect(state.asked[0]?.inputs).toEqual([
      expect.objectContaining({
        figure: "5 records",
        is: "the people invited to Friday's offsite",
      }),
    ]);
    // Every record, marked counted or not, never the worker's word alone (fd-close, OWN196).
    const shown = JSON.stringify(state.asked[0]?.inputs);
    expect(shown).toContain(
      'Listed under events.0.attendees, whole by our own code: 5 records, each below; counted: each whose responseStatus is \\"accepted\\", 3 of them.'
    );
    expect(shown).toContain("3. not counted: responseStatus: declined");
    expect(shown).toContain("4. counted: responseStatus: accepted");
    expect(state.asked[0]?.result).toMatchObject({
      is: "how many accepted Friday's offsite",
      written: "3",
    });
    // The working is a source of its result: "3 accepted" is said on it, "4 accepted" never.
    expect(
      statesOnlyWhatStood("3 people accepted Friday's offsite.", [
        state.kept[0]?.text ?? "",
      ])
    ).toBe(true);
    expect(
      statesOnlyWhatStood("4 people accepted Friday's offsite.", [
        state.kept[0]?.text ?? "",
      ])
    ).toBe(false);
  });

  it("refuses a list from a page, no list at the path, figures given beside it, and a count the decision layer reads as not what is said", async () => {
    expect(
      await run({ ...accepted, list: { ...accepted.list, evidence_id: "p1" } })
    ).toMatchObject({ worked: false, why: "no_read" });
    expect(
      await run({
        ...accepted,
        list: { ...accepted.list, path: "events.0.title" },
      })
    ).toMatchObject({ worked: false, why: "not_a_list" });
    expect(await run({ ...accepted, inputs: [{ ...users }] })).toMatchObject({
      worked: false,
      why: "operands",
    });
    // A list our own code does not name whole is a page, never all (fd-close, OWN196); a read kept
    // by anything but our connector door lists none.
    const unnamed = event.replace(
      '"listed_whole":["events","events.*.attendees"],',
      ""
    );
    expect(unnamed).not.toContain("listed_whole");
    state.evidence = [
      { id: "c1", kind: "connector", source: "connector_read", text: unnamed },
      { id: "c2", kind: "connector", source: "connector_records", text: event },
    ];
    expect(await run(accepted)).toMatchObject({
      worked: false,
      why: "list_cut",
    });
    expect(
      await run({ ...accepted, list: { ...accepted.list, evidence_id: "c2" } })
    ).toMatchObject({ worked: false, why: "no_read" });
    // A list too long to show every record of is refused, never read on less.
    const long = JSON.stringify({
      listed_whole: ["messages"],
      messages: Array.from({ length: 40 }, (_, at) => ({
        from: "Tom <tom@acme.example>",
        subject: `Invoice INV-${String(100 + at)} for the month`,
      })),
    });
    state.evidence = [
      { id: "c3", kind: "connector", source: "connector_read", text: long },
    ];
    expect(
      await run({
        ...accepted,
        list: {
          evidence_id: "c3",
          path: "messages",
          is: "invoices from Tom",
        },
      })
    ).toMatchObject({ worked: false, why: "list_long" });
    expect(state.asked).toEqual([]);
    state.evidence = [
      { id: "c1", kind: "connector", source: "connector_read", text: event },
    ];
    state.reading = (asked) => ({
      inputs: new Set(asked.inputs.map((_, at) => at)),
      result: false,
    });
    expect(await run(accepted)).toMatchObject({
      worked: false,
      why: "not_shown_as",
    });
    expect(state.kept.map(({ source }) => source)).toEqual([
      "work_out_refused",
    ]);
    // The same count from the same list is not asked again for the job (F8).
    state.reading = allYes;
    expect(await run(accepted)).toMatchObject({
      worked: false,
      why: "not_shown_as",
    });
    expect(state.asked).toHaveLength(1);
  });

  it("works the days between two whole dates a read writes, and from today on their own clock", async () => {
    const stay = await run({
      inputs: [
        {
          name: "start",
          value: "3 Dec 2026",
          evidence_id: "p1",
          is: "the offsite's first day",
        },
        {
          name: "end",
          value: "2026-12-07",
          evidence_id: "p1",
          is: "the offsite's last day",
        },
      ],
      operation: "days_between",
      result_is: "nights at the offsite",
    });
    expect(stay).toMatchObject({ worked: true, result: "4 days" });
    expect(state.asked[0]?.inputs).toEqual([
      expect.objectContaining({
        figure: "3 Dec 2026",
        exactly: "exactly 2026-12-03",
      }),
      expect.objectContaining({
        figure: "2026-12-07",
        exactly: "exactly 2026-12-07",
      }),
    ]);
    state.zone = "Australia/Sydney";
    const until = await run({
      inputs: [
        { name: "now", value: "today", evidence_id: "today", is: "today" },
        {
          name: "start",
          value: "3 Dec 2026",
          evidence_id: "p1",
          is: "the offsite's first day",
        },
      ],
      operation: "days_between",
      result_is: "days until the offsite",
    });
    expect(until).toMatchObject({ worked: true });
    expect(JSON.stringify(state.asked[1]?.inputs)).toContain(
      "Today on their own clock, by our code: "
    );
  });

  it("refuses a date with no year, one no read writes, one the worker types for today, and today where their zone is unknown", async () => {
    const days = (
      first: { value: string; evidence_id: string },
      second: { value: string; evidence_id: string } = {
        value: "2026-12-07",
        evidence_id: "p1",
      }
    ) =>
      run({
        inputs: [
          { name: "a", is: "the first day", ...first },
          { name: "b", is: "the last day", ...second },
        ],
        operation: "days_between",
        result_is: "days between them",
      });
    expect(
      await days(
        { value: "3 Dec", evidence_id: "p2" },
        { value: "7 Dec", evidence_id: "p2" }
      )
    ).toMatchObject({ worked: false, why: "inexact_date" });
    expect(
      await days({ value: "4 Dec 2026", evidence_id: "p1" })
    ).toMatchObject({
      worked: false,
      why: "not_in_read",
    });
    expect(await days({ value: "soon", evidence_id: "p1" })).toMatchObject({
      worked: false,
      why: "not_a_date",
    });
    expect(await days({ value: "today", evidence_id: "today" })).toMatchObject({
      worked: false,
      why: "no_read",
    });
    state.zone = "Australia/Sydney";
    expect(
      await days({ value: "1 Jan 2020", evidence_id: "today" })
    ).toMatchObject({
      worked: false,
      why: "not_in_read",
    });
    // A date written with a time of day may be another zone's day (fd-close, the verifier's low):
    // refused, where the same date written alone is worked.
    state.evidence = [
      ...state.evidence,
      {
        id: "c9",
        kind: "connector",
        source: "connector_read",
        text: '{"due":"2026-12-06T22:00:00Z","also":"Thu, 3 Dec 2026 10:00:00 +1100"}',
      },
    ];
    expect(
      await days({ value: "2026-12-06", evidence_id: "c9" })
    ).toMatchObject({ worked: false, why: "inexact_date" });
    expect(
      await days({ value: "3 Dec 2026", evidence_id: "c9" })
    ).toMatchObject({ worked: false, why: "inexact_date" });
    expect(state.asked).toEqual([]);
    expect(
      await days({ value: "3 Dec 2026", evidence_id: "p1" })
    ).toMatchObject({ worked: true, result: "4 days" });
  });
});
