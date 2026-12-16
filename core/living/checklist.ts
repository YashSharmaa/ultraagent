/**
 * A checklist we keep in one living message (decisions AC5 and AC7, chat-native rule 2): a card of
 * next steps for something they forwarded, photographed or shared, or the rows of a voice note that
 * listed several things. Each row is a thing to do, with the buttons it still takes, and it ticks in
 * place when it is done: a reminder set, a job under way with its #n, a job finished. The words are
 * drawn here from the rows, so whichever replica gets the lease draws the same thing. Pure.
 *
 * Every button is one of ours, from a fixed menu for the kind of thing it is (AC1): nothing in what
 * they forwarded can add a button, name what one does, or change a value one is bound to. A tap
 * carries `c:<card>:<row>:<action>`, at most 62 bytes, and names nothing but our card and a place on
 * it; whoever reads one checks the card is this person's and the row is still open.
 */
import type { Button, ButtonRows } from "../ports/channel";

const rowStates = [
  "open",
  "done",
  "running",
  "waiting",
  "failed",
  "skipped",
] as const;
type ChecklistRowState = (typeof rowStates)[number];

/** What a button does, decided by code from the kind of thing, never by what it says. */
type RowActionKind =
  /** A reminder to themselves at `at`, set in code with no question (decision Y1). */
  | "remind"
  /** A calendar file for `title` at `at`, which their phone adds in one tap. */
  | "calendar"
  /** A job started in code, its own errand with its #n, run beside the others. */
  | "job"
  /** Words for them to send from their own app: shown with [Send on WhatsApp] and [Copy]. */
  | "draft"
  /** The button's words go on to a model as theirs, as a typed message would. */
  | "words";

export interface RowAction {
  readonly kind: RowActionKind;
  /** What the button says. Ours, filled by code. */
  readonly label: string;
  /** When, for a reminder or a calendar entry. Epoch ms. */
  readonly at?: number | undefined;
  /** A calendar entry that lasts the day. */
  readonly allDay?: boolean | undefined;
  /** What a reminder or a calendar entry is for, in our words with values read by code. */
  readonly title?: string | undefined;
  /** For `words`: what goes on as theirs. For `job`: what the job is asked to do. For `draft`: the words. */
  readonly words?: string | undefined;
  /** For `job`: which kind of worker. */
  readonly jobKind?: "research" | "browser" | undefined;
}

export interface ChecklistRow {
  /** What the row is, in our words with values read by code. */
  readonly text: string;
  readonly state: ChecklistRowState;
  /** What its tick says once something happened: "set for Thu 4 Dec, 9 am", "#4". */
  readonly tick?: string | undefined;
  /** The buttons it still takes, while it is open or waits on them. */
  readonly actions: readonly RowAction[];
  /** The errand a job or a reminder of this row is, for "#4" and its end. */
  readonly errandId?: string | undefined;
  readonly taskId?: string | undefined;
}

export interface Checklist {
  /** Eight characters a button names the card by. */
  readonly tag: string;
  /** `card` for what came in, with one row per action; `voice` for a voice note's list. */
  readonly kind: "card" | "voice";
  readonly heading: string;
  /** Facts with where they came from: "UPI ID in the forward: landlord@okhdfc". */
  readonly notes: readonly string[];
  readonly rows: readonly ChecklistRow[];
  /** Their clock when it was made, which its times were worked out on and its ticks say. */
  readonly zone?: string | undefined;
}

/** A tap on one row's button, `c:<tag>:<row>:<action>`, rows and actions counted from 1. */
export function checklistKey(tag: string, row: number, action: number) {
  return `c:${tag}:${String(row)}:${String(action)}`;
}

export function readChecklistKey(
  value: string
):
  | { readonly tag: string; readonly row: number; readonly action: number }
  | undefined {
  const match = /^c:([0-9a-z]{6,12}):([1-9]\d?):([1-9])$/u.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) return undefined;
  return { tag: match[1], row: Number(match[2]), action: Number(match[3]) };
}

/** The words of the cards, fixed copy a founder can read and edit. */
export const checklistCopy = {
  voiceHeading: "From your voice note:",
  states: {
    done: "done",
    running: "on it",
    waiting: "waiting on you",
    failed: "didn't work",
    skipped: "left",
  },
  hint: "Tap a button, or tell me what you want.",
  voiceHint: "Tap a button, or say what to change.",
  settled: "All done.",
  expired: "This card has run out. Say what you need and I'll pick it up.",
} as const;

export type ChecklistCopy = typeof checklistCopy;

function rowLine(
  row: ChecklistRow,
  number: number,
  kind: Checklist["kind"],
  copy: ChecklistCopy
) {
  const lead = kind === "voice" ? `${String(number)}. ` : "";
  switch (row.state) {
    case "done":
      return `${lead}✓ ${row.text}${row.tick ? `: ${row.tick}` : ""}`;
    case "running":
      return `${lead}${row.text}: ${row.tick ?? copy.states.running}`;
    case "waiting":
      return `${lead}${row.text}: ${row.tick ?? copy.states.waiting}`;
    case "failed":
      return `${lead}${row.text}: ${row.tick ?? copy.states.failed}`;
    case "skipped":
      return `${lead}${row.text}: ${copy.states.skipped}`;
    default:
      return kind === "voice" ? `${lead}${row.text}` : "";
  }
}

export interface ChecklistRender {
  readonly text: string;
  /** The same without anything that changes on its own, so only a real change is news. */
  readonly content: string;
  readonly buttons: ButtonRows | undefined;
  readonly settled: boolean;
}

/** Whether every row has an end: nothing open, running or waiting on them. */
function checklistDone(card: Checklist) {
  return card.rows.every(
    (row) =>
      row.state === "done" || row.state === "failed" || row.state === "skipped"
  );
}

/**
 * The card as it stands. Buttons only where a tap comes back to us, two to a line, and only for
 * rows still open; `expired` once its time is up, when it settles with no buttons.
 */
export function drawChecklist(
  card: Checklist,
  options: {
    readonly buttons: boolean;
    readonly expired?: boolean | undefined;
    readonly copy?: ChecklistCopy | undefined;
  }
): ChecklistRender {
  const copy = options.copy ?? checklistCopy;
  const done = checklistDone(card);
  const settled = options.expired === true || done;
  const lines = card.rows
    .map((row, at) => rowLine(row, at + 1, card.kind, copy))
    .filter((line) => line !== "");
  const open = card.rows.some(
    (row) =>
      (row.state === "open" || row.state === "waiting") &&
      row.actions.length > 0
  );
  const tail =
    options.expired === true
      ? copy.expired
      : done && card.kind === "voice"
        ? copy.settled
        : open
          ? card.kind === "voice"
            ? copy.voiceHint
            : copy.hint
          : "";
  const text = [
    [card.heading, ...card.notes].join("\n"),
    lines.join("\n"),
    tail,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  const buttons: Button[] =
    options.buttons && !settled
      ? card.rows.flatMap((row, at) =>
          row.state !== "open" && row.state !== "waiting"
            ? []
            : row.actions.slice(0, 4).map((action, index) => ({
                kind: "callback" as const,
                label:
                  card.kind === "voice"
                    ? `${String(at + 1)} · ${action.label}`
                    : action.label,
                value: checklistKey(card.tag, at + 1, index + 1),
              }))
        )
      : [];
  const rows: Button[][] = [];
  for (let at = 0; at < buttons.length; at += 2) {
    rows.push(buttons.slice(at, at + 2));
  }
  return {
    text,
    content: text,
    buttons: rows.length > 0 ? rows : undefined,
    settled,
  };
}

/** The card with one row changed, or undefined when that row is not there. */
export function withRowState(
  card: Checklist,
  row: number,
  change: Partial<Pick<ChecklistRow, "state" | "tick" | "errandId" | "taskId">>
): Checklist | undefined {
  const at = row - 1;
  if (card.rows[at] === undefined) return undefined;
  return {
    ...card,
    rows: card.rows.map((each, index) =>
      index === at ? { ...each, ...change } : each
    ),
  };
}

/** A tag a person never types: eight characters of base 36 from random bytes. */
export function checklistTag(random: Uint8Array) {
  let tag = "";
  for (const byte of random.slice(0, 8)) {
    tag += (byte % 36).toString(36);
  }
  return tag.padEnd(8, "0");
}
