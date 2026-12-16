import { describe, expect, it } from "vitest";
import { figureEvidenceSource } from "../../compute/figures";
import { figuresLeftOutOf } from "../fan-in";

/** One checked figure as a code job's evidence, under its own evidence id. */
function checked(
  evidenceId: string,
  figureId: string,
  label: string,
  verdict: "confirmed" | "mismatch"
) {
  return {
    id: evidenceId,
    kind: "execution" as const,
    source: figureEvidenceSource,
    text: JSON.stringify({
      figure: {
        id: figureId,
        label,
        value: "840.50",
        unit: "EUR",
        kind: "money",
        derivation: {
          file: "/workspace/in/ledger.xlsx",
          op: "sum",
          column: "betrag",
          where: [],
        },
      },
      check: {
        verdict,
        recomputed: verdict === "confirmed" ? "840.50" : "812.00",
        rows: 18,
      },
    }),
  };
}

/** A rows check on a job's tables, as our code wrote it. */
function rows(evidenceId: string, verdict: "holds" | "breaks") {
  return {
    id: evidenceId,
    kind: "execution" as const,
    source: figureEvidenceSource,
    text: JSON.stringify({
      tableCheck: {
        check: "rows",
        read: { file: "/workspace/in/ledger.xlsx", where: [] },
        kept: { file: "/workspace/out/ledger.csv", where: [] },
      },
      outcome: { check: "rows", verdict, rows: 18 },
    }),
  };
}

describe("what a code job left out, settled with the figures that are said (MG2)", () => {
  it("a figure fixed and checked again stands on its last check: it is not named as left out", () => {
    const left = figuresLeftOutOf([
      checked("e1", "f-heat", "Heating costs", "mismatch"),
      checked("e2", "f-heat", "Heating costs", "confirmed"),
      rows("e3", "holds"),
    ]);
    expect(left.labels).toEqual([]);
    expect(left.rowsProven).toBe(true);
  });

  it("a figure that failed after it once stood is named, on its last check", () => {
    const left = figuresLeftOutOf([
      checked("e1", "f-heat", "Heating costs", "confirmed"),
      checked("e2", "f-heat", "Heating costs", "mismatch"),
    ]);
    expect(left.labels).toEqual(["Heating costs"]);
    expect(left.rowsProven).toBe(false);
  });

  it("a label another figure stands under is never named as left out beside it", () => {
    const left = figuresLeftOutOf([
      checked("e1", "f-a", "Nebenkosten", "confirmed"),
      checked("e2", "f-b", "Nebenkosten", "mismatch"),
      checked("e3", "f-c", "Water", "mismatch"),
    ]);
    expect(left.labels).toEqual(["Water"]);
  });

  it("a table that broke and holds on its check again proves the rows; one that breaks last does not", () => {
    expect(
      figuresLeftOutOf([rows("e1", "breaks"), rows("e2", "holds")]).rowsProven
    ).toBe(true);
    expect(
      figuresLeftOutOf([rows("e1", "holds"), rows("e2", "breaks")]).rowsProven
    ).toBe(false);
  });
});
