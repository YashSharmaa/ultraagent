/**
 * nx-figures, OWN211 to OWN214, through the real tool: a count by a field a held row has lost is
 * refused; a count of none by a value named loosely is refused with the values the field holds,
 * and a true none is said as our code shows it; days are counted as nights unless both ends are
 * named, and the working says which; a date whose sentence writes a time of day anywhere is
 * refused. The decision layer is stood in for at its boundary (`workOutReading`). Made-up reads.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceItem } from "@core/orchestration/report";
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
  readonly result: {
    readonly is: string;
    readonly written: string;
    readonly working?: string | undefined;
  };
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
  state.request = "How many emails did Tom send, and how long is the trip?";
  state.evidence = [
    {
      id: "c1",
      kind: "connector",
      source: "connector_read",
      text: JSON.stringify({
        listed_whole: ["messages"],
        messages: [
          { from: "Ann <ann@y.example>", to: "tom@x.example" },
          { from: "Tom Smith <tom@q.example>", to: "me@z.example" },
          { from: "Ann <ann@y.example>", to: "me@z.example" },
        ],
      }),
    },
    {
      id: "c2",
      kind: "connector",
      source: "connector_read",
      text: JSON.stringify({
        listed_whole: ["messages"],
        messages: [
          { from: "Ann <ann@y.example>", subject: "Lunch" },
          {
            row: 2,
            id: "18c2f0a9be41d7aa",
            notice: "Held back for safety",
          },
        ],
      }),
    },
    {
      id: "p1",
      kind: "page",
      source: "web_fetch",
      text: "The trip runs from 3 Dec 2026 to 2026-12-07.",
    },
    {
      id: "p2",
      kind: "page",
      source: "web_fetch",
      text: "Flight QF1 departs 23:30 UTC on 6 December 2026. Sat 22:00, 7 Dec 2026 back home. The hotel opens on 8 December 2026.",
    },
  ];
});

const countFrom = (evidence_id: string, is: string) => ({
  inputs: [],
  operation: "count" as const,
  list: {
    evidence_id,
    path: "messages",
    is: "the emails in their search",
    where: { field: "from", is },
  },
  result_is: "how many emails Tom sent",
});

describe("a count by a field, and a count of none, through the tool (OWN211, OWN212)", () => {
  it("refuses a count by a field a held row has lost, before asking anything", async () => {
    expect(await run(countFrom("c2", "Ann <ann@y.example>"))).toMatchObject({
      worked: false,
      why: "field_unknown",
      input: "list",
    });
    expect(state.asked).toEqual([]);
  });

  it("refuses a value named loosely with the values the field holds, and counts the exact one", async () => {
    expect(await run(countFrom("c1", "tom"))).toEqual({
      worked: false,
      why: "no_match",
      input: "list",
      values: [
        { value: "ann <ann@y.example>", records: 2 },
        { value: "tom smith <tom@q.example>", records: 1 },
      ],
    });
    expect(state.asked).toEqual([]);
    expect(
      await run(countFrom("c1", "Tom Smith <tom@q.example>"))
    ).toMatchObject({ worked: true, result: "1" });
  });

  it("says a true none as our code shows it, and the decision layer reads it on that", async () => {
    expect(await run(countFrom("c1", "tom@x.example"))).toMatchObject({
      worked: true,
      result: "0",
    });
    expect(JSON.stringify(state.asked[0]?.inputs)).toContain(
      'none of them holds it, and \\"tom@x.example\\" is written in another field of this list'
    );
    expect(state.kept[0]?.text).toContain("none of them holds it");
  });
});

/** The trip's two dates from one read, counted as named; left out, as the tool's default. */
function trip(counting?: "nights" | "both_ends") {
  const asked = {
    inputs: [
      {
        name: "start",
        value: "3 Dec 2026",
        evidence_id: "p1",
        is: "the trip's first day",
      },
      {
        name: "end",
        value: "2026-12-07",
        evidence_id: "p1",
        is: "the trip's last day",
      },
    ],
    operation: "days_between" as const,
    result_is: "the days of the trip",
  };
  return counting === undefined ? asked : { ...asked, counting };
}

describe("days counted as asked, and a date beside a time of day, through the tool (OWN213, OWN214)", () => {
  it("counts nights unless both ends are named, and shows the decision layer which", async () => {
    expect(await run(trip())).toMatchObject({ worked: true, result: "4 days" });
    expect(state.asked[0]?.result.working).toContain(
      "the first day not counted, as nights are"
    );
    expect(await run(trip("both_ends"))).toMatchObject({
      worked: true,
      result: "5 days",
    });
    expect(state.asked[1]?.result.working).toContain(
      "both 3 Dec 2026 and 2026-12-07 counted"
    );
  });

  it("takes a way of counting days for days_between alone", async () => {
    expect(
      await run({
        ...countFrom("c1", "Tom Smith <tom@q.example>"),
        counting: "nights",
      })
    ).toMatchObject({ worked: false, why: "operands" });
    expect(
      await run({
        inputs: [
          { name: "a", value: "A$12.50", evidence_id: "p9", is: "a price" },
          { name: "b", value: "A$2", evidence_id: "p9", is: "a price" },
        ],
        operation: "sum",
        result_is: "the prices together",
        counting: "both_ends",
      })
    ).toMatchObject({ worked: false, why: "operands" });
  });

  it("refuses a date beside a time of day written with a dot, Uhr, h or hrs, and works one beside a price (OWN238)", async () => {
    state.evidence.push({
      id: "p5",
      kind: "page",
      source: "web_fetch",
      text: "Departs 23.30 on 1 December 2026. Abfahrt 14 Uhr am 2 December 2026. Departs 2330 hrs on 3 December 2026. Departing 23h on 4 December 2026. Breakfast costs €12.50 on 5 December 2026. The office reopens on 9 December 2026.",
    });
    const days = (first: string) =>
      run({
        inputs: [
          { name: "a", value: first, evidence_id: "p5", is: "the first day" },
          {
            name: "b",
            value: "9 December 2026",
            evidence_id: "p5",
            is: "the last day",
          },
        ],
        operation: "days_between",
        result_is: "days between them",
      });
    const refused = await Promise.all(
      [
        "1 December 2026",
        "2 December 2026",
        "3 December 2026",
        "4 December 2026",
      ].map(async (day) => ({ day, worked: await days(day) }))
    );
    for (const { day, worked } of refused) {
      expect({ day, worked }).toMatchObject({
        day,
        worked: { worked: false, why: "inexact_date", input: "a" },
      });
    }
    expect(await days("5 December 2026")).toMatchObject({
      worked: true,
      result: "4 days",
    });
  });

  it("refuses a date whose sentence writes a time of day before it, and works one whose does not", async () => {
    const days = (first: string, second: string) =>
      run({
        inputs: [
          { name: "a", value: first, evidence_id: "p2", is: "the first day" },
          { name: "b", value: second, evidence_id: "p2", is: "the last day" },
        ],
        operation: "days_between",
        result_is: "days between them",
      });
    expect(await days("6 December 2026", "8 December 2026")).toMatchObject({
      worked: false,
      why: "inexact_date",
      input: "a",
    });
    expect(await days("7 Dec 2026", "8 December 2026")).toMatchObject({
      worked: false,
      why: "inexact_date",
      input: "a",
    });
    expect(state.asked).toEqual([]);
    expect(await run(trip())).toMatchObject({ worked: true, result: "4 days" });
  });
});
