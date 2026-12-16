/**
 * The cold check of QCN43 to QCN46: shapes a real worker hands back beside the count's list of who
 * went quiet that the fixer's own tests did not try, each through `withRecordClaims` and
 * `countListOf`, the code the answer goes by. Made-up rows on example domains.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerReport } from "../../orchestration/report";
import { recordsEvidenceText, recordsSource } from "../evidence";
import { countListOf, withRecordClaims } from "../hand-back";
import { mailRowOf } from "../normalize";
import { listedOf, rosterOf } from "../roster";
import type { MailMessageSummary } from "../../ports/mail";

const rowsOf = (total: number) =>
  Array.from({ length: total }, (_, at) => {
    const row = `m1.${String(at + 1)}`;
    const line = `Person ${String(at + 1)} (p${String(at)}.example): 1 email thread; your mail of ${String(1 + (at % 28))} November 2026 has had no answer from them.`;
    return { row, line, thread: `thread-${String(at + 1)}` };
  });

/** A count whose line counts `owed` and `unanswered`, listing the first `listed` of `quiet` rows. */
const countOf = (input: {
  readonly total: number;
  readonly quiet: number;
  readonly listed: number;
  readonly owed: number;
  readonly unanswered: number;
}) => {
  const rows = rowsOf(input.total);
  const item: EvidenceItem = {
    id: "rec",
    kind: "connector",
    source: recordsSource,
    text: recordsEvidenceText(
      {
        source: "mail",
        quiet: {
          owed: input.owed,
          unanswered: input.unanswered,
          first_time: 0,
          days: 7,
        },
        listed: rows.slice(0, input.listed).map(({ row }) => row),
        gone_quiet: rows.slice(0, input.quiet).map(({ row }) => row),
      },
      rows
    ).text,
  };
  return { rows, item };
};

const threadRead = (id: string, thread: string): EvidenceItem => ({
  id,
  kind: "connector",
  source: "connector_read",
  text: JSON.stringify({
    thread: { id: thread, messages: [{ from: "x@p.example" }] },
  }),
});

const saidRows = (report: WorkerReport) =>
  (report.ranking?.items ?? []).flatMap(({ row }) =>
    row === undefined ? [] : [row]
  );

/** The claims no ranking item rests on: said as sentences of their own beside the list. */
const beside = (report: WorkerReport) => {
  const used = new Set(
    (report.ranking?.items ?? []).flatMap(({ rests_on }) => rests_on)
  );
  return report.claims.filter((_, at) => !used.has(at)).map(({ text }) => text);
};

describe("the count's list, against shapes a real worker hands back (QCN43 cold check)", () => {
  it("1. a worker that ranks a quiet row past the count's ten has it in the list, never said after the more", () => {
    const { rows, item } = countOf({
      total: 20,
      quiet: 16,
      listed: 10,
      owed: 6,
      unanswered: 10,
    });
    const report = withRecordClaims(
      {
        claims: [],
        could_not_check: [],
        ranking: {
          items: [
            { row: "m1.14", reason: "", rests_on: [] },
            { row: "m1.15", reason: "", rests_on: [] },
          ],
        },
      },
      [item]
    );
    const said = saidRows(report);
    expect(said).toHaveLength(10);
    expect(said.slice(0, 2)).toEqual(["m1.14", "m1.15"]);
    // Nothing of a row said beside the list, and the names and the more are the line's sixteen.
    expect(beside(report)).toEqual([]);
    expect(said.length + (countListOf(said, [item])?.more ?? -1)).toBe(16);
    expect(rows).toHaveLength(20);
  });

  it("2. a finding citing the listed row's thread and the count itself is said under that row", () => {
    const { item } = countOf({
      total: 12,
      quiet: 12,
      listed: 10,
      owed: 7,
      unanswered: 5,
    });
    const finding =
      "Their email was a cold recruiting pitch, not a follow-up to an existing conversation.";
    const evidence = [item, threadRead("thr3", "thread-3")];
    const report = withRecordClaims(
      {
        claims: [{ text: finding, evidence: ["rec", "thr3"] }],
        could_not_check: [],
      },
      evidence
    );
    const third = report.ranking?.items.find(({ row }) => row === "m1.3");
    expect(third?.reason).toBe(finding);
    expect(beside(report)).toEqual([]);
  });

  it("3. a finding over two listed rows' threads is no one row's: it stays the worker's own", () => {
    const { item } = countOf({
      total: 12,
      quiet: 12,
      listed: 10,
      owed: 7,
      unanswered: 5,
    });
    const both = "Both threads were about the same proposal.";
    const evidence = [
      item,
      threadRead("thr1", "thread-1"),
      threadRead("thr2", "thread-2"),
    ];
    const report = withRecordClaims(
      {
        claims: [{ text: both, evidence: ["thr1", "thr2"] }],
        could_not_check: [],
      },
      evidence
    );
    expect(report.ranking?.items.every(({ reason }) => reason !== both)).toBe(
      true
    );
    expect(beside(report)).toEqual([both]);
  });

  it("4. where the worker gave the row a reason, its finding rests under the row and is never said beside the list", () => {
    const { item } = countOf({
      total: 12,
      quiet: 12,
      listed: 10,
      owed: 7,
      unanswered: 5,
    });
    const finding = "They asked twice for the signed form.";
    const evidence = [item, threadRead("thr2", "thread-2")];
    const report = withRecordClaims(
      {
        claims: [{ text: finding, evidence: ["thr2"] }],
        could_not_check: [],
        ranking: {
          items: [
            { row: "m1.2", reason: "The form is still open.", rests_on: [] },
          ],
        },
      },
      evidence
    );
    const [first] = report.ranking?.items ?? [];
    expect(first?.row).toBe("m1.2");
    expect(first?.reason).toBe("The form is still open.");
    expect(first?.rests_on.map((at) => report.claims[at]?.text)).toContain(
      finding
    );
    expect(beside(report)).toEqual([]);
  });

  it("5. fewer gone quiet than the list holds: everyone named and no more to say", () => {
    const { item } = countOf({
      total: 8,
      quiet: 3,
      listed: 3,
      owed: 2,
      unanswered: 1,
    });
    const report = withRecordClaims({ claims: [], could_not_check: [] }, [
      item,
    ]);
    const said = saidRows(report);
    expect(said).toEqual(["m1.1", "m1.2", "m1.3"]);
    expect(countListOf(said, [item])).toEqual({ more: 0 });
  });

  it("6. a ranking holding someone still in touch answers another ask: no count's list, no more", () => {
    const { item } = countOf({
      total: 14,
      quiet: 12,
      listed: 10,
      owed: 7,
      unanswered: 5,
    });
    const report = withRecordClaims(
      {
        claims: [],
        could_not_check: [],
        ranking: {
          items: [
            { row: "m1.13", reason: "", rests_on: [] },
            { row: "m1.1", reason: "", rests_on: [] },
          ],
        },
      },
      [item]
    );
    const said = saidRows(report);
    expect(said).toEqual(["m1.13", "m1.1"]);
    expect(countListOf(said, [item])).toBeUndefined();
  });

  it("7. a worker that ranks more rows gone quiet than the list holds has the rest in the more, never said after it", () => {
    const { item } = countOf({
      total: 20,
      quiet: 16,
      listed: 10,
      owed: 6,
      unanswered: 10,
    });
    const ranked = Array.from({ length: 11 }, (_, at) => ({
      row: `m1.${String(at + 3)}`,
      reason: "",
      rests_on: [],
    }));
    const report = withRecordClaims(
      {
        claims: [],
        could_not_check: [],
        rows: ["m1.15", "m1.19"],
        ranking: { items: ranked },
      },
      [item]
    );
    const said = saidRows(report);
    expect(said).toEqual(ranked.slice(0, 10).map(({ row }) => row));
    // The eleventh and a found row gone quiet are in the more; a found row still in touch is said.
    expect(beside(report)).toEqual([
      "Person 19 (p18.example): 1 email thread; your mail of 19 November 2026 has had no answer from them.",
    ]);
    expect(said.length + (countListOf(said, [item])?.more ?? -1)).toBe(16);
  });

  it("8. with a split, someone who wrote since it is neither counted nor listed as gone quiet (OWN2's Sam Ode)", () => {
    const day = 86_400_000;
    const now = Date.UTC(2026, 11, 3, 11);
    const own = "pat@home.example";
    let next = 0;
    const mail = (
      [
        // Gone quiet two months back: their word unanswered.
        ["leo@quarry.example", 101, true, "leo-1"],
        ["leo@quarry.example", 100, false, "leo-1"],
        // Still writing: their word of eight days ago unanswered, past the 7-day line.
        ["sam@birch.example", 150, true, "sam-1"],
        ["sam@birch.example", 149, false, "sam-1"],
        ["sam@birch.example", 9, true, "sam-2"],
        ["sam@birch.example", 8, false, "sam-2"],
      ] as const
    ).flatMap(([them, daysAgo, mine, thread]) => {
      next += 1;
      const message: MailMessageSummary = {
        id: `m${String(next)}`,
        threadId: thread,
        from: mine ? own : them,
        to: mine ? them : own,
        subject: "Catching up",
        date: new Date(now - daysAgo * day).toUTCString(),
        messageId: undefined,
        snippet: "",
        labels: mine ? ["SENT"] : ["INBOX"],
      };
      const row = mailRowOf(message, mine ? "sent" : "inbox");
      return row === undefined ? [] : [row];
    });
    const split = now - 60 * day;
    const quietBefore = now - 7 * day;
    const roster = rosterOf({
      mail,
      own: [own],
      liveFrom: now - 365 * day,
      quietBefore,
      split,
      group: "person",
    });
    const { listed } = listedOf(roster.rows, { most: 10, split, quietBefore });
    expect(listed.map(({ key }) => key)).toEqual(["leo@quarry.example"]);
    expect(roster.quiet.owed + roster.quiet.unanswered).toBe(1);
  });
});
