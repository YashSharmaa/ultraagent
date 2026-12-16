/**
 * Deal flow, one deck at a time (8G; GAP-90, W-31 to W-33). A model reads one
 * whole deck and says what it claims, each fact with the words it read it from. Here, in code, a
 * fact stands only where those words are in the deck: a claim whose quote is not there is dropped
 * and counted, never shown. What stands keeps its source (the deck, and the slide where a deck has
 * slides), is marked as the company's own claim, and goes on the ranked card in the person's own
 * chat and nowhere else: never on a page or a link anyone else can open (G13). Every deck the
 * mailbox held is accounted for, read or not. Pure.
 */
import { z } from "zod";
import {
  fitOf,
  moneyShort,
  rankByFit,
  sectorWords,
  thesisStages,
} from "./thesis";
import type {
  DeckFit,
  DeckProfile,
  FitVerdict,
  ThesisCriteria,
  ThesisStage,
} from "./thesis";

const line = z.string().trim().max(300);
const short = z.string().trim().max(120);

/** What the reader model answers for one deck. Every value may be null where the deck is silent. */
export const deckReadingSchema = z.object({
  company: short.nullable().catch(null),
  oneLine: line.nullable().catch(null),
  stage: short.nullable().catch(null),
  stageQuote: line.nullable().catch(null),
  /** Each with the deck's own words that name it; a bare word, from an older reader, has none. */
  sectors: z
    .array(
      z.union([
        short.transform((sector) => ({ sector, quote: null })),
        z.object({ sector: short, quote: line.nullable().catch(null) }),
      ])
    )
    .max(6)
    .catch([]),
  geography: short.nullable().catch(null),
  geographyQuote: line.nullable().catch(null),
  round: z
    .object({
      amount: z.number().positive().nullable().catch(null),
      currency: z.string().trim().max(3).nullable().catch(null),
      quote: line,
    })
    .nullable()
    .catch(null),
  traction: z
    .array(z.object({ claim: line, quote: line }))
    .max(8)
    .catch([]),
});
export type DeckReading = z.infer<typeof deckReadingSchema>;

/** A fact as it reaches the card: the deck's own claim, and where in the deck it was read. */
interface DeckClaim {
  readonly claim: string;
  /** "slide 4", or undefined for a deck whose pages we do not number. */
  readonly where: string | undefined;
}

export interface DeckFacts {
  readonly company: string;
  readonly oneLine: string;
  readonly stage: ThesisStage | undefined;
  readonly sectors: readonly string[];
  readonly geography: string | undefined;
  readonly round:
    | {
        readonly amount: number | undefined;
        readonly currency: string | undefined;
        readonly said: string;
        readonly where: string | undefined;
      }
    | undefined;
  readonly traction: readonly DeckClaim[];
  /** Claims the model gave whose words are not in the deck, so they were left out. */
  readonly dropped: number;
}

/** Text as compared: lower case, one space, quotes and dashes alike, so a quote is found as read. */
function plain(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’]/gu, "'")
    .replaceAll(/[“”]/gu, '"')
    .replaceAll(/[–—]/gu, "-")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/** Where a quote is in a deck's words, or undefined when it is not there. */
function found(deck: string, quote: string | null | undefined) {
  if (!quote) return undefined;
  const wanted = plain(quote);
  if (wanted.length < 3) return undefined;
  const at = plain(deck).indexOf(wanted);
  return at === -1 ? undefined : at;
}

/** Whether these words name a word, standing alone (and its plural): "payments" for "payment". */
function names(text: string, word: string) {
  const escaped = plain(word).replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escaped}(?:s|es)?(?![\\p{L}\\p{N}])`,
    "u"
  ).test(plain(text));
}

/**
 * A sector the reader gave stands only where the deck's own words name it or its family ("payments"
 * for fintech), and, when it came with a quote, where that quote is in the deck and names it too.
 * A deck about farm tools that a reader called fintech keeps no sector (XD4).
 */
function sectorStands(
  deck: string,
  given: DeckReading["sectors"][number]
): string | undefined {
  const sector = given.sector.trim().toLowerCase();
  if (sector === "") return undefined;
  const words = sectorWords(sector);
  const { quote } = given;
  if (quote) {
    if (found(deck, quote) === undefined) return undefined;
    if (!words.some((word) => names(quote, word))) return undefined;
    return sector;
  }
  return words.some((word) => names(deck, word)) ? sector : undefined;
}

/** The slide a place in the words is on, for a deck read slide by slide ("Slide 4" headings). */
function slideAt(deck: string, at: number) {
  const words = plain(deck);
  let slide: number | undefined;
  for (const match of words.matchAll(/(?:^| )slide (\d{1,3}) /gu)) {
    if (match.index > at) break;
    slide = Number(match[1]);
  }
  return slide === undefined ? undefined : `slide ${String(slide)}`;
}

const stageAliases: readonly (readonly [RegExp, ThesisStage])[] = [
  [/pre[\s-]?seed/iu, "pre-seed"],
  [/\bseed\b/iu, "seed"],
  [/series[\s-]?a\b/iu, "series-a"],
  [/series[\s-]?b\b/iu, "series-b"],
  [/series[\s-]?[c-f]\b/iu, "series-c"],
  [/growth|late[\s-]?stage|pre[\s-]?ipo/iu, "growth"],
];

function stageOf(said: string | null | undefined): ThesisStage | undefined {
  if (!said) return undefined;
  const direct = thesisStages.find(
    (stage) => stage === said.trim().toLowerCase()
  );
  if (direct) return direct;
  return stageAliases.find(([pattern]) => pattern.test(said))?.[1];
}

/**
 * What stands of a reading, checked against the deck's own words. The company's name stands when
 * it is in the deck or its file's name; otherwise it is the sender's, said as theirs.
 */
export function checkedFacts(input: {
  readonly reading: DeckReading;
  readonly deck: string;
  readonly fileName: string;
  /** Who sent it, as a fallback name: "Rohan Das (startup.example)". */
  readonly sender: string;
}): DeckFacts {
  const { reading, deck } = input;
  const named =
    reading.company &&
    (found(deck, reading.company) !== undefined ||
      plain(input.fileName).includes(plain(reading.company)))
      ? reading.company
      : undefined;
  const stageAt = found(deck, reading.stageQuote);
  const geographyAt = found(deck, reading.geographyQuote);
  const roundAt = reading.round ? found(deck, reading.round.quote) : undefined;
  const traction: DeckClaim[] = [];
  let dropped = 0;
  for (const claim of reading.traction) {
    const at = found(deck, claim.quote);
    if (at === undefined || claim.claim.trim() === "") {
      dropped += 1;
      continue;
    }
    traction.push({ claim: claim.claim.trim(), where: slideAt(deck, at) });
  }
  if (reading.stage && stageAt === undefined) dropped += 1;
  if (reading.round && roundAt === undefined) dropped += 1;
  const sectors: string[] = [];
  for (const given of reading.sectors) {
    const stands = sectorStands(deck, given);
    if (stands === undefined) dropped += 1;
    else if (!sectors.includes(stands)) sectors.push(stands);
  }
  return {
    company: named ?? `a company from ${input.sender}`,
    oneLine:
      reading.oneLine && reading.oneLine.trim() !== ""
        ? reading.oneLine.trim()
        : "the deck doesn't say what it does in a line",
    stage: stageAt === undefined ? undefined : stageOf(reading.stage),
    sectors,
    geography:
      geographyAt === undefined ? undefined : (reading.geography ?? undefined),
    round:
      reading.round && roundAt !== undefined
        ? {
            amount: reading.round.amount ?? undefined,
            currency: reading.round.currency?.toUpperCase() ?? undefined,
            said: reading.round.quote.trim(),
            where: slideAt(deck, roundAt),
          }
        : undefined,
    traction,
    dropped,
  };
}

function profileOf(facts: DeckFacts): DeckProfile {
  return {
    stage: facts.stage,
    sectors: facts.sectors,
    geography: facts.geography,
    roundSize: facts.round?.amount,
    roundCurrency: facts.round?.currency,
    oneLine: facts.oneLine,
  };
}

// The card ----------------------------------------------------------------------------------------

export const deckStates = [
  "queued",
  "reading",
  "read",
  "failed",
  "link",
] as const;
export type DeckState = (typeof deckStates)[number];

/** What happened to a deck after the card: passed, a call asked for, or logged in their CRM. */
export const deckOutcomes = ["passed", "asked", "logged"] as const;

/** Why a deck was not read: too big, unreadable, locked, its mail gone, or the run stopped first. */
export const deckFailures = [
  "too_large",
  "unreadable",
  "locked",
  "gone",
  "stopped",
] as const;
type DeckFailure = (typeof deckFailures)[number];
export type DeckOutcome = (typeof deckOutcomes)[number];

/** One deck as the card holds it: our own line, the facts that stood, and what became of it. */
export interface DeckRow {
  readonly deckId: string;
  readonly state: DeckState;
  readonly receivedAt: number;
  readonly fileName: string;
  readonly sender: string;
  readonly facts?: DeckFacts | undefined;
  readonly verdict?: FitVerdict | undefined;
  /** Why it could not be read, in a closed code. */
  readonly failure?: DeckFailure | undefined;
  readonly outcome?: DeckOutcome | undefined;
}

const fitWords: Readonly<Record<DeckFit, string>> = {
  fits: "Fits",
  partly: "Partly",
  outside: "Outside",
};

const stageSaid: Readonly<Record<ThesisStage, string>> = {
  "pre-seed": "pre-seed",
  seed: "seed",
  "series-a": "Series A",
  "series-b": "Series B",
  "series-c": "Series C",
  growth: "growth",
};

const failureWords: Readonly<Record<NonNullable<DeckRow["failure"]>, string>> =
  {
    too_large: "too big to read here",
    unreadable: "I couldn't read the file",
    locked: "the PDF is locked with a password",
    gone: "the mail had gone",
    stopped: "not read, because the triage was stopped",
  };

const outcomeWords: Readonly<Record<DeckOutcome, string>> = {
  passed: "passed ✓",
  asked: "call asked ✓",
  logged: "logged ✓",
};

/** The decks in the order the card shows them: read ones by fit, then links, then what failed. */
function rankedDecks(rows: readonly DeckRow[], criteria: ThesisCriteria) {
  const read = rows.flatMap((row) =>
    row.state === "read" && row.facts !== undefined
      ? [
          Object.assign({}, row, {
            verdict: fitOf(criteria, profileOf(row.facts)),
          }),
        ]
      : []
  );
  return [
    ...rankByFit(read),
    ...rows.filter((row) => row.state === "link"),
    ...rows.filter((row) => row.state === "failed"),
    ...rows.filter((row) => row.state === "queued" || row.state === "reading"),
  ];
}

/** One read deck's lines: who, its stage and round, its one line, its claims, and its fit. */
function deckLines(row: DeckRow, place: number) {
  const facts = row.facts;
  if (!facts) return [];
  const stage = facts.stage ? stageSaid[facts.stage] : undefined;
  const round = facts.round
    ? facts.round.amount === undefined
      ? facts.round.said
      : `raising ${moneyShort(facts.round.amount, facts.round.currency ?? "USD")}`
    : undefined;
  const head = [stage, round].filter(Boolean).join(", ");
  const claims = facts.traction
    .slice(0, 2)
    .map((claim) => `${claim.claim}${claim.where ? ` (${claim.where})` : ""}`);
  const verdict = row.verdict;
  return [
    `${String(place)}. ${facts.company}${head ? ` (${head})` : ""}: ${facts.oneLine}`,
    ...(claims.length > 0 ? [`   Their claim: ${claims.join("; ")}`] : []),
    ...(verdict
      ? [
          `   ${fitWords[verdict.fit]}: ${verdict.reason}${row.outcome ? ` · ${outcomeWords[row.outcome]}` : ""}`,
        ]
      : []),
  ];
}

interface DealCardButton {
  readonly label: string;
  readonly value: string;
}

/**
 * What a tap on the investor desk's cards answers: `v:<tag>:<row>:<action>`, a deck's [Pass kindly]
 * (`p`), [Ask for a call] (`c`) or [Log] (`l`), or a chase's [Draft the nudges] (`n`, row 0).
 */
export function deckKey(
  tag: string,
  row: number,
  action: "p" | "c" | "l" | "n"
) {
  return `v:${tag}:${String(row)}:${action}`;
}

export function readDeckKey(value: string) {
  const match = /^v:([A-Za-z0-9_-]{3,16}):(\d{1,3}):([pcln])$/u.exec(value);
  if (!match) return undefined;
  const letter = match[3];
  const action =
    letter === "p"
      ? "pass"
      : letter === "c"
        ? "call"
        : letter === "l"
          ? "log"
          : "nudge";
  return { tag: match[1] ?? "", row: Number(match[2]), action } as const;
}

/**
 * The card: a heading that counts every deck, the read ones ranked, the links and the failures
 * said for what they are, and three buttons under each read deck still open. Facts are the
 * company's own claims, said as such. Our own words throughout, and nothing that links out.
 */
export function drawDealCard(input: {
  readonly tag: string;
  readonly rows: readonly DeckRow[];
  readonly criteria: ThesisCriteria;
  readonly docsendAtInternal: boolean;
  readonly buttons: boolean;
  /** The buttons one message may carry on this channel (Telegram's 20 here), three a deck. */
  readonly buttonsAtMost?: number | undefined;
}) {
  const ranked = rankedDecks(input.rows, input.criteria);
  const read = ranked.filter((row) => row.state === "read");
  const links = ranked.filter((row) => row.state === "link");
  const failed = ranked.filter((row) => row.state === "failed");
  const waiting = ranked.filter(
    (row) => row.state === "queued" || row.state === "reading"
  );
  const counts = (fit: DeckFit) =>
    read.filter((row) => row.verdict?.fit === fit).length;
  const lines = [
    waiting.length > 0
      ? `Deal flow: reading ${String(input.rows.length)} decks, ${String(read.length + failed.length + links.length)} done so far.`
      : `Deal flow: ${String(input.rows.length)} decks, ${String(counts("fits"))} fit your thesis, ${String(counts("partly"))} partly, ${String(counts("outside"))} outside.`,
  ];
  const buttons: DealCardButton[][] = [];
  const rowsAtMost =
    input.buttonsAtMost === undefined
      ? Number.POSITIVE_INFINITY
      : Math.floor(input.buttonsAtMost / 3);
  const unbuttoned: number[] = [];
  read.forEach((row, index) => {
    lines.push(...deckLines(row, index + 1));
    if (
      input.buttons &&
      row.outcome === undefined &&
      buttons.length >= rowsAtMost
    ) {
      unbuttoned.push(index + 1);
    } else if (input.buttons && row.outcome === undefined) {
      buttons.push([
        {
          label: `Pass kindly ${String(index + 1)}`,
          value: deckKey(input.tag, index + 1, "p"),
        },
        {
          label: `Ask for a call ${String(index + 1)}`,
          value: deckKey(input.tag, index + 1, "c"),
        },
        {
          label: `Log ${String(index + 1)}`,
          value: deckKey(input.tag, index + 1, "l"),
        },
      ]);
    }
  });
  // The buttons go under the decks first on the card; the rest are done by number in words.
  const [first, second] = unbuttoned;
  if (first !== undefined) {
    lines.push(
      `For the others still open, say what to do by number, such as "pass kindly on ${String(first)}${second === undefined ? "" : ` and ${String(second)}`}".`
    );
  }
  if (links.length > 0) {
    lines.push(
      `${String(links.length)} came as DocSend links (${links.map((row) => row.sender).join(", ")}): ${
        input.docsendAtInternal
          ? "I can open those in your own browser, with you watching, or ask them for a PDF."
          : "say the word and I'll ask them for a PDF."
      }`
    );
  }
  // Decks a stopped run never read are still counted, in one line rather than one each.
  const stopped = failed.filter((row) => row.failure === "stopped");
  for (const row of failed) {
    if (row.failure === "stopped") continue;
    lines.push(
      `${row.fileName} from ${row.sender}: ${failureWords[row.failure ?? "unreadable"]}.`
    );
  }
  if (stopped.length > 0) {
    lines.push(
      `${String(stopped.length)} ${stopped.length === 1 ? "was" : "were"} not read, because the triage was stopped: say "triage my deal flow" to read them.`
    );
  }
  if (waiting.length > 0)
    lines.push(`Still reading ${String(waiting.length)}.`);
  const dropped = read.reduce((sum, row) => sum + (row.facts?.dropped ?? 0), 0);
  lines.push(
    `Traction is each company's own claim, read from its deck.${dropped > 0 ? ` I left out ${String(dropped)} I couldn't find in the decks themselves.` : ""}`
  );
  return {
    text: lines.join("\n"),
    buttons,
    settled:
      waiting.length === 0 && read.every((row) => row.outcome !== undefined),
    order: read.map((row) => row.deckId),
  };
}

/** The read decks in the card's own order, so "row 3" is the third deck the person sees. */
export function deckAtRow(
  rows: readonly DeckRow[],
  criteria: ThesisCriteria,
  row: number
) {
  return rankedDecks(rows, criteria).filter((each) => each.state === "read")[
    row - 1
  ];
}
