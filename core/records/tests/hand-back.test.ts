import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerReport } from "../../orchestration/report";
import { recordsEvidenceText, recordsSource } from "../evidence";
import { countListOf, withRecordClaims } from "../hand-back";

const lines = [
  {
    row: "m1.1",
    line: "Lea Wong (lumen-dental.example): their mail of 21 June 2026 still has no answer from you; 2 email threads.",
  },
  {
    row: "m1.2",
    line: "Avery Quill (lumen-dental.example): 17 email threads before 1 June 2026 and none since.",
  },
];
const read: EvidenceItem = {
  id: "rec",
  kind: "connector",
  source: recordsSource,
  text: recordsEvidenceText({ source: "mail" }, lines).text,
};

describe("rows named at hand-back are said by our code's own lines (OWN2, OWN4)", () => {
  it("makes each ranked row a claim of its line, citing its read, and points the item at it", () => {
    const report: WorkerReport = {
      claims: [{ text: "They run a dental group.", evidence: ["p1"] }],
      could_not_check: [],
      ranking: {
        items: [
          { row: "m1.2", reason: "The busiest before June.", rests_on: [] },
          { row: "m9.9", reason: "Nothing issued this row.", rests_on: [] },
          { row: "m1.1", reason: "Waiting on you.", rests_on: [] },
        ],
      },
    };
    const lined = withRecordClaims(report, [read]);
    expect(lined.claims.slice(1)).toEqual([
      { text: lines[1]?.line, evidence: ["rec"] },
      { text: lines[0]?.line, evidence: ["rec"] },
    ]);
    expect(
      lined.ranking?.items.map(({ row, rests_on }) => [row, rests_on])
    ).toEqual([
      ["m1.2", [1]],
      ["m1.1", [2]],
    ]);
  });

  it("says a list's rows as found, in order, within the report's 30 claims", () => {
    const lined = withRecordClaims(
      { claims: [], could_not_check: [], rows: ["m1.2", "m1.1", "m1.2"] },
      [read]
    );
    expect(lined.claims.map(({ text }) => text)).toEqual([
      lines[1]?.line,
      lines[0]?.line,
    ]);
    expect(lined.rows).toBeUndefined();
    const full = withRecordClaims(
      {
        claims: Array.from({ length: 30 }, (_, at) => ({
          text: `Fact ${String(at)}.`,
          evidence: ["p"],
        })),
        could_not_check: [],
        rows: ["m1.1"],
      },
      [read]
    );
    expect(full.claims).toHaveLength(30);
  });

  it("never takes a line from a read handed over as it came", () => {
    const lined = withRecordClaims(
      { claims: [], could_not_check: [], rows: ["m1.1"] },
      [{ ...read, source: "connector_read" }]
    );
    expect(lined.claims).toEqual([]);
  });

  // A count's ask (QCN6): after a whole count the worker searched by hand and its caveat named
  // three threads it had looked for. Made-up threads.
  it("says no caveat or gap of the worker's own under a ranking of rows alone: the read's line says what was not seen", () => {
    const lined = withRecordClaims(
      {
        claims: [],
        could_not_check: [
          "No reply surfaced in the targeted Gmail search for the invoice or the lease messages.",
        ],
        ranking: {
          items: [{ row: "m1.1", reason: "Waiting on you.", rests_on: [] }],
          caveat:
            "No reply surfaced in the targeted Gmail search for the invoice, the lease or the gym messages.",
          next: { kind: "draft_mail", detail: "a short note" },
        },
      },
      [read]
    );
    expect(lined.ranking?.caveat).toBeUndefined();
    expect(lined.could_not_check).toEqual([]);
    expect(lined.ranking?.next?.detail).toBe("a short note");
  });

  it("keeps the worker's caveat where its ranking holds an option of its own beside the rows", () => {
    const lined = withRecordClaims(
      {
        claims: [{ text: "They run a dental group.", evidence: ["p1"] }],
        could_not_check: ["Their site's team page did not load."],
        ranking: {
          items: [
            { row: "m1.1", reason: "Waiting on you.", rests_on: [] },
            { option: "Lumen Dental", reason: "A group.", rests_on: [0] },
          ],
          caveat: "Their site's team page did not load.",
        },
      },
      [read]
    );
    expect(lined.ranking?.caveat).toBe("Their site's team page did not load.");
    expect(lined.could_not_check).toEqual([
      "Their site's team page did not load.",
    ]);
  });
});

/**
 * A count's ask (QCN33, QCN34): "Who have I gone quiet with in the last three months?" The count
 * handed back its rows; the worker read three threads and handed back findings about three
 * first-time senders, a part of its own with nothing under it, and no ranking. Made-up people.
 */
describe("the answer's list is the count's own (QCN33, QCN34)", () => {
  const quiet = Array.from({ length: 14 }, (_, at) => ({
    row: `m1.${String(at + 1)}`,
    line: `Person ${String.fromCodePoint(65 + at)} (p${String(at)}.example): your mail of 2 October 2026 has had no answer from them; 3 email threads.`,
  }));
  const listedRead: EvidenceItem = {
    id: "rec",
    kind: "connector",
    source: recordsSource,
    text: recordsEvidenceText(
      {
        source: "mail",
        listed: quiet.slice(0, 10).map(({ row }) => row),
        gone_quiet: quiet.map(({ row }) => row),
      },
      quiet
    ).text,
  };
  const thread: EvidenceItem = {
    id: "thr",
    kind: "connector",
    source: "connector_read",
    text: "{}",
  };
  const madeUpReport: WorkerReport = {
    claims: [
      {
        text: "Wren Okafor's email was a Harlow Talent interview invitation.",
        evidence: ["thr"],
      },
      {
        text: "Tobin Hale acknowledged the cancellation request.",
        evidence: ["thr"],
      },
      {
        text: "Ilse Marsh's email was programme-advisor outreach.",
        evidence: ["thr"],
      },
    ],
    could_not_check: [],
    parts: [
      {
        asked: "People you are waiting on",
        answer: "None found in the threads read.",
        rests_on: [],
      },
      {
        asked: "No reply needed or commercial outreach",
        answer: "Wren's was an interview invitation.",
        rests_on: [0, 1],
      },
    ],
  };

  it("lists the rows the count chose, in its order, each by its own line, where the worker ranked none", () => {
    const lined = withRecordClaims(madeUpReport, [listedRead, thread]);
    const items = lined.ranking?.items ?? [];
    expect(items.map(({ row }) => row)).toEqual(
      quiet.slice(0, 10).map(({ row }) => row)
    );
    for (const [at, item] of items.entries()) {
      expect(lined.claims[item.rests_on[0] ?? -1]).toEqual({
        text: quiet[at]?.line,
        evidence: ["rec"],
      });
    }
    // Its findings stay findings.
    expect(lined.claims.slice(0, 3)).toEqual(madeUpReport.claims);
  });

  it("says no part of the worker's that rests on nothing read beyond the count, and keeps one a thread it read answers", () => {
    const lined = withRecordClaims(madeUpReport, [listedRead, thread]);
    expect(lined.parts?.map(({ asked }) => asked)).toEqual([
      "No reply needed or commercial outreach",
    ]);
  });

  it("leads with the rows the worker gave reasons for, in its order, then the count's own, and takes no option of its own into the list", () => {
    const lined = withRecordClaims(
      {
        ...madeUpReport,
        ranking: {
          items: [
            { row: "m1.7", reason: "The longest wait.", rests_on: [] },
            { option: "Wren Okafor", reason: "Wrote.", rests_on: [0] },
            { row: "m1.2", reason: "A client.", rests_on: [] },
            { row: "m1.13", reason: "Past the list.", rests_on: [] },
          ],
        },
      },
      [listedRead, thread]
    );
    const items = lined.ranking?.items ?? [];
    // A row gone quiet the worker ranked past the count's ten leads with the others it ranked
    // (QCN47): its line counts it, so it is in the list, never said after "And N more.".
    expect(items.map(({ row, option }) => row ?? option)).toEqual([
      "m1.7",
      "m1.2",
      "m1.13",
      "m1.1",
      "m1.3",
      "m1.4",
      "m1.5",
      "m1.6",
      "m1.8",
      "m1.9",
    ]);
    expect(items[0]?.reason).toBe("The longest wait.");
    expect(items[2]?.reason).toBe("Past the list.");
    expect(items[3]?.reason).toBe("");
    // A row the worker ranked is said, never dropped.
    expect(lined.claims.some(({ text }) => text === quiet[12]?.line)).toBe(
      true
    );
  });

  it("keeps the worker's own ranking where the count chose no list", () => {
    const lined = withRecordClaims(
      {
        claims: [],
        could_not_check: [],
        ranking: {
          items: [{ row: "m1.1", reason: "Waiting on you.", rests_on: [] }],
        },
      },
      [read]
    );
    expect(lined.ranking?.items.map(({ row }) => row)).toEqual(["m1.1"]);
  });
});

describe("a ranking of rows the count did not list stands (QCN33)", () => {
  it("keeps the worker's ranking where every row it ranked is outside the list, as for who they write to most", () => {
    const rows = [
      { row: "m1.1", line: "Lea Wong: your mail has had no answer from them." },
      { row: "m1.2", line: "Avery Quill: 40 email threads." },
    ];
    const lined = withRecordClaims(
      {
        claims: [],
        could_not_check: [],
        ranking: {
          items: [{ row: "m1.2", reason: "The most threads.", rests_on: [] }],
        },
      },
      [
        {
          id: "rec",
          kind: "connector",
          source: recordsSource,
          text: recordsEvidenceText({ source: "mail", listed: ["m1.1"] }, rows)
            .text,
        },
      ]
    );
    expect(lined.ranking?.items.map(({ row }) => row)).toEqual(["m1.2"]);
  });
});

/** The thread a listed row turns on, as the mail reader keeps it (QCN35). */
const threadRead = (id: string, thread: string): EvidenceItem => ({
  id,
  kind: "connector",
  source: "connector_read",
  text: JSON.stringify({
    thread: { id: thread, messages: [{ from: "x@p.example" }] },
  }),
});

/**
 * QCN43, on a made-up inbox: the count listed ten of the seventeen it counted gone quiet (12 who
 * wrote and have no answer, 5 who have not answered the person's last mail); the worker gave one listed row a reason, read three listed rows' threads and handed back a
 * finding about one of them as a claim of its own, which was said under the list as a stray
 * sentence about someone the list did not show.
 */
describe("the count's list, everyone it counts, and the worker's findings under their rows (QCN43)", () => {
  const rows = Array.from({ length: 19 }, (_, at) => {
    const row = `m1.${String(at + 1)}`;
    const line = `Person ${String.fromCodePoint(65 + at)} (p${String(at)}.example): 1 email thread; your mail of 11 November 2026 has had no answer from them.`;
    return at < 10
      ? { row, line, thread: `thread-${String(at + 1)}` }
      : { row, line };
  });
  const count: EvidenceItem = {
    id: "rec",
    kind: "connector",
    source: recordsSource,
    text: recordsEvidenceText(
      {
        source: "mail",
        quiet: { owed: 12, unanswered: 5, first_time: 12, days: 7 },
        listed: rows.slice(0, 10).map(({ row }) => row),
        gone_quiet: rows.slice(0, 17).map(({ row }) => row),
      },
      rows
    ).text,
  };
  const evidence = [
    count,
    threadRead("thr4", "thread-4"),
    threadRead("thr6", "thread-6"),
  ];
  const live: WorkerReport = {
    claims: [
      {
        text: "Their email was a cold recruiting pitch, not a follow-up to an existing conversation.",
        evidence: ["thr6"],
      },
    ],
    could_not_check: [],
    ranking: {
      items: [
        {
          row: "m1.4",
          reason: "You followed up twice and heard nothing back.",
          rests_on: [],
        },
      ],
    },
  };

  it("lists every row the count listed, the worker's reasoned row first, and says how many more it counted", () => {
    const lined = withRecordClaims(live, evidence);
    const said = (lined.ranking?.items ?? []).flatMap(({ row }) =>
      row === undefined ? [] : [row]
    );
    expect(said).toEqual([
      "m1.4",
      "m1.1",
      "m1.2",
      "m1.3",
      "m1.5",
      "m1.6",
      "m1.7",
      "m1.8",
      "m1.9",
      "m1.10",
    ]);
    // The names and the more they say add up to the line's seventeen.
    expect(countListOf(said, evidence)).toEqual({ more: 7 });
    expect(said.length + (countListOf(said, evidence)?.more ?? 0)).toBe(12 + 5);
    // Fewer said (a row that did not stand), more said as more: never fewer counted.
    expect(countListOf(said.slice(0, 1), evidence)).toEqual({ more: 16 });
    // A ranking of anyone the count did not find gone quiet is no list of its own.
    expect(countListOf(["m1.4", "m1.18"], evidence)).toBeUndefined();
  });

  it("says the worker's finding about a listed row under that row, as its reason where it gave none, never beside the list", () => {
    const lined = withRecordClaims(live, evidence);
    const items = lined.ranking?.items ?? [];
    const sixth = items.find(({ row }) => row === "m1.6");
    expect(sixth?.reason).toBe(live.claims[0]?.text);
    // Under the row: its line first, then the finding it rests on.
    expect(sixth?.rests_on.map((at) => lined.claims[at]?.text)).toEqual([
      rows[5]?.line,
      live.claims[0]?.text,
    ]);
    // The worker's own reason stays its own.
    expect(items[0]?.reason).toBe(
      "You followed up twice and heard nothing back."
    );
  });
});
