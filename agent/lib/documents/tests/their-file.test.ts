/**
 * Their export read back from what the model was given, as `documentContext` framed it, and whether
 * only its start was given (decision HX26). Made up.
 */
import { describe, expect, it } from "vitest";
import { documentContext } from "@core/media/notes";
import { noExportNote, theirTransactionsFile } from "../their-file";

const csv = [
  "Date,Description,Amount",
  "2026-03-01,Office rent,-1500.00",
  "2026-03-04,Canva,-12.99",
  "2026-03-14,Bluebird Printing Co,-123.45",
].join("\n");

/** What the model was sent: one message from them, with their file framed in it. */
function sentWith(text: string, truncated: boolean) {
  return [
    {
      role: "user" as const,
      content: [
        { type: "text" as const, text: "here's march" },
        {
          type: "text" as const,
          text: documentContext({
            kind: "text",
            name: "march.csv",
            text,
            truncated,
          }),
        },
      ],
    },
  ];
}

describe("their export, read back from what the model was given", () => {
  it("is read whole when the model was given it whole", () => {
    const theirs = theirTransactionsFile(sentWith(csv, false));
    expect(theirs?.read.cut).toBe(false);
    expect(theirs?.read.transactions).toHaveLength(3);
  });

  it("is read as only its start when that is all the model was given, and its last row is left out", () => {
    const start = csv.slice(0, csv.indexOf("-123.45") + 3);
    const theirs = theirTransactionsFile(sentWith(start, true));
    expect(theirs?.read.cut).toBe(true);
    expect(theirs?.read.transactions.map((tx) => tx.payee)).toEqual([
      "Office rent",
      "Canva",
    ]);
  });

  it("is not taken for cut because their own words say what our note says", () => {
    const echoed = `${csv}\nOnly the start of it is below. The rest was not delivered to you: if it matters, say you only read the start.`;
    const theirs = theirTransactionsFile(sentWith(echoed, false));
    expect(theirs?.read.cut).toBe(false);
  });

  it("reads their dates in their market's order when no row shows it", () => {
    const early =
      "Date,Description,Amount\n03/08/2026,Rent,-1500.00\n05/08/2026,Tea,-40.00";
    expect(
      theirTransactionsFile(sentWith(early, false), { dayFirst: true })?.read
        .transactions[0]?.date
    ).toBe("2026-08-03");
    expect(
      theirTransactionsFile(sentWith(early, false), { dayFirst: false })?.read
        .transactions[0]?.date
    ).toBe("2026-03-08");
  });

  it("says a table that would not read is there, rather than asking for it again", () => {
    const table = "Item,Qty,Note\nchairs,4,blue\ntables,2,oak";
    expect(theirTransactionsFile(sentWith(table, false))).toBeUndefined();
    expect(noExportNote(sentWith(table, false))).toMatch(
      /^Their file is in this conversation, but it did not read as a bank or card export/u
    );
    expect(noExportNote([])).toBe(
      "No bank or card export they sent is in this conversation any more. Ask them to send it again."
    );
  });
});
