/**
 * A deep dive's or a research answer's whole message (decision OWN5, the founders' exemption of
 * 2026-11-28 10:13 IST): the answer is the message. What stood is rendered by code in one fixed
 * shape (`fullAnswer` in `core/orchestration/fan-in.ts`): a warm opener the composer writes and code
 * holds, for each part its ranking, what to skip and the other facts, then one caveat, what of
 * their records was read, the one thing it could not see, the sources and one next step through
 * the account they use. Everyday chat and short hand-backs keep the founders' shape (FRS1).
 *
 * Also here, what a job's reads of their records say when nothing in them answered (OWN8): the
 * read line and that nothing matched, or the one step their connection lacks, never "a link or
 * file to work from would help" where connected data was read.
 */
import { z } from "zod";
import { productionComposition } from "@compose/production";
import {
  fullAnswers,
  oneReply,
  ownRecordsLines,
  sourcesMessage,
} from "@config/settings";
import type { ControlPlane } from "@core/control-plane/types";
import {
  fullAnswer,
  interleaved,
  openerHolds,
  openerMessages,
} from "@core/orchestration/fan-in";
import type { AnswerCounts, FullAnswerPart } from "@core/orchestration/fan-in";
import { connectorKind } from "@core/orchestration/kinds";
import {
  everyTableLines,
  leadLines,
  leadOfJob,
  planStepCount,
  rankingLines,
  saidRows,
} from "@core/orchestration/pick";
import type { SettledLead } from "@core/orchestration/pick";
import {
  personFacingClaims,
  sourcesOfClaims,
} from "@core/orchestration/report";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import { answerModeOf } from "@core/orchestration/answer-mode";
import type { AnswerMode } from "@core/orchestration/answer-mode";
import { finishedText } from "@core/ports/llm";
import { recordLinesOf, recordsSource } from "@core/records/evidence";
import { ownReadLines, ownReadsIn } from "@core/records/own-reads";
import { countListOf } from "@core/records/hand-back";
import { firstHolderOf } from "@core/work/providers";
import { languageKeyOf } from "@core/turn/language";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { heldAsGroup } from "@agent/lib/messaging/group-calls";
import { callPrompts } from "@agent/lib/registry/call";
import { turnPrompts } from "@agent/lib/registry/turn";
import { leadWordsOf } from "../pages/research";
import { logFailure, traceMetric } from "../messaging/trace";
import { providersOf } from "../work/providers";
import { zoneOf } from "./second-look";

const composeMs = 8000;

/** A records read as our code kept it on the job's record (`agent/tools/tally.ts`). */
const keptReadSchema = z.object({
  read: z.object({
    source: z.string(),
    line: z.string().default(""),
    not_read: z.array(z.string()).default([]),
    held_by: z
      .object({ provider: z.string(), via: z.string(), name: z.string() })
      .nullable()
      .default(null),
    provider: z.string().nullable().default(null),
    via: z.string().nullable().default(null),
    /** Their own product's name for the account it read, or would have ("Outlook"). */
    account: z.string().default(""),
    /** The only holder of it needs signing in again (OWN8). */
    lapsed: z.string().nullable().default(null),
    /** It could not be read: its sign-in lapsed, or not just now (OWN8). */
    failed: z.enum(["lapsed", "unavailable"]).nullable().default(null),
  }),
});
/** A records read as kept, with how many rows of theirs it held and their ids. */
type KeptRead = z.infer<typeof keptReadSchema>["read"] & {
  readonly rows: readonly string[];
};

/** Each worker's evidence, read once for everything the answer says of it. */
export async function evidenceByWorker(workers: readonly TaskRow[]) {
  const read = await Promise.all(
    workers.map(
      async (worker) =>
        [
          worker.id,
          await evidenceOfTask(db, worker.id).catch(
            (): readonly EvidenceItem[] => []
          ),
        ] as const
    )
  );
  return new Map(read);
}

/** The records reads among these items, as their code kept them. */
export function recordsReadsIn(
  evidence: readonly EvidenceItem[]
): readonly KeptRead[] {
  return evidence.flatMap((item) => {
    if (item.kind !== "connector" || item.source !== recordsSource) return [];
    try {
      const parsed = keptReadSchema.safeParse(JSON.parse(item.text));
      return parsed.success
        ? [
            {
              ...parsed.data.read,
              rows: recordLinesOf(item.text).map(({ row }) => row),
            },
          ]
        : [];
    } catch {
      return [];
    }
  });
}

/** How many claims said stand on a records read: rows of their records said as found. */
function recordsRowsSaid(
  workers: readonly TaskRow[],
  evidence: ReadonlyMap<string, readonly EvidenceItem[]>
) {
  return workers.reduce((sum, worker) => {
    const records = new Set(
      (evidence.get(worker.id) ?? [])
        .filter((item) => item.source === recordsSource)
        .map((item) => item.id)
    );
    const kept = worker.judged?.kept ?? [];
    return (
      sum +
      kept.filter((claim) => claim.evidence.some((id) => records.has(id)))
        .length
    );
  }, 0);
}

/**
 * The shape this job's answer takes (OWN5): full for research and plans of research and their
 * records, a connector job's ranking or three rows of their records or more; short otherwise.
 *
 * And full for research whose answer goes with a document, where something it found stood or is
 * said with its marker (decision RSA47, the cofounder's E2 of 2026-12-04): the chat holds the
 * answer itself, what it is, who it is for, the price or that none is published, and the caveat,
 * in one message, and the document is its appendix. Before, the founders' everyday shape cut it to
 * two short bubbles and left the substance in the file. A plan with a card's, a browser's or a
 * code job's part keeps its own shape, as `answerModeOf` keeps it, and so does an answer a page
 * goes with: its card, its file and a gap that tells of a health need keep their decided shapes
 * (CBK3, V333-5, SXR3I-92) until the answer's mode owns this for every caller.
 */
export function jobAnswerModeOf(
  root: TaskRow,
  workers: readonly TaskRow[],
  evidence: ReadonlyMap<string, readonly EvidenceItem[]>,
  /** The brief, as the job's row held it before the root's end cleared it (OWN7). */
  brief?: { readonly answer?: string | undefined; readonly depth?: string },
  /** What goes beside the words: a document, with no card or photo to carry them. */
  beside?: { readonly document: boolean }
): AnswerMode {
  const mode = answerModeOf({
    rootKind: root.kind,
    workerKinds: workers.map(({ kind }) => kind),
    leads: workers.map((worker) => worker.judged?.lead),
    recordsRows: recordsRowsSaid(workers, evidence),
    answer: brief?.answer,
    depth: brief?.depth,
  });
  if (mode === "full" || beside?.document !== true) return mode;
  const research =
    root.kind === "research" &&
    workers.every(({ kind }) => kind === "research" || kind === connectorKind);
  const said = workers.some(
    (worker) =>
      (worker.judged?.kept.length ?? 0) + (worker.judged?.hedged.length ?? 0) >
      0
  );
  return research && said ? "full" : mode;
}

/** The copy a line is said in, in the language of their words where the copy has it. */
function inTheirWords<T>(
  request: string,
  fallback: T,
  lines: Readonly<Record<string, T>>
): T {
  const key = languageKeyOf(request);
  return (key === undefined ? undefined : lines[key]) ?? fallback;
}

/** Whether two reads are of the same account: its source, provider, way held and name. */
function sameAccount(a: KeptRead, b: KeptRead) {
  return (
    a.source === b.source &&
    a.provider === b.provider &&
    a.via === b.via &&
    a.account === b.account
  );
}

/**
 * The read of their records whose gap the answer says (OWN8): one their connection lacks a part
 * of, whose sign-in lapsed, or that could not be read just now. One that could not be read just
 * now beside another count of the same account that was read is no gap (QCN47): the worker counted
 * that mailbox again, and the lane's real worker's third count ended an answer read from their
 * Gmail with "I couldn't read your Gmail just now".
 */
function gapOf(reads: readonly KeptRead[]) {
  return reads.find(
    (read) =>
      (read.not_read.length > 0 ||
        read.lapsed !== null ||
        read.failed !== null) &&
      !(
        read.failed === "unavailable" &&
        read.lapsed === null &&
        reads.some(
          (other) =>
            other.failed === null &&
            other.lapsed === null &&
            sameAccount(other, read)
        )
      )
  );
}

/**
 * The one line their connection's gap takes, from a read's own record of what it could not open
 * (OWN8): which account holds their mail, and whether it is held through the connection they made.
 */
function cantReachLine(plane: ControlPlane, request: string, read: KeptRead) {
  const copy = plane.copy.tasks;
  const lines = inTheirWords(request, copy.cantReach, copy.cantReachIn);
  // Its sign-in needs doing again, or it could not be read just now: the account it was, by name.
  const lapsed =
    read.lapsed ?? (read.failed === "lapsed" ? read.account : null);
  if (lapsed !== null || read.failed === "unavailable") {
    const template = lines[lapsed !== null ? "lapsed" : "failed"];
    const account = (lapsed ?? read.account).replace(/ calendar$/u, "");
    return template === undefined || account === ""
      ? undefined
      : fillName(plane, template.replaceAll("{{account}}", account));
  }
  const [lacks] = read.not_read;
  if (lacks === undefined) return undefined;
  const holder = read.held_by;
  const key =
    lacks === "contacts" || lacks === "files"
      ? `${lacks}${holder?.via === "held" ? "Held" : "Ours"}`
      : lacks;
  const template = lines[key];
  if (template === undefined) return undefined;
  const account = holder?.name.replace(/ calendar$/u, "") ?? "";
  return fillName(plane, template.replaceAll("{{account}}", account));
}

/**
 * What a job's reads of their records say where nothing answered (OWN8), only what our code
 * knows: the one step a missing or lapsed part of their connection needs, or that it could not be
 * read just now; where the job was judged, each read's line and either that nothing in it matched
 * (no row of theirs came back) or that nothing found in it could be stood behind (rows came back,
 * and nothing said of them stood). A job that broke before it was judged says what broke it
 * (`judged` false: undefined, and its failure line goes, with its offer to try again). Undefined
 * where no records were read, and the honest line goes as before.
 */
export function honestFromRecords(
  plane: ControlPlane,
  request: string,
  reads: readonly KeptRead[],
  judged: boolean
) {
  if (reads.length === 0) return undefined;
  const step = recordsStepLine(plane, request, reads);
  if (step !== undefined) return step;
  if (!judged) return undefined;
  const copy = plane.copy.tasks;
  const lines = reads.map(({ line }) => line).filter((line) => line !== "");
  const matched = reads.some((read) => read.rows.length > 0);
  return [
    ...lines,
    matched
      ? inTheirWords(request, copy.recordsUnbacked, copy.recordsUnbackedIn)
      : inTheirWords(request, copy.recordsNone, copy.recordsNoneIn),
  ].join(" ");
}

/** The one step a missing, lapsed or unread part of their connection needs, where one does (OWN8). */
export function recordsStepLine(
  plane: ControlPlane,
  request: string,
  reads: readonly KeptRead[]
) {
  const gap = gapOf(reads);
  return gap === undefined ? undefined : cantReachLine(plane, request, gap);
}

/**
 * What a job's reads of their own calendar and mail held, said by our code where every claim it
 * made was cut (decision ORL1): the items our connector door kept, never the worker's words, in
 * place of a line that asks for a link or a file their connected account makes wrong. Undefined
 * where no such read was kept or nothing can be said of it, and the line before goes.
 */
export async function ownLinesOf(
  root: TaskRow,
  workers: readonly TaskRow[],
  evidence: ReadonlyMap<string, readonly EvidenceItem[]>
) {
  const reads = workers
    .filter((worker) => worker.kind === connectorKind)
    .flatMap((worker) => ownReadsIn(evidence.get(worker.id) ?? []));
  if (reads.length === 0) return undefined;
  try {
    const [prompts, { zone }] = await Promise.all([
      turnPrompts({ market: root.market }),
      zoneOf(root.conversationId, Date.now()),
    ]);
    return ownReadLines({
      prompts,
      request: root.request,
      reads,
      zone,
      most: ownRecordsLines.mostItems,
    });
  } catch (cause) {
    logFailure("own records lines", cause);
    return undefined;
  }
}

type TaskCopy = ControlPlane["copy"]["tasks"];

function filled(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/**
 * One part's lines: its ranking or lead, what to skip, its table and its other facts, with how many
 * items it ranked and rows it tabled, for the opener's counts.
 */
function partOf(input: {
  readonly heading?: string | undefined;
  readonly lead: SettledLead | undefined;
  readonly kept: readonly WorkerClaim[];
  readonly hedged: readonly WorkerClaim[];
  readonly words: ReturnType<typeof leadWordsOf>;
  readonly copy: TaskCopy;
  /** What it found is on the answer's page too: never a part read from their own records. */
  readonly onPage: boolean;
  /** The records its worker read, for whether its ranking is a count's list (QCN43). */
  readonly evidence: readonly EvidenceItem[];
  /** How many more a count's line counts than its list names, in their words (QCN43). */
  readonly more: string;
  /** A count's list's heading, in their words, in place of a ranking's (QCN43). */
  readonly listLead: string;
}) {
  const { lead, words } = input;
  // A ranking of rows that is a count's list of who went quiet (`countListOf`, QCN43): listed in
  // our code's order, never ranked, and how many more its line counts said right under it.
  const listRows = (lead?.ranking?.items ?? []).flatMap(({ row }) =>
    row === undefined ? [] : [row]
  );
  const countList =
    listRows.length === (lead?.ranking?.items.length ?? 0)
      ? countListOf(listRows, input.evidence)
      : undefined;
  const ranked =
    lead?.ranking === undefined
      ? undefined
      : rankingLines(
          lead.ranking,
          countList === undefined
            ? words
            : { ...words, rankingLead: input.listLead }
        );
  const leadLinesSaid =
    ranked !== undefined
      ? ranked.lead
      : lead === undefined
        ? []
        : leadLines(lead, words);
  const said = [...leadLinesSaid, ranked?.skip ?? ""].join("\n");
  // Each fact once: one the ranking's items or its skip rest on, or one the lead already says in
  // its own words, is not said again (OWN5).
  const underRanking = new Set([
    ...(lead?.ranking?.items ?? []).flatMap((item) => item.facts ?? []),
    ...(lead?.ranking?.skip?.facts ?? []),
  ]);
  const other = (text: string) =>
    !said.includes(text) && !underRanking.has(text);
  const facts = personFacingClaims(input.kept)
    .map(({ text }) => text)
    .filter(other);
  const doubts = personFacingClaims(input.hedged)
    .map(({ text }) => text)
    .filter(other);
  // One marker for what nothing read could confirm (AZ3, DDD3; RPL33): one on the marker's own
  // line, several as lines under the one marker, as the short answer says them. Each part of a full
  // answer said every one with a marker of its own: S19 read five "I couldn't double-check this
  // part a second way" lines in a row.
  const doubted =
    doubts.length <= 1
      ? doubts.map((doubt) => filled(input.copy.pickDoubt, { doubt }))
      : [
          filled(input.copy.partsDoubt, {}),
          ...doubts.map((doubt) => `• ${doubt}`),
        ];
  return {
    part: {
      heading: input.heading,
      basis: lead?.ranking?.basis,
      ranked: leadLinesSaid,
      // Its numbered items, the lowest of which leave first past one message's room (OWN5): a
      // ranking's, or else a plan's steps, which end its lines and are whole in its document
      // (OWN46, OWN50).
      items:
        ranked === undefined
          ? planStepCount(lead)
          : (lead?.ranking?.items.length ?? 0),
      skip: ranked?.skip,
      more:
        countList === undefined || countList.more === 0
          ? undefined
          : filled(input.more, { count: String(countList.more) }),
      // Every item's table, each under what it compares, or none: never the first alone (CNX5).
      table: lead === undefined ? [] : everyTableLines(lead),
      facts,
      doubted,
      onPage: input.onPage,
    } satisfies FullAnswerPart,
    caveat: ranked?.caveat,
    doubts: doubts.length,
    rankedItems:
      countList === undefined ? (lead?.ranking?.items.length ?? 0) : 0,
    listedItems: countList === undefined ? 0 : listRows.length,
    tableRows: [
      ...(lead?.table === undefined ? [] : [lead.table]),
      ...(lead?.moreTables ?? []),
    ].reduce((rows, table) => rows + saidRows(table).length, 0),
  };
}

/** What the opener is told of the answer (OWN5): counts our code made, never its lines. */
function countsOf(
  parted: readonly ReturnType<typeof partOf>[],
  records: boolean,
  others: boolean
): AnswerCounts {
  const sum = (count: (part: ReturnType<typeof partOf>) => number) =>
    parted.reduce((total, part) => total + count(part), 0);
  return {
    ranked: sum(({ rankedItems }) => rankedItems),
    listed: sum(({ listedItems }) => listedItems),
    skipped: sum(({ part }) => (part.skip === undefined ? 0 : 1)),
    rows: sum(({ tableRows }) => tableRows),
    facts: sum(({ part, doubts }) => part.facts.length + doubts),
    parts: parted.length,
    from: !records
      ? "what was read for them"
      : others
        ? "their own records and what was read for them"
        : "their own records",
  };
}

/**
 * The one next step, worded for the account they use (OWN4, OWN8): where the ranking's items are
 * rows of their records, the account those rows were read from ("draft ... in your Outlook" for a
 * ranking read from their Outlook, though they have Gmail too), else their first that holds it.
 */
async function nextLine(
  root: TaskRow,
  plane: ControlPlane,
  lead: SettledLead | undefined,
  reads: readonly KeptRead[]
) {
  const next = lead?.ranking?.next;
  if (next === undefined) return undefined;
  const copy = plane.copy.tasks;
  const lines = inTheirWords(
    root.request,
    {
      nextDraftMail: copy.nextDraftMail,
      nextCalendar: copy.nextCalendar,
      nextFindTime: copy.nextFindTime,
      nextTargetList: copy.nextTargetList,
      nextDeeper: copy.nextDeeper,
    },
    copy.nextIn
  );
  const count = String(Math.min(3, lead?.ranking?.items.length ?? 0));
  if (next.kind === "target_list") {
    return filled(lines.nextTargetList, { detail: next.detail });
  }
  if (next.kind === "deeper") {
    return filled(lines.nextDeeper, { detail: next.detail });
  }
  if (next.kind === "other") return undefined;
  const providers = await providersOf(root.userId, root.market);
  if (providers === undefined) return undefined;
  const ability = next.kind === "draft_mail" ? "mail" : "calendar";
  const rows = new Set(
    (lead?.ranking?.items ?? []).flatMap(({ row }) =>
      row === undefined ? [] : [row]
    )
  );
  // The account the ranked rows were read from, where it holds what the step needs, working.
  const readFrom = reads.find(
    (read) => read.via !== null && read.rows.some((row) => rows.has(row))
  );
  const holder =
    providers[ability].find(
      (one) =>
        one.lapsed !== true &&
        readFrom !== undefined &&
        one.provider === readFrom.provider &&
        one.via === readFrom.via
    ) ?? firstHolderOf(providers, ability);
  if (holder === undefined) return undefined;
  const template =
    next.kind === "draft_mail"
      ? lines.nextDraftMail
      : next.kind === "calendar"
        ? lines.nextCalendar
        : lines.nextFindTime;
  return filled(template, { account: holder.name, count });
}

/**
 * The opener, composed from their words and the answer's counts and held to the lines code wrote,
 * or none: a call that fails or a sentence that does not hold.
 */
async function openerOf(
  root: TaskRow,
  answer: { readonly lines: readonly string[]; readonly counts: AnswerCounts },
  /**
   * Where no document goes with the message, an opener the decision layer reads as saying one is
   * here or sent is no opener (RSA101), and the message leads with its first line.
   */
  noDocument: (opener: string) => Promise<string | undefined>
): Promise<string | undefined> {
  const { lines, counts } = answer;
  const ctl = {
    market: root.market,
    signal: AbortSignal.timeout(composeMs),
    correlationHash: root.subjectHash,
    trace: { traceId: root.traceId },
  };
  try {
    const result = await productionComposition
      .stackFor(root.market)
      .llm.complete(
        {
          route: "reply",
          inGroup: await heldAsGroup(root.conversationId),
          messages: openerMessages(await callPrompts(ctl), {
            request: root.request,
            counts,
            mostWords: fullAnswers.openerWords,
          }),
          maxOutputTokens: 120,
          reasoning: "none",
        },
        ctl
      );
    const opener = finishedText(result)?.trim() ?? "";
    return openerHolds({
      opener,
      lines,
      request: root.request,
      mostWords: fullAnswers.openerWords,
      counts,
    })
      ? await noDocument(opener)
      : undefined;
  } catch (cause) {
    logFailure("task result opener", cause);
    return undefined;
  }
}

/**
 * The whole message of a full answer, or undefined where nothing stood to say: the caller then
 * says what it says of nothing found. `notes` are code's own lines that go whatever the shape (a
 * part that did not finish, a figure left out, a file held back).
 */
export async function fullWords(input: {
  readonly plane: ControlPlane;
  readonly root: TaskRow;
  readonly workers: readonly TaskRow[];
  readonly planned: boolean;
  readonly evidence: ReadonlyMap<string, readonly EvidenceItem[]>;
  /** The first gap of their ask, where one is. */
  readonly gap: string | undefined;
  readonly notes: readonly string[];
  /** A page holds every finding, and rides on the message as its button. */
  readonly withPage: boolean;
  /**
   * The whole answer is in a document made for it, which follows the message (decision OWN50):
   * what leaves the message past its room is said to be there.
   */
  readonly withDocument?: boolean | undefined;
  /**
   * Given where no document goes with or after the message (RSA101): the opener without a sentence
   * saying one is here or sent. Its opener, written from their ask ("as a short PDF"), never says
   * one is here. The live job of 5 December opened "Here's a short PDF
   * with the transfer cost information and exchange rates." while its PDF was held.
   */
  readonly withoutFilePromise?:
    | ((text: string) => Promise<string | undefined>)
    | undefined;
  /**
   * A part of their ask was stopped at their word (RPL4): the opener is composed from their whole
   * message, so it would say the stopped part again ("Here's a four-day Tokyo plan" after "cancel
   * the Tokyo one"). The message then goes without it, on what stood.
   */
  readonly partStopped?: boolean | undefined;
  /**
   * What of it tells them of a health need they let us keep, as the founders' shape reads its own
   * (`toldOfNeeds`, SXR3I-93; decision OWN26): handed the message's lines, its first line first
   * and the likeliest after it, and the line that says their ask's first gap, it gives the lines
   * to keep under the first line, whole, which stays first. Undefined where nothing is kept.
   */
  readonly pin?:
    | ((
        lines: readonly string[],
        gapSaid: string | undefined
      ) => Promise<PinnedNeeds | undefined>)
    | undefined;
}) {
  const { plane, root, workers } = input;
  const copy = plane.copy.tasks;
  const words = leadWordsOf(plane, root.request);
  const judgedWorkers = workers.filter((worker) => worker.judged !== null);
  const listMore = inTheirWords(
    root.request,
    copy.fullListMore,
    copy.fullListMoreIn
  );
  const listLead = inTheirWords(
    root.request,
    copy.fullListLead,
    copy.fullListLeadIn
  );
  // A page is made from parts of research alone: one read from their own records is on none.
  const onPage = (some: readonly TaskRow[]) =>
    (input.withPage || input.withDocument === true) &&
    some.every((worker) => worker.kind !== connectorKind);
  const parted =
    input.planned && judgedWorkers.length > 1
      ? judgedWorkers.map((worker) =>
          partOf({
            heading: worker.label,
            lead: worker.judged?.lead,
            kept: worker.judged?.kept ?? [],
            hedged: worker.judged?.hedged ?? [],
            words,
            copy,
            onPage: onPage([worker]),
            evidence: input.evidence.get(worker.id) ?? [],
            more: listMore,
            listLead,
          })
        )
      : [
          partOf({
            lead: leadOfJob(judgedWorkers.map((worker) => worker.judged?.lead)),
            // One worker's first finding, then the next's, so a message that holds only its first
            // lines holds every option's, and what leaves for room leaves from each alike (DDD2).
            kept: interleaved(
              judgedWorkers.map((worker) => worker.judged?.kept ?? [])
            ),
            hedged: interleaved(
              judgedWorkers.map((worker) => worker.judged?.hedged ?? [])
            ),
            words,
            copy,
            onPage: onPage(judgedWorkers),
            evidence: judgedWorkers.flatMap(
              (worker) => input.evidence.get(worker.id) ?? []
            ),
            more: listMore,
            listLead,
          }),
        ];
  const parts = parted.map(({ part }) => part);
  if (
    parts.every(
      (part) =>
        part.ranked.length === 0 &&
        part.facts.length === 0 &&
        part.doubted.length === 0 &&
        part.table.length === 0
    )
  ) {
    return undefined;
  }
  const reads = workers
    .filter((worker) => worker.kind === connectorKind)
    .flatMap((worker) => recordsReadsIn(input.evidence.get(worker.id) ?? []));
  const caveatGiven = parted.find(({ caveat }) => caveat !== undefined)?.caveat;
  // The worker's caveat, or else their ask's first gap, said once (OWN4, amending CY4).
  const caveat =
    caveatGiven ??
    (input.gap === undefined
      ? undefined
      : filled(words.caveatLine, { caveat: input.gap }));
  // The one thing a read of their records could not see: a part their connection lacks, one
  // whose sign-in lapsed, or one that could not be read just now (OWN8).
  const gapLine = gapOf(reads);
  const couldNotSee =
    (gapLine === undefined
      ? undefined
      : cantReachLine(plane, root.request, gapLine)) ??
    (caveatGiven !== undefined && input.gap !== undefined
      ? filled(copy.couldNotConfirm, { items: input.gap })
      : undefined);
  const kept = judgedWorkers.flatMap((worker) => worker.judged?.kept ?? []);
  const links = sourcesOfClaims(
    kept,
    judgedWorkers.flatMap((worker) => input.evidence.get(worker.id) ?? [])
  ).slice(0, fullAnswers.sourcesMost);
  const leadWithNext = judgedWorkers
    .map((worker) => worker.judged?.lead)
    .find((lead) => lead?.ranking?.next !== undefined);
  // The one question whose answer would change it ends the message where the job has one, in
  // place of an offer, so a message never ends on two asks.
  const question = judgedWorkers
    .map((worker) => worker.judged?.question)
    .find((asked) => asked !== undefined);
  const next = question ?? (await nextLine(root, plane, leadWithNext, reads));
  const restOnPage =
    input.withDocument === true && !input.withPage
      ? copy.fullRestInDocument
      : inTheirWords(root.request, copy.fullRestOnPage, copy.fullRestOnPageIn);
  const leftOutWords = inTheirWords(
    root.request,
    copy.fullLeftOut,
    copy.fullLeftOutIn
  );
  const sourcesLine =
    links.length === 0 ? undefined : `Sources: ${links.join(" ")}`;
  const body = {
    parts,
    caveat,
    readLines: reads.map(({ line }) => line).filter((line) => line !== ""),
    couldNotSee,
    notes: input.notes,
    // Inline, in the one message, unless the founders turn on a message of their own (OWN10).
    sources: sourcesMessage.on ? undefined : sourcesLine,
    next,
    most: oneReply.messageChars,
    restOnPage,
    leftOut: (count: number) => filled(leftOutWords, { count: String(count) }),
  };
  const opener =
    input.partStopped === true
      ? undefined
      : await openerOf(
          root,
          {
            lines: fullAnswer({
              ...body,
              most: Number.MAX_SAFE_INTEGER,
            }).text.split("\n"),
            counts: countsOf(
              parted,
              reads.length > 0,
              judgedWorkers.some((worker) => worker.kind !== connectorKind)
            ),
          },
          async (written) =>
            input.withoutFilePromise === undefined ||
            (await input.withoutFilePromise(written)) === written
              ? written
              : undefined
        );
  // What tells them of a health need they let us keep goes under the first line, whole, as the
  // founders' shape keeps it (SXR3I-93, OWN26): read over the whole message, likeliest first, since
  // the reading is asked about so many lines at most: the caveat, what it could not see, code's
  // notes, the doubted facts, the other facts, then every other line.
  const uncut = fullAnswer({
    ...body,
    opener,
    most: Number.MAX_SAFE_INTEGER,
  }).text.split("\n");
  const [first] = uncut;
  const askGap =
    input.gap === undefined
      ? undefined
      : filled(copy.couldNotConfirm, { items: input.gap });
  const gapSaid =
    caveatGiven === undefined && input.gap !== undefined
      ? caveat
      : couldNotSee !== undefined && couldNotSee === askGap
        ? couldNotSee
        : undefined;
  const told =
    first === undefined || input.pin === undefined
      ? undefined
      : await input.pin(
          [
            first,
            ...new Set(
              [
                ...(caveat === undefined ? [] : [caveat]),
                ...(couldNotSee === undefined ? [] : [couldNotSee]),
                ...input.notes,
                ...parts.flatMap((part) => part.doubted),
                ...parts.flatMap((part) => part.facts),
                ...uncut,
              ].filter((line) => line !== "" && line !== first)
            ),
          ],
          gapSaid
        );
  // The first line goes first in any case, as the founders' shape keeps it: the opener stays
  // whatever the room, and with none the answer's first line leads the lines kept.
  // Several doubts go together under their one marker wherever a line of them is pinned (RPL33):
  // a pinned line alone would leave it without its marker, or its marker without it.
  const doubtBlockOf = (line: string) =>
    parts.find((part) => part.doubted.length > 1 && part.doubted.includes(line))
      ?.doubted;
  const pinning: {
    readonly pinned?: readonly string[];
    readonly openerStays?: boolean;
  } =
    told === undefined
      ? {}
      : {
          pinned: [
            ...new Set([
              ...(opener === undefined && first !== undefined ? [first] : []),
              ...told.lines
                .filter((line) => line !== first)
                .flatMap((line) => doubtBlockOf(line) ?? [line]),
            ]),
          ],
          openerStays: opener !== undefined,
        };
  // Past the room, the line says where what left went: on the page where it is a part of the
  // page's, else how many did not fit; it stays on the row, unsent (OWN5).
  const { text: said, cut } = fullAnswer({ ...body, opener, ...pinning });
  const whole = fullAnswer({
    ...body,
    opener,
    ...pinning,
    most: Number.MAX_SAFE_INTEGER,
  });
  const sent = new Set(said.split("\n"));
  const rest = whole.text
    .split("\n")
    .filter((line) => !sent.has(line))
    .join("\n");
  traceMetric("answer.shape", 1, { market: root.market, outcome: "full" });
  traceMetric("answer.chars", said.length, {
    market: root.market,
    outcome: "full",
  });
  // The words' first lines, as delivery keeps them whole on every try (SXR3I-94): the first line
  // said, and the lines kept under it.
  const [saidFirst] = said.split("\n");
  const keptLines = pinning.pinned;
  const pinned =
    keptLines === undefined
      ? undefined
      : [
          ...(saidFirst === undefined || keptLines.includes(saidFirst)
            ? []
            : [saidFirst]),
          ...keptLines,
        ].join("\n");
  return {
    text: said,
    bubbles: undefined,
    full: true as const,
    overflow: cut && !input.withPage && rest !== "" ? rest : undefined,
    sourcesApart: sourcesMessage.on ? sourcesLine : undefined,
    pinned,
  };
}

/** What a hand-back's need reading keeps of a full answer (OWN26), as `toldOfNeeds` gives it. */
export interface PinnedNeeds {
  /** The lines to keep under the first, whole: our line for a need no line tells, then each line. */
  readonly lines: readonly string[];
}
