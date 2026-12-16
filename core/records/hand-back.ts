/**
 * A worker's hand-back, with each row of their records it names said by our code's own line for
 * it (decisions OWN2, OWN4): a ranking's item that is a row, and each row it lists as found, become
 * claims whose text is that row's line, citing the records read it came from, so the judge stands
 * them as written with no model asked (`recordsBacked`, OWN3). A row id nothing read issued drops
 * its item, and no claim is added past the report's 30.
 *
 * Where a count chose the rows its answer lists (`read.listed`, QCN33: those gone quiet), the list
 * is the count's, never the worker's: every row it chose, in the count's own order, each said by
 * its own line. The worker gives at most one reason a row and an order among the rows it gives
 * reasons for, which lead; an option of its own is no item of that list, and a row the count did
 * not choose is said as found. Only a worker that ranked rows, none of them listed, answered
 * another question of the same count, and keeps its ranking. On the live ask of 2026-12-03 the worker handed back findings about three first-time
 * senders and no ranking, and the answer to "who" named nobody it was about.
 *
 * A ranking of their own records' rows alone says what it could not see in code's words (QCN6):
 * the read's own line (how far back it read, what it left out) and the part their connection
 * lacks. The worker's caveat and what it says it could not check are not said: on the live ask of
 * 2026-12-02 they were its own search notes, naming three private threads it had looked for. Nor
 * is a part of its own that rests on nothing but the count (QCN34): the count's own lines answer
 * it, and "People you are waiting on: I couldn't find this in what I read." stood beside "19 have
 * not answered your last mail". Under the count's list a finding of the worker's that rests only
 * on the one thread of a listed row it read (QCN35) is about that row: said under it, as its reason
 * where the worker gave none (QCN43; on the live ask of 2026-12-03 it stood under the list as a
 * sentence about someone the list did not show). Pure.
 */
import { listedRowsOf, recordLinesOf, recordsSource } from "./evidence";
import { connectorReadSource } from "../compute/work-out";
import {
  rankingMostItems,
  type EvidenceItem,
  type WorkerReport,
} from "../orchestration/report";

/** The most claims a report holds (`report.ts`). */
const mostClaims = 30;

type RankingItem = NonNullable<WorkerReport["ranking"]>["items"][number];

/** The mailbox thread a read of one thread was of, by the id its reader keeps first (QCN35). */
const threadIdAt = /^\{"thread":\{"id":"([^"\\]{1,400})"/u;

/**
 * Whether these rows, said as an answer's list, are a count's list of who went quiet, and how many
 * more than they name that count's line counts as gone quiet (QCN43): the list and the line come
 * from the same count by the same test (`quietKindOf`), so the names said plus the more said are
 * the line's count, however many rows the hand-back, the judge or the message's room left. A list
 * holding a row the count did not find gone quiet answers another ask (QCN40): undefined. Pure.
 */
export function countListOf(
  rows: readonly string[],
  evidence: readonly EvidenceItem[]
): { readonly more: number } | undefined {
  if (rows.length === 0) return undefined;
  for (const item of evidence) {
    if (item.kind !== "connector" || item.source !== recordsSource) continue;
    const { quiet, counted } = listedRowsOf(item.text);
    if (quiet.length === 0 || !rows.every((row) => quiet.includes(row))) {
      continue;
    }
    return {
      more: Math.max(0, Math.max(counted, quiet.length) - rows.length),
    };
  }
  return undefined;
}

export function withRecordClaims(
  report: WorkerReport,
  evidence: readonly EvidenceItem[]
): WorkerReport {
  const records = evidence.filter(
    (item) => item.kind === "connector" && item.source === recordsSource
  );
  // The rows each count chose for the answer's list, in its order, each once (QCN33), and every
  // row it found gone quiet (QCN40).
  const counted = records.map((item) => listedRowsOf(item.text));
  const listed = [...new Set(counted.flatMap((one) => one.listed))];
  const quiet = new Set(counted.flatMap((one) => one.quiet));
  const itemRows = (report.ranking?.items ?? []).flatMap((item) =>
    item.row === undefined ? [] : [item.row]
  );
  const found = report.rows ?? [];
  if (itemRows.length === 0 && found.length === 0 && listed.length === 0) {
    return report.rows === undefined ? report : { ...report, rows: undefined };
  }
  const lines = new Map<
    string,
    { readonly line: string; readonly from: string }
  >();
  for (const item of records) {
    for (const { row, line } of recordLinesOf(item.text)) {
      lines.set(row, { line, from: item.id });
    }
  }
  const claims = [...report.claims];
  const placeOf = (row: string) => {
    const at = lines.get(row);
    if (at === undefined) return undefined;
    const place = claims.findIndex(
      (claim) => claim.text === at.line && claim.evidence.includes(at.from)
    );
    if (place >= 0) return place;
    if (claims.length >= mostClaims) return undefined;
    claims.push({ text: at.line, evidence: [at.from] });
    return claims.length - 1;
  };
  const ranking = report.ranking;
  // The count's list: the rows the worker gave reasons for lead, in its order, then the rest of
  // the count's in its own; at most a ranking's items. It answers who went quiet, so it stands
  // where the worker ranked nobody or only rows gone quiet. A worker that ranked anyone still in
  // touch, or a row of another count (the meetings of "who did I meet and never follow up with"),
  // answered another ask of the same rows, such as who they write to most, and its ranking stands
  // as before (QCN40). Decided by the count's own rows, never by words.
  const given = (ranking?.items ?? []).flatMap((item) =>
    item.row === undefined ? [] : [item]
  );
  const listing = listed.filter((row) => lines.has(row));
  const chosen = given.every((item) => quiet.has(item.row ?? ""))
    ? listing
    : [];
  const ordered: readonly RankingItem[] =
    chosen.length === 0
      ? (ranking?.items ?? [])
      : [
          // Every row gone quiet the worker ranked leads, one past the count's ten too (QCN47): the
          // line counts it, so it is in the list, never said as found after "And N more.".
          ...given.filter((item) => lines.has(item.row ?? "")),
          ...chosen
            .filter((row) => !given.some((item) => item.row === row))
            .map((row) => ({ row, reason: "", rests_on: [] })),
        ].slice(0, rankingMostItems);
  const orderedRows = new Set(ordered.map((item) => item.row ?? ""));
  // A finding of the worker's about a listed row, resting only on that row's own thread read
  // after the count (QCN35), goes under that row: its reason where the worker gave none (QCN43).
  // Decided by the thread ids our code kept, never by words.
  const rowOfThread = new Map(
    records.flatMap((item) =>
      recordLinesOf(item.text).flatMap(({ row, thread }) =>
        thread === undefined ? [] : [[thread, row] as const]
      )
    )
  );
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const rowReadFor = (id: string) => {
    const item = byId.get(id);
    if (item?.kind !== "connector" || item.source !== connectorReadSource) {
      return undefined;
    }
    const thread = threadIdAt.exec(item.text)?.[1];
    return thread === undefined ? undefined : rowOfThread.get(thread);
  };
  const findings = new Map<string, number[]>();
  if (chosen.length > 0) {
    for (const [at, claim] of report.claims.entries()) {
      // A citation of the count itself names no other row (QCN47): a worker cites the count beside
      // the thread it read.
      const about = claim.evidence
        .filter((id) => !records.some((item) => item.id === id))
        .map(rowReadFor);
      const [row] = about;
      if (
        row !== undefined &&
        orderedRows.has(row) &&
        about.every((one) => one === row)
      ) {
        findings.set(row, [...(findings.get(row) ?? []), at]);
      }
    }
  }
  // The list's rows first, so the claims cap never takes one for a row said only as found.
  const items = ordered.flatMap((item) => {
    if (item.row === undefined) return [item];
    const at = placeOf(item.row);
    if (at === undefined) return [];
    const under = findings.get(item.row) ?? [];
    const [first] = under;
    return [
      {
        ...item,
        reason:
          item.reason === "" && first !== undefined
            ? (report.claims[first]?.text ?? "")
            : item.reason,
        rests_on: [at, ...under],
      },
    ];
  });
  // A row the worker found is said as found (QCN33), but under the count's list one gone quiet
  // that the list's ten could not hold is in its "And N more." (QCN47): said after it, it read as
  // a list after the list (the lane's real worker ranked eleven).
  for (const row of chosen.length === 0
    ? found
    : found.filter((one) => !quiet.has(one))) {
    placeOf(row);
  }
  const rowsAlone =
    items.length > 0 && items.every((item) => item.row !== undefined);
  // Under the count's list, a part of the worker's that rests on nothing, or only on the lines of
  // rows the list says, is the list's to answer (QCN34): "People you are waiting on: I couldn't find
  // this in what I read." stood beside "19 have not answered your last mail". By what it rests on,
  // never by its words. A part resting on a thread it read, on another row or on a claim of its own
  // is another ask's answer and stays (QCN40), as does a suggestion of its own (OWN47).
  const listLines = new Set(
    items.flatMap((item) => {
      const place = item.rests_on[0];
      return item.row === undefined || place === undefined ? [] : [place];
    })
  );
  const parts =
    chosen.length === 0
      ? report.parts
      : report.parts?.filter(
          (part) =>
            part.advice === true ||
            part.rests_on.some((place) => !listLines.has(place))
        );
  // The worker's basis says how its own ranking is ordered: under the count's list it stands only
  // where every row said is one it ranked, or it would describe a list that is not the one said
  // (QCN42: "Unanswered messages you sent are a separate list." above a list holding both).
  const basis =
    chosen.length === 0 ||
    items.every((item) => given.some((one) => one.row === item.row))
      ? ranking?.basis
      : undefined;
  return {
    ...report,
    claims,
    rows: undefined,
    parts: parts === undefined || parts.length > 0 ? parts : undefined,
    could_not_check: rowsAlone ? [] : report.could_not_check,
    ranking:
      items.length === 0
        ? undefined
        : rowsAlone
          ? { ...ranking, basis, items, caveat: undefined }
          : { ...ranking, basis, items },
  };
}
