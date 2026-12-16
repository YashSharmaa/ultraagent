/**
 * Computed answers are said (CMA1, CMA3). A code job's claim stands on numbers with positive proof:
 * one of theirs under its label, or a figure our own code worked out in this job and our recompute
 * confirmed, matched by value across formats. Before, a claim that cited the total and also stated
 * the parts it was made of was held, and so was a claim that set a rate their file states beside a
 * share our code worked out, so the person got "One figure is left out" while the job's page showed
 * every figure. A number nothing proves is still held. And a figure said on its own reads as their
 * money is written, never under a label written as a variable (a raw label and a bare number went
 * to a person). Made-up files and figures in five currencies, none of them a scenario of the
 * acceptance runs.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerClaim } from "../../orchestration/report";
import {
  figureEvidenceSource,
  figureEvidenceText,
  figureReasonsOf,
  figureSaid,
  standingFiguresOf,
} from "../figures";
import type { CheckedFigure, Figure } from "../figures";

function figure(
  id: string,
  value: string,
  kind: Figure["kind"],
  unit?: string,
  label = id
): EvidenceItem {
  const checked: CheckedFigure = {
    figure: {
      id,
      label,
      value,
      unit,
      kind,
      // Worked out by our recompute over the job's table, never a value read back from it (CZ7:
      // "a figure that only reads one row back backs a number only where their file proves it"),
      // so a sum over the rows that make it up, never over one row the job typed (CY2).
      derivation: {
        file: "/workspace/projects/job/lines.csv",
        op: "sum",
        column: "amount",
        where: [{ column: "part", equals: id }],
      },
    },
    check: { verdict: "confirmed", recomputed: value, rows: 4 },
  };
  return {
    id: `fig-${id}`,
    kind: "execution",
    source: figureEvidenceSource,
    text: figureEvidenceText(checked),
  };
}

const theirFile = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "their_file",
  source: "their_files",
  text: `Their file, as they sent it and our reader read it into words:\n${text}`,
});

const freight = [
  theirFile(
    "shipment",
    "Shipment 44-B\nFreight: 1.840,50 EUR\nCustoms duty: 312,20 EUR\nParcels: 14"
  ),
  figure("freight", "1840.50", "money", "EUR"),
  figure("duty", "312.20", "money", "EUR"),
  figure("landed", "2152.70", "money", "EUR"),
  figure("parcels", "14", "count"),
];
const salary = [
  theirFile(
    "letter",
    "Revised compensation\nBase pay: ₹14,40,000 a year\nNew base pay: ₹15,48,000 a year"
  ),
  figure("raise", "7.5", "measure", "%"),
];

const claim = (text: string, ...cites: string[]): WorkerClaim => ({
  text,
  evidence: cites.map((id) => `fig-${id}`),
});

// Row ANA1: a claim whose number is not proved is no longer taken out, so what these hold is the
// proof rule itself, read through `figureReasonsOf`: such a claim is still never said as checked.
const held = (one: WorkerClaim, evidence: readonly EvidenceItem[]) =>
  figureReasonsOf([one], evidence).filter((reason) => reason !== undefined);

describe("a computed claim stands on what our code worked out (CMA1)", () => {
  it("states the job's other confirmed figures beside the one it cites", () => {
    expect(
      held(
        claim(
          "Landed cost is €2,152.70: €1,840.50 freight and €312.20 customs duty.",
          "landed"
        ),
        freight
      )
    ).toEqual([]);
  });

  it("sets a rate their file states beside a share our code worked out", () => {
    expect(
      held(
        claim(
          "Your raise is 7.5% on a base pay of ₹14,40,000 a year.",
          "raise"
        ),
        salary
      )
    ).toEqual([]);
  });

  it("still holds a number neither their file nor our code has", () => {
    expect(
      held(
        claim(
          "Landed cost is €2,152.70, plus €95 handling at the port.",
          "landed"
        ),
        freight
      )
      // Row ANA1: a number beside a cited value that nothing worked out is unproved, not wrong: it
      // is said with its marker, never as checked.
    ).toEqual(["unbacked_number"]);
    expect(
      held(
        claim("Your raise is 7.5%, worth ₹1,10,000 a year.", "raise"),
        salary
      )
    ).toEqual(["unconfirmed"]);
  });

  it("still holds a claim that cites no confirmed figure, whatever its value", () => {
    expect(
      held({ text: "Landed cost is €2,152.70.", evidence: [] }, freight)
    ).toEqual(["unbacked_number"]);
  });

  it("never lets a count of the job back an amount", () => {
    expect(
      held(claim("Freight €1,840.50 and insurance €14.", "freight"), freight)
      // Row ANA1: the count never backs the amount, which stays unproved and is never said as checked.
    ).toEqual(["unbacked_number"]);
  });
});

// A shipment our code worked out, with no file of theirs stating any of it.
const landed = [
  figure("freight", "1840.50", "money", "EUR", "Freight"),
  figure("duty", "312.20", "money", "EUR", "Customs duty"),
  figure("landed", "2152.70", "money", "EUR", "Landed cost"),
  figure("parcels", "14", "count", undefined, "Parcels"),
];

describe("a figure the claim does not cite is tied to its number by its own label (CZ3)", () => {
  it("holds a swapped pair, which value alone would let through", () => {
    expect(
      held(
        claim(
          "Landed cost is €2,152.70: €312.20 freight and €1,840.50 customs duty.",
          "landed"
        ),
        landed
      )
    ).toEqual(["value_mismatch"]);
    expect(
      held(
        claim(
          "Landed cost is €2,152.70, with freight at €312.20 and customs duty at €1,840.50.",
          "landed"
        ),
        landed
      )
    ).toEqual(["value_mismatch"]);
  });

  it("says the parts beside the total where each is named by its own label, either side", () => {
    expect(
      held(
        claim(
          "Landed cost is €2,152.70: €1,840.50 freight and €312.20 customs duty.",
          "landed"
        ),
        landed
      )
    ).toEqual([]);
    expect(
      held(
        claim(
          "Landed cost is €2,152.70, with freight at €1,840.50 and customs duty at €312.20.",
          "landed"
        ),
        landed
      )
    ).toEqual([]);
  });

  it("never lets a count back a share, nor an amount in another currency", () => {
    const shop = [
      figure("orders", "412", "count", undefined, "Orders"),
      figure("returns", "37", "count", undefined, "Returns"),
    ];
    expect(
      held(claim("Of 412 orders, returns were 37%.", "orders"), shop)
    ).toEqual(["value_mismatch"]);
    expect(
      held(claim("Of 412 orders, 37 were returns.", "orders"), shop)
    ).toEqual([]);
    expect(
      held(
        claim("Across 14 parcels the freight came to $1,840.50.", "parcels"),
        landed
      )
      // Row ANA1: our own figure is in euros, so the dollar amount is found wrong, not unconfirmed.
    ).toEqual(["value_mismatch"]);
    expect(
      held(
        claim("Across 14 parcels the freight came to €1,840.50.", "parcels"),
        landed
      )
    ).toEqual([]);
  });
});

/** A figure read back from one row of a table, as `first` reads it. */
function readBack(
  value: string,
  label: string,
  marks: Pick<CheckedFigure, "onOriginal" | "tableChecks"> = {}
): EvidenceItem {
  const checked: CheckedFigure = {
    figure: {
      id: "read",
      label,
      value,
      kind: "count",
      derivation: {
        file: "/workspace/projects/job/calc.csv",
        op: "first",
        column: "value",
        where: [{ column: "key", equals: "read" }],
      },
    },
    check: { verdict: "confirmed", recomputed: value, rows: 1 },
    ...marks,
  };
  return {
    id: "fig-read",
    kind: "execution",
    source: figureEvidenceSource,
    text: figureEvidenceText(checked),
  };
}

describe("a value read back from a table proves only what their file proves (CZ7)", () => {
  const households = claim("The market is 4,618 households.", "read");

  it("backs nothing where the job typed the value into a table of its own", () => {
    expect(held(households, [readBack("4618", "Market size")])).toEqual([
      "unbacked_number",
    ]);
  });

  it("stands where their file states that value, the table is theirs, or a check on it holds", () => {
    expect(
      held(households, [
        theirFile("census", "Ward census\tTotal counted\t4,618"),
        readBack("4618", "Market size"),
      ])
    ).toEqual([]);
    expect(
      held(households, [readBack("4618", "Market size", { onOriginal: true })])
    ).toEqual([]);
    // A reference their file writes as a cell of its own; never a piece of a longer number.
    const reference = claim("The order reference is 4618.", "read");
    expect(
      held(reference, [
        theirFile("order", "reference,4618\nbuyer,Ostara Mills"),
        readBack("4618", "Reference"),
      ])
    ).toEqual([]);
    expect(
      held(claim("The order covers 618 crates.", "read"), [
        theirFile("order", "Crates shipped: 4,618"),
        readBack("618", "Crates"),
      ])
    ).toEqual(["unbacked_number"]);
    expect(
      held(households, [
        readBack("4618", "Market size", {
          tableChecks: [{ check: "rows", verdict: "holds" }],
        }),
      ])
    ).toEqual([]);
  });
});

const said = (
  label: string,
  value: string,
  kind: Figure["kind"],
  unit?: string
) => figureSaid({ label, value, kind, unit });

/** A figure our recompute confirmed by one operation over a number of rows. */
function workedOut(
  op: "sum" | "mean" | "max" | "min" | "count",
  rows: number,
  value: string
): EvidenceItem {
  const checked: CheckedFigure = {
    figure: {
      id: "worked",
      label: "Market size",
      value,
      kind: "count",
      derivation: {
        file: "/workspace/projects/job/calc.csv",
        op,
        column: op === "count" ? undefined : "value",
        where: [],
      },
    },
    check: { verdict: "confirmed", recomputed: value, rows },
  };
  return {
    id: "fig-worked",
    kind: "execution",
    source: figureEvidenceSource,
    text: figureEvidenceText(checked),
  };
}

describe("a value read back by any operation proves only what their file proves (CY2)", () => {
  const households = claim("The market is 4,618 households.", "worked");

  it("backs nothing, and is not said on its own, where a sum or a mean ran over one row or a max or a min picked one", () => {
    for (const [op, rows] of [
      ["sum", 1],
      ["mean", 1],
      ["max", 6],
      ["min", 6],
    ] as const) {
      const evidence = [workedOut(op, rows, "4618")];
      expect(held(households, evidence)).toEqual(["unbacked_number"]);
      expect(standingFiguresOf(evidence).size).toBe(0);
    }
  });

  it("stands where the rows were added up, counted, or their file states the value picked", () => {
    for (const [op, rows] of [
      ["sum", 6],
      ["mean", 6],
      ["count", 1],
    ] as const) {
      expect(held(households, [workedOut(op, rows, "4618")])).toEqual([]);
    }
    expect(
      held(households, [
        theirFile("census", "Ward census\tLargest ward\t4,618"),
        workedOut("max", 6, "4618"),
      ])
    ).toEqual([]);
  });
});

describe("a figure said on its own (CMA3)", () => {
  it("is never said under a label written as a variable", () => {
    for (const label of ["q2fee", "season_total", "rentA", "r1", "c_total"]) {
      expect(said(label, "2915000", "money", "INR")).toBeUndefined();
    }
  });

  it("says a label people write with a digit or a capital in it (CZ8)", () => {
    expect(said("Q3 revenue", "1250000", "money", "USD")).toBe(
      "Q3 revenue: $1,250,000"
    );
    expect(said("CO2 saved", "18.4", "measure", "t")).toBe("CO2 saved: 18.4 t");
    expect(said("FY2025 total", "940", "count")).toBe("FY2025 total: 940");
  });

  it("writes rupees by lakh and crore, and other money by thousands with its sign", () => {
    expect(said("Rabi premium", "2915000", "money", "INR")).toBe(
      "Rabi premium: ₹29,15,000"
    );
    expect(said("premium for both seasons", "53650000", "money", "INR")).toBe(
      "Premium for both seasons: ₹5,36,50,000"
    );
    expect(said("landed cost", "2152.7", "money", "EUR")).toBe(
      "Landed cost: €2,152.70"
    );
    expect(said("Total", "13106.00", "money", "USD")).toBe("Total: $13,106");
    expect(said("Refund", "-45.00", "money", "GBP")).toBe("Refund: -£45");
    expect(said("Annual licence", "1250000", "money", "JPY")).toBe(
      "Annual licence: JPY 1,250,000"
    );
  });

  it("writes a share and a count as they are, with their unit", () => {
    expect(said("Effective rate", "4.64", "measure", "%")).toBe(
      "Effective rate: 4.64%"
    );
    expect(said("Parcels", "1400", "count")).toBe("Parcels: 1,400");
    expect(said("Distance", "42.5", "measure", "km")).toBe("Distance: 42.5 km");
  });
});
