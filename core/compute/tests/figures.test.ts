import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerReport } from "../../orchestration/report";
import {
  checkedFiguresOf,
  figureEvidenceSource,
  figureEvidenceText,
  figureReasonsOf,
  figuresDoubted,
  heldNumberLine,
  holdUnconfirmedFigures,
  proofLinesOf,
  numberText,
  readDecimal,
  readTable,
  recomputeFigure,
  resultsFileSchema,
  writeDecimal,
} from "../figures";
import type { CheckedFigure, Figure } from "../figures";

const statement = [
  "date,description,amount,type,month",
  '2026-04-01,"Rent, April","₹25,000.00",debit,2026-04',
  '2026-04-03,Groceries,"1,234.50 Dr",debit,2026-04',
  '2026-04-05,Salary,"₹1,23,456.00",credit,2026-04',
  '2026-05-01,Rent,"25,000.00",debit,2026-05',
  "2026-05-09,Refund,(120.25),debit,2026-05",
].join("\n");

const table = { text: statement, bytes: statement.length };

function money(
  value: string,
  derivation: Figure["derivation"],
  extra: Partial<Figure> = {}
): Figure {
  return {
    id: "april-debits",
    label: "Money out in April",
    value,
    unit: "INR",
    kind: "money",
    derivation,
    ...extra,
  };
}

describe("an amount as a person's file writes it", () => {
  it("is read exactly, whatever its marks and grouping", () => {
    expect(writeDecimal(readDecimal("₹1,23,456.00")?.scaled ?? 0n, 2)).toBe(
      "123456.00"
    );
    expect(writeDecimal(readDecimal("$1,234.50")?.scaled ?? 0n, 2)).toBe(
      "1234.50"
    );
    expect(writeDecimal(readDecimal("1,234.50 Dr")?.scaled ?? 0n, 2)).toBe(
      "-1234.50"
    );
    expect(writeDecimal(readDecimal("(45.00)")?.scaled ?? 0n, 2)).toBe(
      "-45.00"
    );
    expect(writeDecimal(readDecimal("INR 500")?.scaled ?? 0n, 0)).toBe("500");
    expect(writeDecimal(readDecimal("Rs. 75.5")?.scaled ?? 0n, 1)).toBe("75.5");
  });

  it("reads a float's tail at the sixth place, so a sum code printed is the sum", () => {
    // 48210.15 + 0.1 in floats is 48210.250000000004.
    expect(numberText(48_210.15 + 0.1)).toBe("48210.25");
    expect(numberText(0.1 + 0.2)).toBe("0.3");
    // Too large to write without an exponent: no figure, so a money one is held.
    expect(readDecimal(numberText(1e21))).toBeUndefined();
    expect(
      resultsFileSchema.parse({
        figures: [{ id: "a", label: "A sum", value: 0.1 + 0.2, kind: "count" }],
      }).figures[0]?.value
    ).toBe("0.3");
  });

  it("is no amount when it is words, a decimal comma or two numbers", () => {
    for (const text of ["twelve", "1.234,50", "12 34", "", "1e5x", "1,2"]) {
      expect(readDecimal(text)).toBeUndefined();
    }
  });
});

describe("a table", () => {
  it("keeps a quoted comma and a doubled quote inside one field", () => {
    const parsed = readTable('a,b\n"x, y","say ""hi"""\n');
    expect(parsed).toEqual({
      header: ["a", "b"],
      rows: [["x, y", 'say "hi"']],
    });
  });

  it("is not a table when a quote never closes", () => {
    expect(readTable('a,b\n"open,1\n')).toEqual({ unread: "table_unreadable" });
  });
});

/** Every debit row's figure, by one operation. */
function debits(
  op: "count" | "mean" | "first" | "last" | "max",
  column?: string
) {
  return {
    file: "/workspace/out/statement.csv",
    op,
    column,
    where: [{ column: "type", in: ["debit"] }],
  };
}

describe("a figure worked out again by our own code (HX20)", () => {
  it("is confirmed when it comes out the same, with the rows it counted", () => {
    expect(
      recomputeFigure(
        money("23765.50", {
          file: "/workspace/out/statement.csv",
          op: "sum",
          column: "amount",
          where: [
            { column: "month", equals: "2026-04" },
            { column: "type", equals: "debit" },
          ],
        }),
        table
      )
    ).toEqual({ verdict: "confirmed", recomputed: "23765.50", rows: 2 });
  });

  it("catches a planted off-by-one before the number reaches anyone", () => {
    const verdict = recomputeFigure(
      money("23766.50", {
        file: "/workspace/out/statement.csv",
        op: "sum",
        column: "amount",
        where: [
          { column: "month", equals: "2026-04" },
          { column: "type", equals: "debit" },
        ],
      }),
      table
    );
    expect(verdict).toEqual({
      verdict: "mismatch",
      recomputed: "23765.50",
      rows: 2,
    });
  });

  it("counts, averages and takes the first and last of what matches", () => {
    expect(
      recomputeFigure(
        money("4", debits("count"), { kind: "count", unit: undefined }),
        table
      ).verdict
    ).toBe("confirmed");
    expect(
      recomputeFigure(money("25000.00", debits("first", "amount")), table)
    ).toMatchObject({ verdict: "confirmed" });
    expect(
      recomputeFigure(money("-120.25", debits("last", "amount")), table)
    ).toMatchObject({ verdict: "confirmed" });
    expect(
      recomputeFigure(money("25000", debits("max", "amount")), table)
    ).toMatchObject({ verdict: "confirmed", recomputed: "25000.00" });
    expect(
      recomputeFigure(money("12161.31", debits("mean", "amount")), table)
    ).toMatchObject({ verdict: "confirmed", recomputed: "12161.31" });
  });

  it("is unchecked, with a code, when it cannot be worked out again", () => {
    const plain = money("1", undefined);
    expect(recomputeFigure(plain, table)).toEqual({
      verdict: "unchecked",
      reason: "no_derivation",
    });
    const missing = money("1", {
      file: "/workspace/out/statement.csv",
      op: "sum",
      column: "total",
      where: [],
    });
    expect(recomputeFigure(missing, table)).toEqual({
      verdict: "unchecked",
      reason: "column_missing",
    });
    expect(
      recomputeFigure(
        money("1", {
          file: "/workspace/out/x.csv",
          op: "sum",
          column: "description",
          where: [],
        }),
        table
      )
    ).toEqual({ verdict: "unchecked", reason: "value_unreadable" });
    expect(
      recomputeFigure(money("1", missing.derivation), {
        text: statement,
        bytes: 9e9,
      })
    ).toEqual({ verdict: "unchecked", reason: "table_too_large" });
    expect(recomputeFigure(money("1", missing.derivation), undefined)).toEqual({
      verdict: "unchecked",
      reason: "table_unreadable",
    });
  });

  it("never reads a table from outside the workspace", () => {
    expect(
      resultsFileSchema.safeParse({
        figures: [
          money("1", {
            file: "/workspace/../etc/passwd",
            op: "count",
            where: [],
          }),
        ],
      }).success
    ).toBe(false);
  });
});

function evidenceOf(id: string, checked: CheckedFigure): EvidenceItem {
  return {
    id,
    kind: "execution",
    source: figureEvidenceSource,
    text: figureEvidenceText(checked),
  };
}

const april = money("23765.50", {
  file: "/workspace/out/statement.csv",
  op: "sum",
  column: "amount",
  where: [{ column: "month", equals: "2026-04" }],
});

const confirmed = evidenceOf("ea1", {
  figure: april,
  check: { verdict: "confirmed", recomputed: "23765.50", rows: 2 },
});
const wrong = evidenceOf("ea2", {
  figure: { ...april, id: "may", label: "Money out in May" },
  check: { verdict: "mismatch", recomputed: "24879.75", rows: 2 },
});
const unchecked = evidenceOf("ea3", {
  figure: {
    ...april,
    id: "dose",
    kind: "health",
    unit: "mg",
    label: "Daily dose",
  },
  check: { verdict: "unchecked", reason: "no_derivation" },
});
const rowCount = evidenceOf("ea4", {
  figure: {
    ...april,
    id: "rows",
    kind: "count",
    unit: undefined,
    label: "Rows",
  },
  check: { verdict: "unchecked", reason: "no_derivation" },
});

function report(claims: WorkerReport["claims"]): WorkerReport {
  return { claims, could_not_check: [] };
}

describe("a code job's hand-back, held to the recompute", () => {
  const evidence = [confirmed, wrong, unchecked, rowCount];

  it("keeps a claim a confirmed figure backs", () => {
    const kept = holdUnconfirmedFigures(
      report([{ text: "You spent ₹23,765.50 in April.", evidence: ["ea1"] }]),
      evidence
    );
    expect(kept.held).toBe(0);
    expect(kept.report.claims).toHaveLength(1);
  });

  // Row ANA1: only what our check found wrong is taken out; a number nothing worked out again stays
  // in the hand-back, never said as checked (`figuresDoubted`), so it is said with its marker.
  it("takes out a claim whose figure came out different, and keeps a health number nobody checked as doubted", () => {
    const claims = [
      { text: "You spent ₹24,879.75 in May.", evidence: ["ea2"] },
      { text: "Your daily dose comes to 40 mg.", evidence: ["ea3"] },
      { text: "The file has 9 sheets.", evidence: ["ea4"] },
    ];
    expect(figureReasonsOf(claims, evidence)).toEqual([
      "value_mismatch",
      "unconfirmed",
      undefined,
    ]);
    const held = holdUnconfirmedFigures(report(claims), evidence);
    expect(held.held).toBe(1);
    expect(held.reasons).toEqual(["value_mismatch"]);
    expect(held.report.claims.map(({ text }) => text)).toEqual([
      "Your daily dose comes to 40 mg.",
      "The file has 9 sheets.",
    ]);
    expect(held.report.could_not_check).toEqual([heldNumberLine]);
    expect(held.report.claims.filter(figuresDoubted(evidence))).toEqual([
      claims[1],
    ]);
  });

  // Until CH-NUMERAL-CITED (decision CJ2) an unchecked count backed any number a claim wrote, so
  // "The file has 412 rows." stood on a count nobody worked out again. A number now stands only on
  // a confirmed figure, so that claim is not proved; since ANA1 it is said with its marker.
  it("never proves a number that only an unchecked count backs", () => {
    const one = { text: "The file has 412 rows.", evidence: ["ea4"] };
    expect(figureReasonsOf([one], evidence)).toEqual(["unbacked_number"]);
    expect(holdUnconfirmedFigures(report([one]), evidence).held).toBe(0);
    expect(figuresDoubted(evidence)(one)).toBe(true);
  });

  it("never proves an amount stated with no confirmed money figure behind it, however it is cited", () => {
    const claims = [
      { text: "Rent was Rs. 25,000 both months.", evidence: ["ea4"] },
      { text: "The balance is 1,200 USD.", evidence: [] },
      { text: "Groceries came to 1,234.50 rupees.", evidence: ["e-bash"] },
    ];
    expect(
      figureReasonsOf(claims, evidence).every((reason) => reason !== undefined)
    ).toBe(true);
    expect(claims.every(figuresDoubted(evidence))).toBe(true);
  });

  it("takes out a number that is the value of a figure our recompute worked out otherwise, cited or not", () => {
    const off = evidenceOf("ea5", {
      figure: {
        ...april,
        id: "june",
        label: "Money out in June",
        value: "31002.40",
      },
      check: { verdict: "mismatch", recomputed: "30120.40", rows: 3 },
    });
    const one = { text: "June's spending was ₹31,002.40.", evidence: [] };
    expect(figureReasonsOf([one], [off])).toEqual(["value_mismatch"]);
    expect(holdUnconfirmedFigures(report([one]), [off]).report.claims).toEqual(
      []
    );
  });

  it("reads only the evidence the recompute itself wrote as a checked figure", () => {
    const forged: EvidenceItem = {
      ...confirmed,
      id: "ea9",
      source: "bash",
    };
    expect(checkedFiguresOf([forged]).size).toBe(0);
    const one = { text: "You spent ₹23,765.50 in April.", evidence: ["ea9"] };
    expect(figureReasonsOf([one], [forged])[0]).toBeDefined();
    expect(figuresDoubted([forged])(one)).toBe(true);
  });
});

describe("the proof page's lines", () => {
  it("come from the record alone, in fixed words", () => {
    expect(proofLinesOf([confirmed, unchecked])).toEqual([
      {
        label: "Money out in April",
        value: "23765.50",
        unit: "INR",
        kind: "money",
        verdict: "confirmed",
        how: "the sum of amount over 2 rows of statement.csv",
        recomputed: "23765.50",
        tableSha256: undefined,
      },
      {
        label: "Daily dose",
        value: "23765.50",
        unit: "mg",
        kind: "health",
        verdict: "unchecked",
        how: "the sum of amount of statement.csv",
        recomputed: undefined,
        tableSha256: undefined,
      },
    ]);
  });
});
