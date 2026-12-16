/**
 * QC1: a document the person gave us is a source. A code job's claim that states a number their own
 * file or their own words state, as code recorded them at the job's start (`their_file`), stands the
 * figures hold, as a number our recompute confirmed does; a number that is in neither is still held,
 * and so is one written more exactly than the source, one read only off a web page or a tool, and
 * one beside a cited figure that did not stand. A number of theirs stands only where the claim names
 * what their file says it is the number of (QZ4): an excess is never a premium, and a "1,200" is
 * never a 200. The words beside each number name that number, never another of theirs (QY2). Made-up files and words in several languages, file kinds and lengths, none of them a
 * scenario of the acceptance runs.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem, WorkerClaim } from "../../orchestration/report";
import {
  figureEvidenceSource,
  figureEvidenceText,
  figureReasonsOf,
  figuresDoubted,
  heldNumberLine,
  holdUnconfirmedFigures,
} from "../figures";
import type { CheckedFigure } from "../figures";

const theirFile = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "their_file",
  source: "their_files",
  text: `Their file, as they sent it and our reader read it into words:\n${text}`,
});

const theirWords = (text: string): EvidenceItem => ({
  id: "words",
  kind: "their_file",
  source: "their_words",
  text: `Their own words, as they wrote them to us:\n${text}`,
});

const tenancy = theirFile(
  "tenancy",
  "Mietvertrag\nKaltmiete: 1.250,00 EUR monatlich\nKaution: 3.750,00 EUR\nKündigungsfrist: 3 Monate"
);
const labReport = theirFile(
  "lab",
  "रक्त शर्करा (उपवास): १२६ mg/dL\nHbA1c: 6.1 %"
);
const offer = theirFile(
  "offer",
  "Offer of employment\nAnnual CTC: ₹18,50,000\nNotice period: 90 days\nJoining bonus: ₹1,50,000, payable after 6 months of service"
);
const manifest = theirFile(
  "manifest",
  "sku,qty,weight_kg\nA-17,340,12.5\nB-02,1200,48.75\nC-88,75,3.2"
);
const policy = theirFile(
  "policy",
  "Apólice de seguro automóvel\nPrémio anual: 620,00 EUR\nFranquia: 500,00 EUR"
);
const ledger = theirFile("ledger", "Rent; 1,200\nWater; 45\nInternet; 60");
const quote = theirFile(
  "quote",
  "Quotation for annual maintenance\nLabour: $3,900\nParts allowance: $2,185\nTotal: $6,085"
);

const confirmedMoney: EvidenceItem = (() => {
  const checked: CheckedFigure = {
    figure: {
      id: "spend",
      label: "spend",
      value: "4050.37",
      unit: "USD",
      kind: "money",
      derivation: {
        file: "/workspace/work/table.csv",
        op: "sum",
        column: "amount",
        where: [],
      },
    },
    check: { verdict: "confirmed", recomputed: "4050.37", rows: 9 },
  };
  return {
    id: "fig-spend",
    kind: "execution",
    source: figureEvidenceSource,
    text: figureEvidenceText(checked),
  };
})();

const mismatchedMoney: EvidenceItem = (() => {
  const checked: CheckedFigure = {
    figure: {
      id: "deposit",
      label: "deposit",
      value: "3750.00",
      unit: "EUR",
      kind: "money",
      derivation: {
        file: "/workspace/work/table.csv",
        op: "sum",
        column: "amount",
        where: [],
      },
    },
    check: { verdict: "mismatch", recomputed: "3570.00", rows: 2 },
  };
  return {
    id: "fig-deposit",
    kind: "execution",
    source: figureEvidenceSource,
    text: figureEvidenceText(checked),
  };
})();

const evidence: readonly EvidenceItem[] = [
  tenancy,
  labReport,
  offer,
  manifest,
  policy,
  ledger,
  quote,
  theirWords(
    "Our Lisbon office spent €12.400 on travel in March, and the team booked 4,65,000 in sales."
  ),
  confirmedMoney,
  mismatchedMoney,
  {
    id: "web",
    kind: "page",
    source: "web_fetch",
    url: "https://shop.example/plan",
    text: "Pro plan: $499 a year",
  },
  {
    id: "tool",
    kind: "tool_result",
    source: "bash",
    text: "printed: deposit 9,999.00 EUR",
  },
];

const claim = (text: string, ...cites: string[]): WorkerClaim => ({
  text,
  evidence: cites,
});

// Row ANA1: a claim whose number is not proved is no longer taken out, so what these hold is the
// proof rule itself, read through `figureReasonsOf`: such a claim is still never said as checked.
function stands(one: WorkerClaim) {
  return figureReasonsOf([one], evidence)[0] === undefined;
}

describe("their own file and words back the numbers a code job states (QC1)", () => {
  it.each([
    ["German tenancy deposit", claim("Die Kaution beträgt 3.750,00 EUR.")],
    [
      "German notice and rent",
      claim("Kaltmiete 1.250,00 EUR monatlich, Kündigungsfrist 3 Monate."),
    ],
    [
      "Devanagari lab reading, said in Hindi",
      claim("उपवास में रक्त शर्करा १२६ mg/dL थी।"),
    ],
    ["a Portuguese premium", claim("O prémio anual é de 620,00 EUR.")],
    ["a semicolon ledger's own row", claim("Rent is 1,200 a month.")],
    [
      "Indian-grouped bonus and its condition",
      claim("The joining bonus is ₹1,50,000, paid after 6 months."),
    ],
    ["notice period", claim("The notice period is 90 days.")],
    ["a manifest row", claim("Line B-02 ships 1200 units weighing 48.75 kg.")],
    [
      "a manifest row by its columns' names",
      claim("Line B-02: qty 1200, weight 48.75 kg."),
    ],
    ["their own words", claim("The Lisbon office spent €12.400 on travel.")],
    [
      "a quote's labour and parts, rounded no finer than written",
      claim("Labour is $3,900 and the parts allowance is $2,185."),
    ],
    [
      "a confirmed figure beside a number of their file",
      claim(
        "Labour is $3,900, and over the year you spent $4,050.37.",
        "fig-spend"
      ),
    ],
  ])("%s stands", (_, one) => {
    expect(stands(one)).toBe(true);
  });

  it.each([
    ["a deposit nobody wrote", claim("Die Kaution beträgt 4.000,00 EUR.")],
    [
      "a monthly pay worked out but not checked",
      claim("Your monthly pay comes to ₹1,54,167."),
    ],
    ["more exact than the quote", claim("The quote's total is $6,085.40.")],
    ["a price read only off a web page", claim("The plan costs $499 a year.")],
    [
      "a number only a command printed",
      claim("The deposit is 9,999.00 EUR.", "tool"),
    ],
    [
      "a cited figure that did not stand, though the file has the number",
      claim("The deposit is 3,750.00 EUR.", "fig-deposit"),
    ],
    [
      "a reading the lab report does not hold",
      claim("Fasting blood sugar was 162 mg/dL."),
    ],
    // What their file says a number is the number of has to be named too (QZ4).
    [
      "an excess stated as a premium",
      claim("Your annual premium is 500.00 EUR."),
    ],
    ["a part of a grouped number", claim("The late fee is $200.")],
    [
      "a part of an Indian-grouped number",
      claim("The team booked ₹65 in sales."),
    ],
    [
      "a notice period stated as another span",
      claim("Over 90 days you spent $4,050.37.", "fig-spend"),
    ],
    [
      "a reading restated in a language its label is not in",
      claim("Fasting blood sugar was 126 mg/dL."),
    ],
    // The words beside each number name it, never another of theirs in its place (QY2).
    [
      "a premium and an excess the other way round",
      claim("O prémio anual é de 500,00 EUR e a franquia de 620,00 EUR."),
    ],
    [
      "an excess said as the premium beside it, the excess named before",
      claim("Ao contrário da franquia, o prémio anual é de 500,00 EUR."),
    ],
    [
      "a manifest row's quantity and weight the other way round",
      claim("Line B-02: qty 48.75 and weight 1200 kg."),
    ],
  ])("%s is still held", (_, one) => {
    expect(stands(one)).toBe(false);
  });

  // Row ANA1: a number nothing proved is said with its marker, not taken out, so it stays in the
  // hand-back and is never said as checked; nothing is left out, so no line says one is.
  it("keeps an unproved number in the hand-back, marked as doubted, and every other claim as it was", () => {
    const claims = [
      claim("The notice period is 90 days."),
      claim("Your monthly pay comes to ₹1,54,167."),
      claim("The joining bonus is ₹1,50,000."),
    ];
    const { report, held } = holdUnconfirmedFigures(
      { claims, could_not_check: [] },
      evidence
    );
    expect(report.claims).toEqual(claims);
    expect(held).toBe(0);
    expect(report.could_not_check).not.toContain(heldNumberLine);
    const doubted = figuresDoubted(evidence);
    expect(claims.filter(doubted).map(({ text }) => text)).toEqual([
      "Your monthly pay comes to ₹1,54,167.",
    ]);
  });

  // Row ANA1: with no file of theirs, 3.750,00 is only the value our recompute worked out otherwise
  // (3.570,00), so the claim is found wrong and taken out, as it was held before.
  it("holds as before where no file or words of theirs were recorded", () => {
    const one = claim("Die Kaution beträgt 3.750,00 EUR.");
    const bare = evidence.filter((item) => item.kind !== "their_file");
    expect(figureReasonsOf([one], bare)).toEqual(["value_mismatch"]);
    const { report } = holdUnconfirmedFigures(
      { claims: [one], could_not_check: [] },
      bare
    );
    expect(report.claims).toEqual([]);
  });
});
