/**
 * The answer golden's cases (plan A, step M0): each a seeded job, its workers' hand-back and every
 * model answer it needs, scripted by registered prompt id, so no model is called. Each case is one
 * behaviour of the job answer path, named for it, with the decisions it holds. Made-up people,
 * places, prices and links only.
 */
import type { TaskKind } from "@core/orchestration/kinds";
import type { EvidenceItem } from "@core/orchestration/report";
import type { SettledLead } from "@core/orchestration/pick";

/** What a job's tools made, as they keep it. */
export type Made =
  | {
      readonly as: "card";
      readonly heading: string;
      readonly picks: readonly {
        readonly title: string;
        readonly url: string;
        readonly pictured?: boolean;
      }[];
    }
  | { readonly as: "photo"; readonly title: string; readonly url: string }
  | { readonly as: "page"; readonly title: string }
  | {
      readonly as: "document";
      readonly title: string;
      readonly name: string;
      readonly format: "pdf" | "csv" | "docx";
      readonly mediaType: string;
    };

/** One worker's hand-back, as it stands when the job is judged. */
interface Worker {
  readonly kind: TaskKind;
  readonly label: string;
  readonly request: string;
  /** Claims the judge kept, each with the evidence it rests on. */
  readonly kept: readonly {
    readonly text: string;
    readonly evidence?: readonly string[];
  }[];
  readonly hedged?: readonly string[];
  readonly couldNotCheck?: readonly string[];
  readonly question?: string;
  readonly made?: readonly Made[];
  readonly evidence?: readonly EvidenceItem[];
  readonly lead?: SettledLead;
  readonly pick?: {
    readonly choice: string;
    readonly restsOn: readonly number[];
  };
  readonly compared?: {
    readonly columns: readonly string[];
    readonly rows: readonly {
      readonly cells: readonly string[];
      readonly claim: number;
    }[];
  };
  /** How it ended: done by default; failed or stopped at a limit with what it found so far. */
  readonly ended?: "done" | "failed";
  readonly incomplete?: boolean;
  /** Their own words, kept on the row, which a second look reads. */
  readonly asked?: string;
  /** It stopped at a limit with nothing handed back: failed with this stop reason, never judged. */
  readonly stop?: "budget" | "steps" | "deadline";
}

/** A model call's scripted answer, keyed by the registered prompt id it was asked under. */
export interface Script {
  /** Each `complete` call by its system text's id: the replies, in the order they are asked. */
  readonly complete?: Readonly<Record<string, readonly string[]>>;
  /** Each typed question by its prompt's id: its answer. */
  readonly decide?: Readonly<
    Record<
      string,
      {
        readonly value: boolean | string | number;
        readonly probability: number;
      }
    >
  >;
}

export interface GoldenCase {
  readonly name: string;
  readonly decisions: readonly string[];
  readonly channel: "telegram" | "imessage";
  readonly worker: Worker;
  readonly script: Script;
  /** A fault on the next channel call of this method, once (a retake's). */
  readonly fault?: { readonly method: string; readonly how: "land_then_reset" };
  /** After the first delivery, the same job is delivered again (a retake). */
  readonly retake?: true;
  /** Feature switches set for the case's market, over the file's. */
  readonly features?: Readonly<Record<string, boolean>>;
  /**
   * A clean content screen is listed, as in production, so the readings behind it are asked: the
   * composed words' figure question (CBF1, OWN186) and, before it, how many things they asked for.
   * Unset, no screen is listed and every read goes unscreened, as the first goldens were recorded.
   */
  readonly screened?: true;
}

/** A clear no, as the decision layer answers a reading that does not hold. */
const no = { value: false, probability: 0.04 } as const;

/** The readings every composed answer gets: no sentence of it says a part is unavailable (OJ-2). */
const composedReads = { "question/fan-in.says-unavailable": no } as const;

/** And, where its words are cut, nothing they asked for is in the part cut (MW4). */
const cutReads = {
  ...composedReads,
  "question/asked-rest.cut-part": no,
} as const;

/** A clear yes, as the decision layer answers a reading that holds. */
const yes = { value: true, probability: 0.95 } as const;

/**
 * Since CBF1 (OWN186) composed words that state the findings' figures in words of their own are
 * read on the decision layer, sentence by sentence, and go only on its clear yes. Here, where they
 * are a true rephrase of the findings (the same figures, of the same things): the clear yes, as
 * production answers it. Their own ask names no number of things (`count_asked`).
 */
const rephraseReads = {
  "question/answer.count-asked": { value: "none", probability: 0.9 },
  "question/answer.count-given": { value: "none", probability: 0.9 },
  "question/own-records.claim-stated": yes,
  "question/work-out.working-holds": yes,
} as const;

/** A page a tool read, as it wrote it down. */
function page(id: string, url: string, text: string): EvidenceItem {
  return { id, kind: "page", source: "web_fetch", url, text };
}

const ferry = {
  kind: "research",
  label: "Harbour ferry times",
  request: "when does the first ferry leave Kestrel Quay on Sundays",
  kept: [
    {
      text: "The first Sunday ferry leaves Kestrel Quay at 7:40am.",
      evidence: ["e1"],
    },
  ],
  question: "Want the return times too?",
} as const satisfies Worker;

const ferryScript = {
  complete: {
    "system/fan-in-compose": [
      "The first Sunday ferry leaves Kestrel Quay at 7:40am.",
    ],
  },
  decide: { "question/fan-in.says-unavailable": no },
} as const satisfies Script;

/** Three co-working spaces, read on their own pages, with prices for a day pass. */
const deskFacts = [
  "Bluegrid Commons sells a day pass for $24 and opens at 7am.",
  "Kiln House Desks sells a day pass for $19 and has no phone booths.",
  "Harbour Loft sells a day pass for $31 and includes lunch.",
] as const;
const deskPages = [
  page(
    "d0",
    "https://bluegrid.example/day-pass",
    "Bluegrid Commons day pass $24"
  ),
  page(
    "d1",
    "https://kilnhouse.example/passes",
    "Kiln House Desks day pass $19"
  ),
  page("d2", "https://harbourloft.example/day", "Harbour Loft day pass $31"),
];

/** Twenty-four walks, each read on its own page with a long note: more than one message holds. */
const walkStarts = [
  "north pier",
  "lighthouse",
  "salt flats",
  "old school",
] as const;
const walkFacts = Array.from(
  { length: 24 },
  (_, at) =>
    `Walk ${String(at + 1)} on Gull Island runs ${String(4 + at)} km from the ${walkStarts[at % 4] ?? ""}, climbs ${String(60 + at * 15)} metres over the headland, passes two signed lookouts and a stretch of boardwalk over the reed beds that floods after heavy rain, and takes about ${String(1 + (at % 3))} hours at an easy pace with stops for the views.`
);

export const cases: readonly GoldenCase[] = [
  {
    name: "short-answer",
    decisions: ["FRS1", "RW1"],
    channel: "telegram",
    worker: ferry,
    script: ferryScript,
  },
  {
    // The same answer on iMessage, where one reply holds (ONR4, ONR5).
    name: "short-answer-imessage",
    decisions: ["ONR4", "ONR5"],
    channel: "imessage",
    worker: ferry,
    script: ferryScript,
  },
  {
    // The words landed and the answer never came back: the retake says them once (RW1, RW2).
    name: "retake-after-lost-reply",
    decisions: ["RW1", "RW2"],
    channel: "telegram",
    worker: ferry,
    script: ferryScript,
    fault: { method: "sendMessage", how: "land_then_reset" },
    retake: true,
  },
  {
    // A ranking said whole in one message, never "Want the rest?" (OWN4, OWN5).
    name: "full-answer-ranking",
    decisions: ["OWN4", "OWN5", "FRS2"],
    channel: "telegram",
    worker: {
      kind: "research",
      label: "Day passes near the harbour",
      request: "rank the co-working day passes near the harbour for me",
      kept: deskFacts.map((text, at) => ({
        text,
        evidence: [`d${String(at)}`],
      })),
      evidence: deskPages,
      lead: {
        ranking: {
          items: [
            {
              option: "Kiln House Desks",
              reason: "Cheapest at $19 a day.",
              facts: [deskFacts[1]],
            },
            {
              option: "Bluegrid Commons",
              reason: "Opens earliest, at 7am.",
              facts: [deskFacts[0]],
            },
            {
              option: "Harbour Loft",
              reason: "Lunch is included.",
              facts: [deskFacts[2]],
            },
          ],
          caveat: "Prices are for a single day without a booking.",
        },
      },
    },
    script: {
      complete: {
        "system/fan-in-compose.full-opener": [
          "I ranked the three day passes near the harbour.",
        ],
      },
    },
  },
  {
    // A full ranking longer than the channel's message: cut to what one message holds, the page
    // holding the rest, and on the job path the cut kept as the row's `attempt.cut` (OWN5, OWN39).
    name: "long-answer-cut",
    decisions: ["OWN5", "OWN39", "RW1"],
    channel: "telegram",
    worker: {
      kind: "research",
      label: "Gull Island walks",
      request: "rank every walk on Gull Island for me",
      kept: walkFacts.map((text, at) => ({
        text,
        evidence: [`g${String(at)}`],
      })),
      evidence: walkFacts.map((text, at) =>
        page(
          `g${String(at)}`,
          `https://gullisland.example/walks/${String(at + 1)}`,
          text
        )
      ),
      lead: {
        ranking: {
          items: walkFacts.map((fact, at) => ({
            option: `Walk ${String(at + 1)}`,
            reason: fact,
            facts: [fact],
          })),
        },
      },
    },
    script: {
      complete: {
        "system/fan-in-compose.full-opener": [
          "I ranked all twenty-four walks.",
        ],
      },
    },
  },
  {
    // They asked for detail: the answer goes at depth (asksForDepth, QCN23).
    name: "depth-asked",
    decisions: ["QCN23", "QCN25"],
    channel: "telegram",
    worker: {
      kind: "research",
      label: "Day passes near the harbour",
      request:
        "give me a detailed breakdown of the co-working day passes near the harbour",
      kept: deskFacts.map((text, at) => ({
        text,
        evidence: [`d${String(at)}`],
      })),
      evidence: deskPages,
    },
    script: {
      complete: {
        "system/fan-in-compose": [
          "Three day passes near the harbour: Kiln House Desks is cheapest at $19, Bluegrid Commons opens at 7am for $24, and Harbour Loft includes lunch for $31.",
        ],
      },
      decide: { ...cutReads, ...rephraseReads },
    },
    screened: true,
  },
  {
    // A shopping answer: the card first, carrying the words, and the offer row of its picks (SC4, CC1).
    name: "shopping-card-offer",
    decisions: ["SC4", "CC1", "CBK3"],
    channel: "telegram",
    worker: {
      kind: "shopping",
      label: "Laptops under $900",
      request: "compare 2 laptops under $900 for coding",
      kept: [
        { text: "The Fernline 14 is $849 at Northstore.", evidence: ["l0"] },
        {
          text: "The Corvid Air 13 is $799 at Bramble Tech.",
          evidence: ["l1"],
        },
      ],
      evidence: [
        page("l0", "https://northstore.example/fern14", "Fernline 14 $849"),
        page("l1", "https://bramble.example/air13", "Corvid Air 13 $799"),
        {
          id: "lopts",
          kind: "options",
          source: "report_options",
          url: "https://bramble.example/air13",
          text: JSON.stringify({
            heading: "Laptops under $900",
            vertical: "product",
            offers: [
              {
                id: "1",
                title: "Corvid Air 13",
                supplier: "Bramble Tech",
                price: { amountMinor: 79_900, currency: "USD" },
                link: "https://bramble.example/air13",
              },
              {
                id: "2",
                title: "Fernline 14",
                supplier: "Northstore",
                price: { amountMinor: 84_900, currency: "USD" },
                link: "https://northstore.example/fern14",
              },
            ],
          }),
        },
      ],
      made: [
        {
          as: "card",
          heading: "Laptops under $900",
          // In the order the options record keeps them, so the card's number 1 is the offer's (XB7).
          picks: [
            {
              title: "Corvid Air 13",
              url: "https://bramble.example/air13",
              pictured: true,
            },
            { title: "Fernline 14", url: "https://northstore.example/fern14" },
          ],
        },
        {
          as: "photo",
          title: "Corvid Air 13",
          url: "https://bramble.example/air13",
        },
      ],
    },
    script: {
      complete: {
        "system/fan-in-compose": [
          "The Corvid Air 13 is $799 at Bramble Tech, and the Fernline 14 is $849 at Northstore.",
        ],
      },
      decide: {
        ...composedReads,
        "question/own-records.claim-stated": yes,
        // They ask for two laptops by number, and the words give both.
        "question/answer.count-asked": { value: "2", probability: 0.9 },
        "question/answer.count-given": { value: "2", probability: 0.9 },
      },
    },
    screened: true,
  },
  {
    // A comparison grid with a pick: the pick leads and its row is the one offered (PBU, JN1).
    name: "comparison-pick",
    decisions: ["JN1", "PCM1", "DDD2"],
    channel: "telegram",
    worker: {
      kind: "research",
      label: "Day passes near the harbour",
      request:
        "compare the co-working day passes near the harbour and pick one",
      kept: deskFacts.map((text, at) => ({
        text,
        evidence: [`d${String(at)}`],
      })),
      evidence: deskPages,
      pick: { choice: "Kiln House Desks", restsOn: [1] },
      compared: {
        columns: ["Space", "Day pass"],
        rows: [
          { cells: ["Bluegrid Commons", "$24"], claim: 0 },
          { cells: ["Kiln House Desks", "$19"], claim: 1 },
          { cells: ["Harbour Loft", "$31"], claim: 2 },
        ],
      },
      lead: {
        pick: {
          choice: "Kiln House Desks",
          reason: "Cheapest at $19 a day.",
          facts: [deskFacts[1]],
          doubts: [],
        },
        compared: true,
      },
    },
    script: {
      complete: {
        "system/fan-in-compose.full-opener": [
          "I compared the three day passes near the harbour.",
        ],
      },
    },
  },
  {
    // A code job's one made document carries the words as its caption, in one message, its "How I
    // got this" page a button on it rather than a message of its own (OF1, MG5).
    name: "made-document-caption",
    decisions: ["OF1", "OF2", "MG5"],
    channel: "telegram",
    worker: {
      kind: "code",
      label: "Day pass prices",
      request: "put the harbour co-working day pass prices in a spreadsheet",
      kept: deskFacts.map((text) => ({ text })),
      made: [
        {
          as: "document",
          title: "Harbour day passes",
          name: "harbour-day-passes.csv",
          format: "csv",
          mediaType: "text/csv",
        },
      ],
    },
    script: {
      complete: {
        "system/fan-in-compose": [
          "Kiln House Desks is cheapest at $19; the spreadsheet has all three.",
        ],
      },
      decide: { ...cutReads, ...rephraseReads },
    },
    screened: true,
  },
  {
    // Words whose figure is in another form than its finding's, "a 2-month warranty" over a kept
    // "2-year", which the decision layer reads clearly as not stated: the findings go as they stood,
    // never the words (CBF1, OWN186). The one case that records the fallback on purpose.
    name: "composed-reading-no",
    decisions: ["CBF1", "OWN186"],
    channel: "telegram",
    screened: true,
    worker: {
      kind: "research",
      label: "Kettle check",
      request:
        "what warranty does the Brava kettle have, and how fast does it boil",
      kept: [
        {
          text: "The Brava kettle has a 2-year limited warranty.",
          evidence: ["k0"],
        },
        {
          text: "The Brava kettle boils a litre in 4 minutes.",
          evidence: ["k0"],
        },
      ],
      evidence: [
        page(
          "k0",
          "https://brava.example/kettle",
          "Brava kettle: 2-year limited warranty; boils a litre in 4 minutes"
        ),
      ],
    },
    script: {
      complete: {
        "system/fan-in-compose": [
          "The Brava kettle comes with a 2-month warranty. It boils a litre in 4 minutes.",
        ],
      },
      decide: {
        ...composedReads,
        // Neither the sentence whole nor its figure's working holds: a 2-month warranty is not the
        // 2-year one the page states.
        "question/own-records.claim-stated": no,
        "question/work-out.working-holds": no,
        "question/answer.count-asked": { value: "none", probability: 0.9 },
        "question/answer.count-given": { value: "none", probability: 0.9 },
      },
    },
  },
  {
    // A lead longer than the message: a page is owed and the words say the rest is on it (STY11).
    name: "long-lead-page",
    decisions: ["STY11", "STY13", "OWN44"],
    channel: "telegram",
    worker: {
      kind: "research",
      label: "Ferry operators",
      request: "which ferry operator should I use to get to Gull Island",
      kept: [
        {
          text: "Tern Line runs six crossings a day to Gull Island from Kestrel Quay, the first at 7:40am and the last at 6:10pm, with bicycles carried free on every sailing and a covered deck on its two larger boats.",
          evidence: ["f0"],
        },
        {
          text: "Saltmarsh Ferries runs three crossings a day from the north pier, takes 25 minutes longer than Tern Line, and charges $4 for a bicycle, though its return ticket is $6 cheaper and valid for a month.",
          evidence: ["f1"],
        },
        {
          text: "Both operators cancel sailings when the wind passes 30 knots, and both post cancellations on their own pages by 6am on the day.",
          evidence: ["f0", "f1"],
        },
      ],
      evidence: [
        page("f0", "https://ternline.example/timetable", "Tern Line timetable"),
        page(
          "f1",
          "https://saltmarsh.example/fares",
          "Saltmarsh Ferries fares"
        ),
      ],
      pick: { choice: "Tern Line", restsOn: [0] },
      lead: {
        pick: {
          choice: "Tern Line",
          reason:
            "Tern Line runs six crossings a day, carries bicycles free and is 25 minutes quicker than Saltmarsh Ferries, whose month-long return is the only thing in its favour for a day trip.",
          facts: [
            "Tern Line runs six crossings a day to Gull Island from Kestrel Quay, the first at 7:40am and the last at 6:10pm, with bicycles carried free on every sailing and a covered deck on its two larger boats.",
          ],
          doubts: [],
        },
      },
    },
    script: { decide: { "question/asked-rest.cut-part": no } },
  },
  {
    // A worker stopped at its budget with pages read answers from what it found (OJ-3).
    name: "stopped-at-limit",
    decisions: ["OJ-3", "ANA1"],
    channel: "telegram",
    worker: {
      kind: "research",
      label: "Gull Island walks",
      request: "find the best walks on Gull Island",
      kept: [],
      evidence: [
        page(
          "w0",
          "https://gullisland.example/walks",
          "The Lighthouse Loop is 6 km and takes about two hours."
        ),
      ],
      stop: "budget",
    },
    script: {},
  },
  {
    // A code job stopped short: what code checked still goes (RW5).
    name: "code-partial",
    decisions: ["RW5", "CMA3"],
    channel: "telegram",
    worker: {
      kind: "code",
      label: "Monthly spend",
      request: "work out my spend by category from the statement",
      kept: [],
      stop: "budget",
    },
    script: {},
  },
  {
    // Nothing it found stood: the honest line, no answer dressed as one (SC12, K12).
    name: "nothing-found",
    decisions: ["SC12", "K12"],
    channel: "telegram",
    worker: {
      kind: "research",
      label: "Gull Island lighthouse tours",
      request: "are there lighthouse tours on Gull Island this winter",
      kept: [],
      couldNotCheck: ["whether the lighthouse opens in winter"],
    },
    script: {},
  },
  {
    // An answer with an open point queues its one second look, on what the words told (SLK1).
    name: "second-look-queued",
    decisions: ["SLK1", "SXR3I-95"],
    channel: "telegram",
    features: { jobSecondLook: true },
    worker: {
      ...ferry,
      asked: "when does the first ferry leave Kestrel Quay on Sundays",
      hedged: ["The winter timetable may start on 1 June."],
    },
    script: ferryScript,
  },
];
