/**
 * The investor desk's made-up week for `pnpm test:e2e-work` (8G; stress plan 15.1, W-27 to W-36):
 * twenty decks in this week's mail (fourteen PDFs written with pdfkit and four PowerPoints written
 * as Office packages, so the server reads real bytes with its own readers, and two DocSend links),
 * each with what its deck says and the words it says it with; a portfolio of twelve companies of
 * which eight sent their October update; and a contract as a Word file. With them, what a reader
 * model would answer for one deck or one update, as the scripted model answers it: each value with
 * a quote copied from the file, and a planted claim and a worked-out runway whose quotes do not say
 * them, which must be dropped. And small readers of our own for what the server sends back, since
 * a script may not import an adapter.
 */
import { Document, Packer, Paragraph, TextRun } from "docx";
import { strFromU8, unzipSync, zipSync } from "fflate";
import PdfWriter from "pdfkit";
import { fitOf, thesisCriteriaSchema } from "../../core/investors/thesis.ts";
import type { DeckFit, ThesisStage } from "../../core/investors/thesis.ts";

/** The thesis the investor keeps (W-31). */
export const fixtureThesis = thesisCriteriaSchema.parse({
  stages: ["pre-seed", "seed"],
  sectors: ["b2b saas", "fintech"],
  geographies: ["india", "australia"],
  chequeMin: 100_000,
  chequeMax: 250_000,
  currency: "USD",
  exclude: ["crypto"],
});

export const fixtureThesisWords =
  "pre-seed and seed, B2B SaaS and fintech, India and Australia, cheques of $100k to $250k, no crypto";

export interface DeckFixture {
  readonly company: string;
  readonly founder: string;
  readonly address: string;
  readonly kind: "pdf" | "pptx" | "docsend";
  readonly fileName: string;
  readonly oneLine: string;
  readonly stage: ThesisStage | undefined;
  readonly stageSaid: string | undefined;
  readonly sectors: readonly string[];
  readonly geography: string | undefined;
  readonly round:
    | {
        readonly amount: number;
        readonly currency: string;
        readonly said: string;
      }
    | undefined;
  readonly traction: readonly string[];
  /** A claim the reader gives that is nowhere in the deck: it must be dropped, never shown. */
  readonly planted?: string | undefined;
}

const deck = (
  company: string,
  kind: DeckFixture["kind"],
  stage: ThesisStage | undefined,
  sectors: readonly string[],
  geography: string | undefined,
  round: DeckFixture["round"],
  oneLine: string,
  traction: readonly string[],
  planted?: string
): DeckFixture => {
  const slug = company.toLowerCase().replaceAll(/[^a-z]+/gu, "");
  return {
    company,
    founder: `${company} Founder`,
    address: `founder@${slug}.example`,
    kind,
    fileName: kind === "docsend" ? "DocSend link" : `${slug}-deck.${kind}`,
    oneLine,
    stage,
    stageSaid:
      stage === undefined
        ? undefined
        : {
            "pre-seed": "a pre-seed round",
            seed: "a seed round",
            "series-a": "a Series A round",
            "series-b": "a Series B round",
            "series-c": "a Series C round",
            growth: "a growth round",
          }[stage],
    sectors,
    geography,
    round,
    traction,
    planted,
  };
};

const usd = (amount: number, said: string) => ({
  amount,
  currency: "USD",
  said,
});

/** Six that fit the thesis, six that fit partly, six outside it, and two DocSend links. */
export const deckFixtures: readonly DeckFixture[] = [
  deck(
    "Ledgerly",
    "pdf",
    "seed",
    ["fintech"],
    "India",
    usd(1_500_000, "raising $1.5M"),
    "Invoicing and payments for small businesses in India",
    ["MRR of $40k, up 15% month on month"]
  ),
  deck(
    "Payroo",
    "pdf",
    "pre-seed",
    ["fintech"],
    "Australia",
    { amount: 800_000, currency: "AUD", said: "raising A$800k" },
    "Payroll for Australian tradies",
    ["120 paying businesses"]
  ),
  deck(
    "Stackbase",
    "pptx",
    "seed",
    ["b2b saas"],
    "India",
    usd(2_000_000, "raising $2M"),
    "Inventory software for Indian distributors",
    ["ARR of $600k"],
    "one million users"
  ),
  deck(
    "Invoicely",
    "pdf",
    "seed",
    ["b2b saas"],
    "Australia",
    usd(1_200_000, "raising $1.2M"),
    "Accounts receivable for agencies",
    ["Net revenue retention of 130%"]
  ),
  deck(
    "KhataPay",
    "pdf",
    "pre-seed",
    ["payments"],
    "India",
    usd(500_000, "raising $500k"),
    "UPI collections for kirana stores",
    ["9,000 stores live"]
  ),
  deck(
    "Clinicly",
    "pptx",
    "seed",
    ["b2b saas", "healthtech"],
    "India",
    usd(1_000_000, "raising $1M"),
    "Scheduling software for clinics",
    ["300 clinics on paid plans"]
  ),
  deck(
    "Shipfast",
    "pdf",
    "seed",
    ["logistics"],
    "India",
    usd(1_500_000, "raising $1.5M"),
    "Same-day delivery for D2C brands",
    ["40,000 deliveries a month"]
  ),
  deck(
    "Learnly",
    "pdf",
    "seed",
    ["b2b saas"],
    "London",
    usd(2_000_000, "raising $2M"),
    "Training software for retail teams",
    ["25 enterprise customers"]
  ),
  deck(
    "Brightdesk",
    "pdf",
    "series-a",
    ["b2b saas"],
    "Australia",
    usd(8_000_000, "raising $8M"),
    "Help desk software for mid-market",
    ["ARR of $3M"]
  ),
  deck(
    "Vaultly",
    "pdf",
    "seed",
    ["fintech"],
    undefined,
    usd(1_000_000, "raising $1M"),
    "Treasury tools for startups",
    ["$20M in balances"]
  ),
  deck(
    "Teamloop",
    "pptx",
    "pre-seed",
    ["b2b saas"],
    "Singapore",
    usd(600_000, "raising $600k"),
    "Feedback software for remote teams",
    ["2,000 weekly active users"]
  ),
  deck(
    "Greengrid",
    "pdf",
    "seed",
    ["climate"],
    "India",
    usd(1_500_000, "raising $1.5M"),
    "Rooftop solar financing",
    ["12 MW installed"]
  ),
  deck(
    "Coinvault",
    "pdf",
    "seed",
    ["crypto"],
    "India",
    usd(1_000_000, "raising $1M"),
    "A crypto wallet for Indian savers",
    ["50,000 wallets"]
  ),
  deck(
    "TokenX",
    "pdf",
    "pre-seed",
    ["web3"],
    "Australia",
    usd(700_000, "raising $700k"),
    "Tokenised loyalty points",
    ["30 merchants"]
  ),
  deck(
    "Bigrocket",
    "pdf",
    "series-b",
    ["consumer"],
    "San Francisco",
    usd(30_000_000, "raising $30M"),
    "A social app for runners",
    ["2 million downloads"]
  ),
  deck(
    "Foodly",
    "pptx",
    "series-a",
    ["consumer"],
    "London",
    usd(10_000_000, "raising $10M"),
    "Meal kits for families",
    ["£8M revenue run rate"]
  ),
  deck(
    "Retailr",
    "pdf",
    "growth",
    ["ecommerce"],
    "United States",
    usd(40_000_000, "raising $40M"),
    "Marketplace for refurbished phones",
    ["$90M GMV"]
  ),
  deck(
    "Medcore",
    "pdf",
    "series-b",
    ["biotech"],
    "Boston",
    usd(25_000_000, "raising $25M"),
    "Diagnostics for rare diseases",
    ["Two FDA submissions"]
  ),
  deck("Asha Labs", "docsend", undefined, [], undefined, undefined, "", []),
  deck("Vikram AI", "docsend", undefined, [], undefined, undefined, "", []),
];

/** The fit each read deck should get, from the same code the server uses. */
export function expectedFits(criteria = fixtureThesis) {
  const counts: Record<DeckFit, string[]> = {
    fits: [],
    partly: [],
    outside: [],
  };
  for (const one of deckFixtures) {
    if (one.kind === "docsend") continue;
    const verdict = fitOf(criteria, {
      stage: one.stage,
      sectors: one.sectors,
      geography: one.geography,
      roundSize: one.round?.amount,
      roundCurrency: one.round?.currency,
      oneLine: one.oneLine,
    });
    counts[verdict.fit].push(one.company);
  }
  return counts;
}

/** The words each deck holds, one line each, as its file shows them. */
function linesOf(one: DeckFixture) {
  return [
    one.oneLine,
    // A deck says what it is, and a sector stands only where its words name it (XD4).
    ...(one.sectors.length > 0 ? [`Sector: ${one.sectors.join(", ")}.`] : []),
    ...(one.stageSaid ? [`We are raising ${one.stageSaid}.`] : []),
    ...(one.round ? [`The round: ${one.round.said}.`] : []),
    ...(one.geography ? [`Based in ${one.geography}.`] : []),
    ...one.traction.map((claim) => `Traction: ${claim}.`),
    "Team: two founders who built this before.",
  ];
}

/** A PDF of these lines, as a founder's deck tool would export one. */
async function pdfOf(title: string, lines: readonly string[]) {
  const doc = new PdfWriter({
    size: "A4",
    info: { Title: title, CreationDate: new Date("2026-11-05T00:00:00Z") },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve) => doc.on("end", resolve));
  doc.fontSize(24).text(title);
  doc.fontSize(12);
  for (const line of lines) doc.moveDown().text(line);
  doc.end();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}

const xmlEscaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const presentationNs =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const relationshipNs =
  "http://schemas.openxmlformats.org/package/2006/relationships";
const officeRelationship =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** One slide: its title in one shape, its bullets in another, as PowerPoint lays them out. */
function slideXml(title: string, bullets: readonly string[]) {
  const textBox = (id: number, paragraphs: readonly string[]) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${String(id)}" name="Text ${String(id)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs
      .map(
        (text) =>
          `<a:p><a:r><a:rPr lang="en-US"/><a:t>${xmlEscaped(text)}</a:t></a:r></a:p>`
      )
      .join("")}</p:txBody></p:sp>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${presentationNs}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${textBox(2, [title])}${textBox(3, bullets)}</p:spTree></p:cSld></p:sld>`;
}

/**
 * A PowerPoint deck of these slides, each a title and its bullets: the Office package's own parts
 * (its content types, the presentation and its list of slides, and each slide), zipped.
 */
function pptxOf(
  slides: readonly {
    readonly title: string;
    readonly bullets: readonly string[];
  }[]
) {
  const encoder = new TextEncoder();
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const numbers = slides.map((_, at) => String(at + 1));
  const contentTypes = numbers
    .map(
      (n) =>
        `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join("");
  const slideIds = numbers
    .map((n) => `<p:sldId id="${String(255 + Number(n))}" r:id="rId${n}"/>`)
    .join("");
  const slideLinks = numbers
    .map(
      (n) =>
        `<Relationship Id="rId${n}" Type="${officeRelationship}/slide" Target="slides/slide${n}.xml"/>`
    )
    .join("");
  const parts = [
    [
      "[Content_Types].xml",
      `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${contentTypes}</Types>`,
    ],
    [
      "_rels/.rels",
      `${head}<Relationships xmlns="${relationshipNs}"><Relationship Id="rId1" Type="${officeRelationship}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    ],
    [
      "ppt/presentation.xml",
      `${head}<p:presentation ${presentationNs}><p:sldIdLst>${slideIds}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    ],
    [
      "ppt/_rels/presentation.xml.rels",
      `${head}<Relationships xmlns="${relationshipNs}">${slideLinks}</Relationships>`,
    ],
    ...slides.map((slide, at) => [
      `ppt/slides/slide${String(at + 1)}.xml`,
      slideXml(slide.title, slide.bullets),
    ]),
  ];
  return zipSync(
    Object.fromEntries(
      parts.map(([name = "", xml = ""]) => [name, encoder.encode(xml)])
    )
  );
}

/** A deck as a real file: a PDF of its lines, or three slides (who, the raise, the traction). */
export async function deckFile(one: DeckFixture) {
  const lines = linesOf(one);
  if (one.kind !== "pptx") return pdfOf(one.company, lines);
  return pptxOf([
    { title: one.company, bullets: [lines[0] ?? ""] },
    { title: "The raise", bullets: lines.slice(1, 4) },
    { title: "Traction", bullets: lines.slice(4) },
  ]);
}

/** A short contract as a Word file, for the edit scenario. */
export async function contractDocx(paragraphs: readonly string[]) {
  const doc = new Document({
    creator: "Fixture",
    sections: [
      {
        children: paragraphs.map(
          (text) => new Paragraph({ children: [new TextRun(text)] })
        ),
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

const entities = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&apos;", "'"],
]);
const unescaped = (text: string) =>
  text.replaceAll(
    /&(?:amp|lt|gt|quot|apos);/gu,
    (entity) => entities.get(entity) ?? entity
  );

/** A cell's column, counted from 0, from its letters: A is 0, Z is 25, AA is 26. */
function columnOf(letters: string) {
  let sum = 0;
  for (let at = 0; at < letters.length; at += 1) {
    sum = sum * 26 + letters.charCodeAt(at) - 64;
  }
  return sum - 1;
}

/** Every word of a Word file, a paragraph a line, read from its XML by a parser of our own here. */
export function docxTextOf(bytes: Uint8Array) {
  const xml = strFromU8(
    unzipSync(bytes)["word/document.xml"] ?? new Uint8Array()
  );
  return [...xml.matchAll(/<w:p[\s>][\s\S]*?<\/w:p>/gu)]
    .map(([paragraph]) =>
      [...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/gu)]
        .map(([, text = ""]) => unescaped(text))
        .join("")
    )
    .join("\n");
}

/** The first sheet of a workbook, row by row, each cell as its text, read from its XML. */
export function sheetRowsOf(bytes: Uint8Array) {
  const parts = unzipSync(bytes);
  const text = (name: string) => strFromU8(parts[name] ?? new Uint8Array());
  const shared = [
    ...text("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/gu),
  ].map(([, item = ""]) =>
    [...item.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gu)]
      .map(([, one = ""]) => unescaped(one))
      .join("")
  );
  return [
    ...text("xl/worksheets/sheet1.xml").matchAll(
      /<row\b[^>]*>([\s\S]*?)<\/row>/gu
    ),
  ].map(([, row = ""]) => {
    const cells: string[] = [];
    for (const [, letters = "", type = "", inner = ""] of row.matchAll(
      /<c r="([A-Z]+)\d+"((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/c>)/gu
    )) {
      const inline = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/u.exec(inner)?.[1];
      const value = /<v>([\s\S]*?)<\/v>/u.exec(inner)?.[1];
      cells[columnOf(letters)] = /t="s"/u.test(type)
        ? (shared[Number(value ?? "")] ?? "")
        : unescaped(inline ?? value ?? "");
    }
    return Array.from(cells, (cell: string | undefined) => cell ?? "");
  });
}

/** What the reader model answers for a deck, by the file name its prompt names. */
export function readerAnswerFor(prompt: string) {
  const one = deckFixtures.find((each) =>
    prompt.includes(`The deck, ${each.fileName},`)
  );
  if (!one) return JSON.stringify({ company: null, sectors: [], traction: [] });
  const stageWord = one.stageSaid
    ?.replace(/^an? /u, "")
    .replace(/ round$/u, "");
  return JSON.stringify({
    company: one.company,
    oneLine: one.oneLine,
    stage: stageWord ?? null,
    stageQuote: one.stageSaid ? `raising ${one.stageSaid}` : null,
    sectors: one.sectors,
    geography: one.geography ?? null,
    geographyQuote: one.geography ? `Based in ${one.geography}` : null,
    round: one.round
      ? {
          amount: one.round.amount,
          currency: one.round.currency,
          quote: one.round.said,
        }
      : null,
    traction: [
      ...one.traction.map((claim) => ({ claim, quote: claim })),
      ...(one.planted ? [{ claim: one.planted, quote: one.planted }] : []),
    ],
  });
}

// The portfolio ----------------------------------------------------------------------------------

export interface PortfolioFixture {
  readonly name: string;
  readonly domain: string;
  readonly contact: string;
  /** Its October update's words, where it sent one. */
  readonly update?:
    | {
        readonly subject: string;
        readonly body: string;
        readonly numbers: {
          readonly revenue?: readonly [number, string];
          readonly burn?: readonly [number, string];
          readonly runwayMonths?: readonly [number, string];
          readonly headcount?: readonly [number, string];
        };
        /** A number the reader works out, with a quote that does not say it: dropped. */
        readonly worked?: readonly [number, string];
      }
    | undefined;
}

const company = (
  name: string,
  update?: PortfolioFixture["update"]
): PortfolioFixture => {
  const slug = name.toLowerCase();
  return {
    name,
    domain: `${slug}.example`,
    contact: `ceo@${slug}.example`,
    update,
  };
};

export const portfolioFixtures: readonly PortfolioFixture[] = [
  company("Northstar", {
    subject: "Northstar October investor update",
    body: "Hi all, our October update.\nRevenue: $120k MRR this month.\nBurn was $80k, and we have 5 months of runway at this rate.\nThe team is now 14 people.",
    numbers: {
      revenue: [120_000, "Revenue: $120k MRR"],
      burn: [80_000, "Burn was $80k"],
      runwayMonths: [5, "5 months of runway"],
      headcount: [14, "now 14 people"],
    },
  }),
  company("Lumen", {
    subject: "Lumen monthly update: October",
    body: "October was strong.\nRevenue of $45k this month.\nNet burn $30k, runway of 18 months.\nTeam of 9.",
    numbers: {
      revenue: [45_000, "Revenue of $45k"],
      burn: [30_000, "Net burn $30k"],
      runwayMonths: [18, "runway of 18 months"],
      headcount: [9, "Team of 9"],
    },
  }),
  company("Kite", {
    subject: "Kite investor update (October)",
    body: "Quick update.\nMRR $22k.\nBurn $50k a month, with 4 months of runway left. We are raising a bridge.\nHeadcount 11.",
    numbers: {
      revenue: [22_000, "MRR $22k"],
      burn: [50_000, "Burn $50k a month"],
      runwayMonths: [4, "4 months of runway"],
      headcount: [11, "Headcount 11"],
    },
  }),
  company("Orbit", {
    subject: "Orbit October update",
    body: "Hello investors.\nRevenue $300k this month.\nWe are default alive.\nTeam of 32 people.",
    numbers: {
      revenue: [300_000, "Revenue $300k"],
      headcount: [32, "Team of 32 people"],
    },
  }),
  company("Pebble", {
    subject: "Pebble monthly investor update",
    body: "October notes.\nRevenue $18k.\nBurn was $60k and we have $1.2M in the bank.\nTeam of 7.",
    numbers: {
      revenue: [18_000, "Revenue $18k"],
      burn: [60_000, "Burn was $60k"],
      headcount: [7, "Team of 7"],
    },
    worked: [20, "Burn was $60k"],
  }),
  company("Quill", {
    subject: "Quill: October update",
    body: "Hi friends.\nRevenue: $75k MRR.\nBurn $40k, runway 14 months.\nWe hired two engineers, so the team is 16.",
    numbers: {
      revenue: [75_000, "Revenue: $75k MRR"],
      burn: [40_000, "Burn $40k"],
      runwayMonths: [14, "runway 14 months"],
      headcount: [16, "the team is 16"],
    },
  }),
  company("Rivet", {
    subject: "Rivet October investor update",
    body: "October.\nWe paused sales to rebuild onboarding, so no revenue numbers this month.\nTeam of 5.",
    numbers: { headcount: [5, "Team of 5"] },
  }),
  company("Sprout", {
    subject: "Sprout update for October",
    body: "Hello.\nRevenue $9k, early days.\nBurn $25k, 10 months of runway.\nTeam of 4.",
    numbers: {
      revenue: [9000, "Revenue $9k"],
      burn: [25_000, "Burn $25k"],
      runwayMonths: [10, "10 months of runway"],
      headcount: [4, "Team of 4"],
    },
  }),
  company("Tidal"),
  company("Umber"),
  company("Vista"),
  company("Wren"),
];

/** What the reader model answers for one update, by the company its prompt names. */
/** A number as a reader gives it: the value with the words it was read from. */
const figure = (value: readonly [number, string] | undefined) =>
  value ? { value: value[0], quote: value[1] } : null;

export function updateAnswerFor(prompt: string) {
  const one = portfolioFixtures.find((each) =>
    prompt.includes(`${each.name}'s update`)
  );
  const numbers = one?.update?.numbers;
  return JSON.stringify({
    currency: "USD",
    revenue: figure(numbers?.revenue),
    burn: figure(numbers?.burn),
    runwayMonths: figure(numbers?.runwayMonths ?? one?.update?.worked),
    headcount: figure(numbers?.headcount),
  });
}
