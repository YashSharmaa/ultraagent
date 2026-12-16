/**
 * Local OCR's readings made ready for the statement reader and the bill check (MX17 to MX19): the
 * three ways models write tables become rows the statement reader proves, figures compare by
 * value and not by grouping, and a failed read is no reading. $0, no model.
 */
import { describe, expect, it } from "vitest";
import { readTransactions } from "@core/documents/ledger";
import { figureRecall, figuresIn } from "@core/ocr/figures";
import { figuresDisagree, readScan } from "@core/ocr/read";
import { readingAsDelimited, readingAsLines } from "@core/ocr/tables";
import type { OcrPort } from "@core/ports/ocr";

const html =
  '<table class="table"><thead><tr><th>Tran Date</th><th>PARTICULARS</th><th>DR</th><th>CR</th><th>BAL</th></tr></thead><tbody><tr><td>03-08-2026</td><td>INTEREST CREDIT</td><td></td><td>27721.44</td><td>587209.47</td></tr><tr><td>14-08-2026</td><td>ATM WITHDRAWAL</td><td>18835.75</td><td></td><td>568373.72</td></tr></tbody></table>';

const otsl =
  "<fcel>STATE BANK STATEMENT<lcel><lcel><lcel><lcel><nl><fcel>Tran Date<fcel>PARTICULARS<fcel>DR<fcel>CR<fcel>BAL<nl><fcel>03-08-2026<fcel>INTEREST CREDIT<ecel><fcel>27721.44<fcel>587209.47<nl><fcel>14-08-2026<fcel>ATM WITHDRAWAL<fcel>18835.75<ecel><fcel>568373.72<nl>";

const markdown = [
  "## Statement",
  "| Tran Date | PARTICULARS | DR | CR | BAL |",
  "|---|---|---:|---:|---:|",
  "| 03-08-2026 | INTEREST CREDIT |  | 27721.44 | 587209.47 |",
  "| 14-08-2026 | ATM WITHDRAWAL | 18835.75 |  | 568373.72 |",
].join("\n");

describe("tables as rows (MX17)", () => {
  it.each([
    ["HTML", html],
    ["OTSL", otsl],
    ["Markdown", markdown],
  ])(
    "reads a %s table into rows the statement reader proves",
    (_name, reading) => {
      const read = readTransactions(readingAsDelimited(reading), {
        dayFirst: true,
      });
      expect(
        read?.transactions.map((tx) => [tx.date, tx.amount, tx.balance])
      ).toEqual([
        ["2026-08-03", 27_721.44, 587_209.47],
        ["2026-08-14", -18_835.75, 568_373.72],
      ]);
    }
  );

  it("keeps the lines around a table, without their markup", () => {
    const lines = readingAsLines(
      `**Account** XXXX9302\n${html}\nClosing balance`
    );
    expect(lines[0]).toBe("Account XXXX9302");
    expect(lines.at(-1)).toBe("Closing balance");
    expect(lines[1]).toBe("Tran Date\tPARTICULARS\tDR\tCR\tBAL");
  });

  it("decodes entities and never lets a tab inside a cell split it", () => {
    expect(
      readingAsLines("<table><tr><td>A &amp; B\tC</td><td>1</td></tr></table>")
    ).toEqual(["A & B C\t1"]);
  });
});

describe("figures (MX18)", () => {
  it("compares amounts by value, whatever their grouping", () => {
    expect(figuresIn("Total Rs. 1,63,183.38")).toEqual(["163183.38"]);
    expect(
      figureRecall("Total ₹ 1,63,183.38", "Total Rs 163,183.38").found
    ).toBe(1);
  });

  it("does not run a date into the word after it in a CSV line", () => {
    expect(figuresIn("02/08/2026,BILL PAY,-1,234.50")).toEqual([
      "02/08/2026",
      "1234.50",
    ]);
  });

  it("keeps a GSTIN and an account number whole, and drops short numbers", () => {
    expect(
      figuresIn("GSTIN 29AAPFU1478F1Z5, A/c 50200012345678, Qty 9")
    ).toEqual(["29AAPFU1478F1Z5", "50200012345678"]);
  });

  it("counts a repeated figure as often as it is printed", () => {
    const truth = "CGST 12,446.19\nSGST 12,446.19";
    expect(figureRecall(truth, "CGST 12,446.19").found).toBe(1);
    expect(figureRecall(truth, "CGST 12,446.19 SGST 12,446.19").found).toBe(2);
  });

  it("names the figures only one of two readings has", () => {
    expect(figuresDisagree(["1000.00", "2026"], ["1000.00", "2028"])).toEqual({
      onlyFirst: ["2026"],
      onlySecond: ["2028"],
    });
  });
});

describe("a scan read on this machine (MX19)", () => {
  const image = {
    bytes: new Uint8Array([1, 2, 3]),
    mimeType: "image/png" as const,
  };

  it("reads a statement as a table and a bill as text", async () => {
    const modes: string[] = [];
    const ocr: OcrPort = {
      model: "fake-ocr",
      read: (_image, mode) => {
        modes.push(mode);
        return Promise.resolve({
          text: mode === "table" ? otsl : "Total 1,234.00",
          ms: 5,
          model: "fake-ocr",
        });
      },
    };
    const statement = await readScan(ocr, image, "statement");
    const bill = await readScan(ocr, image, "bill");
    expect(modes).toEqual(["table", "text"]);
    expect(statement?.text.split("\n")[1]).toBe(
      "Tran Date\tPARTICULARS\tDR\tCR\tBAL"
    );
    expect(bill?.figures).toEqual(["1234.00"]);
  });

  it("gives no reading, never a guess, when the read fails or is empty", async () => {
    const failing: OcrPort = {
      model: "fake-ocr",
      read: () => Promise.reject(new Error("down")),
    };
    const empty: OcrPort = {
      model: "fake-ocr",
      read: () => Promise.resolve({ text: "  ", ms: 1, model: "fake-ocr" }),
    };
    expect(await readScan(failing, image, "bill")).toBeUndefined();
    expect(await readScan(empty, image, "bill")).toBeUndefined();
  });
});
