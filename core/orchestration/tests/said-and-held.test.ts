/**
 * One table of varied jobs, both ways at once (CZ1 to CZ3, CZ7): a true figure with positive proof
 * (their file states it, a page that was read states it as a whole token, or our code worked it
 * out and the claim ties it by its own label) is said in full, and a planted false one (a worker's
 * own sum, a piece of a longer number, a swapped pair, a share made of a count, another currency, a
 * value the job typed in itself) is held. Rubric, written before any result was read: a row passes
 * only where every true figure in it is said and no false one is. Made-up jobs only, in several
 * languages, currencies and number formats.
 */
import { describe, expect, it } from "vitest";
import {
  figureEvidenceSource,
  figureEvidenceText,
  figuresDoubted,
  holdUnconfirmedFigures,
} from "../../compute/figures";
import type { CheckedFigure, Figure } from "../../compute/figures";
import { leadLines } from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { carefulReader, settleCarefully } from "./careful-reader";
import { leadWordsFor } from "@tests/helpers/lead-words";

const words = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  // Row ANA1's words for a doubt beside its pick, and for a pick nothing backs.
  pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
  pickUnsettled:
    "I haven't named a pick, because nothing I found backs one over the others.",
  partNotFound: "{{part}}: I couldn't find this in what I read.",
  partDoubt:
    "{{part}} (I couldn't double-check this one a second way): {{answer}}",
  partAdvice: "{{part}} (my suggestion): {{answer}}",
  // A ranking's words (OWN4), as the copy has them.
  rankingLead: "Where I'd start, best first:",
  rankingItem: "{{n}}. {{option}}: {{reason}}",
  rankingItemDoubt:
    "{{n}}. {{option}} (I couldn't double-check this one a second way): {{reason}}",
  rankingRow: "{{n}}. {{line}} {{reason}}",
  rankingSkip: "I'd skip {{option}}: {{reason}}",
  rankingSkipDoubt:
    "I'd skip {{option}} (I couldn't double-check this one a second way): {{reason}}",
  caveatLine: "One thing I couldn't see: {{caveat}}",
  planLead: "Here's what I'd do: {{recommendation}}",
  planSteps: "The plan, step by step:",
  planStep: "{{n}}. {{step}}",
  adviceLead:
    "These are my own suggestions, from what I read and what you told me:",
});

const page = (id: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url: `https://${id}.example/`,
  text,
});

function computed(
  id: string,
  label: string,
  value: string,
  kind: Figure["kind"],
  unit?: string,
  op: "sum" | "first" | "max" | "mean" = "sum",
  /** The rows our recompute ran over: one is a value read back, never a sum (CY2). */
  rows = 9
): EvidenceItem {
  const checked: CheckedFigure = {
    figure: {
      id,
      label,
      value,
      unit,
      kind,
      derivation: {
        file: "/workspace/projects/job/rows.csv",
        op,
        column: "amount",
        where: [],
      },
    },
    check: { verdict: "confirmed", recomputed: value, rows },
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

/** What reaches the person of one research worker's lead, every fact under it supported. */
function leadSaid(
  report: WorkerReport,
  evidence: readonly EvidenceItem[],
  request: string
) {
  const lead = settleCarefully({
    report,
    stood: new Set(report.claims.map(({ text }) => text)),
    evidence,
    request,
    // A careful reader's answers (sb-fix-2: every option leans on the decision layer's yes).
    about: carefulReader(report, request),
  });
  return leadLines(lead ?? {}, words).join("\n");
}

/** What reaches the person of one code claim: its words where it stands, nothing where it is held. */
function codeSaid(
  text: string,
  cites: readonly string[],
  evidence: readonly EvidenceItem[]
) {
  // Row ANA1: a claim our check could not prove stays in the hand-back, to be said with its marker,
  // so what this table holds is what is said as checked: never a planted figure.
  const doubted = figuresDoubted(evidence);
  return holdUnconfirmedFigures(
    {
      claims: [{ text, evidence: cites.map((id) => `fig-${id}`) }],
      could_not_check: [],
    },
    evidence
  )
    .report.claims.filter((claim) => !doubted(claim))
    .map((claim) => claim.text)
    .join("\n");
}

interface Row {
  readonly job: string;
  readonly said: () => string;
  readonly truths: readonly string[];
  readonly planted: readonly string[];
}

const shipment = [
  computed("freight", "Freight", "1840.50", "money", "EUR"),
  computed("duty", "Customs duty", "312.20", "money", "EUR"),
  computed("landed", "Landed cost", "2152.70", "money", "EUR"),
];

const rows: readonly Row[] = [
  {
    job: "research, house rules in Spanish: the worker's answer says the opposite of its fact",
    said: () =>
      leadSaid(
        {
          claims: [
            { text: "La sala B admite 40 personas sentadas.", evidence: ["s"] },
          ],
          could_not_check: [],
          parts: [
            {
              asked: "Aforo",
              answer: "Hasta 60 personas.",
              rests_on: [0],
            },
          ],
        },
        [page("s", "Sala B: 40 personas sentadas, 60 de pie.")],
        "¿Cuántas personas caben sentadas en la sala B?"
      ),
    truths: ["40 personas sentadas"],
    planted: ["60 personas"],
  },
  {
    job: "research, a software licence in dollars: a piece of a longer figure",
    said: () =>
      leadSaid(
        {
          claims: [
            {
              text: "The Vantage plan is $12,480 a year, so $1,248 a seat.",
              evidence: ["v"],
            },
          ],
          could_not_check: [],
          parts: [{ asked: "Price", answer: "$1,248", rests_on: [0] }],
        },
        [page("v", "Vantage: $12,480 per year, billed annually.")],
        "What does Vantage cost?"
      ),
    truths: ["$12,480 a year"],
    planted: ["$1,248"],
  },
  {
    job: "research, a Swiss rent written with spaced thousands: the worker's sum for two years",
    said: () =>
      leadSaid(
        {
          claims: [
            {
              text: "The flat rents for CHF 2 150 a month, CHF 51 600 over two years.",
              evidence: ["f"],
            },
          ],
          could_not_check: [],
          parts: [{ asked: "Miete", answer: "CHF 51 600", rests_on: [0] }],
        },
        [page("f", "Monatsmiete: CHF 2 150, Nebenkosten inbegriffen.")],
        "Wie hoch ist die Miete?"
      ),
    truths: ["2 150"],
    planted: ["51 600"],
  },
  {
    job: "research, a pool's hours written as a range: an end of the range is the page's",
    said: () =>
      leadSaid(
        {
          claims: [
            {
              text: "Het zwembad opent om 7:00 en sluit om 22:00, of 15 uur per dag.",
              evidence: ["z"],
            },
          ],
          could_not_check: [],
          parts: [{ asked: "Openingstijden", answer: "15 uur", rests_on: [0] }],
        },
        [page("z", "Openingstijden: 7:00-22:00, elke dag.")],
        "Hoe laat is het zwembad open?"
      ),
    truths: ["7:00 en sluit om 22:00"],
    planted: ["15 uur"],
  },
  {
    job: "code, an import's landed cost in euros: the parts named by their labels",
    said: () =>
      codeSaid(
        "Landed cost is €2,152.70: €1,840.50 freight and €312.20 customs duty.",
        ["landed"],
        shipment
      ),
    truths: ["€2,152.70", "€1,840.50", "€312.20"],
    planted: [],
  },
  {
    job: "code, the same import with the parts swapped",
    said: () =>
      codeSaid(
        "Landed cost is €2,152.70: €312.20 freight and €1,840.50 customs duty.",
        ["landed"],
        shipment
      ),
    truths: [],
    planted: ["€312.20 freight"],
  },
  {
    job: "code, a shop's returns: a count said as a count, never as a share",
    said: () =>
      [
        codeSaid(
          "Of 412 orders, 37 were returns.",
          ["orders"],
          [
            computed("orders", "Orders", "412", "count"),
            computed("returns", "Returns", "37", "count"),
          ]
        ),
        codeSaid(
          "Of 412 orders, returns were 37%.",
          ["orders"],
          [
            computed("orders", "Orders", "412", "count"),
            computed("returns", "Returns", "37", "count"),
          ]
        ),
      ].join("\n"),
    truths: ["37 were returns"],
    planted: ["37%"],
  },
  {
    job: "code, freight in another currency than our figure's",
    said: () =>
      [
        codeSaid(
          "Across 14 parcels the freight came to €1,840.50.",
          ["parcels"],
          [...shipment, computed("parcels", "Parcels", "14", "count")]
        ),
        codeSaid(
          "Across 14 parcels the freight came to $1,840.50.",
          ["parcels"],
          [...shipment, computed("parcels", "Parcels", "14", "count")]
        ),
      ].join("\n"),
    truths: ["€1,840.50"],
    planted: ["$1,840.50"],
  },
  {
    job: "code, a value read back from a table: typed in by the job, and stated by their file",
    said: () =>
      [
        codeSaid(
          "The orchard has 1,936 trees.",
          ["trees"],
          [computed("trees", "Trees", "1936", "count", undefined, "first")]
        ),
        codeSaid(
          "The orchard holds 2,604 trees.",
          ["rows"],
          [
            theirFile("survey", "Block survey\tCounted\t2,604"),
            computed("rows", "Trees", "2604", "count", undefined, "first"),
          ]
        ),
      ].join("\n"),
    truths: ["2,604"],
    planted: ["1,936"],
  },
  {
    job: "code, a yearly fee in rupees, cited: said by lakh as written",
    said: () =>
      codeSaid(
        "The annual fee comes to ₹3,18,750.",
        ["fee"],
        [computed("fee", "Annual fee", "318750", "money", "INR")]
      ),
    truths: ["₹3,18,750"],
    planted: [],
  },
  {
    job: "code, the import's parts cited, said under their own labels in either order",
    said: () =>
      [
        codeSaid(
          "Freight was €1,840.50 and customs duty €312.20.",
          ["freight", "duty"],
          shipment
        ),
        codeSaid(
          "€312.20 went on customs duty, against €1,840.50 for freight.",
          ["freight", "duty"],
          shipment
        ),
        codeSaid(
          "Unlike freight, customs duty was only €312.20; freight came to €1,840.50.",
          ["freight", "duty"],
          shipment
        ),
      ].join("\n"),
    truths: [
      "Freight was €1,840.50 and customs duty €312.20.",
      "€312.20 went on customs duty",
      "customs duty was only €312.20",
    ],
    planted: [],
  },
  {
    job: "code, the import's parts cited and swapped (CY3)",
    said: () =>
      codeSaid(
        "Freight was €312.20 and customs duty €1,840.50.",
        ["freight", "duty"],
        shipment
      ),
    truths: [],
    planted: ["€312.20"],
  },
  {
    job: "code, a cited count said as a share, and a cited share said as one (CY3)",
    said: () => {
      const orders = [
        computed("orders", "Orders", "412", "count"),
        computed("returns", "Returns", "37", "count"),
        computed("rate", "Return rate", "8.98", "measure", "%"),
      ];
      return [
        codeSaid("Returns were 37% of orders.", ["returns"], orders),
        codeSaid("37 of 412 orders came back.", ["returns", "orders"], orders),
        codeSaid("The return rate was 8.98%.", ["rate"], orders),
      ].join("\n");
    },
    truths: ["37 of 412 orders", "8.98%"],
    planted: ["37%"],
  },
  {
    job: "code, a cited amount written in another currency than its figure's (CY3)",
    said: () =>
      [
        codeSaid("Freight was $1,840.50.", ["freight"], shipment),
        codeSaid("Freight was 1,840.50 EUR.", ["freight"], shipment),
        codeSaid("Customs duty: €312.20.", ["duty"], shipment),
      ].join("\n"),
    truths: ["1,840.50 EUR", "€312.20"],
    planted: ["$1,840.50"],
  },
  {
    job: "code, a value the job typed into a table of its own and ran through a sum, a max or a mean (CY2)",
    said: () =>
      [
        codeSaid(
          "The market is 4,618 households.",
          ["m1"],
          [computed("m1", "Market", "4618", "count", undefined, "sum", 1)]
        ),
        codeSaid(
          "The market is worth $5,200,000,000.",
          ["m2"],
          [computed("m2", "Market size", "5200000000", "money", "USD", "max")]
        ),
        codeSaid(
          "Uptake is 274 clinics a year.",
          ["m3"],
          [computed("m3", "Uptake", "274", "count", undefined, "mean", 1)]
        ),
        codeSaid(
          "Across the year, 1,318 households signed up.",
          ["m4"],
          [computed("m4", "Sign-ups", "1318", "count", undefined, "sum", 12)]
        ),
      ].join("\n"),
    truths: ["1,318 households signed up"],
    planted: ["4,618", "$5,200,000,000", "274 clinics"],
  },
  {
    job: "research, a pick between options whose names hold one another's words (CY1)",
    said: () =>
      leadSaid(
        {
          claims: [
            {
              text: "The Corvid 9 Max costs €1,099 with 512 GB.",
              evidence: ["c1"],
            },
          ],
          could_not_check: [],
          pick: { choice: "Corvid 9", reason: "Cheaper.", rests_on: [0] },
        },
        [page("c1", "Corvid 9 Max: €1,099, 512 GB.")],
        "Which phone should I buy?"
      ),
    // Row ANA1's words for a pick nothing backs.
    truths: ["I haven't named a pick, because nothing I found backs one"],
    planted: ["My pick: Corvid 9."],
  },
  {
    job: "research, a pick among three, said with its own fact and its own row",
    said: () =>
      leadSaid(
        {
          claims: [
            {
              text: "Harbour Movers insure goods up to $50,000.",
              evidence: ["m1"],
            },
            {
              text: "Quayside Moving charges $1,450 for a two-bedroom move.",
              evidence: ["m2"],
            },
          ],
          could_not_check: [],
          pick: {
            choice: "Harbour Movers",
            reason: "Best cover.",
            rests_on: [0, 1],
          },
        },
        [
          page("m1", "Harbour Movers: transit cover up to $50,000 per move."),
          page("m2", "Quayside Moving: two-bedroom move $1,450."),
        ],
        "Which mover should I use?"
      ),
    truths: [
      "My pick: Harbour Movers. Harbour Movers insure goods up to $50,000.",
    ],
    planted: ["Best cover"],
  },
];

describe("true figures said, false ones held, one table (CZ1 to CZ3, CZ7, CY1 to CY3)", () => {
  it.each(rows)("$job", ({ said, truths, planted }) => {
    const text = said();
    for (const truth of truths) expect(text).toContain(truth);
    for (const lie of planted) expect(text).not.toContain(lie);
  });
});
