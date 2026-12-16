/**
 * An option's worker's rows, settled against what the judge let stand (decision SXSY2-7), as a
 * comparison's rows are (RPK3): a row stands only on facts that stood, or that nothing read could
 * confirm and nothing found wrong, said with its marker (ANA1); every fact under it gives the
 * option's name; and a cell with a figure its sources do not state is left blank, since nobody's
 * page states it. What the pick across options says for why is the stood facts' own words that
 * name the option, cut to what their sources state, never the worker's (CZ1). A hand-back that
 * would leave an item without a row is sent back once before it is taken (`rowsOwed`, SXSY2-14),
 * so the tables never rest only on a field a worker may leave out. Pure.
 */
import { leadTextsOf, statesOnlyWhatStood } from "../../orchestration/fan-in";
import {
  aboutKey,
  heldClauses,
  itemKey,
  rowKey,
} from "../../orchestration/pick";
import type { LeadPair } from "../../orchestration/pick";
import type {
  EvidenceItem,
  WorkerClaim,
  WorkerReport,
} from "../../orchestration/report";
import { ownOption } from "./plan";
import type { ResearchGrid } from "./plan";

/** One item of an option, as code settled it: kept on the worker's judged result. */
export interface SettledGridRow {
  /** The item's place in the plan, from 0. */
  readonly item: number;
  /** One per column, or one for an item with none; empty where a figure did not stand. */
  readonly cells: readonly string[];
  /** It rests on a fact nothing read confirmed, said with its marker (ANA1). */
  readonly doubted: boolean;
  /** The stood facts under it that name the option, held to what their sources state. */
  readonly reason: string;
  /** The first sentence of each fact under it that nothing read confirmed. */
  readonly doubts: readonly string[];
}

/** Runs of letters and digits, lower case. */
function tokensOf(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((token) => token !== "");
}

/**
 * Whether a fact gives the option's name, its words whole and in order: "Otter" in "Otter Business
 * costs $20 a seat". A plan job names a product and its facts name its plans, so a tier after the
 * name still names it; a fact that names none of it says nothing about this option.
 */
export function mentions(option: string, text: string) {
  const name = tokensOf(option);
  const words = tokensOf(text);
  if (name.length === 0) return false;
  for (let at = 0; at + name.length <= words.length; at += 1) {
    if (name.every((word, offset) => words[at + offset] === word)) return true;
  }
  return false;
}

/** A fact's first sentence, for a doubt said in one line. */
function firstSentenceOf(text: string) {
  const [first] = text.split(/(?<=[.!?])\s+/u);
  return (first ?? text).trim();
}

/** What a row is settled against: one option's worker's hand-back and what was judged of it. */
interface Settling {
  readonly grid: ResearchGrid;
  readonly report: WorkerReport;
  /** The text of each claim the judge supported that is still said as found. */
  readonly stood: ReadonlySet<string>;
  /** The text of each claim nothing read confirmed and nothing found wrong. */
  readonly unconfirmed: ReadonlySet<string>;
  readonly evidence: readonly EvidenceItem[];
  readonly request: string;
  readonly said?: ((claim: WorkerClaim) => string) | undefined;
  /**
   * The decision layer's clear yeses (sb-fix-3, the fifth check's high): a row's by `rowKey`, that
   * its facts are about this very option and its cells state what they say of it; a fact's by
   * `aboutKey`, that it is about this very option and speaks for choosing it. Left out, no row
   * stands and no fact gives a reason. An item of one cell's by `itemKey`, that the cell answers
   * that item of this option (PBU4). `mentions` only ever refuses.
   */
  readonly about?: ReadonlySet<string> | undefined;
  /** Whether rows are settled as if every reading said yes: only to see what a worker owes. */
  readonly unasked?: true | undefined;
}

/** How a settling reads one claim: its words as said, and the texts it cites that were read. */
function readerOf(input: Settling) {
  const byId = new Map(input.evidence.map((item) => [item.id, item]));
  const asSaid = input.said ?? ((claim: WorkerClaim) => claim.text);
  // What it was read from, the address it was read at too, as a lead's facts are (SXS2-P2-1).
  const readOf = (claim: WorkerClaim) =>
    claim.evidence.flatMap((id) => {
      const item = byId.get(id);
      return item === undefined ? [] : leadTextsOf(item);
    });
  const standsRead = (claim: WorkerClaim) =>
    input.stood.has(claim.text) && readOf(claim).length > 0;
  return { asSaid, readOf, standsRead };
}

/** An item's cells as code shows them: one per column, or one, each blank its sources do not state. */
function gridCellsOf(
  cells: readonly string[],
  columns: number,
  sources: readonly string[]
) {
  return Array.from({ length: Math.max(1, columns) }, (_, at) => {
    const cell = cells[at] ?? "";
    // Value mode decides a cell alone: its basis is its source's too (nx-figures, OWN216).
    return cell !== "" && statesOnlyWhatStood(cell, sources, { basis: true })
      ? cell
      : "";
  });
}

/**
 * Whether an item's cells answer it, on the decision layer's clear yes (PBU4): a fact filed under
 * a row as its support is not the row's value ("charged in USD" under a cost, "24/7 online support"
 * under ease of use, both of 2026-12-10's private copies). An item of columns is held to its
 * columns by the row reading alone, cell by cell.
 */
function answersItem(
  input: Settling,
  option: string,
  item: string,
  cells: readonly string[]
) {
  if (input.unasked === true || cells.length !== 1) return true;
  const [cell = ""] = cells;
  return input.about?.has(itemKey(option, item, cell)) === true;
}

/** Whether a fact is lent an option: it names it, and the decision layer read it as about it. */
function lentHere(input: Settling, option: string, fact: string) {
  return (
    mentions(option, fact) &&
    (input.unasked === true ||
      input.about?.has(aboutKey(option, fact, "choose")) === true)
  );
}

/**
 * The rows of one fact each that may stand for an item where the worker's own row does not (CMD5):
 * each fact under its row that names the option, its words as said the one cell, held to what its
 * own sources state, in the row's order with the facts that stood first. The live comparisons of
 * 2026-12-10 had a worker's rows join two or three facts in one cell ("Free: 2 users; Starter:
 * ₹35,100/yr for 5"), which the decision layer read under its line for 11 rows of 12, so every
 * table said "Not found" while the findings held the prices; a fact said as it stood is read clearly
 * as about its option, and still never stands without that clear yes (sb-fix-3). Only an item of one
 * cell: a fact is no answer for each of an item's columns.
 */
function factRowsOf(
  input: Pick<Settling, "request">,
  reader: ReturnType<typeof readerOf>,
  option: string,
  columns: number,
  under: readonly WorkerClaim[]
) {
  if (columns >= 2) return [];
  const { asSaid, readOf, standsRead } = reader;
  const seen = new Set<string>();
  return [
    ...under.filter(standsRead),
    ...under.filter((claim) => !standsRead(claim)),
  ].flatMap((claim) => {
    const fact = asSaid(claim);
    if (fact === "" || seen.has(fact) || !mentions(option, fact)) return [];
    seen.add(fact);
    const cells = gridCellsOf([fact], columns, [
      input.request,
      ...readOf(claim),
    ]);
    return cells.every((cell) => cell === "")
      ? []
      : [{ claim, fact, cells, key: rowKey(option, cells, [fact]) }];
  });
}

/** Each item's row as it settles, with the places of the claims under it: the first that stands. */
function settledWithClaims(input: Settling) {
  const option = ownOption(input.grid);
  if (option === undefined) return [];
  const reader = readerOf(input);
  const { asSaid, readOf, standsRead } = reader;
  // Said as it was handed back or as a person reads it (CMD10): what nothing read confirmed is kept
  // in its words as said, and a claim whose source sentence those leave out ("...; official source
  // <its address> (accessed 10 December)") was never found under its row, so a private copy's Notion
  // price row of 2026-12-10 said "Not found" over a hedged "$10 per seat / month".
  const said = (claim: WorkerClaim) =>
    [claim.text, asSaid(claim)].some(
      (text) => input.stood.has(text) || input.unconfirmed.has(text)
    );
  const settled = new Map<
    number,
    { readonly row: SettledGridRow; readonly places: readonly number[] }
  >();
  /** A row on these facts with these cells, as it is said. */
  const rowOf = (
    item: number,
    cells: readonly string[],
    under: readonly WorkerClaim[]
  ): SettledGridRow => {
    const stoodUnder = under.filter(standsRead);
    const doubtedUnder = under.filter((claim) => !standsRead(claim));
    // Why it could be picked is only what a stood fact says of it, on the decision layer's clear
    // yes that it is about this very option and speaks for choosing it (CZ1, CZ5, sb-fix-3).
    const naming = stoodUnder.filter((claim) =>
      lentHere(input, option, asSaid(claim))
    );
    return {
      item,
      cells,
      doubted: doubtedUnder.length > 0,
      reason: heldClauses(naming.map(asSaid), [
        input.request,
        ...naming.flatMap(readOf),
      ]),
      doubts: doubtedUnder
        .map((claim) => firstSentenceOf(asSaid(claim)))
        .filter((text) => text !== ""),
    };
  };
  /** The worker's own row's cells where it stands, else none. */
  const ownCells = (
    cells: readonly string[],
    asked: ResearchGrid["items"][number],
    under: readonly WorkerClaim[]
  ) => {
    const columns = asked.columns.length;
    // A fact under it found wrong, or none that names this option: the row is not said.
    if (
      under.length === 0 ||
      !under.every(said) ||
      !under.some((claim) => mentions(option, asSaid(claim)))
    ) {
      return undefined;
    }
    const shown = gridCellsOf(cells, columns, [
      input.request,
      ...under.flatMap(readOf),
    ]);
    if (shown.every((cell) => cell === "")) return undefined;
    // Its facts about this very option and its cells, as shown, what they say of it, on the
    // decision layer's clear yes (sb-fix-3): "C++ developers earn US$150,000" is no row of C's,
    // nor "Unlike Sydney, Brisbane office rents fell 4%" one of Sydney's.
    if (
      input.unasked !== true &&
      input.about?.has(
        rowKey(option, shown, [
          ...new Set(under.map(asSaid).filter((text) => text !== "")),
        ])
      ) !== true
    ) {
      return undefined;
    }
    return answersItem(input, option, asked.name, shown) ? shown : undefined;
  };
  for (const row of input.report.grid ?? []) {
    const item = row.item - 1;
    const asked = input.grid.items[item];
    if (asked === undefined || settled.has(item)) continue;
    const places = [
      ...new Set(
        row.rests_on.filter((place) => input.report.claims[place] !== undefined)
      ),
    ];
    const under = places.flatMap((place) => {
      const claim = input.report.claims[place];
      return claim === undefined ? [] : [claim];
    });
    const cells = ownCells(row.cells, asked, under);
    if (cells !== undefined) {
      settled.set(item, { row: rowOf(item, cells, under), places });
      continue;
    }
    // Where its own row does not stand, the first fact under it said as it stood that the decision
    // layer reads clearly as about this very option (CMD5) and as answering this item of it (PBU4),
    // never merely the first. Never while seeing what a worker owes: that reads its own rows.
    if (input.unasked === true) continue;
    const fact = factRowsOf(
      input,
      reader,
      option,
      asked.columns.length,
      under.filter(said)
    ).find(
      ({ key, cells: shown }) =>
        input.about?.has(key) === true &&
        answersItem(input, option, asked.name, shown)
    );
    if (fact === undefined) continue;
    settled.set(item, {
      row: rowOf(item, fact.cells, [fact.claim]),
      places: [input.report.claims.indexOf(fact.claim)],
    });
  }
  return [...settled.values()].toSorted((a, b) => a.row.item - b.row.item);
}

/**
 * The worker's rows for its one option, settled (SXSY2-7). `stood` holds the text of each claim the
 * judge supported that is still said as found, and `unconfirmed` each one nothing read confirmed
 * and nothing found wrong; a claim in neither was found wrong, and a row on one goes. `said` maps a
 * claim to its words as a person reads them, where those differ. Each item once, the first row for
 * it, in the plan's order.
 */
export function settleGridRows(input: Settling): readonly SettledGridRow[] {
  return settledWithClaims(input).map(({ row }) => row);
}

/**
 * The items of its list an option's worker owes a row for before its hand-back is taken (decision
 * SXSY2-14), by their place from 0: each item no row of its would stand for, were every fact it
 * handed back to stand. That is no row, a row on no claim, a row whose facts do not name its
 * option, or one whose cells hold a figure nothing it read states ("About $17" where its page says
 * $16.99). Owed only where a fact of its sits under no row that would stand, which may be what a
 * missing item asked: a worker whose every fact is under such a row found no more, and one that
 * handed back no fact at all is the judge's to send back. Read before the judge, from what it read.
 */
export function rowsOwed(input: {
  readonly grid: ResearchGrid;
  readonly report: WorkerReport;
  readonly evidence: readonly EvidenceItem[];
  readonly request: string;
}): readonly number[] {
  if (ownOption(input.grid) === undefined || input.report.claims.length === 0) {
    return [];
  }
  const settled = settledWithClaims({
    ...input,
    stood: new Set(input.report.claims.map(({ text }) => text)),
    unconfirmed: new Set(),
    unasked: true,
  });
  const missing = input.grid.items.flatMap((_, at) =>
    settled.some(({ row }) => row.item === at) ? [] : [at]
  );
  const under = new Set(settled.flatMap(({ places }) => places));
  const spare = input.report.claims.some((_, at) => !under.has(at));
  return spare ? missing : [];
}

/** A pick's reason from an option's own facts says at most this many of them. */
const reasonFacts = 2;

/**
 * Why its option could be picked, whatever its rows (SXSY2-14): the first stood facts it handed back
 * that name the option, each on a source that was read, cut to what those sources state (CZ1, CZ5),
 * as a row's reason is. Empty where none holds. So an option whose rows did not stand can still be
 * the pick, with its reason, and a line never says that nothing found backs a pick while facts
 * stood.
 */
export function gridReasonOf(input: {
  readonly grid: ResearchGrid;
  readonly report: WorkerReport;
  readonly stood: ReadonlySet<string>;
  readonly evidence: readonly EvidenceItem[];
  readonly request: string;
  readonly said?: ((claim: WorkerClaim) => string) | undefined;
  /** As `Settling.about`: a fact gives the reason only on its clear yes. */
  readonly about?: ReadonlySet<string> | undefined;
}) {
  const option = ownOption(input.grid);
  if (option === undefined) return "";
  const settling = { ...input, unconfirmed: new Set<string>() };
  const { asSaid, readOf, standsRead } = readerOf(settling);
  return input.report.claims
    .filter(
      (claim) => standsRead(claim) && lentHere(settling, option, asSaid(claim))
    )
    .map((claim) =>
      heldClauses([asSaid(claim)], [input.request, ...readOf(claim)])
    )
    .filter((held) => held !== "")
    .slice(0, reasonFacts)
    .join(" ");
}

/**
 * What the decision layer is asked of an option's worker's rows and reason (sb-fix-3, the fifth
 * check's high), keyed as `settleGridRows` and `gridReasonOf` read the answers: each row code does
 * not refuse, with its cells beside its facts (`rowKey`), and each fact naming the option, for
 * choosing it (`aboutKey`). Code refuses a row on a fact found wrong or one naming no word of the
 * option; the rest only the decision layer may lend.
 *
 * In an order fair to every item under the most pairs a reading asks (`leadReadings.mostPairs`,
 * RRQ4): each item's ways to a cell are its candidates, in the order `settleGridRows` tries them
 * (under each of its rows in turn, the worker's own row, then each fact under it said whole as its
 * own row, CMD5), and a candidate is its row, its cell's item (PBU4) and the facts it rests on (its
 * reason). Every item's first candidate is asked, items in the plan's order, before any item's
 * second, every second before any third, and so on; then each fact naming the option that no
 * candidate rests on, in the order handed back. Each pair once, where it first comes. A worker that
 * handed back many facts for one item no longer leaves the plan's later items unasked: the live
 * private copy of Zoho CRM's 21 facts made 65 pairs, and its last two items went past the cap.
 */
export function gridFactsToAsk(input: {
  readonly grid: ResearchGrid;
  readonly report: WorkerReport;
  readonly said?: ((claim: WorkerClaim) => string) | undefined;
  /** What the rows' cells are held to, as `settleGridRows` holds them: the cells asked are shown. */
  readonly evidence: readonly EvidenceItem[];
  readonly request: string;
}): readonly LeadPair[] {
  const option = ownOption(input.grid);
  if (option === undefined) return [];
  const reader = readerOf({
    ...input,
    stood: new Set(),
    unconfirmed: new Set(),
  });
  const { asSaid, readOf } = reader;
  const keyOf = (pair: LeadPair) =>
    pair.asks === "row"
      ? rowKey(option, pair.cells ?? [], pair.facts ?? [pair.fact])
      : pair.asks === "item"
        ? itemKey(option, pair.item ?? "", pair.fact)
        : aboutKey(option, pair.fact, "choose");
  const factPair = (fact: string): LeadPair => ({
    asks: "fact",
    option,
    fact,
    written: option,
    side: "choose",
  });
  // Whether an item of one cell's cell answers it (PBU4), asked beside each row that may stand.
  const itemPairs = (item: string, cells: readonly string[]): LeadPair[] => {
    const [cell] = cells;
    return cells.length !== 1 || cell === undefined || cell === ""
      ? []
      : [
          {
            asks: "item",
            option,
            fact: cell,
            item,
            written: option,
            side: "choose",
          },
        ];
  };
  /** Each item's candidates, by its place in the plan, in the order the settle tries them. */
  const candidates = new Map<number, LeadPair[][]>();
  const add = (item: number, candidate: readonly LeadPair[]) => {
    candidates.set(item, [...(candidates.get(item) ?? []), [...candidate]]);
  };
  for (const row of input.report.grid ?? []) {
    const asked = input.grid.items[row.item - 1];
    if (asked === undefined) continue;
    const under = [...new Set(row.rests_on)].flatMap((place) => {
      const claim = input.report.claims[place];
      return claim === undefined ? [] : [claim];
    });
    const unique = [
      ...new Set(under.map(asSaid).filter((text) => text !== "")),
    ];
    const cells = gridCellsOf(row.cells, asked.columns.length, [
      input.request,
      ...under.flatMap(readOf),
    ]);
    if (
      unique.some((fact) => mentions(option, fact)) &&
      !cells.every((cell) => cell === "")
    ) {
      add(row.item - 1, [
        {
          asks: "row",
          option,
          fact: unique.join("\n"),
          written: option,
          side: "choose",
          cells,
          facts: unique,
        },
        ...itemPairs(asked.name, cells),
        ...unique.filter((fact) => mentions(option, fact)).map(factPair),
      ]);
    }
    // Each fact under it said as it stood, one row of its own, for when its own row does not
    // stand (CMD5).
    for (const { fact, cells: alone } of factRowsOf(
      input,
      reader,
      option,
      asked.columns.length,
      under
    )) {
      add(row.item - 1, [
        {
          asks: "row",
          option,
          fact,
          written: option,
          side: "choose",
          cells: alone,
          facts: [fact],
          alone: true,
        },
        ...itemPairs(asked.name, alone),
        factPair(fact),
      ]);
    }
  }
  const byItem = [...candidates.entries()]
    .toSorted(([a], [b]) => a - b)
    .map(([, each]) => each);
  const rounds = Math.max(0, ...byItem.map((each) => each.length));
  const ordered = [
    ...Array.from({ length: rounds }, (_, round) =>
      byItem.flatMap((each) => each[round] ?? [])
    ).flat(),
    ...input.report.claims
      .map(asSaid)
      .filter((fact) => fact !== "" && mentions(option, fact))
      .map(factPair),
  ];
  const seen = new Set<string>();
  return ordered.filter((pair) => {
    const key = keyOf(pair);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
