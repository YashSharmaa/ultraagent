/**
 * A planned comparison's lead, put together from every option's settled rows once all its workers
 * have ended (decisions SXSY2-7 and SXSY2-8): one table for each thing they asked about, every
 * option a row of it, and a cell nothing stood behind said as not found, never left out; then the
 * pick across options, which the decision layer chose and which goes only with its reason, the
 * stood facts that name it. The acceptance run's research (06, 2026-11-26) had one table of two of
 * the three products and "My pick: Fireflies Pro." with nothing after it. Pure.
 */
import { unsaidByLead } from "../../orchestration/pick";
import type { SettledLead, SettledTable } from "../../orchestration/pick";
import type { ResearchGrid } from "./plan";
import type { SettledGridRow } from "./rows";

/** The fixed words a table is drawn in, from the copy. */
interface GridWords {
  /** The heading over the options' names. */
  readonly option: string;
  /** A cell nothing that stood fills. */
  readonly notFound: string;
  /**
   * An option's name in the row of a table that rests on a fact nothing read could confirm,
   * `{{option}}`, with the one mark such a fact is said with everywhere (ANA1, CMD2). Left out, the
   * name goes unmarked.
   */
  readonly doubted?: string | undefined;
}

/** Letters and digits alone, lower case: a cell that says what `notFound` says, however written. */
function plainOf(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, "");
}

/** What the decision layer picked, by its place in the plan: the option, and the item it turned on. */
export interface GridPick {
  readonly option: number;
  readonly item?: number | undefined;
  /**
   * The stood fact the pick holds only under, by its number across every option's facts as the
   * pick read them (DDD5); left out, it holds as the facts stand.
   */
  readonly condition?: number | undefined;
}

/**
 * The tables, one for every item they asked that some option's row fills, in the plan's order: a
 * cell no row of an option fills says not found beside one that is filled, and a table no cell of
 * which says anything but "not found" is not drawn (CMD1, CMD6), since it says nothing their
 * findings do not, and the page's summary and the chat card's caption read the first table drawn.
 * The founder's comparison of 2026-12-10 led its page with "HubSpot · Not found". An item with no
 * table is still said where its worker could not check it, in the findings' own gap lines. Where
 * an option they asked about has no cell that says something in any table, no table is drawn at
 * all (PBU6): a comparison with one side empty is not one, and the findings stand on their own, as
 * where no plan binds. The private copy of 2026-12-10 showed HubSpot CRM "Not found" in every row
 * beside the facts its worker found.
 */
function tablesOf(
  grid: ResearchGrid,
  rows: readonly (readonly SettledGridRow[])[],
  words: GridWords,
  pick: number | undefined
) {
  if (rows.every((own) => own.length === 0)) return [];
  const notFound = plainOf(words.notFound);
  // Whether a cell says something: one a worker wrote as "not found" says nothing either.
  const says = (cell: string) => cell !== "" && plainOf(cell) !== notFound;
  const tables = grid.items.map((item, at) => {
    const columns = item.columns.length === 0 ? [item.name] : item.columns;
    const found = grid.options.map((_, option) =>
      rows[option]?.find((row) => row.item === at)
    );
    const cells = grid.options.map((_option, place) =>
      columns.map((_column, column) => found[place]?.cells[column] ?? "")
    );
    // The rows none of whose cells says something, which a lead or a summary leaves out (PBU9).
    const saysNothing = cells.flatMap((own, place) =>
      own.some(says) ? [] : [place]
    );
    const table: SettledTable = {
      caption: item.name,
      columns: [words.option, ...columns],
      rows: grid.options.map((option, place) => [
        // A row on a fact nothing read could confirm is said with its mark, as the fact is (CMD2).
        found[place]?.doubted === true && words.doubted !== undefined
          ? words.doubted.replaceAll("{{option}}", option)
          : option,
        ...(cells[place] ?? []).map((cell) =>
          cell === "" ? words.notFound : cell
        ),
      ]),
      pickRow: pick,
      saysNothing: saysNothing.length === 0 ? undefined : saysNothing,
    };
    return {
      table,
      doubts: found.flatMap((row) => row?.doubts ?? []),
      cells,
    };
  });
  // Every option has a cell that says something in some table, or none is drawn (PBU6).
  const everyOptionSays = grid.options.every((_, place) =>
    tables.some(({ cells }) => (cells[place] ?? []).some(says))
  );
  if (!everyOptionSays) return [];
  // Only a table a cell of which says something (CMD1, CMD6): where none does, the findings stand on
  // their own.
  return tables.flatMap(({ table, doubts, cells }) =>
    cells.flat().some(says) ? [{ table, doubts }] : []
  );
}

/**
 * The pick and why (SXSY2-8, SXSY2-14): the reason is the stood facts under the option's row for
 * the item the pick turned on, or else under its first row that has one, or else the stood facts
 * its worker handed back that name it (`reasons`, `gridReasonOf`). With none, a row of it on a fact
 * nothing read confirmed is said beside it with its marker. With neither, no option is named.
 */
function pickOf(
  grid: ResearchGrid,
  rows: readonly (readonly SettledGridRow[])[],
  reasons: readonly string[],
  pick: GridPick,
  condition: string | undefined
): SettledLead["pick"] {
  const choice = grid.options[pick.option];
  if (choice === undefined) return undefined;
  const own = rows[pick.option] ?? [];
  const turnedOn = own.find(
    (row) => row.item === pick.item && row.reason !== ""
  );
  const ownReason = reasons[pick.option] ?? "";
  const reason =
    (turnedOn ?? own.find((row) => row.reason !== ""))?.reason ??
    (ownReason === "" ? undefined : ownReason);
  if (reason !== undefined) {
    // What it turns on is a stood fact in its own words, said once and never twice (DDD5): a reason
    // can join two stood facts, so one that already says the condition's lead sentence says it
    // (CNX4, as `unsaidByLead` reads a fact against the lead).
    const turnsOn =
      condition === undefined || unsaidByLead(condition, reason) !== condition
        ? undefined
        : condition;
    return {
      choice,
      reason,
      facts: turnsOn === undefined ? [reason] : [reason, turnsOn],
      doubts: [],
      condition: turnsOn,
    };
  }
  const doubts = own.flatMap((row) => row.doubts).slice(0, 2);
  return doubts.length === 0
    ? undefined
    : { choice, reason: undefined, facts: [], doubts };
}

/**
 * The lead of a comparison planned as a grid, or undefined where nothing stood in any table and no
 * pick could be said. `rows` is each option's settled rows in the plan's order, empty for an option
 * whose worker found nothing, and `reasons` each option's own reason (`gridReasonOf`), empty where
 * none. `unsettled` says that no pick is named, where they asked for one and the decision layer
 * could not settle one with a reason; `held`, that none is and they asked for none, so the words
 * after the lead name none either (decision SXS2-P2-12).
 */
export function gridLead(input: {
  readonly grid: ResearchGrid;
  readonly rows: readonly (readonly SettledGridRow[])[];
  readonly reasons?: readonly string[] | undefined;
  readonly words: GridWords;
  readonly pick?: GridPick | undefined;
  /**
   * The stood fact the pick holds only under, whole, as the pick read it (DDD5): said beside the
   * pick in its own words.
   */
  readonly condition?: string | undefined;
  readonly unsettled?: boolean | undefined;
  readonly held?: boolean | undefined;
}): SettledLead | undefined {
  const settledPick =
    input.pick === undefined
      ? undefined
      : pickOf(
          input.grid,
          input.rows,
          input.reasons ?? [],
          input.pick,
          input.condition
        );
  const tables = tablesOf(
    input.grid,
    input.rows,
    input.words,
    settledPick === undefined ? undefined : input.pick?.option
  );
  const pick =
    settledPick ??
    (input.unsettled === true ? ("unsettled" as const) : undefined);
  // A decision across options that none of what was read can call says so plainly (DDD6).
  const noCall = pick === "unsettled" ? true : undefined;
  const [first, ...rest] = tables;
  const pickHeld = pick === undefined && input.held === true;
  if (first === undefined && pick === undefined && !pickHeld) return undefined;
  const tableDoubts = [...new Set(tables.flatMap(({ doubts }) => doubts))];
  return {
    pick,
    noCall,
    // Its things to check were ours, since they named none (DDD1): the lead says so (CNX6).
    derived: input.grid.derived,
    compared: true,
    pickHeld: pickHeld ? true : undefined,
    table: first?.table,
    moreTables: rest.length === 0 ? undefined : rest.map(({ table }) => table),
    tableDoubts: tableDoubts.length === 0 ? undefined : tableDoubts,
  };
}
