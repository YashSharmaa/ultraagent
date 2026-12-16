/**
 * The codes a cell move and a failed verify leave on a ledger row (decisions OPH1, OPH3): a move
 * reads one way or not at all, and a verify's errors are all there or say that some are not.
 */
import { describe, expect, it } from "vitest";
import {
  cellMoveOf,
  cellMoveRule,
  verifyErrorCodes,
  verifyErrorsOf,
  verifyErrorsRule,
} from "../chain";
import { isAuditCode as isCode } from "../events";

describe("a cell move's rule", () => {
  it("reads back as the move it names, and is a code a row can hold", () => {
    const rule = cellMoveRule("us-1", "au-1", 363);
    expect(rule).toBe("cell:us-1:au-1:363");
    expect(isCode(rule)).toBe(true);
    expect(cellMoveOf(rule)).toEqual({ from: "us-1", to: "au-1", seq: 363 });
  });

  it.each([
    "cell:us-1:us-1:363",
    "cell:us-1:au-1:1",
    "cell:us-1:au-1:x",
    "cell:us:1:au-1:363",
    "anchor:us-1:65",
    "",
  ])("names no move in %j", (rule) => {
    expect(cellMoveOf(rule)).toBeUndefined();
  });
});

describe("a failed verify's errors on its row", () => {
  it("names each error once, in the order found, and never a warning", () => {
    expect(
      verifyErrorCodes([
        { code: "writer_owns_table", severity: "warning" },
        { code: "checkpoint_cell_changed", severity: "error", checkpoint: 1 },
        { code: "anchor_unavailable", severity: "error" },
        { code: "checkpoint_cell_changed", severity: "error", checkpoint: 363 },
      ])
    ).toEqual(["checkpoint_cell_changed", "anchor_unavailable"]);
  });

  it("holds them all where they fit, and says when some did not", () => {
    const two = verifyErrorsRule([
      "checkpoint_cell_changed",
      "anchor_unavailable",
    ]);
    expect(two).toBe("checkpoint_cell_changed.anchor_unavailable");
    expect(verifyErrorsOf(two)).toEqual({
      codes: ["checkpoint_cell_changed", "anchor_unavailable"],
      more: false,
    });
    const many = Array.from(
      { length: 12 },
      (_, index) => `code_number_${String(index)}`
    );
    const cut = verifyErrorsRule(many) ?? "";
    expect(cut.length).toBeLessThanOrEqual(128);
    expect(isCode(cut)).toBe(true);
    const read = verifyErrorsOf(cut);
    expect(read.more).toBe(true);
    expect(read.codes).toEqual(many.slice(0, read.codes.length));
    expect(read.codes.length).toBeGreaterThan(0);
    expect(verifyErrorsRule([])).toBeUndefined();
  });
});
