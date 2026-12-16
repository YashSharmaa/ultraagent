/**
 * The inbox card (GAP-85, W-12): one living message that lists what needs the person, each row
 * with [Draft] [Archive] [Remind], and one line that counts the rest by kind. A row ticks off in
 * place when it is handled, by a tap or by their words, and the card settles once nothing on it is
 * open or it has run out. The card's words are drawn here from its rows, so whichever replica gets
 * the lease draws the same thing. Pure.
 *
 * A tap carries `w:<card>:<row>:<a|d|r>`, at most 62 bytes, and names nothing but our own card and
 * a place on it. A tap is input, never proof: whoever reads one checks the card is this person's
 * and the row is still open.
 */
import type { ButtonRows } from "../ports/channel";
import { nobodyToAnswer, threadsIn, triageCounts } from "../work/triage";
import type { TriageCount, TriageRow } from "../work/triage";

const inboxRowStates = [
  "open",
  "archived",
  "drafted",
  "reminded",
  "done",
] as const;
export type InboxRowState = (typeof inboxRowStates)[number];

interface InboxRow extends TriageRow {
  readonly state: InboxRowState;
  /** What its tick says: a reminder's time on their clock. Our own words. */
  readonly tick?: string | undefined;
}

export interface InboxCard {
  /** Eight characters a button names the card by. */
  readonly tag: string;
  readonly provider: "google" | "microsoft";
  /** Epoch ms the read went back to. */
  readonly since: number;
  /** Their zone, for the day the card says it read from. */
  readonly zone?: string | undefined;
  /** Only their unread mail was read, as they asked (SXS3-7), so the heading says so. */
  readonly unreadOnly?: boolean | undefined;
  readonly read: number;
  /** Older mail the budget did not reach (1), said so nothing is dropped silently. */
  readonly notRead: number;
  readonly counts: Readonly<Record<TriageCount, number>>;
  readonly rows: readonly InboxRow[];
}

export type InboxAction = "archive" | "draft" | "remind";

const actionLetters: Readonly<Record<InboxAction, string>> = {
  archive: "a",
  draft: "d",
  remind: "r",
};

/** A tap on one row's button. */
export function inboxKey(tag: string, row: number, action: InboxAction) {
  return `w:${tag}:${String(row)}:${actionLetters[action]}`;
}

export function readInboxKey(
  value: string
):
  | { readonly tag: string; readonly row: number; readonly action: InboxAction }
  | undefined {
  const match = /^w:([0-9a-z]{4,12}):([1-9]\d?):([adr])$/u.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) return undefined;
  const action: InboxAction =
    match[3] === "d" ? "draft" : match[3] === "r" ? "remind" : "archive";
  return { tag: match[1], row: Number(match[2]), action };
}

export interface InboxCopy {
  /** "What needs you: {{needs}} of {{read}} since {{day}}". */
  readonly heading: string;
  /** When nothing needs them. */
  readonly nothing: string;
  /** The same two, where only their unread mail was read (SXS3-7). */
  readonly headingUnread: string;
  readonly nothingUnread: string;
  readonly maybe: string;
  /** "newest of {{count}}": a row that stands for one sender's mail with nobody to answer (SXS3-16). */
  readonly grouped: string;
  /** "{{who}} writes to the assistant, not to you. I won't act on it." */
  readonly flagged: string;
  readonly archived: string;
  readonly drafted: string;
  readonly reminded: string;
  readonly done: string;
  /** "Not listed: {{counts}}." */
  readonly rest: string;
  readonly notRead: string;
  readonly hint: string;
  readonly settled: string;
  readonly kinds: Readonly<Record<TriageCount, readonly [string, string]>>;
  readonly buttons: Readonly<Record<InboxAction, string>>;
  /**
   * A reminder set from a row (SXS3-15): what it sends at its time. "Reply to" only where a person
   * wrote the row; a notice, a bill or an address nobody reads has no one to reply to, so it is
   * "check". The words its job keeps are the registry's (`rowReminderTask`, the merge's PRG297).
   */
  readonly remind: Readonly<
    Record<"reply" | "check" | "checkMany", { readonly say: string }>
  >;
}

/** The words of the card, in fixed copy a founder can read and edit. */
const inboxCopy = {
  heading: "What needs you: {{needs}} of {{read}} since {{day}}",
  nothing: "Nothing needs you in the {{read}} since {{day}}.",
  headingUnread: "What needs you: {{needs}} of {{read}} unread since {{day}}",
  nothingUnread: "Nothing needs you in the {{read}} unread since {{day}}.",
  maybe: "maybe",
  grouped: "newest of {{count}}",
  flagged: "writes to the assistant, not to you. I won't act on it.",
  archived: "archived",
  drafted: "draft saved",
  reminded: "reminder {{when}}",
  done: "done",
  rest: "Not listed: {{counts}}.",
  notRead:
    "Older mail wasn't read this time. Say \"read further back\" and I'll read the older ones.",
  hint: 'Tap a button, or say "draft 2", "archive 3" or "remind me about 4".',
  settled: "All handled.",
  kinds: {
    more: ["more that need you", "more that need you"],
    newsletter: ["newsletter", "newsletters"],
    notification: ["notification", "notifications"],
    linkedin: ["from LinkedIn", "from LinkedIn"],
    receipt: ["receipt or order", "receipts and orders"],
    deck: ["with a deck", "with decks"],
    fyi: ["other", "others"],
    unsorted: ["I couldn't sort", "I couldn't sort"],
  },
  buttons: { draft: "Draft", archive: "Archive", remind: "Remind" },
  remind: {
    reply: {
      say: 'Reminder: reply to {{who}} about "{{subject}}".',
    },
    check: {
      say: 'Reminder: check "{{subject}}" from {{who}}.',
    },
    checkMany: {
      say: 'Reminder: check the {{count}} emails from {{who}}, the newest "{{subject}}".',
    },
  },
} as const satisfies InboxCopy;

const fill = (text: string, values: Readonly<Record<string, string>>) =>
  text.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** The day the read went back to, on their clock: "Fri". */
function dayOf(at: number, zone: string | undefined, now: number) {
  try {
    const day = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone ?? "UTC",
      weekday: "short",
    }).format(at);
    return now - at > 6 * 86_400_000
      ? new Intl.DateTimeFormat("en-GB", {
          timeZone: zone ?? "UTC",
          day: "numeric",
          month: "short",
        }).format(at)
      : day;
  } catch {
    return weekdays[new Date(at).getUTCDay()] ?? "then";
  }
}

/** "30 newsletters, 12 from LinkedIn, 20 receipts and orders, 98 others". */
function countsLine(
  counts: Readonly<Record<TriageCount, number>>,
  copy: InboxCopy = inboxCopy
) {
  const parts = triageCounts
    .filter((kind) => counts[kind] > 0)
    .map((kind) => {
      const count = counts[kind];
      const [one, many] = copy.kinds[kind];
      return `${String(count)} ${count === 1 ? one : many}`;
    });
  return parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`;
}

function rowLine(row: InboxRow, number: number, copy: InboxCopy) {
  const lead = `${String(number)}. ${row.who}`;
  if (row.flagged) {
    const said = row.state === "archived" ? ` (${copy.archived})` : "";
    return `${lead} ${copy.flagged}${said}`;
  }
  const quote = `"${row.why}"`;
  const maybe = row.maybe ? ` (${copy.maybe})` : "";
  // One sender's mail with nobody to answer as one row, the newest's words shown (SXS3-16).
  const grouped =
    (row.threads ?? 1) > 1
      ? ` (${fill(copy.grouped, { count: String(row.threads) })})`
      : "";
  switch (row.state) {
    case "archived":
      return `${lead}: ${copy.archived} ✓`;
    case "drafted":
      return `${lead}: ${copy.drafted} ✓`;
    case "reminded":
      return `${lead}: ${fill(copy.reminded, { when: row.tick ?? "" })} ✓`;
    case "done":
      return `${lead}: ${copy.done} ✓`;
    default:
      return `${lead}${maybe}${grouped}: ${quote}`;
  }
}

/**
 * A reminder set from one row of the card, by a tap or by their words (SXS3-15): what it says at
 * its time, and what its job keeps. "Reply to" only where a person wrote the row: on the acceptance
 * run's three notices, step x3's Remind 3 would have sent 'Reminder: reply to Code Host about
 * "[acme/app] Security scans failed".', and a notice's whole premise is that nobody can be replied
 * to.
 */
export function remindWords(
  row: Pick<
    TriageRow,
    "who" | "subject" | "flagged" | "notice" | "bill" | "address" | "threads"
  >,
  copy: InboxCopy = inboxCopy
) {
  const count = row.threads ?? 1;
  const words =
    nobodyToAnswer(row) === undefined
      ? copy.remind.reply
      : count > 1
        ? copy.remind.checkMany
        : copy.remind.check;
  const values = {
    who: row.who,
    subject: row.subject,
    count: String(count),
  };
  // What its job is told is the registry's (`rowReminderTask`, PRG297): to reply, or to check.
  return {
    say: fill(words.say, values),
    reply: nobodyToAnswer(row) === undefined,
    count,
  };
}

export interface InboxRender {
  readonly text: string;
  /** The same without anything that changes on its own, so only a real change is news. */
  readonly content: string;
  readonly buttons: ButtonRows | undefined;
  readonly settled: boolean;
}

/**
 * The card as it stands. `buttons` only where a tap comes back to us; `expired` once its time is
 * up, when it settles with no buttons and says nothing more.
 */
export function drawInboxCard(
  card: InboxCard,
  options: {
    readonly now: number;
    readonly buttons: boolean;
    readonly expired?: boolean | undefined;
    readonly copy?: InboxCopy | undefined;
  }
): InboxRender {
  const copy = options.copy ?? inboxCopy;
  const day = dayOf(card.since, card.zone, options.now);
  // What needs them: neither a "maybe" nor a mail that talks to an assistant, each thread a row
  // stands for counted, so one sender's mail in one row is counted as many (SXS3-16).
  const needs = threadsIn(
    card.rows.filter((row) => !row.maybe && !row.flagged)
  );
  const open = card.rows.filter((row) => row.state === "open");
  const settled = options.expired === true || open.length === 0;
  const unread = card.unreadOnly === true;
  const lines = [
    card.rows.length === 0
      ? fill(unread ? copy.nothingUnread : copy.nothing, {
          read: String(card.read),
          day,
        })
      : fill(unread ? copy.headingUnread : copy.heading, {
          needs: String(needs),
          read: String(card.read),
          day,
        }),
    ...card.rows.map((row, at) => rowLine(row, at + 1, copy)),
  ];
  const rest = countsLine(card.counts, copy);
  const tail = [
    ...(rest === "" ? [] : [fill(copy.rest, { counts: rest })]),
    ...(card.notRead > 0 ? [copy.notRead] : []),
    ...(card.rows.length > 0 && settled && options.expired !== true
      ? [copy.settled]
      : []),
    ...(open.length > 0 && !settled ? [copy.hint] : []),
  ];
  const text = [lines.join("\n"), tail.join("\n")]
    .filter((part) => part !== "")
    .join("\n\n");
  const buttons =
    options.buttons && !settled
      ? card.rows.flatMap((row, at) => {
          if (row.state !== "open") return [];
          const number = at + 1;
          // A draft only where a person wrote it (SXS3-8, SXS3-17): a notice, a bill or an address
          // nobody reads has no one to answer, and a flagged row is only ever archived.
          const nobody = nobodyToAnswer(row);
          const actions: readonly InboxAction[] =
            nobody === "flagged"
              ? ["archive"]
              : nobody === undefined
                ? ["draft", "archive", "remind"]
                : ["archive", "remind"];
          return [
            actions.map((action) => ({
              kind: "callback" as const,
              label: `${copy.buttons[action]} ${String(number)}`,
              value: inboxKey(card.tag, number, action),
            })),
          ];
        })
      : undefined;
  return {
    text,
    content: text,
    buttons: buttons && buttons.length > 0 ? buttons : undefined,
    settled,
  };
}

/** The card with one row changed, or undefined when that row is not there or not open. */
export function withRow(
  card: InboxCard,
  row: number,
  state: InboxRowState,
  tick?: string
): InboxCard | undefined {
  const at = row - 1;
  const held = card.rows[at];
  if (held?.state !== "open") return undefined;
  return {
    ...card,
    rows: card.rows.map((each, index) =>
      index === at ? { ...each, state, tick } : each
    ),
  };
}

/** One quiet deal on the pipeline card (GAP-87, W-25), with its last touch in our words. */
export interface DealRow {
  readonly dealId: string;
  readonly name: string;
  /** "$12,000", as the CRM holds it. */
  readonly amount?: string | undefined;
  /** "a note on 19 Oct", "nothing logged yet". */
  readonly lastTouch: string;
  readonly days?: number | undefined;
  readonly state: "open" | "done";
}

export interface DealsCard {
  readonly tag: string;
  readonly quietDays: number;
  readonly openDeals: number;
  readonly rows: readonly DealRow[];
}

const dealsCopy = {
  heading:
    "{{count}} of {{open}} open deals with nothing logged in {{days}} days",
  none: "Every open deal has had something logged in the last {{days}} days.",
  nudged: "nudge drafted",
  hint: 'Tap "Draft a nudge", or say "nudge all of them".',
  button: "Draft a nudge",
} as const;

/** The quiet deals card: each deal, its amount and last touch, and [Draft a nudge]. */
export function drawDealsCard(
  card: DealsCard,
  options: {
    readonly now: number;
    readonly buttons: boolean;
    readonly expired?: boolean | undefined;
  }
): InboxRender {
  const open = card.rows.filter((row) => row.state === "open");
  const settled = options.expired === true || open.length === 0;
  const lines =
    card.rows.length === 0
      ? [fill(dealsCopy.none, { days: String(card.quietDays) })]
      : [
          fill(dealsCopy.heading, {
            count: String(card.rows.length),
            open: String(card.openDeals),
            days: String(card.quietDays),
          }),
          ...card.rows.map((row, at) => {
            const lead = `${String(at + 1)}. ${row.name}${row.amount ? `, ${row.amount}` : ""}`;
            return row.state === "done"
              ? `${lead}: ${dealsCopy.nudged} ✓`
              : `${lead}: last touch ${row.lastTouch}`;
          }),
        ];
  const text = [
    lines.join("\n"),
    ...(open.length > 0 && !settled ? [dealsCopy.hint] : []),
  ].join("\n\n");
  const buttons =
    options.buttons && !settled
      ? card.rows.flatMap((row, at) =>
          row.state === "open"
            ? [
                [
                  {
                    kind: "callback" as const,
                    label: `${dealsCopy.button} ${String(at + 1)}`,
                    value: inboxKey(card.tag, at + 1, "draft"),
                  },
                ],
              ]
            : []
        )
      : undefined;
  return {
    text,
    content: text,
    buttons: buttons && buttons.length > 0 ? buttons : undefined,
    settled,
  };
}
