/**
 * QCN33 and QCN34's cold check (2026-12-03): the count's list is the answer to who went quiet, and
 * only to that. Asks a real person makes of the same count, with a worker that ranks what it was
 * asked: who they email most, who they met and never followed up with (a calendar count beside a
 * mail one), and two asks in one message. Made-up people only.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerReport } from "../../orchestration/report";
import { recordsEvidenceText, recordsSource } from "../evidence";
import { withRecordClaims } from "../hand-back";

const mailRows = Array.from({ length: 8 }, (_, at) => ({
  row: `m1.${String(at + 1)}`,
  line:
    at < 4
      ? `Quiet ${String(at)} (q${String(at)}.example): your mail of 2 October 2026 has had no answer from them; 2 email threads.`
      : `Busy ${String(at)} (b${String(at)}.example): 40 email threads; the last on 1 December 2026.`,
}));
// The count lists those gone quiet, m1.1 to m1.4; m1.5 to m1.8 are still in touch.
const mailRead: EvidenceItem = {
  id: "mail",
  kind: "connector",
  source: recordsSource,
  text: recordsEvidenceText(
    {
      source: "mail",
      listed: ["m1.1", "m1.2", "m1.3", "m1.4"],
      gone_quiet: ["m1.1", "m1.2", "m1.3", "m1.4"],
    },
    mailRows
  ).text,
};
const calendarRead: EvidenceItem = {
  id: "cal",
  kind: "connector",
  source: recordsSource,
  text: recordsEvidenceText({ source: "calendar", listed: [] }, [
    {
      row: "c2.1",
      line: "Nadia Roy: 3 meetings, the last on 12 November 2026; no mail since.",
    },
    {
      row: "c2.2",
      line: "Theo Park: 1 meeting on 20 November 2026; no mail since.",
    },
  ]).text,
};

const rowsOf = (report: WorkerReport) =>
  (report.ranking?.items ?? []).map(({ row, option }) => row ?? option);

describe("the count's list answers who went quiet, never another ask of the same rows (QCN33)", () => {
  it("keeps the worker's ranking of who they email most, though one of them also went quiet", () => {
    const lined = withRecordClaims(
      {
        claims: [],
        could_not_check: [],
        ranking: {
          items: [
            { row: "m1.5", reason: "The most threads.", rests_on: [] },
            { row: "m1.6", reason: "Next.", rests_on: [] },
            {
              row: "m1.2",
              reason: "Many threads, quiet lately.",
              rests_on: [],
            },
          ],
        },
      },
      [mailRead]
    );
    expect(rowsOf(lined)).toEqual(["m1.5", "m1.6", "m1.2"]);
  });

  it("keeps the meetings ranked for who they met and never followed up with, beside a mail count", () => {
    const lined = withRecordClaims(
      {
        claims: [],
        could_not_check: [],
        ranking: {
          items: [
            { row: "c2.1", reason: "Three meetings, no mail.", rests_on: [] },
            { row: "m1.3", reason: "No answer to your mail.", rests_on: [] },
            { row: "c2.2", reason: "One meeting.", rests_on: [] },
          ],
        },
      },
      [calendarRead, mailRead]
    );
    expect(rowsOf(lined)).toEqual(["c2.1", "m1.3", "c2.2"]);
  });

  it("still lists every one gone quiet where the worker ranked only quiet rows, past the list's own", () => {
    const lined = withRecordClaims(
      {
        claims: [],
        could_not_check: [],
        ranking: {
          items: [{ row: "m1.3", reason: "Longest wait.", rests_on: [] }],
        },
      },
      [mailRead]
    );
    expect(rowsOf(lined)).toEqual(["m1.3", "m1.1", "m1.2", "m1.4"]);
  });

  it("keeps a second ask's part that rests on a row the list does not hold", () => {
    const lined = withRecordClaims(
      {
        claims: [{ text: "Busy 4 sent 40 threads.", evidence: ["mail"] }],
        could_not_check: [],
        rows: ["m1.5"],
        parts: [
          {
            asked: "Who you are waiting on",
            answer: "The four below.",
            rests_on: [],
          },
          {
            asked: "How much Busy 4 writes",
            answer: "40 email threads.",
            rests_on: [0],
          },
        ],
      },
      [mailRead]
    );
    expect(rowsOf(lined)).toEqual(["m1.1", "m1.2", "m1.3", "m1.4"]);
    expect(lined.parts?.map(({ asked }) => asked)).toEqual([
      "How much Busy 4 writes",
    ]);
  });

  // The lane's real worker on the live shape (QCN42): it ranked five owed a reply under "People
  // still waiting on your reply, oldest first. Unanswered messages you sent are a separate list.",
  // and the count's list then said both kinds under that line, which was no longer true.
  it("says the worker's basis only where the list said is the worker's own", () => {
    const report: WorkerReport = {
      claims: [],
      could_not_check: [],
      ranking: {
        basis: "Oldest first; the rest are a separate list.",
        items: [
          { row: "m1.3", reason: "Oldest.", rests_on: [] },
          { row: "m1.1", reason: "Next.", rests_on: [] },
        ],
      },
    };
    expect(withRecordClaims(report, [mailRead]).ranking?.basis).toBeUndefined();
    const whole = withRecordClaims(
      {
        ...report,
        ranking: {
          basis: "Longest wait first.",
          items: ["m1.4", "m1.3", "m1.2", "m1.1"].map((row) => ({
            row,
            reason: "Waiting.",
            rests_on: [],
          })),
        },
      },
      [mailRead]
    );
    expect(whole.ranking?.basis).toBe("Longest wait first.");
  });
});
