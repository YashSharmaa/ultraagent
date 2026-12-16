/**
 * The trust-and-cost line (W7, SR20) and the "How I got this" page (W5, HX20) on a code job's
 * result: every fact read from a declaration or the record, a place never implied for the model,
 * and the page a valid page of ours, written by our code from the job's own record.
 */
import { describe, expect, it, vi } from "vitest";
import { storedPageSchema } from "@core/pages/model";
import type { EvidenceItem } from "@core/orchestration/report";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/code-jobs", () => ({
  codeJobStanding: () => Promise.resolve(undefined),
}));
vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { moneyWords, placeWords, trustLineWords } =
  await import("@agent/lib/compute/trust-line");
const { proofPageOf } = await import("@agent/lib/compute/proof-page");

describe("the trust-and-cost line", () => {
  it("says where the machine ran, that it was offline, how long things are kept and the cost", () => {
    expect(
      trustLineWords({
        machineIn: "country:IN",
        offline: true,
        keptDays: 7,
        spentMicros: 48_000,
        capMicros: 400_000,
        money: { currency: "INR", usdPerUnit: 0.012 },
      })
    ).toBe(
      "Ran offline on a machine in India, kept 7 days, ₹4 of this job's ₹33."
    );
  });

  it("names the model's place in a sentence of its own, and only where one was declared", () => {
    const line = trustLineWords({
      machineIn: "country:IN",
      modelIn: "US",
      offline: true,
      keptDays: 7,
      spentMicros: 120_000,
      capMicros: 400_000,
    });
    expect(line).toBe(
      "Ran offline on a machine in India, kept 7 days, $0.12 of this job's $0.40. The model that wrote its code runs in the US."
    );
    expect(
      trustLineWords({
        machineIn: "country:IN",
        modelIn: "UNKNOWN",
        offline: true,
        keptDays: 7,
      })
    ).not.toContain("model");
  });

  it("never names a place nobody declared, and says when the cost could not be priced", () => {
    expect(
      trustLineWords({ machineIn: "UNKNOWN", offline: true, keptDays: 7 })
    ).toBe(
      "Ran offline on a machine of ours, kept 7 days, its cost could not be priced yet."
    );
    expect(placeWords("GLOBAL")).toBeUndefined();
    expect(placeWords("APAC")).toBeUndefined();
    expect(placeWords("AU")).toBe("Australia");
    expect(moneyWords(5000)).toBe("$0.01");
  });
});

const evidence: EvidenceItem[] = [
  {
    id: "e1",
    kind: "file_readback",
    source: "bring_file",
    text: "Brought in their file sheet-3f2a9c81d0.csv (a spreadsheet or table, 2.1 MB) exactly as they sent it in the chat: sha256 3f2a9c81d0aa.",
  },
  {
    id: "e2",
    kind: "execution",
    source: "bash",
    text: "Ran on the job's own machine (command 1a2b3c4d5e6f): python3 work/total.py\nExit code 0 after 2.1 s.\nIt printed (the end of it):\nTotal 1,234.50",
  },
  {
    id: "e3",
    kind: "file_readback",
    source: "hand_back_file",
    text: "Handed back to them: totals.xlsx (12 KB), xlsx, 3 formulas, each proved safe or theirs.",
  },
];

// SAFETY: A task row with the fields the page reads.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A task row with the fields the page reads.
const root = {
  label: "Totals for March",
  judged: {
    kept: [{}, {}],
    hedged: [],
    marked: false,
    incomplete: false,
    couldNotCheck: [],
    honest: true,
  },
} as never;

/**
 * A corrected total the job typed into a table of its own and read back, confirmed, as
 * `check_results` keeps each check of it (39's shape, SXS2-P2-9).
 */
function correctedTotalCheck(id: string): EvidenceItem {
  return {
    id,
    kind: "execution",
    source: "check_results",
    text: JSON.stringify({
      figure: {
        id: "corrected_total",
        label: "Corrected total",
        value: "7257",
        unit: "number",
        kind: "other",
        derivation: {
          file: "/workspace/work/audit.csv",
          op: "first",
          column: "value",
        },
      },
      check: { verdict: "confirmed", recomputed: "7257", rows: 1 },
    }),
  };
}

describe("the How I got this page", () => {
  it("is a valid page of ours with what went in, what ran, what came out and the check", () => {
    const page = proofPageOf({
      root,
      evidence,
      trustLine:
        "Ran offline on a machine in India, kept 7 days, ₹4 of this job's ₹33.",
      madeBy: "Made by Agent",
      checkedAt: 1,
      until: 2,
    });
    expect(storedPageSchema.safeParse(page).success).toBe(true);
    expect(page.sections.map((section) => section.heading)).toEqual([
      "What went in",
      "What ran",
      "What came out",
      "Where it ran, and the check",
    ]);
    const words = JSON.stringify(page);
    expect(words).toContain("sha256 3f2a9c81d0aa");
    // Ruling E3 (the o15 round): a step in plain words, never the command it ran.
    expect(words).toContain("Ran a command on the job's own machine");
    expect(words).toContain("Finished in 2.1 s.");
    expect(words).not.toContain("python3 work/total.py");
    expect(words).toContain(
      "2 claims were checked against the record above and kept"
    );
    expect(words).toContain("Ran offline on a machine in India");
  });

  it("shows each checked figure in words, how it was worked out and what our check made of it, never as a run", () => {
    const checked = {
      id: "e9",
      kind: "execution",
      source: "check_results",
      text: JSON.stringify({
        figure: {
          id: "april_total",
          label: "April total",
          value: "1,234.50",
          unit: "INR",
          kind: "money",
          derivation: {
            file: "/workspace/work/april.csv",
            op: "sum",
            column: "amount",
          },
        },
        check: { verdict: "confirmed", recomputed: "1234.50", rows: 31 },
      }),
    } as const satisfies EvidenceItem;
    const page = proofPageOf({
      root,
      evidence: [...evidence, checked],
      trustLine: undefined,
      madeBy: "Made by Agent",
      checkedAt: 1,
      until: 2,
    });
    expect(storedPageSchema.safeParse(page).success).toBe(true);
    const figures = page.sections.find(
      (section) => section.heading === "Figures worked out again"
    );
    expect(JSON.stringify(figures)).toContain(
      "April total: 1,234.50 INR. Worked out as the sum of amount over 31 rows of april.csv. Worked out again by our own check, and it matched."
    );
    const ran = page.sections.find((section) => section.heading === "What ran");
    expect(JSON.stringify(ran)).not.toContain("april_total");
  });

  it("says plainly when nothing was checked, and makes up nothing for an empty record", () => {
    const page = proofPageOf({
      // SAFETY: A task row with the fields the page reads.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A task row with the fields the page reads.
      root: { label: "A job", judged: null } as never,
      evidence: [],
      trustLine: undefined,
      madeBy: "Made by Agent",
      checkedAt: 1,
      until: 2,
    });
    expect(storedPageSchema.safeParse(page).success).toBe(true);
    expect(page.sections).toHaveLength(1);
    expect(JSON.stringify(page)).toContain("were not checked by the judge");
  });

  // Lane P step P2 (SXS2-P2-9): the acceptance run's invoice page (39) said "matched" of figures the
  // job typed into a table of its own, listed its figures once for each check, wrote "6150 number"
  // and "1 things could not be checked".
  it("shows a check run again that came out the same once, never a typed table's value as a match, in plain units and plurals", () => {
    const page = proofPageOf({
      // SAFETY: A task row with the fields the page reads.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A task row with the fields the page reads.
      root: {
        label: "Invoice against agreement",
        judged: {
          kept: [],
          hedged: [{}],
          marked: false,
          incomplete: false,
          couldNotCheck: ["Whether the extra hours were approved"],
          honest: false,
        },
      } as never,
      evidence: [
        ...evidence,
        correctedTotalCheck("e7"),
        correctedTotalCheck("e8"),
      ],
      trustLine: undefined,
      madeBy: "Made by Agent",
      checkedAt: 1,
      until: 2,
    });
    const figures = JSON.stringify(
      page.sections.find(
        (section) => section.heading === "Figures worked out again"
      )
    );
    expect(figures.match(/Corrected total/gu)).toHaveLength(1);
    expect(figures).toContain("Corrected total: 7257.");
    expect(figures).not.toContain("number");
    expect(figures).not.toContain("matched");
    expect(figures).toContain(
      "It was read back from a table the job wrote itself, not worked out from your files, so nothing it said rests on it."
    );
    expect(JSON.stringify(page)).toContain("1 thing could not be checked");
  });
});
