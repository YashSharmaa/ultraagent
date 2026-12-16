/**
 * What a person reads when work comes back. A small model puts what stood into one short message,
 * and then code checks it, because that model has not read any evidence and a number it adds is
 * one nobody checked. Anything it cannot account for and the claims go out as they are.
 */
import { z } from "zod";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { siteOf } from "../browser/domains";
import { pageVerdict } from "../browser/stage";
import { shownLink } from "../cards/caption";
import {
  checkedFiguresOf,
  checkedTablesOf,
  figureStands,
  heldDerivedLine,
  heldFigureLine,
  heldNumberLine,
  heldNumberLineBefore,
  heldTableLine,
} from "../compute/figures";
import type { CheckedFigure } from "../compute/figures";
import {
  beyondWordsHeld,
  couldBeRefused,
  couldBeScaledRefused,
  figuresIn,
  readFigure,
  fraction,
  moneyInWords,
  sameBasisBeyond,
  sameFigure,
  normalised as normalisedText,
  numberPhrasesIn,
  statedAmong,
  statedByFormAlone,
  tokensOf,
  unitOf,
  unitsAhead,
  unvaluedKey,
  unvaluedWordsBeyond,
  wordAfterForm,
  wordAfterOf,
  wordsAheadOf,
  writesRefusedLoosely,
  placeOf,
} from "../compute/amounts";
import { codesOnNumbers } from "../compute/numerals";
import { withPeriod } from "../compute/work-out";
import { periods } from "../compute/amounts";
import type { Fraction, Located, Period, Token } from "../compute/amounts";
import { joinRegistered } from "../control-plane/registry/join";
import { actionClaimedIn } from "../judge/deterministic";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { isBlockPage } from "../ports/page-read";
import { asUntrustedData } from "../safety/untrusted";
import {
  personFacingGaps,
  readFromItem,
  readKinds,
} from "../orchestration/report";
import type { EvidenceItem, WorkerClaim } from "../orchestration/report";
import { chanceOfYes, yesFrom } from "../turn/chance";
import { piecesOf, wordsShownIn } from "../turn/style-guard";
import type { BubbleCap } from "../turn/style-guard";

/**
 * Every number and link in what it wrote is one these sources state as a whole token: the same
 * token, or the same figure written another way ("3.8%" for "3.80%", "5,680" for "$5,680"), and
 * never a piece of a longer one, so "$568" does not stand on "$5,680" nor "4.6%" on "14.6%" (CZ2);
 * either end of a range or a date's parts are tokens of their own.
 * A currency it writes is one the source writes with that figure.
 */
export function statesOnlyWhatStood(
  written: string,
  stood: readonly string[],
  /**
   * Where value mode decides alone, with no decision layer after it (a grid's cell, a table's):
   * a basis a figure writes past its own clause is its source's there too (nx-figures, OWN216), so
   * "$20 a month, billed monthly" never stands on "billed annually". Elsewhere the decision layer
   * reads what follows, and a line that leaves it out is not dropped by code.
   */
  alone: { readonly basis: boolean } = { basis: false }
) {
  return statesOnly(written, stood, alone.basis ? "cell" : "value");
}

/**
 * A count our own code gave an opener's writer (`AnswerCounts`), with what it counts (fd-fix,
 * OWN193): `items`, the options ranked; `skipped`, those to skip; `rows`, a table's rows; `facts`
 * and `parts`. It stands only beside a word that names what it counts, never beside any other
 * noun (`statesOnly`).
 */
export interface OurCount {
  readonly count: number;
  readonly counts: "items" | "skipped" | "rows" | "facts" | "parts";
}

/**
 * The word that names what each count of ours counts, as the opener's own words name it to its
 * writer (`system/fan-in-compose.full-opener`: "options ranked", "to skip", "rows of a table",
 * "other facts", "parts"), as its stem. Their own request's item nouns name the options, the
 * skipped and the rows too (`statesOnly`).
 */
const ourCountNames: Readonly<Record<OurCount["counts"], string>> = {
  items: "option",
  skipped: "skip",
  rows: "row",
  facts: "fact",
  parts: "part",
};

/** A figure a text writes, by its place and its value, undefined where the reader cannot value it. */
interface FigurePlaced {
  readonly at: number;
  readonly end: number;
  readonly value: Fraction | undefined;
}

/** A word in the singular, by its plural's "s" alone (OWN193): "hotels" is "hotel". */
const singular = (word: string) => word.replace(/(?<=[\p{L}]{3})s$/u, "");

/** The counts that may stand with nothing after them: the answer's own items. */
const countsBare: ReadonlySet<OurCount["counts"]> = new Set(["items", "rows"]);

/**
 * The same, by form alone (sc-fix), for words nothing reads after code: a gap, the worker's own
 * question, the opener, a part as asked. Every token is stated with the same word after it and
 * the same period phrase, or none ("20%" never stands on "20% for 25+ users", "12 weeks" never on
 * "12 months", "1.5% a month" never on "1.5% a year"), and every phrase of number words is held,
 * whatever follows it ("It saves ninety a month" is said on nothing).
 */
export function statesByForm(
  written: string,
  stood: readonly string[],
  /** Counts our own code gave the words' writer: each is stated, as a count, by our code. */
  ours: readonly OurCount[] = [],
  /** Their own request, whose nouns such a count may count (fx-final). */
  request?: string
) {
  return statesOnly(written, stood, "form", ours, request);
}

/**
 * Whether a text that holds by form says a figure with other words ahead of it than its source
 * writes there (figr5, R5; the cold check's CF47-2 and F4): "Up to $500" of "From $500", "Monthly
 * fee: A$20" of "Annual fee: A$20", "Applications open 3 Dec" of "close 3 Dec". By form, the words
 * after a figure are compared and those ahead of it are not (`statesByForm`, unchanged for every
 * caller); only the very same words ahead in its sentence (`wordsAheadOf`) prove it is the same
 * figure of the same thing. Its reading is the composer's path's alone, whose reading fails closed
 * (CBF): a composed sentence this says yes of is read and said only on its clear yes. The composer
 * (`composedToRead`, `answerAsAsked`) asks `statesByFormAhead`, the same reading (a sentence fails
 * it exactly where `statesByForm` fails or this says yes); this export states the difference for
 * the tests (FR5-17). Every other path keeps its own function body (a gap, the worker's question,
 * an errand's gist, the opener, a pick's fallbacks), changed only through the shared reader (FR5-2
 * to FR5-4). False for a text that does not hold by form.
 */
export function wordsAheadDiffer(written: string, stood: readonly string[]) {
  return (
    statesOnly(written, stood, "form") && !statesByFormAhead(written, stood)
  );
}

/**
 * By form, and every token's words ahead of it its source token's too (figr5): a composed sentence
 * code may say plainly where its reading would otherwise decide it.
 */
function statesByFormAhead(written: string, stood: readonly string[]) {
  return statesOnly(written, stood, "form", [], undefined, true);
}

/**
 * The same, whatever currency mark either side writes beside a figure: "₹50,000" of a page's "Rs.
 * 50,000", or "$1,650" of "1,650.00 USD". Still never a piece of a longer figure (CZ2), so "4.6%"
 * does not stand on "14.6%" here either. For a fact the judge let stand whose figures its sources
 * write in another way: it is said with its marker, never as not found (decision SXS2-P2-2).
 */
export function figuresStatedIn(written: string, stood: readonly string[]) {
  return statesOnly(written, stood, "anyMark");
}

/** The source a figure our code refused to work out is kept under, as no read (OWN84). */
export const workOutRefusedSource = "work_out_refused";

/** What a refusal kept says, ahead of its JSON. */
export const workOutRefusedPrefix =
  "Refused by our code, not in the read named: ";

/**
 * What a refusal of a working the decision layer did not read clearly as what its worker said
 * says, ahead of its JSON (sb-fix-1, F8): the result it would have come to and the places it took.
 * A clear no binds for the job.
 */
export const workOutNotShownPrefix = "Refused by our code, not shown as said: ";

/** The source a worked-out figure's read is kept under (OWN86). */
export const workOutSource = "work_out";

/** What a worked-out read says, ahead of its JSON: data our code wrote. */
export const workOutPrefix = "Worked out by our code, exactly: ";

/** The source a working our code found for a worker's own figure is kept under (OWN89). */
export const rederivedSource = "work_out_rederived";

/** What a re-derived working kept says, ahead of its JSON: data our code wrote. */
export const rederivedPrefix = "Worked out again by our code, exactly: ";

/** Our code's own records of figures: never a read of anything, so never a source of one. */
const ourFigureSources: ReadonlySet<string> = new Set([
  workOutRefusedSource,
  workOutSource,
  rederivedSource,
]);

/**
 * The tools whose kept text is words the worker wrote itself, never something read (sb-fix-3, the
 * fifth check's high): a document it made, read back. Kept by where the item came from, as its
 * `source` records when it is kept, never by its words.
 */
const workerWrittenSources: ReadonlySet<string> = new Set(["make_document"]);

/** What an `options` item may state a figure by: each offer's price as our code kept it. */
const keptOffersSchema = z.object({
  offers: z.array(
    z.object({
      title: z.string(),
      price: z
        .object({ amountMinor: z.number().int(), currency: z.string() })
        .optional(),
    })
  ),
});

/** How many digits of a currency come after the point (ISO 4217, as `Intl` knows it). */
function minorDigits(currency: string) {
  try {
    return (
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/**
 * The texts of a job's evidence item a figure of a claim may stand on (sb-fix-3, the fifth check's
 * high): a read's own words, by the kinds that are something read (`readKinds`). Never our code's
 * own records (a working is a source of its result alone, `figureSourcesOf`), never words the worker
 * wrote itself (a document it made, read back), and of an `options` item only each offer's price as
 * our code checked it against its page and kept it, written as its code and amount ("AUD 12.50"),
 * never its heading, which is the worker's own words. Empty for any other.
 */
export function figureTextsOf(item: EvidenceItem): readonly string[] {
  if (
    !readKinds.has(item.kind) ||
    ourFigureSources.has(item.source) ||
    workerWrittenSources.has(item.source)
  ) {
    return [];
  }
  if (item.kind !== "options") return readFromItem(item);
  try {
    const kept = keptOffersSchema.safeParse(JSON.parse(item.text));
    if (!kept.success) return [];
    const prices = kept.data.offers.flatMap(({ price }) => {
      if (price === undefined || !/^[A-Z]{3}$/u.test(price.currency)) return [];
      const digits = minorDigits(price.currency);
      return [
        `${price.currency} ${(price.amountMinor / 10 ** digits).toFixed(digits)}`,
      ];
    });
    if (prices.length === 0) return [];
    return item.url !== undefined && /^https?:\/\//iu.test(item.url)
      ? [prices.join("\n"), item.url]
      : [prices.join("\n")];
  } catch {
    return [];
  }
}

/**
 * What a lead may say a fact under it was read from (sb-fix-3): a read's own words as a figure's
 * source has them (`figureTextsOf`), and of a working of ours, its result with its period alone,
 * never another figure of its record. Empty for anything else, so a fact citing only words the
 * worker wrote itself stands on nothing read.
 */
export function leadTextsOf(item: EvidenceItem): readonly string[] {
  const record = workedRecordOf(item);
  return record === undefined
    ? figureTextsOf(item)
    : [withPeriod(record.result, record.per)];
}

/** A working of our code's, as its record keeps it: the result, and the words for what it is. */
interface WorkedRecord {
  readonly source: typeof workOutSource | typeof rederivedSource;
  /** "A$3,750". */
  readonly result: string;
  /** "A$12.50 a month × 25 = A$312.50 a month; ...". */
  readonly worked: string;
  /** The worker's words for what the result is and what each input is: a `work_out` record's. */
  readonly labels: readonly string[];
  readonly per?: Period | undefined;
}

/** A `work_out` record: the working, its result and what each figure is, as our code wrote them. */
const workOutRecordSchema = z.object({
  worked: z.string(),
  result: z.object({
    value: z.string(),
    is: z.string(),
    per: z.enum(periods).optional(),
  }),
  inputs: z.array(z.object({ is: z.string() })),
});

/** A `work_out_rederived` record: the working and its result, as our code wrote them. */
const rederivedRecordSchema = z.object({
  worked: z.string(),
  result: z.string(),
  per: z.enum(periods).optional(),
});

/** A record of our code's working, read back from what our code wrote; undefined for any other. */
function workedRecordOf(item: EvidenceItem): WorkedRecord | undefined {
  try {
    if (item.source === workOutSource && item.text.startsWith(workOutPrefix)) {
      const parsed = workOutRecordSchema.safeParse(
        JSON.parse(item.text.slice(workOutPrefix.length))
      );
      if (!parsed.success) return undefined;
      const { result, worked, inputs } = parsed.data;
      return {
        source: workOutSource,
        result: result.value,
        worked,
        labels: [result.is, ...inputs.map(({ is }) => is)],
        per: result.per,
      };
    }
    if (
      item.source === rederivedSource &&
      item.text.startsWith(rederivedPrefix)
    ) {
      const parsed = rederivedRecordSchema.safeParse(
        JSON.parse(item.text.slice(rederivedPrefix.length))
      );
      if (!parsed.success) return undefined;
      return {
        source: rederivedSource,
        result: parsed.data.result,
        worked: parsed.data.worked,
        labels: [],
        per: parsed.data.per,
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** A place a figure of a claim may be stated: a text, where it came from, and what it is. */
export interface FigureSource {
  /** The evidence id, or `request`. */
  readonly id: string;
  readonly text: string;
  /** A working of ours the claim cites: its result alone is a source, with its record. */
  readonly worked?: WorkedRecord | undefined;
}

/**
 * Where a claim's figures may be stated (sb-fix-1, F2): their request, each read of the job (a
 * kind that is something read, `readKinds`, never our code's own records), the reads the claim
 * cites first; and of a working of ours the claim cites, its result alone. Words a worker wrote
 * itself (its findings' notes, a search's query) are no source, and neither is any other figure
 * a working's record writes.
 */
export function figureSourcesOf(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[],
  request: string,
  /**
   * Only the reads the claim cites (sb-fix-3, the fifth check's medium): a research claim's figure
   * is stated by what it cites and their request, never by a figure an uncited read happens to
   * write.
   */
  only: "every read" | "cited" = "every read"
): readonly FigureSource[] {
  const cited = (item: EvidenceItem) => claim.evidence.includes(item.id);
  const reads = evidence.filter(
    (item) =>
      figureTextsOf(item).length > 0 && (only === "every read" || cited(item))
  );
  const worked = evidence.flatMap((item) => {
    if (!cited(item)) return [];
    const record = workedRecordOf(item);
    // Its result with its period, as the reader reads it back: "A$3,750 a year" (sb-fix-3).
    return record === undefined
      ? []
      : [
          {
            id: item.id,
            text: withPeriod(record.result, record.per),
            worked: record,
          },
        ];
  });
  return [
    ...(request.trim() === "" ? [] : [{ id: "request", text: request }]),
    ...[
      ...reads.filter(cited),
      ...reads.filter((item) => !cited(item)),
    ].flatMap((item) =>
      figureTextsOf(item).map((text) => ({ id: item.id, text }))
    ),
    ...worked,
  ];
}

/** A figure our code refused, and whether a read the claim cites writing it excuses it. */
interface RefusedFigure {
  readonly figure: Located;
  /** A working the decision layer read as not what its worker said: a read may still write it. */
  readonly shownWrong: boolean;
}

const notShownSchema = z.object({ result: z.string() });

/** The figures our code refused for this job (OWN84, sb-fix-1 F8). */
function refusedFiguresOf(
  evidence: readonly EvidenceItem[]
): readonly RefusedFigure[] {
  return evidence
    .filter((item) => item.source === workOutRefusedSource)
    .flatMap((item): readonly RefusedFigure[] => {
      try {
        if (item.text.startsWith(workOutRefusedPrefix)) {
          const figure = z
            .string()
            .safeParse(
              JSON.parse(item.text.slice(workOutRefusedPrefix.length))
            );
          const read = figure.success ? readFigure(figure.data) : undefined;
          return read === undefined
            ? []
            : [{ figure: read, shownWrong: false }];
        }
        if (item.text.startsWith(workOutNotShownPrefix)) {
          const record = notShownSchema.safeParse(
            JSON.parse(item.text.slice(workOutNotShownPrefix.length))
          );
          const read = record.success
            ? readFigure(record.data.result)
            : undefined;
          return read === undefined ? [] : [{ figure: read, shownWrong: true }];
        }
        return [];
      } catch {
        return [];
      }
    });
}

/**
 * Whether a claim states a figure our code refused (decisions OWN84, OWN91, sb-fix-1 F8): one the
 * read it was named from does not write, or the result of a working the decision layer read as
 * not what its worker said. Found wrong, as a quote not in the page it cites is (ANA1's third rule),
 * so it is taken out, never said with the marker. Every token of the claim is weighed, a range's
 * ends included, by the one reader's normal form the safe way (`couldBeRefused`): a refused "A$15"
 * is found as "AUD 15", "15 Australian dollars", "A$15.00", "A$15–A$20", "A$ -15", "15$", "15 aud"
 * or a bare "$15" that could be it. "15 users" is a count, never a refused A$15. A working's
 * refused result stands where a read the claim cites writes that very figure.
 */
export function statesARefusedFigure(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[]
) {
  const refused = refusedFiguresOf(evidence);
  if (refused.length === 0) return false;
  const cited = evidence.filter((item) => claim.evidence.includes(item.id));
  const citedFigures = cited.flatMap((item) => figuresIn(figureTextsOf(item)));
  // A figure a read the claim cites writes stands, whatever our code refused of a working: a worker
  // that named the wrong read or worked it wrong is no reason to drop a page's own figure (sb-fix-3,
  // the fifth check's low, "remove only what is shown wrong"). Only a figure read whole stands so.
  const writtenByCited = (token: Token) =>
    (token.class === "figure" || token.class === "range_end") &&
    token.figure.after === undefined &&
    citedFigures.some(
      (each) => sameFigure(each, token.figure) && each.after === undefined
    );
  return (
    tokensOf(claim.text).some((token) =>
      refused.some(
        ({ figure }) =>
          (couldBeRefused(token, figure) ||
            couldBeScaledRefused(token, figure)) &&
          !writtenByCited(token)
      )
    ) || refused.some(({ figure }) => writesRefusedLoosely(claim.text, figure))
  );
}

/**
 * Whether a claim said with its marker states only what some source of its job writes (decisions
 * OWN78, OWN90, sb-fix-1 F1 and F2): every number-like token in it, whatever the reader made of
 * it, is stated by a read of the job, their own request, or the result of a working of ours the
 * claim cites (`figureSourcesOf`): an amount, a per cent, a time or a count the same figure in the
 * normal form, a date, an id or an ordinal the same as written. No class passes unchecked: a count
 * may be money the reader could not attach ("900€"), and a token the reader cannot class passes only
 * where a source writes it the very same, or a small number in words where one writes its count in
 * digits (`sameStated`, JDG10), and is then read on the decision layer at that place (JDG14). Held on a job over their own records, where the
 * marker says nothing read could confirm it a second way (ANA1), never that a figure came from
 * nowhere: a time a worker inferred ("free from 11.55") or a sum it did in its head over their mail
 * and our code could not work out again is cut, not said marked. The decision layer then reads each
 * as what the claim says it is (`figuresReadAsClaimed`).
 */
export function doubtStatesWhatWasRead(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[],
  request: string
) {
  const stated = figureSourcesOf(claim, evidence, request).flatMap((source) =>
    tokensOf(source.text)
  );
  // An id that leaves its owner out, of exactly one reference (`statedAmong`).
  return tokensOf(claim.text).every(
    (token) => statedAmong(token, stated, (each) => each).length > 0
  );
}

/**
 * The one reader's rule for what a lead, a table's cell or a clause may say (sb-fix-3, the fifth
 * check's high; decisions OWN85, CZ2): every number-like token of it is one a token of these
 * sources states (`sameStated`): a figure the same in the normal form, its currency, scale, sign
 * and period included, never a piece of a longer one, and either end of a range or a date's whole
 * as its own token; a date, an id, a version or a link the same as written. A token the reader
 * leaves unclassed is stated by nothing, and a number in words only by the same word, or a
 * figure of its value, in the sources. `anyMark`: a figure's currency mark may differ ("₹50,000"
 * of "Rs. 50,000"), for a fact said with its marker, never plainly (SXS2-P2-2).
 */
/** Each link, mail address and number to call a text writes, whole and lower case. */
function addressesOf(text: string) {
  return [
    ...text
      .normalize("NFKC")
      .matchAll(
        /https?:\/\/[^\s<>"')\]]+|www\.[^\s<>"')\]]+|[\w.+-]+@[\w-]+\.[\w.-]+|\+\d[\d ()-]{6,}\d/gu
      ),
  ].map(([found]) =>
    found
      .replace(/[.:/,;-]+$/u, "")
      .replaceAll(/[\s()-]/gu, "")
      .toLowerCase()
  );
}

/**
 * Whether a phrase of number words is an amount, a per cent or a scale: a scale word in it, or a
 * currency's or a per cent's sign or words after it. Read by the reader's own grammar of a
 * figure, the safe way: such a phrase is held to what the sources state. Only for words a typed
 * question reads after code (`value`), never where nothing does (`form`, sc-fix).
 */
/**
 * A per cent's or a currency's sign or words right after a phrase of number words. A code is one of
 * the reader's own closed list (`codesOnNumbers`), never any three letters: read without case,
 * "three are live" had "are" for a currency, and a plan's own count was held as money (fx-final).
 */
const signAfter = new RegExp(
  `^\\s?(?:%|per\\s?cent|percent|\\p{Sc}|(?:${codesOnNumbers})(?![\\p{L}])|(?:[\\p{L}]+\\s)?(?:dollars?|rupees?|euros?|pounds?|yen|yuan|bucks|quid))`,
  "iu"
);

function weighty(
  text: string,
  phrase: { readonly at: number; readonly end: number }
) {
  const words = text.slice(phrase.at, phrase.end).toLowerCase();
  const after = text.slice(phrase.end);
  return (
    /(?<![\p{L}])(?:hundreds?|thousands?|millions?|billions?|trillions?|lakhs?|crores?|point)(?![\p{L}])/u.test(
      words
    ) ||
    signAfter.test(after) ||
    /\p{Sc}\s?$/u.test(text.slice(Math.max(0, phrase.at - 4), phrase.at))
  );
}

/**
 * How `statesOnly` holds a text: `value`, a figure the same in the normal form, for words the
 * decision layer reads after code or a fact already read (a lead's facts, a table's cells, a
 * reason, a plan's sentence); `anyMark`, the same with any currency mark, for a fact said with its
 * marker; `form`, every token stated by form alone with nothing about it left to read (the word
 * after it, a period phrase the reader does not read) and every phrase of number words held,
 * whatever follows it, for words nothing reads after code: a gap, the worker's question, the
 * opener, a part as asked (sc-fix).
 */
/** How a text's tokens are held: by value, by any mark, by form, or by value as a cell alone (OWN216). */
type HeldBy = "value" | "anyMark" | "form" | "cell";

/** Whether a figure's value is this one, exactly. */
const sameValue = (value: Fraction, each: Pick<Located, "value">) =>
  each.value.top * value.bottom === value.top * each.value.bottom;

/**
 * A phrase of number words as a text writes it, whole, with the word after it (sc-fix), its stop
 * aside, and the words ahead of it in its sentence (figr5, `wordsAheadOf`).
 */
function phraseKeyOf(
  text: string,
  phrase: { readonly at: number; readonly end: number },
  ahead: string
) {
  const plain = normalisedText(text);
  return JSON.stringify([
    plain
      .slice(phrase.at, phrase.end)
      .toLowerCase()
      .replaceAll(/[\s-]+/gu, " "),
    wordAfterForm(wordAfterOf(plain.slice(phrase.end))),
    ahead,
  ]);
}

/** An unvalued token's key with some of its parts left out (`unvaluedKey`). */
const keyWithout = (key: string, places: readonly number[]) =>
  key
    .split("|")
    .map((part, at) => (places.includes(at) ? "" : part))
    .join("|");

/**
 * An unvalued token's key with the units ahead of it left out, and those past its clause too
 * (fx-final, fd-fix OWN191, `unvaluedKey`).
 */
const unitless = (key: string) => keyWithout(key, [3, 5]);

/** An unvalued token's key with the units past its clause left out (fd-fix, OWN191). */
const beyondless = (key: string) => keyWithout(key, [5]);

function statesOnly(
  written: string,
  stood: readonly string[],
  by: HeldBy,
  /** Counts our own code gave the words' writer (the opener's), each stated by our code. */
  ours: readonly OurCount[] = [],
  /** Their own request, whose nouns a count of ours may count (fx-final). */
  request?: string,
  /** By form, the words ahead of each token are its source token's too (figr5, `wordsAheadDiffer`). */
  withAhead = false
) {
  // Money named in words with no figure beside it, where nothing reads the words after code
  // (fx-final): "Plan B costs पाँच सौ rupees" or "dreihundert Euro" is a figure nobody checked.
  if (by === "form" && moneyInWords(written)) return false;
  // Every link, address and number to call is one a source writes, whole (CZ2's links).
  const statedLinks = new Set(stood.flatMap(addressesOf));
  if (!addressesOf(written).every((link) => statedLinks.has(link)))
    return false;
  const writtenTokens = tokensOf(written);
  const claimed = writtenTokens.filter(
    (token) => !(token.class === "not_figure" && token.why === "link")
  );
  if (claimed.length === 0) return true;
  // Where asked (`statesByFormAhead`), by form the words ahead of each token in its sentence are
  // its source token's too (figr5, R5; the cold check's CF47-2 and F4): "Up to $500" never stands
  // on "From $500". Only the very same words are proof (`wordsAheadOf`). Otherwise every token's
  // words ahead read as none, so `statesByForm` and value mode are as they were.
  const aheadIn = (text: string, tokens: readonly Token[]) =>
    withAhead && by === "form" ? wordsAheadOf(text, tokens) : () => "";
  const writtenAhead = aheadIn(written, writtenTokens);
  const statedTexts = stood.map((text) => {
    const tokens = tokensOf(text);
    return { text, tokens, ahead: aheadIn(text, tokens) };
  });
  const statedLed = statedTexts.flatMap(({ tokens, ahead }) =>
    tokens.map((token) => ({ token, ahead: ahead(placeOf(token).at) }))
  );
  const stated = statedLed.map(({ token }) => token);
  const statedWords = new Set(
    stated.flatMap((token) =>
      token.class === "unclassed" && token.why === "number_word"
        ? [token.written.toLowerCase()]
        : []
    )
  );
  const figuresLed = statedLed.flatMap(({ token, ahead }) =>
    token.class === "figure" || token.class === "range_end"
      ? [{ figure: token.figure, ahead }]
      : []
  );
  const figuresStated = figuresLed.map(({ figure }) => figure);
  const phrases = numberPhrasesIn(written);
  // Each phrase of number words the sources write, with the word after it and, by form, the words
  // ahead of it.
  const statedPhrases = new Set(
    statedTexts.flatMap(({ text, ahead }) =>
      numberPhrasesIn(text).map((phrase) =>
        phraseKeyOf(text, phrase, ahead(phrase.at))
      )
    )
  );
  // Digits the reader cannot value stand only on the very same digits a source writes, under the
  // same sign and the same letters after them ("9,90 €" of "9,90 €", "25.000 €" of "25.000 Euro",
  // "21,400 providers" where a page shows no grouping; never "₹5L" of "₹5Cr"): a copy says just
  // what its page says, never a value code read.
  const keyBy = by === "form" ? "form" : undefined;
  const sourceEntries = statedTexts.flatMap(({ text, tokens, ahead }) =>
    tokens.flatMap((token) => {
      const key = unvaluedKey(text, token, keyBy);
      return key === undefined
        ? []
        : [
            {
              key,
              beyond: unvaluedWordsBeyond(text, token),
              ahead: ahead(placeOf(token).at),
            },
          ];
    })
  );
  const sourceKeys = sourceEntries.map(({ key }) => key);
  const verbatims = new Set(sourceKeys);
  // Each source's key with the units past its clause left out, for a claim that writes none there
  // (fd-fix, OWN191): "9,90 € a month" of "9,90 € a month, billed yearly" is as before.
  const withoutBeyond = new Set(sourceKeys.map(beyondless));
  // A key with its units ahead left out (fx-final), and the keys of sources that write none.
  const withoutUnits = new Set(sourceKeys.map(unitless));
  const bare = new Set(sourceKeys.filter((key) => key === unitless(key)));
  // The very same digits, sign and units; or a claim that writes no units of a source that does;
  // or, where a reading follows code, units a source leaves unwritten ("CHF 2 150 a month" of a
  // page's "Monatsmiete: CHF 2 150"). Never units that differ ("9,90 € a month" of "a year"), nor
  // units past the clause that differ ("9,90 €, billed monthly" of ", billed yearly").
  const verbatim = (key: string) =>
    verbatims.has(key) ||
    (key === beyondless(key) && withoutBeyond.has(key)) ||
    (key === unitless(key) && withoutUnits.has(key)) ||
    (by !== "form" && bare.has(unitless(key)));
  // By form, every word it writes past its clause is one that same source writes there too
  // (fd-close, OWN197): "9,90 € (GST included)" never stands on "9,90 € (plus GST)"; and the words
  // ahead of it are that source's (figr5).
  const verbatimByForm = (
    key: string,
    beyond: Parameters<typeof beyondWordsHeld>[0],
    ahead: string
  ) =>
    sourceEntries.some(
      (entry) =>
        (entry.key === key ||
          (key === beyondless(key) && beyondless(entry.key) === key) ||
          (key === unitless(key) && unitless(entry.key) === key)) &&
        entry.ahead === ahead &&
        beyondWordsHeld(beyond, entry.beyond)
    );
  // A count of ours stands only on positive proof of what it counts (fx-final; fd-fix, OWN193;
  // fd-close, OWN197, the figures verifier's medium): with nothing after it where it counts the
  // answer's own items and heads its sentence, no figure before it ("Here are your top 3.", never
  // "3 hotels sleep 4."); or named in the rest of its clause by the word our opener's own words name
  // it by ("3 options", "2 parts", "2 to skip"); or, for the options and the rows, named right after
  // it by a plural noun of their own request that their request writes beside no figure of its own
  // ("3 hotels" where they asked for hotels, never "4 stars" where they asked for 4-star hotels). No
  // other plural noun names one ("4 stars", "2 beds"). And every other figure in its sentence is a
  // count of ours that stands so too, those named by their request's nouns by one and the same noun,
  // so a count of ours is never said beside a figure it may be said of ("3 hotels rated 4 stars",
  // "3 hotels sleep 4", "3 hotels near the 2 beaches", "Here are 4 parts, 3 hotels each").
  const requestText = (request ?? "").normalize("NFKC").toLowerCase();
  const theirNouns = new Set(
    requestText.match(/[\p{L}]+/gu)?.map((noun) => singular(noun)) ?? []
  );
  // A word their request writes right after a figure of its own is a unit of that figure ("4-star",
  // "5 nights"), never what an answer's items are.
  const theirUnits = new Set(
    [...requestText.matchAll(/\p{N}[\s-]?([\p{L}]+)/gu)].map((found) =>
      singular(found[1] ?? "")
    )
  );
  const plainWritten = normalisedText(written);
  const lowerWritten = plainWritten.toLowerCase();
  // Where the sentence a place is in opens and ends: a stop, a mark or a new line and a space.
  const sentenceOf = (start: number, end: number) => {
    const before = plainWritten.slice(0, start);
    const opened = Math.max(
      0,
      ...[...before.matchAll(/[.!?\n]\s/gu)].map(
        (found) => found.index + found[0].length
      )
    );
    const closing = /[.!?](?=\s|$)|\n/u.exec(plainWritten.slice(end));
    return {
      opened,
      closed: closing === null ? plainWritten.length : end + closing.index,
    };
  };
  // Every figure the words write, by its place and its value: digits, a range's end, a number in
  // words, and digits the reader cannot value (no value).
  const figuresWritten: readonly FigurePlaced[] = [
    ...claimed.flatMap((token): readonly FigurePlaced[] =>
      token.class === "figure" || token.class === "range_end"
        ? [
            {
              at: token.figure.at,
              end: token.figure.end,
              value: token.figure.value,
            },
          ]
        : token.class === "unclassed" && token.why !== "number_word"
          ? [{ at: token.at, end: token.end, value: undefined }]
          : []
    ),
    ...phrases.map(({ at, end, value }) => ({ at, end, value })),
  ];
  // How one count of ours is named where it is written, on its own: "bare", "ours" (our opener's
  // own word for it), a noun of their request, or undefined where nothing proves what it counts.
  const namedAs = (
    start: number,
    at: number,
    counts: OurCount["counts"]
  ): string | undefined => {
    const after = lowerWritten.slice(at);
    if (/^\s*(?:$|[.,;:!?)\]])/u.test(after)) {
      const { opened } = sentenceOf(start, at);
      const heads =
        !/\p{N}/u.test(plainWritten.slice(opened, start)) &&
        !phrases.some((phrase) => phrase.at >= opened && phrase.at < start);
      return countsBare.has(counts) && heads ? "bare" : undefined;
    }
    // Our own name for what it counts, in the rest of its clause, with no figure before it: "3
    // options", "2 to skip", "the one I'd skip", "Across 4 parts".
    const clause = /^[^.,;:!?\n\p{N}]*/u.exec(after)?.[0] ?? "";
    if (
      new RegExp(`(?<![\\p{L}\\p{M}])${ourCountNames[counts]}`, "u").test(
        clause
      )
    ) {
      // No unit, period or basis anywhere in that clause but one their request writes.
      return (clause.match(/[\p{L}\p{M}][\p{L}\p{M}.]*/gu) ?? []).every(
        (each) => {
          const unit = unitOf(each);
          return unit === undefined || theirNouns.has(unit);
        }
      )
        ? "ours"
        : undefined;
    }
    if (counts !== "items" && counts !== "rows") return undefined;
    const word = /^\s([\p{L}\p{M}]+)(?![\p{L}\p{M}\p{N}'’-])/u.exec(after)?.[1];
    if (
      word === undefined ||
      word === singular(word) ||
      theirUnits.has(singular(word)) ||
      unitOf(word) !== undefined ||
      !theirNouns.has(singular(word))
    ) {
      return undefined;
    }
    // No unit, period or basis after it in its clause but one their request writes ("3 hotels a
    // night" is no count of hotels alone), and no word that makes it a count of each of something
    // ("3 hotels each", "3 hotels per city"). Only ever a hold.
    const rest = after.slice(word.length + 1);
    if (/^[\s,]+(?:per|each|every|apiece)(?![\p{L}])/u.test(rest)) {
      return undefined;
    }
    const units = unitsAhead(rest);
    return units === undefined ||
      units.split(" ").every((unit) => theirNouns.has(unit))
      ? singular(word)
      : undefined;
  };
  // How a figure written at a place stands as a count of ours, on its own, or undefined.
  const ourNaming = (
    value: Fraction | undefined,
    start: number,
    end: number
  ) => {
    if (value?.bottom !== 1n) return undefined;
    for (const { count, counts } of ours) {
      if (BigInt(count) !== value.top) continue;
      const named = namedAs(start, end, counts);
      if (named !== undefined) return named;
    }
    return undefined;
  };
  const oursOf = (value: Fraction | undefined, start: number, end: number) => {
    const named = ourNaming(value, start, end);
    if (named === undefined) return false;
    const { opened, closed } = sentenceOf(start, end);
    // Every other figure in its sentence a count of ours too, their request's nouns one noun.
    const nouns = new Set(named === "bare" || named === "ours" ? [] : [named]);
    for (const other of figuresWritten) {
      if (other.at < opened || other.at >= closed) continue;
      if (other.end > start && other.at < end) continue;
      const its = ourNaming(other.value, other.at, other.end);
      if (its === undefined) return false;
      if (its !== "bare" && its !== "ours") nouns.add(its);
    }
    return nouns.size <= 1;
  };
  return claimed.every((token) => {
    if (
      by === "form" &&
      token.class === "figure" &&
      token.figure.kind === "count" &&
      oursOf(token.figure.value, token.figure.at, token.figure.end)
    ) {
      return true;
    }
    if (token.class === "unclassed") {
      if (token.why !== "number_word") {
        const key = unvaluedKey(written, token, keyBy);
        if (key === undefined) return false;
        return by === "form"
          ? verbatimByForm(
              key,
              unvaluedWordsBeyond(written, token),
              writtenAhead(token.at)
            )
          : verbatim(key);
      }
      if (statedWords.has(token.written.toLowerCase()) && by !== "form") {
        return true;
      }
      const phrase = phrases.find(
        ({ at, end }) => token.at >= at && token.end <= end
      );
      if (by !== "form") {
        // A number in words: the same word in the sources, or its phrase's value a figure there,
        // wherever it is an amount, a per cent or a scale ("three thousand dollars", "eighteen
        // per cent", "two lakh"). A small count in words ("ask each for two introductions") is
        // the typed question's to read after code, as a count is in a plan's next step.
        if (phrase !== undefined && !weighty(written, phrase)) return true;
        return (
          phrase?.value !== undefined &&
          figuresStated.some(
            (each) =>
              each.kind !== "percent" &&
              sameValue(phrase.value ?? fraction(0n), each)
          )
        );
      }
      // Where nothing reads it after code, a number in words, whatever follows it (sc-fix: "It
      // saves ninety a month" and "Couldn't confirm the ninety a month add-on" were said on
      // nothing): its whole phrase with the word after it in the sources, or its phrase's value a
      // figure there with that same word after it. No form of words is let by unheld.
      if (phrase === undefined) {
        // The very same word, with the same words ahead of it (figr5).
        const ahead = writtenAhead(token.at);
        return statedLed.some(
          (each) =>
            each.token.class === "unclassed" &&
            each.token.why === "number_word" &&
            each.token.written.toLowerCase() === token.written.toLowerCase() &&
            each.ahead === ahead
        );
      }
      if (oursOf(phrase.value, phrase.at, phrase.end)) return true;
      const phraseAhead = writtenAhead(phrase.at);
      if (statedPhrases.has(phraseKeyOf(written, phrase, phraseAhead))) {
        return true;
      }
      const after = wordAfterOf(normalisedText(written).slice(phrase.end));
      return (
        phrase.value !== undefined &&
        figuresLed.some(
          ({ figure: each, ahead }) =>
            each.kind !== "percent" &&
            each.kind !== "time" &&
            sameValue(phrase.value ?? fraction(0n), each) &&
            wordAfterForm(each.after) === wordAfterForm(after) &&
            each.perUnread !== true &&
            ahead === phraseAhead
        )
      );
    }
    if (by === "form") {
      // And every word it writes past its own clause is one its source writes there (fd-close,
      // OWN197, the figures verifier's medium): "GST included" never stands on "plus GST".
      // And the words ahead of it in its sentence are that source's own (figr5).
      const ahead = writtenAhead(placeOf(token).at);
      return statedAmong(token, statedLed, ({ token: each }) => each).some(
        ({ token: each, ahead: theirs }) =>
          theirs === ahead &&
          statedByFormAlone(token, each) &&
          ((token.class !== "figure" && token.class !== "range_end") ||
            ((each.class === "figure" || each.class === "range_end") &&
              beyondWordsHeld(token.figure, each.figure)))
      );
    }
    if (
      by === "cell" &&
      (token.class === "figure" || token.class === "range_end")
    ) {
      // A cell value mode decides alone: its basis past its clause is its source's (OWN216).
      return statedAmong(token, stated, (each) => each).some(
        (each) =>
          (each.class === "figure" || each.class === "range_end") &&
          sameBasisBeyond(token.figure, each.figure)
      );
    }
    if (
      by === "value" ||
      by === "cell" ||
      (token.class !== "figure" && token.class !== "range_end")
    ) {
      return statedAmong(token, stated, (each) => each).length > 0;
    }
    const { figure } = token;
    return figuresStated.some(
      (each) =>
        each.kind === figure.kind &&
        sameValue(figure.value, each) &&
        (figure.per === undefined || figure.per === each.per)
    );
  });
}

/** Words that make a figure a bank offer, an EMI plan, a cashback or a coupon, never a price. */
const offerWords =
  /(?<![\p{L}])(?:bank offers?|card offers?|instant (?:bank )?discounts?|no[- ]cost emi|emis?|equated monthly|instal(?:l)?ments?|cashbacks?|cash back|coupons?|promo codes?|(?:credit|debit) card (?:offer|discount)s?|off (?:with|on|using|via) (?:[\p{L}&.-]+ ){0,3}(?:cards?|wallets?|upi)|interest[- ]free|pay in \d+|\d+ (?:interest[- ]free )?(?:payments|instal(?:l)?ments) of|afterpay|clearpay|klarna|affirm|sezzle|zip ?pay|pay later|bnpl|financing|monthly payments?)(?![\p{L}])/iu;
/** A figure: an amount, a percent, or months of a plan. */
const offerFigure =
  /(?:[$€£₹¥]|\b(?:rs\.?|inr|usd|aud)\s?)\s?\d|\d[\d,.]*\s?(?:%|percent\b|months?\b|mo\b)|\b\d[\d,.]*\s?(?:\/|per )\s?(?:month|mo)\b/iu;
/** The clause that says the net cost after it was not checked (F69). */
const negation = String.raw`(?:not|never|haven't|have not|hasn't|has not|couldn't|could not|can't|cannot|isn't|is not|aren't|are not|wasn't|was not)`;
const unchecked = String.raw`(?:verif(?:y|ied)|confirm(?:ed)?|check(?:ed)?|guarantee(?:d)?)`;
/** What the clause is about: the cost, the offer or the plan, never another fact (R3CY3). */
const costTopic = String.raw`(?:net|final|effective|costs?|prices?|totals?|savings?|offers?|discounts?|plans?|emis?|cashbacks?|coupons?|instal(?:l)?ments?|payments?|financing)`;
/**
 * "Not verified" only counts when it is said of the cost, the offer or the plan, in the same
 * clause (R3CY3): "Stock isn't confirmed." beside a bank offer said nothing about its net cost.
 */
const notVerifiedClause = new RegExp(
  [
    String.raw`\b${negation}\s+(?:been\s+)?(?:yet\s+)?${unchecked}\b[^.!?;\n]{0,50}?\b(?:${costTopic}|it|them|that|this|these|those)\b`,
    String.raw`\b${costTopic}\b[^.!?;\n]{0,40}?(?:\b${negation}\s+(?:been\s+)?(?:yet\s+)?${unchecked}\b|\bunverified\b|\bnot guaranteed\b)`,
    String.raw`\b(?:unverified|not guaranteed)\s+(?:[\p{L}-]+\s+){0,2}${costTopic}\b`,
  ].join("|"),
  "iu"
);

/**
 * The sentences that give a bank offer, EMI, cashback or coupon figure without saying the net cost
 * after it is not verified (F69). The rule was a line of the composing prompt with nothing to check
 * it; a sentence passes when it, or a sentence beside it on the same line, carries the clause.
 */
export function unhedgedOfferFigures(text: string): readonly string[] {
  // A label on its own line ("Bank offer:") reads with the line under it (R3CY3).
  const lines = text.replaceAll(/:[ \t]*\n+[ \t]*/gu, ": ").split(/\n+/u);
  return lines.flatMap((line) => {
    const sentences = line
      .split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}₹$€£•])/u)
      .map((sentence) => sentence.trim())
      .filter((sentence) => sentence !== "");
    return sentences.filter((sentence, at) => {
      if (!offerWords.test(sentence) || !offerFigure.test(sentence)) {
        return false;
      }
      const near = [sentences[at - 1], sentence, sentences[at + 1]];
      return !near.some(
        (one) => one !== undefined && notVerifiedClause.test(one)
      );
    });
  });
}

/** Whether every bank offer or EMI figure in the words carries the not-verified clause (F69). */
export function offerFiguresHedged(text: string) {
  return unhedgedOfferFigures(text).length === 0;
}

/** The claims themselves, for when no model could be asked or what it wrote did not hold. */
export function plainResult(claims: readonly WorkerClaim[]) {
  return claims.map((claim) => claim.text).join("\n");
}

/**
 * A worker's own numbering taken off a claim, "Pick 2:", "#1 -", "3.", so the only numbers a person
 * reads beside a card are the card's (decision CC6). The live baby-cot answer numbered its picks
 * from the worker's claims, which need not be the card's order.
 */
export function withoutPickNumbers(text: string) {
  return text
    .replace(
      /^\s*(?:(?:top\s+)?(?:pick|option|choice|no\.?|number|#)\s*#?\d+\s*[:.)\-–—]?\s*|\d+\s*[.)]\s+)/iu,
      ""
    )
    .trim();
}

/** A card row's name: "Comfy Baby Crib" from "1. Comfy Baby Crib · ₹8,999 · babies.example". */
function rowName(row: string) {
  const name = (row.replace(/^\s*\d+\.\s*/u, "").split(" · ")[0] ?? "")
    .replace(/…$/u, "")
    .trim()
    .toLowerCase();
  return name.length > 24 ? name.slice(0, 24) : name;
}

/**
 * The claims as lines numbered by the card, for when no model could put them together or what it
 * wrote did not hold (CC6): a claim that names a card's option gets that option's number and goes in
 * the card's order, and one that names none goes after, unnumbered. Never the worker's own numbers.
 */
export function numberedByCard(
  claims: readonly WorkerClaim[],
  rows: readonly string[]
) {
  const names = rows.map(rowName);
  const lines = claims.map((claim) => {
    const text = withoutPickNumbers(claim.text);
    const said = text.toLowerCase();
    const at = names.findIndex((name) => name !== "" && said.includes(name));
    return { text, number: at === -1 ? undefined : at + 1 };
  });
  const numbered = lines.flatMap(({ text, number }) =>
    number === undefined ? [] : [{ text, number }]
  );
  return [
    ...numbered
      .toSorted((left, right) => left.number - right.number)
      .map(({ text, number }) => `${String(number)}. ${text}`),
    ...lines
      .filter(({ number }) => number === undefined)
      .map(({ text }) => text),
  ].join("\n");
}

/** Words of three letters or more, as a set to look a name's words up in. */
function wordsOf(text: string) {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3);
}

/** How well a line names a row: its whole name, else how many of its first three words, two at least. */
function namingScore(said: string, row: string) {
  const name = rowName(row);
  if (name !== "" && said.includes(name)) return 10;
  const words = wordsOf(
    row.replace(/^\s*\d+\.\s*/u, "").split(" · ")[0] ?? ""
  ).slice(0, 3);
  const there = new Set(wordsOf(said));
  const found = words.filter((word) => there.has(word)).length;
  return words.length > 0 && found >= Math.min(2, words.length) ? found : 0;
}

/** A line that starts as one pick of a list: "2.", "#2", "Pick 2:", "• ", "- ". */
const pickMarker =
  /^\s*(?:(?:(?:top\s+)?(?:pick|option|choice|no\.?|number|#)\s*#?(\d+)|(\d+))\s*[:.),\-–—]?\s+|[•*\-–—]\s*)/iu;

/**
 * The why-lines beside a card, numbered from the card's kept rows (F70, CC6): a line that starts as a
 * pick takes the number of the row it names, and goes in the card's order; one that names no row
 * of the card is about a pick the card dropped, and goes ("• 3, Dream N Play Plus is sold out"
 * beside a card of two, the live baby-cot run). A line that is no pick stays, after the picks.
 */
/**
 * A second pick run into the line of the first ("1. Hamilton cot, sturdy. 2. Dream N Play is sold
 * out.") starts a line of its own, so it is judged as its own pick (R3CY4).
 */
const inlinePick = () =>
  /(?<=[.!?;])\s+(?=(?:(?:pick|option|choice|no\.?|number|#)\s*#?\d+|\d+[.)])\s)/giu;

export function whyFromCard(text: string, rows: readonly string[]) {
  if (rows.length === 0) return text;
  const picks: { number: number; text: string }[] = [];
  const rest: string[] = [];
  for (const line of text.replaceAll(inlinePick(), "\n").split("\n")) {
    const marker = pickMarker.exec(line);
    const body = (marker ? line.slice(marker[0].length) : line).trim();
    if (body === "") continue;
    const said = body.toLowerCase();
    const scores = rows.map((row) => namingScore(said, row));
    const best = Math.max(0, ...scores);
    if (!marker) {
      rest.push(line.trim());
      continue;
    }
    if (best === 0) continue;
    const given = Number(marker[1] ?? marker[2] ?? Number.NaN);
    const number =
      Number.isInteger(given) && scores[given - 1] === best
        ? given
        : scores.indexOf(best) + 1;
    if (picks.some((pick) => pick.number === number)) continue;
    picks.push({ number, text: body });
  }
  return [
    ...picks
      .toSorted((left, right) => left.number - right.number)
      .map(({ number, text: body }) => `${String(number)}. ${body}`),
    ...rest,
  ].join("\n");
}

/**
 * Whether every pick the words name ("My pick: ...", "I'd go with ...") beside a card names one of
 * its kept rows (R3CY4). A pick written from the claims, which still hold the options the card
 * dropped, could name one the card left out as sold out or unchecked.
 */
const picksOne =
  /^(?:[•*\-–—]\s*)?(?:my (?:top )?pick|top pick|the pick|i(?:'d| would)? (?:go with|pick|choose|recommend|suggest)|i recommend|go with|best (?:option|choice|bet|pick))\b/iu;

export function picksOnlyFromCard(text: string, rows: readonly string[]) {
  if (rows.length === 0) return true;
  const sentences = text
    .split(/\n+|(?<=[.!?])\s+/u)
    .map((sentence) => sentence.trim().toLowerCase())
    .filter((sentence) => picksOne.test(sentence));
  return sentences.every((sentence) =>
    rows.some((row) => namingScore(sentence, row) > 0)
  );
}

/** Every way a message can point at a card's option by its number. Made per call: it is global. */
const pickReferences = () =>
  /(?:^|\n)\s*(\d+)\s*[.)]|#\s*(\d+)\b|\b(?:pick|option|choice|number|no\.)\s*#?(\d+)\b/giu;

/**
 * Whether every option a message names by number is one the card has (CC6): "1." to "4." beside a
 * card of four, and never a 5 the worker's claims counted to. A message with no numbers holds.
 */
export function numbersOnlyFromCard(text: string, cardRows: number) {
  for (const match of text.matchAll(pickReferences())) {
    const number = Number(match[1] ?? match[2] ?? match[3]);
    if (!Number.isInteger(number) || number < 1 || number > cardRows) {
      return false;
    }
  }
  return true;
}

/**
 * The composer's system text (`system/fan-in-compose` and its parts): which sentences go in stays
 * code, and every sentence is a seed, joined by a space as the literals were (PRG41).
 */
function composeSystem(
  prompts: RegistryView,
  input: Parameters<typeof composeMessages>[1]
) {
  const card = input.card ?? [];
  // After a lead code said (SXS1-4) the words carry on from it, and are never told to lead with
  // the answer or to give the answer and why first, which the lead has given: told both that and
  // to name no pick, a composer named one of its own (the step's cold check, SXS1-12). So the
  // opening, the word count and the page's or file's lines are the said-before ones there.
  const afterLead = (input.saidBefore ?? []).length > 0;
  return joinRegistered(
    [
      prompts.text(
        afterLead
          ? "system/fan-in-compose.said-before"
          : "system/fan-in-compose"
      ),
      // After lines of code's that name no pick, the words are told so and name none either: told
      // "Their pick is said just before this" there, a composer backed a pick nobody named (the
      // y2 fold-in). A pick held unsaid, where they asked for none, is told as that (SXS2-P2-12).
      prompts.text(
        input.pickHeld === true
          ? "system/fan-in-compose.pick-none"
          : input.pickSaid
            ? "system/fan-in-compose.pick-said"
            : input.noPickSaid === true
              ? "system/fan-in-compose.no-pick-said"
              : "system/fan-in-compose.pick-open"
      ),
      prompts.text("system/fan-in-compose.plain"),
      ...(input.mostWords === undefined
        ? []
        : [
            afterLead
              ? prompts.text("system/fan-in-compose.most-words-after", {
                  most_words: input.mostWords,
                })
              : prompts.text("system/fan-in-compose.most-words", {
                  most_words: input.mostWords,
                }),
          ]),
      prompts.text("system/fan-in-compose.items"),
      ...((input.settled ?? []).length > 0
        ? [prompts.text("system/fan-in-compose.said-after")]
        : []),
      ...(input.shopping && card.length > 0
        ? [prompts.text("system/fan-in-compose.shopping-card")]
        : input.shopping
          ? [prompts.text("system/fan-in-compose.shopping")]
          : []),
      ...(input.flight
        ? [
            prompts.text(
              card.length > 0
                ? "system/fan-in-compose.flight-card"
                : "system/fan-in-compose.flight"
            ),
          ]
        : []),
      ...(input.withFile && !afterLead
        ? [prompts.text("system/fan-in-compose.with-file")]
        : []),
      ...(input.withPage && !afterLead
        ? [prompts.text("system/fan-in-compose.with-page")]
        : []),
      // Where nothing of code's follows the message, it may end on one specific offer (SXS2-4).
      ...(input.mayOffer === true
        ? [prompts.text("system/fan-in-compose.may-offer")]
        : []),
    ],
    " "
  );
}

export function composeMessages(
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly claims: readonly WorkerClaim[];
    /** The findings go out as a file too, so the message only has to carry the answer. */
    readonly withFile?: boolean | undefined;
    /**
     * Every finding and its source goes to them as a page with the message: ahead of it as its card
     * and pictures (decision PR9), or after it as its one card for research (W24). The message only
     * has to carry the answer.
     */
    readonly withPage?: boolean | undefined;
    /**
     * Lines that go out after this message as they are, read by code off what the system saw, such
     * as where a booking got to (decision VC2). The message never contradicts or repeats them.
     */
    readonly settled?: readonly string[] | undefined;
    /**
     * A shopping job: they have just seen the card of picks and the stores' photos, so the words
     * say why each pick, briefly, and leave the figures to the card (decision SC4).
     */
    readonly shopping?: boolean | undefined;
    /** A flight search: they have just seen the card of flights, so one short line on the pick (CC5). */
    readonly flight?: boolean | undefined;
    /**
     * The card's numbered rows as they read them under it. Every number in the message is one of
     * these, never one from the findings (decision CC6).
     */
    readonly card?: readonly string[] | undefined;
    /** The most words the message may run to, the answer first (FRS1, `bubbleCap.composeWords`). */
    readonly mostWords?: number | undefined;
    /** Their pick is said by code ahead of this message, so it names none of its own (RPK5). */
    readonly pickSaid?: boolean | undefined;
    /**
     * The lines code says ahead of this message name no pick, so it names none either and is never
     * told a pick was said (the y2 fold-in). Only beside `saidBefore`, and never with `pickSaid`.
     */
    readonly noPickSaid?: boolean | undefined;
    /**
     * The worker's pick is held unsaid: nothing backs it and they asked for none, so no pick, nor
     * "I haven't named a pick", is said ahead of this message, and it names none either (RPK5,
     * decision SXS2-P2-12). In place of `pickSaid`'s and `noPickSaid`'s words.
     */
    readonly pickHeld?: boolean | undefined;
    /**
     * The lines code says just before this message, as they go: the job's settled lead, its pick
     * and what could not be confirmed (RPK1 to RPK6, CY4). The message carries on from them, never
     * repeating them, in sentences (decision SXS1-4), and is told so in place of the opening, the
     * word count and the page's or file's lines that say to lead with the answer (SXS1-12).
     */
    readonly saidBefore?: readonly string[] | undefined;
    /**
     * No question and no card's offer of code's goes after this message, so it may end on one
     * specific offer of the next step (SXS2-4): an acceptance run of 2026-11-26 found every job's
     * hand-back told "no offer of more help", so none offered a next step. Left out, it may not.
     */
    readonly mayOffer?: boolean | undefined;
  }
): readonly LlmMessage[] {
  const settled = input.settled ?? [];
  const saidBefore = input.saidBefore ?? [];
  const card = input.card ?? [];
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: composeSystem(prompts, input),
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<person_asked>\n${asUntrustedData(input.request)}\n</person_asked>${card.length > 0 ? `\n<card>\n${card.map((row) => asUntrustedData(row)).join("\n")}\n</card>` : ""}${saidBefore.length > 0 ? `\n<said_before>\n${saidBefore.map((line) => asUntrustedData(line)).join("\n")}\n</said_before>` : ""}\n<findings>\n${input.claims.map((claim) => asUntrustedData(card.length > 0 ? withoutPickNumbers(claim.text) : claim.text)).join("\n")}\n</findings>${settled.length > 0 ? `\n<said_after>\n${settled.map((line) => asUntrustedData(line)).join("\n")}\n</said_after>` : ""}`,
        },
      ],
    },
  ];
}

/**
 * A shopping or flight answer, after its card and photos (decisions SH1,
 * CC5): one bubble that says why each pick, with whatever else must be said folded into it as a line
 * of short clauses, then one with the offer or the question. Nothing empty goes, so it is one bubble
 * when there is no ending. The live baby-cot run sent five: the why, a gap, "That doesn't cover
 * everything you asked.", a PIN code question and the offer.
 */
export function shoppingBubbles(input: {
  /** Why each pick, as composed, or the kept picks in the card's words. */
  readonly why: string;
  /** Fixed lines that must be said: the fine print, a store that would not be read, one gap. */
  readonly notes: readonly string[];
  /** The one offer, or the one question the job asks. */
  readonly ending?: string | undefined;
}): readonly string[] {
  // Clauses run on in one line; one that ends on a link ends its line, so the link stays whole.
  let notes = "";
  for (const note of input.notes) {
    const clause = note.trim();
    if (clause === "") continue;
    const ended = /[.!?)]$|https?:\/\/\S+$/u.test(clause)
      ? clause
      : `${clause}.`;
    notes =
      notes === ""
        ? ended
        : `${notes}${/https?:\/\/\S+$/u.test(notes) ? "\n" : " "}${ended}`;
  }
  const first = [input.why.trim(), notes]
    .filter((part) => part !== "")
    .join("\n");
  return [first, input.ending?.trim() ?? ""].filter((part) => part !== "");
}

/** One piece of a hand-back: the composed answer's, or a fixed note's (by its place). */
interface HandBackPiece {
  readonly text: string;
  readonly isLine: boolean;
  readonly note?: number | undefined;
}

/** Pieces packed in order into bubbles of at most `most` words, a link counted as one. */
function packPieces(pieces: readonly HandBackPiece[], most: number) {
  const bubbles: string[] = [];
  let last: HandBackPiece | undefined;
  for (const piece of pieces) {
    const current = bubbles.at(-1);
    const apart =
      piece.isLine ||
      (last?.note === undefined) !== (piece.note === undefined) ||
      /https?:\/\/\S+$/u.test(current ?? "");
    const joined =
      current === undefined
        ? undefined
        : `${current}${apart ? "\n" : " "}${piece.text}`;
    if (joined !== undefined && wordsShownIn(joined) <= most) {
      bubbles[bubbles.length - 1] = joined;
    } else {
      bubbles.push(piece.text);
    }
    last = piece;
  }
  return bubbles;
}

/** A hand-back's bubbles, as `handBackBubbles` packs them, and what they could not hold. */
interface HandBackPacking {
  readonly bubbles: readonly string[];
  /** What did not fit, for the page, the card or "Want the rest?" to hold. */
  overflow?: string;
  /** A note the answer is cut for went with the overflow, beside words of the answer that did not. */
  lost?: true;
}

/**
 * The bubbles of what tells them of a health need they let us keep (decision SXR3I-93), packed as
 * any piece is, in order and whole: every one of them goes, whatever the shape leaves the rest.
 */
function pinnedBubbles(pinned: string, most: number) {
  return packPieces(
    piecesOf(pinned, most).map((piece): HandBackPiece => ({
      text: piece.text,
      isLine: piece.isLine,
    })),
    most
  );
}

/**
 * A job's hand-back held to the founders' shape (FRS1, 2026-11-16): at most `shape.bubbles`
 * bubbles of at most `shape.bubbleWords` words each, then the one offer or question as its own.
 * The answer is cut at sentence ends, never inside an address or a quote. Where a page or a card
 * holds the findings, what must be said in fixed words (a stage, the fine print, a refused store)
 * is kept ahead of the answer's later sentences, and the answer's first bubble ahead of the notes.
 * Where nothing holds them (`answerFirst`), the answer is kept whole ahead of the notes, so what
 * they asked for is in the bubbles. What does not fit comes back as `overflow`, for the page, the
 * card or "Want the rest?" to hold: nothing is dropped silently.
 */
export function handBackBubbles(input: {
  readonly why: string;
  readonly notes: readonly string[];
  readonly ending?: string | undefined;
  readonly cap: BubbleCap;
  readonly answerFirst?: boolean | undefined;
  /**
   * Where the notes do not all fit, the notes of `notes` kept first, in this order, each still said
   * at its own place among them (decision SXS2-P2-5, as its cold check put it right, SXS2-P2-10):
   * the lines code says whatever else is (a press or a stage, the fine print, a refused store, a
   * figure left out; TF1, TF17, FP1, SH4, OG6), then the one marker for what nothing read could
   * confirm (ANA1), ahead of every other note, the gap and the file's lines among them. Where one
   * marked `cut` would not fit, the answer is cut shorter for it, to its first piece at least, and
   * only as far as that helps: a press nothing confirmed and the marker are never left out for the
   * answer's later words where its first piece leaves them room.
   */
  readonly holds?:
    | readonly { readonly note: string; readonly cut?: true | undefined }[]
    | undefined;
  /**
   * What tells them of a health need they let us keep, with the answer's first line it goes under
   * (decision SXR3I-93): its bubbles lead, whole, and no cut takes any of it. The shape holds the
   * rest after them as it holds any hand-back, so a press, a stage or the marker keeps its place
   * there. On e2e-memory's allergy scenario the marker and a refused site took the room, and the
   * shape cut "I couldn't find out: Peanut cross-contact cannot be ruled out." to the page.
   */
  readonly pinned?: string | undefined;
  /**
   * The answer's first words went ahead of these, pinned (SXR3I-93): a note marked `cut` may cut
   * what is left of the answer to none, since its head is said already.
   */
  readonly leadSaid?: true | undefined;
}): HandBackPacking {
  const most = input.cap.bubbleWords;
  const pinned = input.pinned?.trim() ?? "";
  if (pinned !== "") {
    const rest = handBackBubbles({
      ...input,
      pinned: undefined,
      leadSaid: true,
    });
    return {
      ...rest,
      bubbles: [...pinnedBubbles(pinned, most), ...rest.bubbles],
    };
  }
  // An ending over one bubble (a worker's question may run to 240 characters) is cut at its words:
  // its last bubble is the ending, and what leads into it takes a bubble of the answer's room, so
  // no bubble is over the words and there are never more than the shape's bubbles plus one (F3Y6).
  const ending = input.ending?.trim() ?? "";
  const endingBubbles =
    ending === ""
      ? []
      : packPieces(
          piecesOf(ending, most).map((piece): HandBackPiece => ({
            text: piece.text,
            isLine: false,
          })),
          most
        );
  if (endingBubbles.length > 1) {
    const leadIn = endingBubbles.length - 1;
    const bodyRoom = input.cap.bubbles - leadIn;
    const body: HandBackPacking =
      bodyRoom > 0
        ? handBackBubbles({
            ...input,
            ending: undefined,
            cap: { ...input.cap, bubbles: bodyRoom },
          })
        : {
            bubbles: [],
            overflow: [input.why, ...input.notes]
              .map((part) => part.trim())
              .filter((part) => part !== "")
              .join(" "),
          };
    const packed: HandBackPacking = {
      bubbles: [...body.bubbles, ...endingBubbles],
    };
    if (body.overflow !== undefined && body.overflow !== "") {
      packed.overflow = body.overflow;
    }
    if (body.lost === true) packed.lost = true;
    return packed;
  }
  const room = input.cap.bubbles;
  const why: HandBackPiece[] = [...piecesOf(input.why, most)];
  const notes = input.notes.flatMap((note, at) => {
    const clause = note.trim();
    if (clause === "") return [];
    const ended = /[.!?)]$|https?:\/\/\S+$/u.test(clause)
      ? clause
      : `${clause}.`;
    return [
      piecesOf(ended, most).map((piece): HandBackPiece => ({
        text: piece.text,
        isLine: false,
        note: at,
      })),
    ];
  });
  const fits = (pieces: readonly HandBackPiece[]) =>
    packPieces(pieces, most).length <= room;
  const allNotes = notes.flat();
  // The answer's first bubble, or all of it that fits where nothing else holds it; one piece at least.
  // Where its head went ahead, pinned, and a page, a card or a file holds the rest, nothing left of it
  // goes ahead of the notes (SXR3I-93): that first bubble is the pinned one.
  const leadRoom = input.answerFirst === true ? room : 1;
  const headAhead = input.leadSaid === true && input.answerFirst !== true;
  let lead = why.length === 0 || headAhead ? 0 : 1;
  if (!headAhead) {
    while (
      lead < why.length &&
      packPieces(why.slice(0, lead + 1), most).length <= leadRoom
    ) {
      lead += 1;
    }
  }
  let kept: readonly HandBackPiece[] | undefined;
  let left: readonly HandBackPiece[] = [];
  let lost = false;
  for (let upTo = why.length; upTo >= lead; upTo -= 1) {
    const pieces = [...why.slice(0, upTo), ...allNotes];
    if (fits(pieces)) {
      kept = pieces;
      left = why.slice(upTo);
      break;
    }
  }
  if (kept === undefined) {
    // Too many notes for the room: the answer's lead, then each note whole where it still fits, in
    // their order, those that hold first, in theirs, each said at its own place. Where a note marked
    // `cut` would not fit, the answer is cut shorter, to its first piece at least and only as far as
    // that helps (SXS2-P2-5, SXS2-P2-10): with the marker chosen ahead of every note, "I pressed ...
    // Please check before trying again." went to the overflow, which nothing beside a card sends.
    const holds = input.holds ?? [];
    const rankOf = (note: readonly HandBackPiece[]) => {
      const text = input.notes[note[0]?.note ?? -1]?.trim();
      return holds.findIndex((held) => held.note.trim() === text);
    };
    const held = notes
      .filter((note) => rankOf(note) >= 0)
      .toSorted((one, other) => rankOf(one) - rankOf(other));
    const order = [...held, ...notes.filter((note) => rankOf(note) < 0)];
    const cutFor = held.filter((note) => holds[rankOf(note)]?.cut === true);
    const chooseUpTo = (upTo: number) => {
      const taken = new Set<readonly HandBackPiece[]>();
      for (const note of order) {
        const trial = notes.filter((one) => taken.has(one) || one === note);
        if (fits([...why.slice(0, upTo), ...trial.flat()])) taken.add(note);
      }
      return taken;
    };
    const missing = (taken: ReadonlySet<readonly HandBackPiece[]>) =>
      cutFor.filter((note) => !taken.has(note)).length;
    let upTo = lead;
    let taken = chooseUpTo(upTo);
    // To its first piece at least, or to none where its head went ahead, pinned (SXR3I-93).
    const shortest = input.leadSaid === true ? 0 : 1;
    for (
      let shorter = lead - 1;
      shorter >= shortest && missing(taken) > 0;
      shorter -= 1
    ) {
      const trial = chooseUpTo(shorter);
      if (missing(trial) < missing(taken)) {
        upTo = shorter;
        taken = trial;
      }
    }
    kept = [
      ...why.slice(0, upTo),
      ...notes.filter((note) => taken.has(note)).flat(),
    ];
    left = [
      ...why.slice(upTo),
      ...notes.filter((note) => !taken.has(note)).flat(),
    ];
    lost = missing(taken) > 0 && (upTo > 0 || input.leadSaid === true);
  }
  const bubbles = [
    ...packPieces(kept, most),
    input.ending?.trim() ?? "",
  ].filter((bubble) => bubble !== "");
  const overflow = left
    .map((piece) => piece.text)
    .join(" ")
    .trim();
  const packed: HandBackPacking = { bubbles };
  if (overflow !== "") packed.overflow = overflow;
  if (lost) packed.lost = true;
  return packed;
}

/**
 * Whether the lines a hand-back leads with run past the founders' shape (FRS1) on their own: a
 * ranking, the pick, each option's price line or the line that it has none (STY3) are said whole
 * ahead of anything composed after them, so the shape cuts them and only a page holds what it cut
 * (STY11, STY13). Packed as the shape packs them: lines that do not fill two bubbles evenly run
 * past it before their words do.
 */
export function leadOutrunsMessage(lines: readonly string[], cap: BubbleCap) {
  if (lines.length === 0) return false;
  return (
    handBackBubbles({
      why: lines.join("\n"),
      notes: [],
      cap,
      answerFirst: true,
    }).overflow !== undefined
  );
}

/** One part of a full answer: a plan's part, or a job's one answer (OWN5). */
export interface FullAnswerPart {
  /** A plan's part, by its label. */
  readonly heading?: string | undefined;
  readonly basis?: string | undefined;
  /** The ranking's heading and its numbered items, then what to skip (OWN4). */
  readonly ranked: readonly string[];
  /** How many of `ranked`, from its end, are its numbered items, the lowest last. */
  readonly items?: number | undefined;
  readonly skip?: string | undefined;
  /**
   * Under a count's list, how many more its line counts (QCN43): said right under the list and never
   * leaving, so the names and it add up to the line's count whatever the room.
   */
  readonly more?: string | undefined;
  /** A comparison's rows, where no ranking leads. */
  readonly table: readonly string[];
  /** Other facts that stood, once each. */
  readonly facts: readonly string[];
  /** Facts nothing read could confirm, each with its marker (ANA1). */
  readonly doubted: readonly string[];
  /**
   * What it found is on the answer's page too, as a research part's is: what did not fit may be
   * said to be there. A part read from their own records never is (SXS3-14, per part; OWN6).
   */
  readonly onPage?: boolean | undefined;
}

/** A line of a full answer, with where it came from, for what may leave it past its room. */
interface PlacedLine {
  readonly line: string;
  /** The part it is of, or none for the opener and the lines after the parts. */
  readonly part?: number | undefined;
  /** In the order lines leave past the room: facts, a table's rows, items, a skip, the opener. */
  readonly leaves?: "fact" | "row" | "item" | "skip" | "opener" | undefined;
}

/**
 * Several lists as one, first of each, then second of each, and on: what each worker found, so an
 * answer that holds only its first lines holds every worker's, and a cut from its end takes from
 * each alike (decision DDD2: a comparison's chat answer held five lines of its first option and none
 * of the second).
 */
export function interleaved<T>(lists: readonly (readonly T[])[]) {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let at = 0; at < longest; at += 1) {
    for (const list of lists) {
      const item = list[at];
      if (item !== undefined) out.push(item);
    }
  }
  return out;
}

/**
 * A deep dive's or a research answer's whole message (decision OWN5): one fixed shape, complete
 * in the chat, rendered by code from what stood. In order: the opener; for each part its heading,
 * the basis, the ranked items, what to skip, the table's rows where nothing is ranked, the other
 * facts and the doubted ones; then the caveat, what of their records was read, the one thing it
 * could not see, the sources and the one next step. Held to one message (`most` characters), and
 * only ever by whole lines: past it, the other facts leave first, then a table's last rows, then
 * the lowest-ranked items (one stays), then what to skip, then the opener, and one line says where
 * they are: on the page where every one is a part of the page's, or how many did not fit where
 * not (a part of their own records is on no page). The caveat, the read's line, what it could not
 * see, the notes, the sources and the next step always go: the read's line says how far back what
 * every row says reaches (the step's cold check: a cut mid-line lost it, and the sources). Never
 * "Want the rest?". What tells them of a health need they let us keep (`pinned`, SXR3I-93) goes
 * right under the opener, whole, and never leaves, and a line of it is said nowhere else; the
 * opener above them then stays too, as an answer's first line (decision OWN26). Pure.
 */
export function fullAnswer(input: {
  readonly opener?: string | undefined;
  /** The lines that tell them of a health need they let us keep, as the hand-back read them. */
  readonly pinned?: readonly string[] | undefined;
  /** Lines are pinned under it, so it stays first whatever the room, as an answer's first line. */
  readonly openerStays?: boolean | undefined;
  readonly parts: readonly FullAnswerPart[];
  readonly caveat?: string | undefined;
  readonly readLines: readonly string[];
  readonly couldNotSee?: string | undefined;
  /** Code's own lines that go whatever the shape: a part not finished, a figure left out. */
  readonly notes?: readonly string[] | undefined;
  readonly sources?: string | undefined;
  readonly next?: string | undefined;
  readonly most: number;
  readonly restOnPage: string;
  /** The line for lines that left and are on no page, by how many. */
  readonly leftOut?: ((count: number) => string) | undefined;
}) {
  const notes = input.notes ?? [];
  const pinned = input.pinned ?? [];
  const pinnedLines = new Set(pinned);
  const unpinned = (line: string) => !pinnedLines.has(line);
  const placed: PlacedLine[] = [
    ...(input.opener === undefined
      ? []
      : [
          {
            line: input.opener,
            leaves:
              input.openerStays === true ? undefined : ("opener" as const),
          },
        ]),
    // Under the opener, whole, and never leaving (OWN26).
    ...pinned.map((line) => ({ line })),
    ...input.parts.flatMap((part, at): PlacedLine[] => {
      const items = Math.min(part.items ?? 0, part.ranked.length);
      return [
        ...(part.heading === undefined
          ? []
          : [{ line: `${part.heading}:`, part: at }]),
        ...(part.basis === undefined ? [] : [{ line: part.basis, part: at }]),
        ...part.ranked.map((line, place) => ({
          line,
          part: at,
          // The first item stays: a ranking is never said with none.
          leaves:
            place > part.ranked.length - items ? ("item" as const) : undefined,
        })),
        ...(part.more === undefined ? [] : [{ line: part.more, part: at }]),
        ...(part.skip === undefined
          ? []
          : [{ line: part.skip, part: at, leaves: "skip" as const }]),
        ...(part.ranked.length === 0
          ? part.table.map((line) => ({
              line,
              part: at,
              leaves: "row" as const,
            }))
          : []),
        ...[...part.facts, ...part.doubted].map((line) => ({
          line,
          part: at,
          leaves: "fact" as const,
        })),
      ].filter(({ line }) => unpinned(line));
    }),
  ];
  const tail = [
    ...(input.caveat === undefined ? [] : [input.caveat]),
    ...input.readLines,
    ...(input.couldNotSee === undefined ? [] : [input.couldNotSee]),
    ...notes,
    ...(input.sources === undefined ? [] : [input.sources]),
    ...(input.next === undefined ? [] : [input.next]),
  ].filter(unpinned);
  const textOf = (lines: readonly string[]) => [...lines, ...tail].join("\n");
  const whole = textOf(placed.map(({ line }) => line));
  if (whole.length <= input.most) return { text: whole, cut: false };
  // Lines leave from the end of each kind, kind by kind, until what stays fits with the line that
  // says where they went.
  const order = ["fact", "row", "item", "skip", "opener"] as const;
  const leaving = order.flatMap((kind) =>
    placed
      .map((entry, at) => ({ entry, at }))
      .filter(({ entry }) => entry.leaves === kind)
      .toReversed()
  );
  const gone = new Set<number>();
  const said = () => {
    const left = [...gone].map((at) => placed[at]);
    const onPage = (entry: PlacedLine | undefined) =>
      entry?.part !== undefined && input.parts[entry.part]?.onPage === true;
    const off = left.filter((entry) => !onPage(entry)).length;
    const moved = [
      ...(left.some(onPage) ? [input.restOnPage] : []),
      ...(off > 0 && input.leftOut !== undefined ? [input.leftOut(off)] : []),
    ];
    return textOf([
      ...placed.flatMap(({ line }, at) => (gone.has(at) ? [] : [line])),
      ...moved,
    ]);
  };
  for (const { at } of leaving) {
    if (said().length <= input.most) break;
    gone.add(at);
  }
  return { text: said(), cut: true };
}

/**
 * What a full answer's opener is told of the answer it opens (OWN5): our code's counts of what it
 * holds, and where it was read from, never a line of it, so nothing a page or a mail said reaches
 * the opener's model.
 */
export interface AnswerCounts {
  readonly ranked: number;
  /** Rows of their own records listed in our code's order, a count's list (QCN43), never ranked. */
  readonly listed: number;
  readonly skipped: number;
  readonly rows: number;
  readonly facts: number;
  readonly parts: number;
  /** Read from their own records, from what was read for them, or both. */
  readonly from:
    | "their own records"
    | "what was read for them"
    | "their own records and what was read for them";
}

/**
 * The one warm opening sentence of a full answer (OWN5), asked of the composer with their own words
 * and the answer's counts alone: at most `mostWords` words, held after by `openerHolds` to no
 * figure, link or name the lines code wrote and their words do not hold. Its seed is
 * `system/fan-in-compose.full-opener`.
 */
export function openerMessages(
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly counts: AnswerCounts;
    readonly mostWords: number;
  }
): readonly LlmMessage[] {
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: prompts.text("system/fan-in-compose.full-opener", {
            most_words: input.mostWords,
            ranked: input.counts.ranked,
            listed: input.counts.listed,
            skipped: input.counts.skipped,
            rows: input.counts.rows,
            facts: input.counts.facts,
            parts: input.counts.parts,
            from: input.counts.from,
          }),
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<person_asked>\n${asUntrustedData(input.request)}\n</person_asked>`,
        },
      ],
    },
  ];
}

/**
 * Whether an opener may go (OWN5): one sentence of at most `mostWords` words, every figure and link
 * in it one the lines or their words state, every name one they give, and nothing said as done.
 */
export function openerHolds(input: {
  readonly opener: string;
  readonly lines: readonly string[];
  readonly request: string;
  readonly mostWords: number;
  /** The answer's counts the opener was told (`openerMessages`): a count it says is one of them. */
  readonly counts?: AnswerCounts | undefined;
}) {
  const said = input.opener.trim();
  if (said === "" || said.includes("\n")) return false;
  if (said.split(/\s+/u).length > input.mostWords) return false;
  const sources = [input.request, ...input.lines];
  // The one reader, by form alone, since nothing reads the opener after code (sc-fix): "your 3
  // picks under $50" never stands on a line's "$500 a year".
  const counts: readonly OurCount[] =
    input.counts === undefined
      ? []
      : (
          [
            { count: input.counts.ranked, counts: "items" },
            { count: input.counts.listed, counts: "items" },
            { count: input.counts.skipped, counts: "skipped" },
            { count: input.counts.rows, counts: "rows" },
            { count: input.counts.facts, counts: "facts" },
            { count: input.counts.parts, counts: "parts" },
          ] as const
        ).filter(({ count }) => count > 0);
  if (!statesByForm(said, sources, counts, input.request)) return false;
  if (actionClaimedIn(said) !== undefined) return false;
  const known = new Set(
    sources.flatMap((source) =>
      source
        .normalize("NFKC")
        .toLowerCase()
        .split(/[^\p{L}\p{M}\p{N}]+/u)
        .filter(Boolean)
    )
  );
  const words = [...said.matchAll(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'’-]*/gu)];
  return words.every((match, at) => {
    const word = match[0];
    if (
      at === 0 ||
      !/^\p{Lu}/u.test(word) ||
      /^I(?:['’]\p{L}+)?$/u.test(word)
    ) {
      return true;
    }
    if (/[.!?:]\s*$/u.test(said.slice(0, match.index))) return true;
    return word
      .normalize("NFKC")
      .toLowerCase()
      .split(/[^\p{L}\p{M}\p{N}]+/u)
      .filter(Boolean)
      .every((token) => known.has(token));
  });
}

/**
 * How many words a composer may write after a lead code said, where a page or a file holds the
 * rest, so that its hand-back fits its shape with nothing cut (FRS1, the step's cold check
 * SXS1-11): the lead's lines, then the words, then what follows them in the same answer, then the
 * notes and the ending, packed as `handBackBubbles` packs them. A run of that many words with no
 * break is the hardest answer to pack, bubble by bubble in order, so any answer of no more words
 * fits too. Zero where fewer than `least` would fit: no words are written for a cut to drop. With
 * the acceptance run's own lines (06, 2026-11-26) its composer was asked for 30 or 55 words, and the
 * shape cut them, paid for, whole.
 */
export function wordsAfterLead(input: {
  readonly lead: readonly string[];
  /** What goes after the words in the same answer: its sources line, a doubt after the lead. */
  readonly after: readonly string[];
  readonly notes: readonly string[];
  readonly ending?: string | undefined;
  readonly cap: BubbleCap;
  /** The most a composer is asked for anywhere it is held to (`bubbleCap`). */
  readonly most: number;
  readonly least: number;
}) {
  for (let words = input.most; words >= input.least; words -= 1) {
    const run = `${Array.from({ length: words }, () => "word").join(" ")}.`;
    const { overflow } = handBackBubbles({
      why: [...input.lead, run, ...input.after].join("\n"),
      notes: input.notes,
      ending: input.ending,
      cap: input.cap,
      answerFirst: false,
    });
    if (overflow === undefined) return words;
  }
  return 0;
}

/**
 * What their own words ask the answer to carry besides the findings: the sources, and one pick
 * ("Give me a table with sources and your one pick", acceptance test 4). Read from the words, so
 * code can see the answer carries both, whatever a model wrote (decision XB6).
 */
export function askedToCarry(request: string) {
  return {
    sources: /\b(?:sources?|citations?|cite|references?|links?)\b/iu.test(
      request
    ),
    pick: /\b(?:(?:your|one|a|the|top)\s+(?:(?:one|single|top)\s+)?(?:pick|choice|recommendation)|recommend\w*|which (?:one|should|would|is (?:the )?best)|pick (?:one|the best|for me))\b/iu.test(
      request
    ),
  };
}

/**
 * A question of which one, or of the best or cheapest of something: "Which phone should I buy?",
 * "which of these is better", "the cheapest way to ...", "should we go with A or B". Wider than
 * `askedToCarry`'s pick on purpose, and only ever used to say that no pick is named.
 */
const asksWhichOne =
  /\bwhich\b(?:\s+[\p{L}\p{N}'’-]+){0,3}\s+(?:should|would|could|shall|is|are|do|does|to)\b|\b(?:the|your)\s+(?:best|better|cheapest|fastest|quickest|easiest|safest|top)\b|\b(?:best|better)\s+(?:option|choice|pick|fit|bet|one)\b|\bshould\s+(?:i|we)\s+(?:go with|pick|choose|get|buy|use|take)\b/iu;

/**
 * Whether their words ask for one option over the others, so a lead says plainly that it names no
 * pick where nothing backs one (ANA1, SXSY2-8), and says nothing of a pick where none was asked:
 * "I haven't named a pick" under a question of what to file, how often and where read as a slip
 * (the round-2 diagnosis's y2 fold-in). Their pick asked in so many words (`askedToCarry`), or a
 * question of which one or of the best (`asksWhichOne`). Read wide, since that line is true
 * wherever a worker's own pick could not be backed: it never adds a pick, and never asks a model
 * for one, which stays `askedToCarry`'s alone (XB6).
 */
export function asksForAChoice(request: string) {
  return askedToCarry(request).pick || asksWhichOne.test(request);
}

/** A line that names one pick, as the person reads it: "my pick", "I'd go with", "recommend". */
const namesAPick =
  /\b(?:pick|recommend\w*|go with|choose|best (?:option|choice|bet))\b/iu;

/** Every link the findings stood on, each once, as they stood. */
function linksOf(claims: readonly WorkerClaim[]) {
  return [
    ...new Set(
      claims.flatMap((claim) =>
        [...claim.text.matchAll(/https?:\/\/[^\s<>"')\]]+/gu)].map(([link]) =>
          link.replace(/[.,;:]+$/u, "")
        )
      )
    ),
  ];
}

/** How many of the findings' links go on a sources line under a short answer. */
const sourcesShown = 3;

/**
 * The line of sources a short answer ends on where they asked for sources (XB6, RV-1): the links
 * the findings stood on, then the pages the kept claims stand on, each once. Undefined where they
 * did not ask or there is none. `answerAsAsked` adds it where its words name no link.
 */
export function sourcesLineFor(input: {
  readonly request: string;
  readonly claims: readonly WorkerClaim[];
  readonly sources?: readonly string[] | undefined;
}) {
  if (!askedToCarry(input.request).sources) return undefined;
  const links = [
    ...new Set([...linksOf(input.claims), ...(input.sources ?? [])]),
  ].slice(0, sourcesShown);
  return links.length === 0 ? undefined : `Sources: ${links.join(" ")}`;
}

/**
 * The answer held to the shape they asked for (decision XB6), after the model's words are checked:
 * - its words where every number and link in them stood (`statesOnlyWhatStood`, the one reader);
 * - where they did not, the findings as they stood, led by the pick the model opened with when that
 *   line alone holds and a pick was asked for: acceptance test 4's fallback was the findings with their
 *   sources and no pick, 0 of 7 runs;
 * - and where they asked for sources and nothing left names one, the links the findings stood on,
 *   as a line of their own: test 4's accepted words had a pick and no link.
 * `pick` is a line naming one pick, asked for separately, for when nothing here holds one.
 */
export function answerAsAsked(input: {
  readonly written: string | undefined;
  readonly stood: readonly string[];
  readonly claims: readonly WorkerClaim[];
  /** The findings as they stood, numbered by the card where there is one. */
  readonly fallback: string;
  readonly request: string;
  /** Any other check the written words must pass, such as a card's numbers (CC6). */
  readonly alsoHolds?: (text: string) => boolean;
  readonly pick?: string | undefined;
  /**
   * The pages the kept claims stand on, from their evidence (`sourcesOfClaims`, RV-1): the
   * sources line's links where the claims' own text names none.
   */
  readonly sources?: readonly string[] | undefined;
  /** Their pick is said by code already, so none is added or kept from a model (RPK5). */
  readonly pickSaid?: boolean | undefined;
  /**
   * The sentences the decision layer read clearly as stating only what `stood` states, each figure
   * as what it says it is (`composedToRead`, OWN186): a sentence whose figures are the values its
   * sources write with other words around them goes on that yes, and no other that fails by form.
   */
  readonly read?: ReadonlySet<string> | undefined;
  /**
   * What a sentence may stand on by form, where it is narrower than `stood` (CF47-3): their own
   * words are a value's source, never a finding's form, so "The Brava kettle has a 3-year
   * warranty." echoing their "3-year warranty" over a kept "1-year" is read, never held by form.
   */
  readonly formStood?: readonly string[] | undefined;
}) {
  const carried = askedToCarry(input.request);
  const asked = { ...carried, pick: carried.pick && input.pickSaid !== true };
  const written = input.written?.trim() ?? "";
  const read = input.read ?? new Set<string>();
  const formStood = input.formStood ?? input.stood;
  // The one reader (sc-fix, live on main before): "$568" never stands on "$5,680", "3 Dec" never on
  // "30 Dec", "A$600" never on "US$600", a figure in words never on nothing. And by form, sentence
  // by sentence, or on the decision layer's clear yes (OWN186): "a 2-month warranty" never stands
  // on "2-year", "12 weeks" never on "12 business days", "A$20 per person" never on "A$20 total".
  const holds = (text: string) =>
    statesOnlyWhatStood(text, input.stood) &&
    composedSentencesOf(text).every(
      (sentence) => statesByFormAhead(sentence, formStood) || read.has(sentence)
    ) &&
    (input.alsoHolds?.(text) ?? true);
  let text = input.fallback;
  if (written !== "" && holds(written)) {
    text = written;
  } else if (asked.pick && !namesAPick.test(input.fallback)) {
    const opening = written.split("\n")[0]?.trim() ?? "";
    const lead =
      opening !== "" && namesAPick.test(opening) && holds(opening)
        ? opening
        : input.pick !== undefined && holds(input.pick)
          ? input.pick.trim()
          : undefined;
    if (lead !== undefined) text = `${lead}\n${input.fallback}`;
  }
  if (
    asked.pick &&
    !namesAPick.test(text) &&
    input.pick !== undefined &&
    holds(input.pick)
  ) {
    text = `${input.pick.trim()}\n${text}`;
  }
  if (asked.sources && !/https?:\/\//u.test(text)) {
    const line = sourcesLineFor(input);
    if (line !== undefined) text = `${text}\n${line}`;
  }
  return text;
}

/**
 * How many bubbles go beside a page (FRS2, widened by RV-1 and RV-10): the answer alone, one, or
 * two when they asked for sources or there is a thing it could not check to say. The caller holds
 * it to the founders' shape of two bubbles of 30 words.
 */
export function bubblesBesidePage(input: {
  readonly request: string;
  readonly gap: boolean;
}) {
  return askedToCarry(input.request).sources || input.gap ? 2 : 1;
}

/** Whether the answer still owes them a pick they asked for, so one is asked for on its own. */
export function owesAPick(request: string, text: string) {
  return askedToCarry(request).pick && !namesAPick.test(text);
}

/**
 * One line naming the pick from the findings, asked for on its own when the answer has none and
 * they asked for one (XB6). Its words are checked like any other: no number or link that did not
 * stand.
 */
export function pickMessages(
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly claims: readonly WorkerClaim[];
  }
): readonly LlmMessage[] {
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: prompts.text("system/fan-in-pick"),
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<person_asked>\n${asUntrustedData(input.request)}\n</person_asked>\n<findings>\n${input.claims.map((claim) => asUntrustedData(claim.text)).join("\n")}\n</findings>`,
        },
      ],
    },
  ];
}

/** A part's assignment as a few words for a clause: its first sentence, cut at a word (CC3). */
export function partInWords(assignment: string) {
  const first = (assignment.split(/(?<=[.!?])\s|\n/u)[0] ?? "")
    .replace(/[.!?]+$/u, "")
    .trim();
  if (first.length <= 60) return first;
  const cut = first.slice(0, 60);
  const space = cut.lastIndexOf(" ");
  return `${(space > 20 ? cut.slice(0, space) : cut).trim()}…`;
}

/** A page a job read, by its site and the address to open it at (ruling K12). */
export interface ClosestPage {
  readonly site: string;
  readonly url: string;
}

/** The site an address is on, "bankone.example", or undefined for one that is not a web page. */
function siteOfAddress(url: string | undefined) {
  if (url === undefined) return undefined;
  try {
    const { hostname, protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:"
      ? siteOf(hostname)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The sites that turned a reader away on this record: a store's, a page reader's or the browser's. */
function refusedSitesIn(evidence: readonly EvidenceItem[]) {
  const sites = new Set<string>();
  for (const item of evidence) {
    if (item.kind !== "refused") continue;
    const fromUrl = siteOfAddress(item.url);
    if (fromUrl !== undefined) sites.add(fromUrl);
    if (item.source === "browser_refused") sites.add(siteOf(item.text));
  }
  return sites;
}

/**
 * The closest pages a job read when nothing it found stood (W9, ruling K12): at most `most`, each
 * on a site of its own, in the order read, by the site and its link and never a title. Never a page
 * that turned a reader away, as its block page or a refusal on its site: the founders' tax research
 * listed a portal's "Request Rejected" page as read. Pure.
 */
export function closestPagesOf(
  evidence: readonly EvidenceItem[],
  most = 2
): readonly ClosestPage[] {
  const refused = refusedSitesIn(evidence);
  const closest: ClosestPage[] = [];
  for (const item of evidence) {
    if (closest.length >= most) break;
    if (item.kind !== "page" || item.source !== "web_fetch") continue;
    const site = siteOfAddress(item.url);
    const url = item.url === undefined ? undefined : shownLink(item.url);
    if (site === undefined || url === undefined || refused.has(site)) continue;
    if (closest.some((page) => page.site === site)) continue;
    const title = item.text.split("\n")[0] ?? "";
    if (
      isBlockPage(title, item.text) ||
      pageVerdict({ url, title, text: item.text }).verdict !== "ok"
    ) {
      continue;
    }
    closest.push({ site, url });
  }
  return closest;
}

// A finished job never says what was delivered is unavailable (OJ-2) -----------------------------

/** The most sentences of one composed answer the decision layer is asked about. */
const mostSentencesRead = 10;
const unavailableFrom = 0.7;
const unavailableIdPrefix = "says_unavailable_";
const unavailableArtifact = "question/fan-in.says-unavailable";

/** Its cache key: the code's own while the seed serves (decision PRG70). */
export function unavailableCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("says-unavailable-v2", [unavailableArtifact]);
}

/**
 * A composed answer's sentences, in order, as structure splits them: a line, and within it each
 * sentence ended by a stop (Latin, Devanagari's danda, CJK). What it was written as is kept, so the
 * answer is put back together from the ones that stay.
 */
export function sentencesOf(text: string): readonly string[] {
  return text.split("\n").flatMap(sentencesOfLine);
}

/**
 * One line's sentences. A full stop after a short capitalised word or a single letter ("U.S.",
 * "Apr.", "Dr.") is an abbreviation's and ends nothing (OX7): cutting there would put half a
 * sentence to the reading on its own.
 */
function sentencesOfLine(line: string): readonly string[] {
  const out: string[] = [];
  let current = "";
  for (const piece of line.split(/(?<=[.!?।。！？])\s+/u)) {
    current = current === "" ? piece : `${current} ${piece}`;
    const lastWord = current.split(/\s+/u).at(-1) ?? "";
    if (/^(?:\p{Lu}\p{Ll}{0,2}|(?:\p{L}\.)+\p{L})\.$/u.test(lastWord)) continue;
    out.push(current);
    current = "";
  }
  if (current !== "") out.push(current);
  return out
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}

/**
 * The text with these sentences of it taken out, every line and paragraph as written (OX7): a
 * sentence goes from its own line, and a line left empty goes with it.
 */
export function withoutSentences(text: string, gone: ReadonlySet<string>) {
  return text
    .split("\n")
    .flatMap((line) => {
      const sentences = sentencesOfLine(line);
      if (sentences.length === 0) return [line];
      const kept = sentences.filter((sentence) => !gone.has(sentence));
      return kept.length === 0 ? [] : [kept.join(" ")];
    })
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

/**
 * The one offer of the next step a composer may end its words on (SXS2-4): the last sentence of
 * its last line, where that asks, taken out so the hand-back says it last, after the lines code
 * says after the words, as its one ending (SXS3-3). The step's cold check found it said before
 * them, and "Want the rest?" after it. Words that end on no question, or are nothing but one, are
 * left as written.
 */
export function offerAtEnd(text: string) {
  const lines = text.trimEnd().split("\n");
  const sentences = sentencesOfLine(lines.at(-1) ?? "");
  // A script with no space after its stops (Chinese, Japanese) is one sentence to the splitter:
  // its last sentence starts after its last full-width stop.
  const spaceless =
    sentences.length === 1
      ? /^(.*[。！？])([^。！？]+？)$/u.exec(sentences[0] ?? "")
      : null;
  const before = spaceless?.[1] ?? sentences.slice(0, -1).join(" ");
  const offer = spaceless?.[2] ?? sentences.at(-1);
  const asIs = { said: text, offer: undefined };
  if (offer === undefined || !/[?？]$/u.test(offer)) return asIs;
  const said = [...lines.slice(0, -1), before].join("\n").trim();
  return said === "" ? asIs : { said, offer };
}

/**
 * One typed question per sentence (OJ-2): does it say that something the person asked for cannot be
 * given, is not available or is missing? The composer, which reads only the kept claims, wrote S04's
 * "Subscription totals and spreadsheet aren't available" for a spreadsheet that had already gone.
 * What the job could not check is said by code from its own gaps (the "couldn't confirm" line), and
 * a part of a job of several parts with nothing kept by `partNotCovered`; a sentence that goes here
 * is not said again otherwise (OX7, known issue OX-K2).
 */
export function unavailableQuestions(
  prompts: RegistryView,
  sentences: readonly string[]
): readonly DecideQuestion[] {
  return sentences
    .slice(0, mostSentencesRead)
    .map((_, at) =>
      asDecideQuestion(
        prompts.question(unavailableArtifact, { number: at + 1 }),
        { id: `${unavailableIdPrefix}${String(at)}` }
      )
    );
}

/**
 * The answer with each sentence the decision layer clearly read as "that isn't available" taken
 * out, or undefined when nothing would be left. A sentence it did not answer for stays.
 */
export function withoutUnavailable(
  sentences: readonly string[],
  answers: readonly DecideAnswer[]
) {
  const kept = sentences.filter(
    (_, at) =>
      at >= mostSentencesRead ||
      !yesFrom(answers, `${unavailableIdPrefix}${String(at)}`, unavailableFrom)
  );
  return kept.length === 0 ? undefined : kept;
}

// The words never promise a file that does not go (RSA101) --------------------------------------

const fileHereIdPrefix = "says_file_here_";
export const fileHereArtifact = "question/fan-in.says-file-here";

/** Its cache key (RSA101, RSA121). */
export function fileHereCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("says-file-here-v2", [fileHereArtifact]);
}

/**
 * Which files go with or after the words and which were held, as a person would know each (its
 * name or its kind), for the reading of sentences that say a file is here (RSA121): a sentence
 * promising a held one goes, whatever else goes. `sent` empty: nothing goes.
 */
export interface FilesSaid {
  readonly sent: readonly string[];
  readonly held: readonly string[];
}

/**
 * One typed question per sentence (RSA101): does it tell them a document or file of ours is here,
 * attached, sent or follows? Asked only where no document goes with the words: the live job of 5
 * December opened "Here's a short PDF with the transfer cost information" while its PDF was held.
 */
/** The most sentences one reading of whether a file is said to be here asks (RSA101, RSA102). */
export const fileHereMostAsked = mostSentencesRead;

export function fileHereQuestions(
  prompts: RegistryView,
  sentences: readonly string[]
): readonly DecideQuestion[] {
  return sentences.slice(0, mostSentencesRead).map((_, at) =>
    asDecideQuestion(prompts.question(fileHereArtifact, { number: at + 1 }), {
      id: `${fileHereIdPrefix}${String(at)}`,
    })
  );
}

/**
 * What code reads, by its words alone, as a file said to be here or sent: a stricter pass beside the
 * decision layer's reading, never in its place (RSA101). A sentence it reads goes whatever the
 * reading said; one it does not read is left to the reading.
 */
const filePromised = new RegExp(
  String.raw`\b(?:here(?:'s|’s| is| are)|attached|i(?:'ve|’ve| have)?\s+(?:attached|sent|made|put together|included|added)|(?:is|are)\s+(?:attached|below|on (?:its|their) way)|follows|you(?:'ll|’ll| will)\s+(?:find|get|see))\b[^.!?\n]{0,60}?\b(?:pdf|docx?|word (?:file|doc|document)|document|file|spreadsheet|sheet|csv|deck|slides|attachment|report)\b`,
  "iu"
);

/**
 * Whether code reads a sentence, by its words alone, as saying a file is here or sent (RSA101): it
 * only ever drops a sentence beside the decision layer's reading, never keeps one (RSA102).
 */
export function filePromisedByCode(sentence: string) {
  return filePromised.test(sentence);
}

/**
 * The sentences that may go where a document was held (RSA101, RSA121): every one the decision
 * layer gave a clear no that it says a file is here or sent other than one that goes, and, where
 * nothing goes (`byCode`), that code's words do not read as one; beside a file that goes, code's
 * words read any promise, of that file too, so they do not decide there. One past those asked, or
 * with no answer, does not go (closed): a promise of a file that is not sent is never said.
 * `read` is the answers and the bar the caller read them at, from an arm that counts for the
 * question (`countedReading`, ARM2), or undefined for no reading. Undefined where nothing would be
 * left.
 */
export function withoutFilePromises(
  sentences: readonly string[],
  read:
    | { readonly answers: readonly DecideAnswer[]; readonly bar: number }
    | undefined,
  byCode = true
) {
  const kept = sentences.filter((sentence, at) => {
    if (byCode && filePromised.test(sentence)) return false;
    if (read === undefined || at >= mostSentencesRead) return false;
    const { answers, bar } = read;
    const answer = answers.find(
      ({ id }) => id === `${fileHereIdPrefix}${String(at)}`
    );
    const chance = chanceOfYes(answer);
    return chance !== undefined && chance < bar;
  });
  return kept.length === 0 ? undefined : kept;
}

/**
 * The gaps a person reads, without our own machinery's lines (OJ-2): the figures check's line that a
 * number was left out is about our check, not about what they asked, and on S04 it was the one gap
 * said ("Couldn't confirm: A number could not be matched ..."). The claim it held stays held.
 */
export function gapsOfTheirAsk(gaps: readonly string[]) {
  const machinery = new Set([
    heldFigureLine,
    heldNumberLine,
    heldNumberLineBefore,
    heldDerivedLine,
    heldTableLine,
  ]);
  return gaps.filter((gap) => !machinery.has(gap.trim()));
}

/**
 * The gaps of their ask a person is told, in the order they are said, the same in the message, on
 * the page and in every made file (decision CNX1): nothing about our tools or stand-ins
 * (`personFacingGaps`) and none of our own checks' lines (`gapsOfTheirAsk`). The page and the files
 * took the first stored gap, often the figures check's own line, and dropped the gap the message
 * named; each takes its one gap from here.
 */
export function gapsToSay(gaps: readonly string[]) {
  return gapsOfTheirAsk(personFacingGaps(gaps));
}

/**
 * The gaps a person may read, each held to the one reader as a lead's words are (sb-fix-3, the
 * fifth check's medium): a sentence of a gap with a figure that neither their own request nor a
 * read of the job states ("Couldn't confirm GST on the A$3,570 yearly total") is not said, so a
 * worker's own total never arrives framed as a gap; the gap keeps its other sentences, and goes
 * where none is left. Our own checks' lines are said as they are.
 */
export function gapsStated(
  gaps: readonly string[],
  request: string,
  evidence: readonly EvidenceItem[],
  /**
   * The sentences the decision layer read clearly as stating only what their sources state, each
   * figure as what it says it is (`toReadOnTheDecisionLayer`, fx-final): a sentence whose figures
   * are the same values its sources write, with other words around them, is said on that yes.
   */
  read: ReadonlySet<string> = new Set()
): readonly string[] {
  const sources = [request, ...evidence.flatMap(figureTextsOf)];
  return gaps.flatMap((gap) => {
    if (gapsOfTheirAsk([gap]).length === 0) return [gap];
    const said = heldSentencesOf(gap)
      .filter(
        (sentence) => statesByForm(sentence, sources) || read.has(sentence)
      )
      .join(" ")
      .trim();
    return said === "" ? [] : [said];
  });
}

/** A text's sentences, whole and trimmed, as `gapsStated` and `questionStated` hold them. */
function heldSentencesOf(text: string) {
  return text
    .split(/(?<=[.!?])\s+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}

/**
 * The sentences of a job's gaps and its worker's question that code cannot hold by form alone but
 * whose every figure is a value their sources write (fx-final, the final verifier's mediums): "Couldn't
 * confirm if the $1,299 price includes GST" of a read's "MacBook Air $1,299", "Want me to pay the
 * $450 invoice?" of "Amount due: $450". Each is read on the decision layer, as a research claim's
 * figures are, and said only on its clear yes; a sentence with a figure no source states is never
 * asked, and stays out.
 */
export function toReadOnTheDecisionLayer(
  texts: readonly string[],
  request: string,
  evidence: readonly EvidenceItem[]
): readonly string[] {
  const sources = [request, ...evidence.flatMap(figureTextsOf)];
  return [
    ...new Set(
      texts.flatMap((text) =>
        gapsOfTheirAsk([text]).length === 0
          ? []
          : heldSentencesOf(text).filter(
              (sentence) =>
                !statesByForm(sentence, sources) &&
                !moneyInWords(sentence) &&
                statesOnlyWhatStood(sentence, sources)
            )
      )
    ),
  ];
}

/**
 * A composed answer's sentences, as `answerAsAsked` holds them and `composedToRead` sends them to be
 * read (OWN186): the composer's own splitter (`sentencesOf`, line by line, never at "U.S." or
 * "Apr.", OX7), the same pieces both ways, so a sentence read is exactly the one looked up. A line
 * with no stop of its own (a bullet, a pick line) is one piece.
 */
function composedSentencesOf(text: string) {
  return sentencesOf(text);
}

/**
 * The sentences of a composed answer, its opening line and a pick line asked for on its own that
 * code cannot hold by form (OWN186) but whose every figure is a value `stood` writes: "The deposit
 * is A$200." of "Deposit: A$200". Each is read on the decision layer as a research claim's figures
 * are, and goes only on its clear yes (`answerAsAsked`'s `read`); a sentence with a figure nothing
 * stood states, or money in words, is never asked, and the findings go as they stood. A sentence
 * whose words ahead of a figure differ from its source's is read (figr5: "Rooms are A$180 a
 * night." of "Rooms from A$180 a night").
 */
export function composedToRead(
  texts: readonly (string | undefined)[],
  stood: readonly string[],
  /** What a sentence may stand on by form, as `answerAsAsked`'s `formStood` (CF47-3). */
  formStood: readonly string[] = stood
): readonly string[] {
  return [
    ...new Set(
      texts.flatMap((text) =>
        text === undefined
          ? []
          : composedSentencesOf(text).filter(
              (sentence) =>
                !statesByFormAhead(sentence, formStood) &&
                !moneyInWords(sentence) &&
                statesOnlyWhatStood(sentence, stood)
            )
      )
    ),
  ];
}

/**
 * The worker's one question as a person may read it (sc-fix), or undefined: held whole to the one
 * reader as a gap is (`gapsStated`), against their own words and the job's reads, so "Want me to
 * book Plan B at A$3,570 a year?" never goes where nothing read states A$3,570 a year. A question
 * with any sentence that does not hold is not said, and the offer code words takes its place.
 */
export function questionStated(
  question: string | undefined,
  request: string,
  evidence: readonly EvidenceItem[],
  /** As `gapsStated`'s: sentences the decision layer read clearly as stated (fx-final). */
  read: ReadonlySet<string> = new Set()
): string | undefined {
  if (question === undefined) return undefined;
  const sources = [request, ...evidence.flatMap(figureTextsOf)];
  const sentences = heldSentencesOf(question);
  return sentences.length > 0 &&
    sentences.every(
      (sentence) => statesByForm(sentence, sources) || read.has(sentence)
    )
    ? question
    : undefined;
}

/**
 * Whether our figures check held a figure, and why, so code says in plain words that one is left
 * out (OG6): `gapsOfTheirAsk` takes the check's own lines away, and without this nothing said so.
 * A table that does not add up is said as that; any other held figure as one we could not check.
 */
export function figureHeldIn(gaps: readonly string[]) {
  const said = new Set(gaps.map((gap) => gap.trim()));
  if (said.has(heldTableLine)) return "table" as const;
  return said.has(heldFigureLine) ||
    said.has(heldNumberLine) ||
    said.has(heldNumberLineBefore) ||
    said.has(heldDerivedLine)
    ? ("figure" as const)
    : undefined;
}

/** The most figures a "left out" line names before it counts the rest. */
const mostNamed = 3;

/** A check on the figure's table came out broken: its rows do not add up (OF2). */
function brokeTable(checked: CheckedFigure) {
  return (checked.tableChecks ?? []).some(
    ({ verdict }) => verdict === "breaks"
  );
}

/** Each figure's label once, in the order its code wrote them. */
function labelsOf(figures: readonly CheckedFigure[]) {
  return [...new Set(figures.map((checked) => checked.figure.label))];
}

/**
 * What a code job's own checks left out, read from its record by code (OF2): the label of every
 * figure that did not stand, so a line saying one is left out names it, those whose table does not
 * add up apart; and whether its rows are proven, that is at least one check ran on its tables and
 * every one holds, with no figure left out. Labels are the job's own words, said as its figures are.
 * A figure or a table checked again stands on its last check, as `keptWorkOf` reads it (CZ6), and
 * a label one of its figures stands under is never named as left out: a figure with proof is said
 * (CMA1, MG2).
 */
export function figuresLeftOutOf(evidence: readonly EvidenceItem[]) {
  const lastOfEach = new Map(
    [...checkedFiguresOf(evidence).values()].map((checked) => [
      checked.figure.id,
      checked,
    ])
  );
  const standing = new Set(
    [...lastOfEach.values()]
      .filter((checked) => figureStands(checked))
      .map((checked) => checked.figure.label)
  );
  const failed = [...lastOfEach.values()].filter(
    (checked) => !figureStands(checked) && !standing.has(checked.figure.label)
  );
  const tables = [
    ...new Map(
      [...checkedTablesOf(evidence).values()].map((checked) => [
        JSON.stringify(checked.tableCheck),
        checked,
      ])
    ).values(),
  ];
  return {
    labels: labelsOf(failed),
    tableLabels: labelsOf(failed.filter((checked) => brokeTable(checked))),
    // Those our recompute worked out otherwise, on a table that holds: found wrong (ANA4), so the
    // line that names them says that, never that they could not be checked (JM1).
    differentLabels: labelsOf(
      failed.filter(
        (checked) =>
          checked.check.verdict === "mismatch" && !brokeTable(checked)
      )
    ),
    rowsProven:
      failed.length === 0 &&
      tables.length > 0 &&
      tables.every(({ outcome }) => outcome.verdict === "holds"),
  };
}

/** The first few labels, as a list a line names after the count it states (OF2). */
export function namedFigures(labels: readonly string[]) {
  return labels.slice(0, mostNamed).join(", ");
}
