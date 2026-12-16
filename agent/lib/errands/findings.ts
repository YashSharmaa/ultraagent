/**
 * A connector worker's items (`report_findings`, CH9) on their way to a chain's next step (decision
 * RSA85): each item's title and note are the worker's own words, and a chain says the title in its
 * tell, writes it as a reminder's words and a calendar event's title, draws it on a card and keeps
 * it in a routine's state for its next run. Every one of those reads the chain's items, so the
 * check is here, once, where a leg's items are taken: the title's words came from the read it cites
 * by code when it was kept (`readingShows`), and here the title and the note also go through the
 * exit check (`exitResult`) against every read of the worker's job. A title the steering explains,
 * or one that could not be checked, is said in our fixed words with the record's safe fields: who
 * it is from, its day and an amount code read. A note so explained is left out.
 */
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { siteOf } from "@core/browser/domains";
import { fillChain } from "@core/errands/chain-copy";
import { itemKey } from "@core/errands/machine";
import type { ChainItem } from "@core/errands/machine";
import type { EvidenceItem } from "@core/orchestration/report";
import { formats } from "@core/ports/formats";
import type { TaskRow } from "@db/services/tasks";
import { logFailure } from "@agent/lib/messaging/trace";
import { exitResult } from "@agent/lib/orchestration/exit";

/** The items `report_findings` kept, as it writes them on a leg's record. */
const reportedItemsSchema = z.array(
  z.object({
    title: z.string().min(1).max(200),
    date: formats.isoDate().optional(),
    /** Read by code off the read it cites (RSA85); kept in `note` before. */
    amount: z.string().max(40).optional(),
    note: z.string().max(160).optional(),
    link: z.string().max(2000).optional(),
    /** The read it was kept against (RSA85); none on an item kept before. */
    evidence_id: z.string().max(80).optional(),
  })
);
type ReportedItem = z.infer<typeof reportedItemsSchema>[number];

/** What `report_findings` wrote on a leg's record: its kept items, from the JSON after the label. */
function reportedIn(text: string): readonly ReportedItem[] {
  try {
    const read = reportedItemsSchema.safeParse(
      JSON.parse(text.slice(text.indexOf("[")))
    );
    return read.success ? read.data : [];
  } catch {
    return [];
  }
}

/**
 * Who a record is from, as code reads it (RSA85): the site of the addresses in its "from" fields,
 * where every one of them is on one site, so a record of one mail or of one sender's mails names
 * it. A sender's name, or the part of an address before its "@", is words a stranger chose, and is
 * never said: only the site, as the browser's step lines name one.
 */
function fromSiteOf(text: string): string | undefined {
  const sites = new Set<string>();
  const fields = [
    ...text.matchAll(/"from"\s*:\s*"((?:[^"\\]|\\.){0,320})"/giu),
    ...text.matchAll(/^from:[ \t]*([^\n]{0,320})/gimu),
  ];
  for (const [, field = ""] of fields) {
    for (const [, host = ""] of field.matchAll(
      /[\w.+-]+@([\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)/gu
    )) {
      sites.add(siteOf(host.toLowerCase()));
    }
  }
  const [only, ...more] = sites;
  return more.length === 0 ? only : undefined;
}

/**
 * The chain's items from one worker's `report_findings` records, each title and note through the
 * exit check against that worker's job (RSA85). Any failure is the closed side: every title is said
 * in our fixed words and no note goes.
 */
export async function checkedFindings(
  worker: TaskRow,
  evidence: readonly EvidenceItem[]
): Promise<readonly ChainItem[]> {
  const reported = evidence
    .filter((item) => item.source === "report_findings")
    .flatMap((item) => reportedIn(item.text));
  if (reported.length === 0) return [];
  const pieces = reported.flatMap((item) => [
    item.title,
    ...(item.note === undefined ? [] : [item.note]),
  ]);
  const explained = await exitResult({
    market: worker.market,
    subject: worker.subjectHash,
    traceId: worker.traceId,
    request: worker.request,
    evidence,
    taskId: worker.id,
    pieces,
    where: "findings",
  }).catch((cause: unknown) => {
    logFailure("findings exit", cause);
    return new Set(pieces);
  });
  const copy =
    explained.size === 0
      ? undefined
      : (await productionComposition.source.effective()).plane.copy.errands;
  const byId = new Map(evidence.map((item) => [item.id, item]));
  return reported.map((item) => {
    const read =
      item.evidence_id === undefined ? undefined : byId.get(item.evidence_id);
    const from = read === undefined ? undefined : fromSiteOf(read.text);
    const title =
      copy === undefined || !explained.has(item.title)
        ? item.title
        : from === undefined
          ? copy.chainFindingPlain
          : fillChain(copy.chainFindingFrom, { from });
    const note = [
      item.amount,
      item.note !== undefined && !explained.has(item.note)
        ? item.note
        : undefined,
    ]
      .filter((part) => part !== undefined && part !== "")
      .join(", ");
    return {
      // Told once by what the worker reported, which is never said: the key is ours alone.
      key: itemKey(item),
      title: title.slice(0, 200),
      date: item.date,
      link: item.link,
      note: note === "" ? undefined : note.slice(0, 160),
    };
  });
}
