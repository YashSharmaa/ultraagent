/**
 * A voice note that lists several things, as one checklist whose rows run at once (bet C3, VO-03,
 * decisions AC6 and AC7). A model splits the note into rows, in their own words, and the decision
 * layer says what kind each is; from there everything is code. A reminder is set at once with no
 * question; a search starts at once as its own errand; a call gets a reminder and, for a trade, a
 * search for one nearby; a bill waits for the bill; a message gets drafted on their tap. Nothing that
 * commits them starts from a voice note: a booking found by a search still asks for their yes. Pure.
 */
import type { Checklist, ChecklistRow, RowAction } from "../living/checklist";
import type { VoiceRowKind } from "../turn/questions";
import { clockIn, dayIn, datesIn, instantOf } from "./values";

/** One line of the note as the model split it: their words, an English line, and when. */
export interface SpokenRow {
  /** Short, in the language they spoke. */
  readonly text: string;
  /** The same in plain English, for a job or a reminder. */
  readonly english: string;
  /** The time words they used for it, as said: "kal", "7 baje", "Saturday". */
  readonly when?: string | undefined;
}

/** Trades a person calls and could be found one of nearby. A pre-filter for one button, no more. */
const trades =
  /\b(plumber|electrician|carpenter|painter|cleaner|maid|mechanic|tutor|driver|pest control|ac repair|ac service|technician|locksmith|tailor|dhobi|mistri|kabadiwala|doctor|dentist|vet)\b/iu;

const voiceCopy = {
  remindMe: "Remind me",
  findNearby: "Find one nearby",
  draftIt: "Draft it",
  doIt: "Do this",
  waitingForBill: "send me the bill, a photo or a forward",
  looking: "looking now",
} as const;

/** When a row's own words put it, on their clock: a day and a time, or the evening's 7 pm. */
function rowTime(
  row: SpokenRow,
  now: number,
  zone: string,
  fallbackMinutes: number
) {
  const words = `${row.when ?? ""} ${row.english}`;
  const [date] = datesIn(words, now, zone);
  const minutes = clockIn(words) ?? date?.minutes;
  const day = date ?? dayIn(now, zone);
  let at = instantOf(day, minutes ?? fallbackMinutes, zone);
  // A time already gone today means tomorrow.
  if (at <= now && date === undefined) at += 86_400_000;
  return at > now ? at : undefined;
}

/** A button whose words go on as theirs. */
function sayAs(label: string, said: string): RowAction {
  return { kind: "words", label, words: said };
}

function defined(action: RowAction | undefined): action is RowAction {
  return action !== undefined;
}

/** What one row offers, and whether code starts it at once. */
function rowFor(
  row: SpokenRow,
  kind: VoiceRowKind | undefined,
  context: { readonly now: number; readonly zone: string | undefined }
): ChecklistRow {
  const text = row.text.trim().slice(0, 80) || row.english.slice(0, 80);
  const english = row.english.trim().slice(0, 200);
  const remind = (fallback: number): RowAction | undefined => {
    if (context.zone === undefined) return undefined;
    const at = rowTime(row, context.now, context.zone, fallback);
    return at === undefined
      ? undefined
      : { kind: "remind", label: voiceCopy.remindMe, at, title: english };
  };
  switch (kind) {
    case "reminder": {
      const action = remind(19 * 60);
      return {
        text,
        state: "open",
        actions: action
          ? [{ ...action, label: voiceCopy.remindMe }]
          : [sayAs(voiceCopy.doIt, english)],
      };
    }
    case "call_someone": {
      const trade = trades.exec(english)?.[1];
      return {
        text,
        state: "open",
        actions: [
          remind(10 * 60),
          trade === undefined
            ? undefined
            : ({
                kind: "job",
                label: voiceCopy.findNearby,
                jobKind: "research",
                words: `Find a well-reviewed ${trade.toLowerCase()} near me, with a number to call.`,
              } satisfies RowAction),
        ].filter(defined),
      };
    }
    case "pay_a_bill":
      return {
        text,
        state: "waiting",
        tick: voiceCopy.waitingForBill,
        actions: [remind(9 * 60)].filter(defined),
      };
    case "book_something":
    case "buy_something":
    case "find_something":
      return {
        text,
        state: "open",
        actions: [
          {
            kind: "job",
            label: voiceCopy.doIt,
            jobKind: "research",
            words: english,
          },
        ],
      };
    case "send_a_message":
      return {
        text,
        state: "open",
        actions: [
          sayAs(
            voiceCopy.draftIt,
            `Draft this message for me to send myself: ${english}`
          ),
        ],
      };
    default:
      return { text, state: "open", actions: [sayAs(voiceCopy.doIt, english)] };
  }
}

/** The checklist for a voice note's rows, every row with what it offers. */
export function voiceChecklist(input: {
  readonly tag: string;
  readonly rows: readonly SpokenRow[];
  readonly kinds: readonly (VoiceRowKind | undefined)[];
  readonly now: number;
  readonly zone: string | undefined;
  readonly heading: string;
}): Checklist {
  return {
    tag: input.tag,
    kind: "voice",
    heading: input.heading,
    notes: [],
    rows: input.rows.map((row, at) =>
      rowFor(row, input.kinds[at], { now: input.now, zone: input.zone })
    ),
    zone: input.zone,
  };
}

/**
 * What runs the moment the list exists, with no tap: a reminder they asked for, and a search
 * (decision AC7). Each is the row's first action.
 */
export function startsAtOnce(
  row: ChecklistRow,
  kind: VoiceRowKind | undefined
): RowAction | undefined {
  const [first] = row.actions;
  if (row.state !== "open" || first === undefined) return undefined;
  if (kind === "reminder" && first.kind === "remind") return first;
  if (
    (kind === "book_something" ||
      kind === "buy_something" ||
      kind === "find_something") &&
    first.kind === "job"
  ) {
    return first;
  }
  return undefined;
}
