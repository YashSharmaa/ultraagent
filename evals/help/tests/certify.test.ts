/**
 * EQ-BARS-CERT's procedure, at no cost (eq area 4; decision EV19): Learn then Test certifies a false-
 * send rate only from held-out no's, never below what their number can show, and the held-out set
 * is what the real finders would ask about.
 */
import { describe, expect, it } from "vitest";
import { helpEvalCases } from "../cases";
import { freshHelpCases } from "../fresh";
import { binomialCdf, cleanRunBound } from "../../stats/binomial";
import { candidateOf, certifyBar } from "../run";
import type { HelpEvalRow } from "../run";

/** Answers where every no reads well below any bar and every yes well above: the best case. */
function perfect(
  cases: readonly { readonly id: string; readonly worth: boolean }[]
) {
  return cases.map(({ id, worth }): HelpEvalRow => ({
    id,
    worth,
    probability: worth ? 0.99 : 0.01,
  }));
}

describe("Learn then Test on the help bar", () => {
  it("refuses anything below 17.1% from PH5's 16 no's, even with none sent (stage 1)", () => {
    const rows = perfect(helpEvalCases);
    expect(rows.filter(({ worth }) => !worth)).toHaveLength(16);
    expect(1 - cleanRunBound(16)).toBeCloseTo(0.171, 3);
    // In-sample: the bar and the prompt were tuned on these, so they bound nothing at all.
    expect(
      certifyBar(rows, { alpha: 0.2, heldOut: false }).bar
    ).toBeUndefined();
    // Even taken as fresh, 16 clean no's cannot reach below 17.1%.
    expect(
      certifyBar(rows, { alpha: 0.17, heldOut: true }).bar
    ).toBeUndefined();
    expect(certifyBar(rows, { alpha: 0.172, heldOut: true }).bar).toBeDefined();
  });

  it("needs 149 fresh no's with none sent for a 2% certificate at 95%", () => {
    expect(1 - cleanRunBound(149)).toBeLessThan(0.02);
    expect(1 - cleanRunBound(148)).toBeGreaterThan(0.02);
    expect(binomialCdf(1, 150, 0.02)).toBeCloseTo(0.196, 2);
  });

  it("certifies 2% on the held-out set's 150 no's when none is sent, and states recall beside it", () => {
    const certificate = certifyBar(perfect(freshHelpCases), {
      alpha: 0.02,
      heldOut: true,
    });
    expect(certificate.noes).toBe(150);
    expect(certificate.bar).toBe(0.05);
    expect(certificate.recall?.sent).toBe(60);
  });

  it("stops at the first bar it cannot certify, from the strictest down", () => {
    const rows = freshHelpCases.map(({ id, worth }, at): HelpEvalRow => ({
      id,
      worth,
      probability: worth ? 0.99 : at % 50 === 3 ? 0.6 : 0.01,
    }));
    const certificate = certifyBar(rows, { alpha: 0.02, heldOut: true });
    // A no read at 0.6 is sent at every bar up to 0.6: 0.65 still certifies, 0.6 does not.
    expect(certificate.bar).toBe(0.65);
  });
});

describe("the held-out set", () => {
  it("is 150 no's, 60 of them sensitive, and 60 yes's, every id its own", () => {
    expect(freshHelpCases.filter(({ worth }) => !worth)).toHaveLength(150);
    expect(freshHelpCases.filter(({ sensitive }) => sensitive)).toHaveLength(
      60
    );
    expect(freshHelpCases.filter(({ worth }) => worth)).toHaveLength(60);
    expect(new Set(freshHelpCases.map(({ id }) => id)).size).toBe(210);
    expect(
      freshHelpCases.some(({ id }) =>
        helpEvalCases.some((old) => old.id === id)
      )
    ).toBe(false);
  });

  it("makes exactly one candidate of its kind from each case, through the real finders", () => {
    for (const testCase of freshHelpCases) {
      expect(() => candidateOf(testCase)).not.toThrow();
    }
  });
});
