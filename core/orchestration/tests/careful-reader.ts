/**
 * The decision layer's stand-in for the lead's tests (sb-fix-2). Since every option, a choice of
 * theirs and the worker's own alike, is lent a fact only on the decision layer's clear yes, a test
 * of how a lead is held and said is handed the answers a careful reader gives.
 */
import { statesOnlyWhatStood } from "../fan-in";
import {
  aboutKey,
  factsToAskAbout,
  itemKey,
  lineKey,
  linesToAsk,
  namesWholeByCode,
  reasonKey,
  reasonsToAsk,
  rowKey,
  settleLead,
} from "../pick";
import type { LineToAsk, ReasonToAsk } from "../pick";
import { gridFactsToAsk, mentions } from "../../research/grid/rows";
import type { EvidenceItem, WorkerReport } from "../report";

/** A text's words, lower case. */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");

/**
 * A careful reader's answers to the fact-about-option question (sb-fix-2: every option, the
 * worker's own too, is lent a fact only on the decision layer's clear yes): yes to a fact plainly
 * about its option as the worker wrote it, by code's whole-name reading of the option, of its name
 * before a qualifier ("Rangi Rangi" of "Rangi Rangi - Indiranagar") or of the comparison's row it
 * holds, and to nothing else. A choice said shortened is not read as given.
 */
export function carefulReader(
  report: WorkerReport,
  request: string,
  /** The job's evidence, so a row is read with the cells code shows (sb-fix-3). */
  evidence?: readonly EvidenceItem[]
) {
  const rows = (report.compared?.rows ?? []).flatMap(({ cells: [name] }) =>
    name === undefined ? [] : [name.toLowerCase()]
  );
  const namesOf = (written: string) => [
    written,
    written.split(/\s+[-–—|·@]\s+|,\s+|\s*\(/u)[0] ?? written,
    // A row it holds, where it is no row of its own: "Rangi Rangi" of "the Indiranagar outlet of
    // Rangi Rangi", never "Kestrel 16" of the row "Kestrel 16 Pro".
    ...(rows.includes(written.toLowerCase())
      ? []
      : rows.filter((name) => written.toLowerCase().includes(name))),
  ];
  // Every word of an option written with a qualifier: "The M3 MacBook Air" is "MacBook Air (M3)".
  const allWords = (written: string, fact: string) => {
    const [head] = namesOf(written).slice(1);
    const own = new Set(wordsOf(fact));
    return head !== written && wordsOf(written).every((word) => own.has(word));
  };
  const pairs = factsToAskAbout({ report, request, evidence });
  return new Set([
    ...pairs.flatMap((pair) =>
      pair.asks === "row" &&
      rowReadsAs(report, pair.option, pair.cells ?? [], pair.facts ?? [])
        ? [rowKey(pair.option, pair.cells ?? [], pair.facts ?? [])]
        : []
    ),
    ...pairs.flatMap((pair) =>
      pair.asks === "fact" &&
      (namesOf(pair.written).some((name) =>
        namesWholeByCode(name, pair.fact, report)
      ) ||
        allWords(pair.written, pair.fact))
        ? [aboutKey(pair.option, pair.fact, pair.side, pair.written)]
        : []
    ),
  ]);
}

/**
 * A careful reader's answer to the row question (sb-fix-3): each cell with a figure is written in
 * a clause of a fact that names the row's option whole and no other row's, so "Plan B costs $20,
 * twice what Plan A offers" gives Plan A's row no "$20".
 */
function rowReadsAs(
  report: WorkerReport,
  option: string,
  cells: readonly string[],
  facts: readonly string[],
  /** The other options compared, where a report's own comparison does not name them. */
  rivals: readonly string[] = [],
  /** How a clause names an option: code's whole-name reading, or a grid's plain mention. */
  names: (name: string, clause: string) => boolean = (name, clause) =>
    namesWholeByCode(name, clause, report) ||
    // A name in a script with no word breaks is read where its clause writes it.
    (!/\p{Script=Latin}/u.test(name) && clause.includes(name))
) {
  const others = [
    ...(report.compared?.rows ?? []).flatMap(({ cells: [name] }) =>
      name === undefined ? [] : [name]
    ),
    ...rivals,
  ].filter((name) => name !== option);
  const clauses = facts.flatMap((fact) =>
    fact.split(/[,;]\s+|\s(?:while|whereas|but|unlike)\s/u)
  );
  return cells
    .filter((cell) => cell !== option && /\d/u.test(cell))
    .every((cell) =>
      clauses.some(
        (clause) =>
          statesOnlyWhatStood(cell, [clause]) &&
          names(option, clause) &&
          !others.some((other) => names(other, clause))
      )
    );
}

/**
 * A careful reader's answer to the reason question (sb-fix-3): each clause of the reason states
 * only figures one of its lent facts states. Two facts' figures put together in one clause are a
 * no to a real reader too; this stand-in reads figures alone.
 */
function reasonReadsAs(reason: ReasonToAsk) {
  return reason.reason
    .split(/[,;]\s+|\sand\s/u)
    .every((clause) =>
      reason.facts.some((fact) => statesOnlyWhatStood(clause, [fact]))
    );
}

/** The names a text gives: each word with a capital, a currency's letters before a mark apart. */
function namesIn(text: string) {
  return [
    ...text.matchAll(/(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]*(?![\p{L}\p{N}$])/gu),
  ]
    .map(([word]) => word)
    .filter((word) => word !== "I");
}

/**
 * A careful reader's answer to the line question (sc-fix): each clause of the line with money or
 * a share in it is stated by one fact that also gives every name the line gives past its first
 * word, so a figure of Plan B's fact is never read as said of Plan A. A line with no such figure,
 * advice or an offer of its own, reads as resting on nothing it misstates.
 */
export function lineReadsAs(line: LineToAsk) {
  const names = namesIn(line.line).slice(1);
  // A clause with a sum of money or a share states something of a thing; a bare count of what we
  // offer to make ("20 to 30 named providers") is ours, as a reader takes an offer.
  return line.line
    .split(/[,;:]\s+|\sand\s/u)
    .filter((clause) =>
      /\p{Sc}|\d\s?%|[A-Z]{3}\s?\d|\d\s?[A-Z]{3}/u.test(clause)
    )
    .every((clause) =>
      line.facts.some((fact) => {
        const own = new Set(namesIn(fact));
        return (
          statesOnlyWhatStood(clause, [fact]) &&
          names.every((name) => own.has(name))
        );
      })
    );
}

/** Settled with a careful reader's answers to the reason and line questions beside the ones given. */
export function settleCarefully(input: Parameters<typeof settleLead>[0]) {
  const lines = linesToAsk(input).flatMap((line) =>
    lineReadsAs(line) ? [lineKey(line.line, line.facts)] : []
  );
  const reasons = reasonsToAsk(input).flatMap((reason) =>
    reasonReadsAs(reason)
      ? [
          reasonKey(
            reason.option,
            reason.side,
            reason.written,
            reason.reason,
            reason.facts
          ),
        ]
      : []
  );
  return settleLead({
    ...input,
    about: new Set([...(input.about ?? []), ...reasons, ...lines]),
  });
}

/**
 * A careful reader's answers for an option's worker of a planned comparison (sb-fix-3): yes to a
 * row whose cells its facts state of that option, and to a fact naming the option, for choosing it.
 */
export function carefulGrid(
  grid: Parameters<typeof gridFactsToAsk>[0]["grid"],
  report: WorkerReport,
  evidence: readonly EvidenceItem[],
  request: string
): ReadonlySet<string> {
  return new Set(
    gridFactsToAsk({ grid, report, evidence, request }).flatMap((pair) => {
      if (pair.asks === "fact") {
        return [aboutKey(pair.option, pair.fact, "choose")];
      }
      // A careful reader takes a worker's cell as the answer to the item it stands under (PBU4).
      if (pair.asks === "item") {
        return [itemKey(pair.option, pair.item ?? "", pair.fact)];
      }
      const facts = pair.facts ?? [pair.fact];
      return rowReadsAs(
        report,
        pair.option,
        pair.cells ?? [],
        facts,
        grid.options,
        mentions
      )
        ? [rowKey(pair.option, pair.cells ?? [], facts)]
        : [];
    })
  );
}
