/**
 * The inbox in one card (GAP-85, W-12): which threads need the person, read from Jev's judgments
 * by a truth table in code, and the rest counted by kind so nothing is dropped silently. A thread
 * is what a mail search handed over, never more: who wrote, the subject, a snippet and the labels
 * the mail app filed it under. Its words were written by someone else, so they are data. Pure.
 *
 * The table, per thread, with yes from 0.7 and no below 0.3 (`triageThresholds`):
 * - asks an assistant to act (yes): on the card, flagged, and never acted on (W-43);
 * - someone waits on them (yes), and it is a person, a bill or an order, not a newsletter or an
 *   automatic notice: on the card, a bill or an order marked as one (SXS3-17);
 * - an automatic notice that needs them to do or check something (its kind `notice_to_act`): on
 *   the card as a notice, with no person to answer, so no draft is offered for it (SXS3-8);
 * - someone may wait on them (between), from a person: a "might need you" row, at most two;
 * - no answer came back for it: counted as not sorted, and said, never read as a no;
 * - everything else: counted by its kind, with LinkedIn's own notices named apart.
 *
 * The card's ten rows go in order of who waits (SXS3-16): flagged rows, then the people who wait on
 * a reply, then what needs them with nobody to answer (a notice, a bill or an order, an address
 * nobody reads; SXS3-17), one row a sender, then the "might need you" rows. Nothing automatic takes
 * the row of someone who waits on a reply, and whatever does not fit is counted.
 */
import { fromAPerson } from "../monitors/chase";
import type { DecideAnswer } from "../ports/llm";
import { settledAt } from "../turn/chance";
import { triageIds, triageKinds, triageThresholds } from "./questions";

/** One thread as a mail search handed it over, newest message first in its own fields. */
export interface TriageThread {
  readonly threadId: string;
  /** Every message of it this read saw, so archiving it takes them all. */
  readonly messageIds: readonly string[];
  /** The newest message's sender, as the header has it: "Ana Gomez <ana@acme.example>". */
  readonly from: string;
  readonly subject: string;
  readonly snippet: string;
  /** Epoch ms of the newest message, where its date read. */
  readonly at: number | undefined;
  /** The mail app's own labels on the newest message, such as Gmail's categories. */
  readonly labels: readonly string[];
  /** The newest message is one the owner sent. */
  readonly ownerLast: boolean;
}

export const triageCounts = [
  // Needs them too, past what one card lists.
  "more",
  "newsletter",
  "notification",
  "linkedin",
  "receipt",
  "deck",
  "fyi",
  "unsorted",
] as const;
export type TriageCount = (typeof triageCounts)[number];

export interface TriageRow {
  readonly threadId: string;
  readonly messageIds: readonly string[];
  /** The sender as a person reads them: their name, or their address. */
  readonly who: string;
  /** The sender's address, for a reply. */
  readonly address?: string | undefined;
  readonly subject: string;
  /** One line on why, in the sender's own words, picked by Jev from what the snippet says. */
  readonly why: string;
  readonly at?: number | undefined;
  /** It talks to an assistant, not to them: shown, flagged, and never acted on. */
  readonly flagged: boolean;
  /** Someone may be waiting, and Jev was not sure. */
  readonly maybe: boolean;
  /**
   * An automatic notice that needs them to do or check something (SXS3-8): a renewal to approve,
   * a failed payment or check. No person wrote it, so there is no one to answer and no draft for
   * it. Left out on a card kept before it, which read only people and bills.
   */
  readonly notice?: boolean | undefined;
  /**
   * A bill or an order that waits on them (its kind `receipt_or_order`, SXS3-17): paid or checked
   * where it came from, so nothing says a person is there to answer. Left out elsewhere.
   */
  readonly bill?: boolean | undefined;
  /**
   * How many threads the row stands for, where more than one: a row with nobody to answer, such as
   * a notice, holds every such mail its sender sent in the read, the newest shown and all of them
   * archived together (SXS3-16).
   */
  readonly threads?: number | undefined;
}

/** Why a row has nobody to answer: a reply, a draft and a "reply to" reminder are for a person. */
export type NobodyToAnswer = "flagged" | "notice" | "bill" | "address";

/** "messages-noreply@", "drive-shares-dm-noreply@": a no-reply anywhere in an address's own part. */
const noReplyPart = /no-?reply|do-?not-?reply/iu;

/**
 * Why nobody is there to answer this row, or undefined where a person wrote it (SXS3-17): a flagged
 * row writes to an assistant, a notice is automatic, a bill or an order is paid or checked where it
 * came from, and an address no person reads (a no-reply, an alert's, a list's), or none read, takes
 * no reply. The address is a pre-filter only: it can take a row out of what a reply goes to, never
 * put one in, which is the kind question's (a person writing). Fail closed: no proof, no person.
 */
export function nobodyToAnswer(
  row: Pick<TriageRow, "flagged" | "notice" | "bill" | "address">
): NobodyToAnswer | undefined {
  if (row.flagged) return "flagged";
  if (row.notice === true) return "notice";
  if (row.bill === true) return "bill";
  const address = row.address ?? "";
  if (!fromAPerson(address) || noReplyPart.test(address.split("@")[0] ?? "")) {
    return "address";
  }
  return undefined;
}

export interface TriageReading {
  readonly rows: readonly TriageRow[];
  /** What the card does not list, by kind. */
  readonly counts: Readonly<Record<TriageCount, number>>;
  /** Every thread read, so a card can say "8 of 200". */
  readonly read: number;
}

/** The most rows a card lists, and the most of those that are only "might need you". */
const cardLimits = { rows: 10, maybe: 2 } as const;

const linkedinSender = /@(?:[a-z0-9-]+\.)*linkedin\.com>?$/iu;

/** The address inside a From header, lower case. */
export function addressOf(from: string) {
  const angled = /<([^<>@\s]+@[^<>\s]+)>/u.exec(from)?.[1];
  const bare = /([^\s<>"]+@[^\s<>"]+)/u.exec(from)?.[1];
  return (angled ?? bare)?.toLowerCase();
}

/** The name inside a From header, or the address where it has none. */
export function senderName(from: string) {
  const name = from
    .replace(/<[^>]*>/u, "")
    .replaceAll('"', "")
    .trim();
  return name !== "" && !name.includes("@") ? name : (addressOf(from) ?? from);
}

/** LinkedIn's own notification mail, which a sender address says and no judgment needs. */
function isLinkedInMail(from: string) {
  const address = addressOf(from);
  return linkedinSender.test(address === undefined ? from : `<${address}>`);
}

/** Labels a mail app puts on mail sent to many people at once, as plain words for the state. */
const filedUnder: ReadonlyMap<string, string> = new Map([
  ["CATEGORY_PROMOTIONS", "Promotions"],
  ["CATEGORY_SOCIAL", "Social"],
  ["CATEGORY_UPDATES", "Updates"],
  ["CATEGORY_FORUMS", "Forums"],
]);

function dayShown(at: number | undefined) {
  if (at === undefined) return "unknown";
  return new Date(at).toISOString().slice(0, 16).replace("T", " ");
}

/** The words a question about this thread reads. Everything a person would look at, and no more. */
export function threadState(thread: TriageThread) {
  const filed = thread.labels.flatMap((label) => filedUnder.get(label) ?? []);
  return [
    `From: ${thread.from}`,
    `Subject: ${thread.subject || "(none)"}`,
    `Received: ${dayShown(thread.at)} UTC`,
    `Newest message is the owner's own: ${thread.ownerLast ? "yes" : "no"}`,
    ...(filed.length > 0
      ? [`The mail app filed it under: ${filed.join(", ")}`]
      : []),
    `Text: ${thread.snippet}`,
  ].join("\n");
}

/** The snippet's sentences, at most four, as candidates for the one line on why. */
export function candidateSentences(snippet: string) {
  return snippet
    .replaceAll(/\s+/gu, " ")
    .split(/(?<=[.?!])\s+(?=[A-Z0-9"'(])/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 8)
    .slice(0, 4);
}

/**
 * A judgment against the table's lines. A value with no chance is between them (decision QQ1): read
 * as certain, a bare `true` put a thread on the card, or flagged it as an assistant's ask.
 */
function settledOf(answers: ReadonlyMap<string, DecideAnswer>, id: string) {
  return settledAt(answers.get(id), triageThresholds);
}

function choiceOf(answers: ReadonlyMap<string, DecideAnswer>, id: string) {
  const answer = answers.get(id);
  if (!answer || answer.refused) return undefined;
  return answer.value === true || answer.value === false
    ? undefined
    : answer.value;
}

/** The kind a Choice picked, as one of its own options, or none. */
function kindOf(value: string | undefined) {
  return triageKinds.find((kind) => kind === value);
}

const newest = (left: TriageRow, right: TriageRow) =>
  (right.at ?? 0) - (left.at ?? 0);

/** One line, short enough for a phone. */
function oneLine(text: string, most = 110) {
  const flat = text.replaceAll(/\s+/gu, " ").trim();
  return flat.length <= most ? flat : `${flat.slice(0, most - 1).trimEnd()}…`;
}

type Verdict =
  | { readonly on: "card"; readonly row: TriageRow }
  | { readonly on: "maybe"; readonly row: TriageRow }
  | { readonly on: "count"; readonly count: TriageCount };

/** One thread through the table, from the answers to its own questions. */
function verdictOf(
  thread: TriageThread,
  index: number,
  answers: ReadonlyMap<string, DecideAnswer>
): Verdict {
  const ids = triageIds(index);
  const waits = settledOf(answers, ids.waits);
  const kind = kindOf(choiceOf(answers, ids.kind));
  const agent = settledOf(answers, ids.agent);
  const deck = settledOf(answers, ids.deck);
  const linkedin = isLinkedInMail(thread.from);
  const sentences = candidateSentences(thread.snippet);
  const picked = choiceOf(answers, ids.why);
  const pickedAt = picked ? Number(picked.replace("sentence_", "")) - 1 : -1;
  const why = oneLine(
    sentences[pickedAt] ?? sentences[0] ?? (thread.subject || thread.snippet)
  );
  const row = (flagged: boolean, maybe: boolean): TriageRow => ({
    threadId: thread.threadId,
    messageIds: thread.messageIds,
    who: senderName(thread.from),
    address: addressOf(thread.from),
    subject: oneLine(thread.subject, 80),
    why,
    at: thread.at,
    flagged,
    maybe,
  });
  if (agent === "yes" && !linkedin) {
    return { on: "card", row: row(true, false) };
  }
  if (waits === undefined || kind === undefined) {
    return { on: "count", count: "unsorted" };
  }
  const fromPeople = kind === "person_writing" || kind === "receipt_or_order";
  if (!thread.ownerLast && !linkedin && fromPeople) {
    if (waits === "yes") {
      // A bill or an order is paid or checked where it came from: no person to answer (SXS3-17).
      return {
        on: "card",
        row:
          kind === "receipt_or_order"
            ? { ...row(false, false), bill: true }
            : row(false, false),
      };
    }
    if (waits === "unsettled" && kind === "person_writing") {
      return { on: "maybe", row: row(false, true) };
    }
  }
  // Automatic, and it needs them all the same: a renewal to approve, a failed check (SXS3-8).
  if (!thread.ownerLast && !linkedin && kind === "notice_to_act") {
    return { on: "card", row: { ...row(false, false), notice: true } };
  }
  if (linkedin) return { on: "count", count: "linkedin" };
  if (deck === "yes") {
    return { on: "count", count: "deck" };
  }
  switch (kind) {
    case "newsletter_or_marketing":
      return { on: "count", count: "newsletter" };
    case "automated_notification":
      return { on: "count", count: "notification" };
    case "receipt_or_order":
      return { on: "count", count: "receipt" };
    default:
      return { on: "count", count: "fyi" };
  }
}

const emptyCounts = (): Record<TriageCount, number> => ({
  more: 0,
  newsletter: 0,
  notification: 0,
  linkedin: 0,
  receipt: 0,
  deck: 0,
  fyi: 0,
  unsorted: 0,
});

/**
 * Every thread through the table. `answersFor(i)` is the answers to the batch thread `i` was
 * asked in, by question id; a thread whose batch failed has none and is counted as not sorted.
 */
export function readTriage(
  threads: readonly TriageThread[],
  answersFor: (index: number) => ReadonlyMap<string, DecideAnswer> | undefined,
  indexInBatch: (index: number) => number
): TriageReading {
  const counts = emptyCounts();
  const card: TriageRow[] = [];
  const maybe: TriageRow[] = [];
  for (const [index, thread] of threads.entries()) {
    const answers = answersFor(index);
    if (!answers) {
      counts.unsorted += 1;
      continue;
    }
    const verdict = verdictOf(thread, indexInBatch(index), answers);
    if (verdict.on === "card") card.push(verdict.row);
    else if (verdict.on === "maybe") maybe.push(verdict.row);
    else counts[verdict.count] += 1;
  }
  // In order of who waits (SXS3-16): flagged rows first, so a planted instruction is seen; then the
  // people who wait on a reply, a person to answer (`nobodyToAnswer`), newest first; then what
  // needs them with nobody to answer, a notice, a bill or an order, or mail from an address nobody
  // reads, one row a sender, in the room the people leave less what the "might need you" rows take;
  // then those, at most two. None of them takes a row from someone who waits on a reply, as newest
  // first across them all did: nine failed checks overnight took nine of the ten rows from eight
  // people of yesterday.
  const flagged = card.filter((row) => row.flagged).toSorted(newest);
  const people = card
    .filter((row) => nobodyToAnswer(row) === undefined)
    .toSorted(newest);
  const unanswered = oneRowASender(
    card.filter((row) => {
      const nobody = nobodyToAnswer(row);
      return nobody !== undefined && nobody !== "flagged";
    })
  );
  const maybes = maybe.toSorted(newest);
  let room: number = cardLimits.rows;
  const take = (rows: readonly TriageRow[], most: number = room) => {
    const taken = rows.slice(0, Math.max(0, Math.min(most, room)));
    room -= taken.length;
    return taken;
  };
  const flaggedShown = take(flagged);
  const peopleShown = take(people);
  const unansweredShown = take(
    unanswered,
    room - Math.min(cardLimits.maybe, maybes.length)
  );
  const maybeShown = take(maybes, cardLimits.maybe);
  // Whatever needs them and did not fit is still counted, never dropped: each thread a row holds.
  counts.more +=
    threadsIn(flagged.slice(flaggedShown.length)) +
    threadsIn(people.slice(peopleShown.length)) +
    threadsIn(unanswered.slice(unansweredShown.length));
  counts.fyi += maybes.length - maybeShown.length;
  return {
    rows: [...flaggedShown, ...peopleShown, ...unansweredShown, ...maybeShown],
    counts,
    read: threads.length,
  };
}

/** The threads some rows stand for: one each, or all the mail one sender's row holds. */
export function threadsIn(rows: readonly Pick<TriageRow, "threads">[]) {
  return rows.reduce((sum, row) => sum + (row.threads ?? 1), 0);
}

/**
 * Mail with nobody to answer as one row a sender, newest first (SXS3-16): the newest one's words, and
 * every message of them all, so archiving the row takes them all. A sender is its address, or its
 * name where none was read. Nine failed checks from one code host are one row "newest of 9", not
 * nine; a person's own threads are never put together, since each is its own reply.
 */
function oneRowASender(rows: readonly TriageRow[]): readonly TriageRow[] {
  const bySender = new Map<string, TriageRow[]>();
  for (const row of rows.toSorted(newest)) {
    const sender = row.address ?? row.who.toLowerCase();
    bySender.set(sender, [...(bySender.get(sender) ?? []), row]);
  }
  return [...bySender.values()].flatMap(([first, ...rest]) => {
    if (first === undefined) return [];
    if (rest.length === 0) return [first];
    return [
      {
        ...first,
        messageIds: [first, ...rest].flatMap((row) => row.messageIds),
        threads: rest.length + 1,
      },
    ];
  });
}

/**
 * Threads from a mail search's messages: the newest message of each speaks for it, and every
 * message seen is kept, so archiving the row takes them all. `sentLabel` is the label a mail app
 * puts on what the owner sent.
 */
export function threadsFromMessages(
  messages: readonly {
    readonly id: string;
    readonly threadId: string;
    readonly from: string | undefined;
    readonly subject: string | undefined;
    readonly snippet: string;
    readonly date: string | undefined;
    readonly labels: readonly string[];
  }[],
  sentLabel = "SENT"
): readonly TriageThread[] {
  const byThread = new Map<string, (typeof messages)[number][]>();
  for (const message of messages) {
    byThread.set(message.threadId, [
      ...(byThread.get(message.threadId) ?? []),
      message,
    ]);
  }
  return [...byThread.values()].flatMap((group) => {
    const dated = group
      .map((message) => ({ message, at: Date.parse(message.date ?? "") }))
      .toSorted(
        (left, right) =>
          (Number.isNaN(right.at) ? 0 : right.at) -
          (Number.isNaN(left.at) ? 0 : left.at)
      );
    const latest = dated[0];
    if (!latest) return [];
    return [
      {
        threadId: latest.message.threadId,
        messageIds: group.map(({ id }) => id),
        from: latest.message.from ?? "",
        subject: latest.message.subject ?? "",
        snippet: latest.message.snippet,
        at: Number.isNaN(latest.at) ? undefined : latest.at,
        labels: latest.message.labels,
        ownerLast: latest.message.labels.includes(sentLabel),
      },
    ];
  });
}
