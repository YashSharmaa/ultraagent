/**
 * The Now board (decisions BD1 and BD2, the master plan's bet B2): one message at the top of a direct
 * chat that says what we carry for them, changed in place within 30 s of a change and drawn again
 * each morning. What is waiting on them comes first, then what is running, what is watched, what is
 * coming up and what was done today, each with its #n where its errand has one, and buttons that stop,
 * pause or resume it. Its first line is all Telegram's pinned bar shows, so it says the most urgent
 * thing in under 40 characters. Every word is code's own, from rows and fixed copy. Pure.
 */
import { errandHasEnded, errandKey } from "../errands/model";
import type { ErrandAction, ErrandView } from "../errands/model";
import type { Button, ButtonRows } from "../ports/channel";
import type { BoardCopy } from "./copy";

const boardSections = [
  "waiting",
  "running",
  "watching",
  "scheduled",
  "done",
] as const;

type BoardSection = (typeof boardSections)[number];

/** What a board button may do to an errand: 7A's own actions, read at its door (`errandKey`). */
type BoardAction = Extract<ErrandAction, "pause" | "resume" | "cancel">;

/** One errand on the board, read off its rows by code. */
export interface BoardItem {
  readonly section: BoardSection;
  /** Its errand's #n. */
  readonly handle: number;
  /** Their own few words for it. */
  readonly label: string;
  /** Code's own words for where it is: a found-so-far line, a last price. Never a model's. */
  readonly detail?: string | undefined;
  /**
   * Epoch ms, by section: when it started (running), when it next goes (coming up), when it ended
   * (done).
   */
  readonly at?: number | undefined;
  readonly paused?: boolean | undefined;
  /** How a done item ended. */
  readonly ended?: "done" | "stopped" | "failed" | undefined;
  /** What its buttons on the board do. */
  readonly actions: readonly BoardAction[];
  /** A loose end waits on them without asking anything, so its line says no question (OA-3). */
  readonly asks?: false | undefined;
}

export interface BoardView {
  readonly items: readonly BoardItem[];
  /** Their calendar for today, on the morning's board only. */
  readonly today?:
    | readonly { readonly at: number; readonly title: string }[]
    | undefined;
  /** What an errand that lasts days did since yesterday, in one line each (cadence, BD2). */
  readonly digest?:
    | readonly { readonly label: string; readonly line: string }[]
    | undefined;
  /** Their own zone, so every time on it is theirs. */
  readonly zone?: string | undefined;
}

export interface BoardMessage {
  readonly text: string;
  /** The same without what only time changes (a watch's next look): a change here is news. */
  readonly content: string;
  /** The line Telegram's pinned bar shows. */
  readonly firstLine: string;
  readonly buttons?: ButtonRows | undefined;
  /** How many open things it shows: what is waiting, running, watched or coming up. */
  readonly open: number;
}

/** The first line's limit, as the pinned bar shows it on a phone (stress plan 14.1, A-13). */
export const firstLineChars = 40;
/** A section shows this many, then says how many more. */
const perSection = 5;
/** Rows of buttons for this many open things, so a phone screen holds them. */
const buttonRowsFor = 6;

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

const partOptions: Readonly<Intl.DateTimeFormatOptions> = Object.freeze({
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

/** A zone nobody can read is UTC, which is never silently their own. */
function formatIn(zone: string | undefined) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      ...partOptions,
      timeZone: zone ?? "UTC",
    });
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      ...partOptions,
      timeZone: "UTC",
    });
  }
}

function partsIn(at: number, zone: string | undefined) {
  const format = formatIn(zone);
  const parts = Object.fromEntries(
    format.formatToParts(new Date(at)).map(({ type, value }) => [type, value])
  );
  return {
    day: `${parts.year ?? ""}-${parts.month ?? ""}-${parts.day ?? ""}`,
    hour: Number(parts.hour ?? 0) % 24,
    minute: Number(parts.minute ?? 0),
    weekday: parts.weekday ?? "",
    month: Number(parts.month ?? 1),
    date: Number(parts.day ?? 1),
  };
}

const monthNames: readonly string[] = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "9 am", "2:30 pm", as a clock on the board reads. */
function clockOf(hour: number, minute: number) {
  const half = hour < 12 ? "am" : "pm";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return minute === 0
    ? `${String(twelve)} ${half}`
    : `${String(twelve)}:${String(minute).padStart(2, "0")} ${half}`;
}

/** With no zone of theirs there is no clock to give, never UTC: "in 3 h", "5 min ago". */
function relativeWhen(at: number, now: number) {
  const minutes = Math.round(Math.abs(at - now) / 60_000);
  const words =
    minutes < 60
      ? `${String(Math.max(1, minutes))} min`
      : minutes < 48 * 60
        ? `${String(Math.round(minutes / 60))} h`
        : `${String(Math.round(minutes / (24 * 60)))} days`;
  return at >= now ? `in ${words}` : `${words} ago`;
}

/**
 * A time on their clock, as short as it can be and still be right: "2:30 pm" today, "tomorrow 9 am",
 * "Fri 9 am" within the week, "12 Nov" past that. With no zone of theirs, how far off it is.
 */
export function boardWhen(at: number, now: number, zone: string | undefined) {
  if (zone === undefined) return relativeWhen(at, now);
  const then = partsIn(at, zone);
  const today = partsIn(now, zone);
  const clock = clockOf(then.hour, then.minute);
  if (then.day === today.day) return clock;
  const dayMs = 24 * 60 * 60 * 1000;
  if (then.day === partsIn(now + dayMs, zone).day) return `tomorrow ${clock}`;
  if (then.day === partsIn(now - dayMs, zone).day) return `yesterday ${clock}`;
  if (at > now && at - now < 6 * dayMs) return `${then.weekday} ${clock}`;
  return `${String(then.date)} ${monthNames[then.month - 1] ?? ""}`.trim();
}

/** Whether a time is on today's date where they are. */
export function isTodayIn(at: number, now: number, zone: string | undefined) {
  return partsIn(at, zone).day === partsIn(now, zone).day;
}

/** Their local date, "2026-11-10", for knowing whether today's morning board has gone. */
export function localDay(at: number, zone: string | undefined) {
  const { day } = partsIn(at, zone);
  const [year = "", month = "", date = ""] = day.split("-");
  return `${year}-${month.padStart(2, "0")}-${date.padStart(2, "0")}`;
}

/** The hour it is where they are, 0 to 23. */
export function localHour(at: number, zone: string | undefined) {
  return partsIn(at, zone).hour;
}

function nameOf(item: BoardItem) {
  return `#${String(item.handle)}`;
}

/** "#3 XM5 on Amazon", on one line and short enough to read at a glance. */
function titleOf(item: BoardItem) {
  const label = item.label.replaceAll(/\s+/gu, " ").trim();
  const short = label.length > 60 ? `${label.slice(0, 59).trimEnd()}…` : label;
  return `${nameOf(item)} ${short}`;
}

/** What a line says after its title, by section, in fixed words with code's own details. */
function lineOf(
  item: BoardItem,
  now: number,
  zone: string | undefined,
  copy: BoardCopy,
  withTime: boolean
) {
  const parts: string[] = [];
  switch (item.section) {
    case "waiting":
      if (item.detail !== undefined) parts.push(item.detail);
      else if (item.asks !== false) parts.push(copy.asking);
      break;
    case "running":
      if (item.detail !== undefined) parts.push(item.detail);
      // Where they are is unknown: no clock time, and none that ticks.
      else if (item.at !== undefined && zone !== undefined) {
        parts.push(fill(copy.since, { when: boardWhen(item.at, now, zone) }));
      }
      break;
    case "watching":
      if (item.paused === true) parts.push(copy.paused);
      if (item.detail !== undefined) {
        parts.push(fill(copy.lastSeen, { value: item.detail }));
      }
      if (withTime && item.paused !== true && item.at !== undefined) {
        parts.push(
          fill(copy.nextCheck, { when: boardWhen(item.at, now, zone) })
        );
      }
      break;
    case "scheduled":
      if (item.paused === true) parts.push(copy.paused);
      // How far off, where no clock is known, moves with time, so it is not news on its own.
      else if (item.at !== undefined && (zone !== undefined || withTime)) {
        parts.push(boardWhen(item.at, now, zone));
      }
      break;
    case "done":
      parts.push(
        item.ended === "stopped"
          ? copy.stoppedMark
          : item.ended === "failed"
            ? copy.failedMark
            : copy.doneMark
      );
      if (item.detail !== undefined) parts.push(item.detail);
      break;
    default:
      break;
  }
  const title = titleOf(item);
  return parts.length === 0 ? title : `${title}, ${parts.join(" · ")}`;
}

const sectionHeading: Readonly<Record<BoardSection, keyof BoardCopy>> = {
  waiting: "sectionWaiting",
  running: "sectionRunning",
  watching: "sectionWatching",
  scheduled: "sectionScheduled",
  done: "sectionDone",
};

/** The pinned bar's line: the most urgent things first, as many as fit in 40 characters. */
function summaryOf(
  counts: Readonly<Record<BoardSection, number>>,
  copy: BoardCopy,
  heading: string
) {
  const pieces = [
    counts.waiting > 0
      ? fill(copy.summaryWaiting, { count: String(counts.waiting) })
      : undefined,
    counts.running > 0
      ? fill(copy.summaryRunning, { count: String(counts.running) })
      : undefined,
    counts.watching > 0
      ? fill(copy.summaryWatching, { count: String(counts.watching) })
      : undefined,
    counts.scheduled > 0
      ? fill(copy.summaryScheduled, { count: String(counts.scheduled) })
      : undefined,
  ].filter((piece): piece is string => piece !== undefined);
  let summary = "";
  for (const piece of pieces) {
    const next = summary === "" ? piece : `${summary} · ${piece}`;
    if (fill(heading, { summary: next }).length > firstLineChars) break;
    summary = next;
  }
  if (summary === "") {
    summary = pieces[0] ?? copy.summaryNothing;
  }
  const line = fill(heading, { summary });
  return line.length > firstLineChars
    ? `${line.slice(0, firstLineChars - 1).trimEnd()}…`
    : line;
}

/** A board button: a faster way to say exactly what it shows (chat-native rule 3). */
function button(
  label: string,
  name: string,
  value: string
): Button | undefined {
  const words = fill(label, { name });
  return words.length > 64
    ? undefined
    : { kind: "callback", label: words, value };
}

const actionLabel: Readonly<Record<BoardAction, keyof BoardCopy>> = {
  pause: "buttonPause",
  resume: "buttonResume",
  cancel: "buttonStop",
};

/**
 * The rows of buttons under the board: what each open errand can do, by 7A's own keys, which its
 * door reads with no model (`e:<handle>:<action>`), then taking the board down.
 */
function boardButtons(open: readonly BoardItem[], copy: BoardCopy): ButtonRows {
  const rows = open.slice(0, buttonRowsFor).flatMap((item) => {
    const row = item.actions
      .map((action) =>
        button(
          copy[actionLabel[action]],
          nameOf(item),
          errandKey(item.handle, action)
        )
      )
      .filter((entry): entry is Button => entry !== undefined);
    return row.length === 0 ? [] : [row];
  });
  return [
    ...rows,
    [{ kind: "callback", label: copy.buttonHide, value: boardHideKey }],
  ];
}

const sectionOrder: Readonly<Record<BoardSection, number>> = {
  waiting: 0,
  running: 1,
  watching: 2,
  scheduled: 3,
  done: 4,
};

/** Within a section by #n, and what is done newest first. */
function itemOrder(left: BoardItem, right: BoardItem) {
  const bySection = sectionOrder[left.section] - sectionOrder[right.section];
  if (bySection !== 0) return bySection;
  if (left.section === "done") return (right.at ?? 0) - (left.at ?? 0);
  return left.handle - right.handle;
}

/**
 * The board as it reads now. `buttons` only where a tap comes back to us; elsewhere the last line
 * says how to take it down in words. `heading` picks the pinned board's line or the morning card's.
 */
export function boardMessage(
  view: BoardView,
  now: number,
  copy: BoardCopy,
  options: {
    readonly buttons: boolean;
    readonly heading?: "pinned" | "today" | undefined;
  }
): BoardMessage {
  const items = view.items.toSorted(itemOrder);
  const counts: Record<BoardSection, number> = {
    waiting: 0,
    running: 0,
    watching: 0,
    scheduled: 0,
    done: 0,
  };
  for (const item of items) counts[item.section] += 1;
  const firstLine = summaryOf(
    counts,
    copy,
    options.heading === "today" ? copy.headingToday : copy.heading
  );
  const draw = (withTime: boolean) => {
    const lines: string[] = [firstLine];
    for (const section of boardSections) {
      const here = items.filter((item) => item.section === section);
      if (here.length === 0) continue;
      lines.push("", copy[sectionHeading[section]]);
      for (const item of here.slice(0, perSection)) {
        lines.push(lineOf(item, now, view.zone, copy, withTime));
      }
      if (here.length > perSection) {
        lines.push(
          fill(copy.more, { count: String(here.length - perSection) })
        );
      }
    }
    if ((view.today?.length ?? 0) > 0) {
      lines.push("", copy.sectionToday);
      for (const meeting of view.today?.slice(0, perSection + 3) ?? []) {
        lines.push(
          `${boardWhen(meeting.at, now, view.zone)} ${meeting.title.replaceAll(/\s+/gu, " ").trim()}`
        );
      }
    }
    if ((view.digest?.length ?? 0) > 0) {
      lines.push("", copy.sectionDigest);
      for (const entry of view.digest?.slice(0, perSection) ?? []) {
        lines.push(`${entry.label}: ${entry.line}`);
      }
    }
    if (items.length === 0 && (view.today?.length ?? 0) === 0) {
      lines.push("", copy.empty);
    }
    if (!options.buttons) lines.push("", copy.footer);
    return lines.join("\n");
  };
  const open = items.filter((item) => item.section !== "done");
  return {
    text: draw(true),
    content: draw(false),
    firstLine,
    buttons: options.buttons ? boardButtons(open, copy) : undefined,
    open: open.length,
  };
}

// The board's own button ------------------------------------------------------------------------

/** The one button the board reads itself: take it down (BD1). The rest are 7A's errand keys. */
export const boardHideKey = "b:h";

/** Whether a tap is the board's own. */
export function isBoardHideKey(value: string) {
  return value === boardHideKey;
}

// From errands ---------------------------------------------------------------------------------------

/**
 * What each kind of errand's buttons can do, by where it is. A loose end has none: nothing runs for
 * it to stop, and a drafted follow-up waits on them to send it (OA-3, ruling E14). "Cancel #n" in
 * words still closes one.
 */
function actionsOf(errand: ErrandView): readonly BoardAction[] {
  if (errandHasEnded(errand.state) || errand.kind === "loop") return [];
  const paused = errand.state === "paused";
  switch (errand.kind) {
    case "reminder":
      return ["cancel"];
    default:
      return paused ? ["resume", "cancel"] : ["pause", "cancel"];
  }
}

function sectionOf(errand: ErrandView): BoardSection {
  // Nothing runs for a loose end, so it is never under Running: an open one waits on them, as a
  // drafted follow-up does until they send it (OA-3, ruling E14; S14 showed one "Running" 25 min).
  if (errand.kind === "loop" && !errandHasEnded(errand.state)) return "waiting";
  switch (errand.state) {
    case "waiting":
      return "waiting";
    case "running":
      return "running";
    case "watching":
      return "watching";
    case "scheduled":
      return "scheduled";
    case "paused":
      return errand.kind === "watch"
        ? "watching"
        : errand.kind === "routine" ||
            errand.kind === "reminder" ||
            errand.kind === "automation"
          ? "scheduled"
          : "running";
    default:
      return "done";
  }
}

/**
 * The board's lines from 7A's errands (`errandsOf`, the one read the door and the note share, so
 * they never disagree): what is open, and what ended today where they are. A question waits on
 * them in fixed words, never the words it was asked in.
 */
export function boardItemsOf(
  errands: readonly ErrandView[],
  now: number,
  zone: string | undefined
): readonly BoardItem[] {
  return errands.flatMap((errand): readonly BoardItem[] => {
    const section = sectionOf(errand);
    if (section === "done") {
      const at = errand.endedAt;
      if (at === undefined || !isTodayIn(at, now, zone)) return [];
      return [
        {
          section,
          handle: errand.handle,
          label: errand.label,
          at,
          ended:
            errand.state === "failed"
              ? "failed"
              : errand.state === "cancelled"
                ? "stopped"
                : "done",
          actions: [],
        },
      ];
    }
    return [
      {
        section,
        handle: errand.handle,
        label: errand.label,
        detail:
          section === "watching"
            ? errand.lastValue
            : section === "waiting"
              ? undefined
              : errand.detail,
        at:
          section === "scheduled"
            ? errand.nextAt
            : section === "running"
              ? (errand.progress?.since ?? errand.createdAt)
              : undefined,
        paused: errand.state === "paused",
        actions: actionsOf(errand),
        asks: errand.kind === "loop" ? false : undefined,
      },
    ];
  });
}

// Words that ask for the board ---------------------------------------------------------------------

const showWords: ReadonlySet<string> = new Set([
  "board",
  "the board",
  "show the board",
  "show board",
  "show me the board",
  "pin the board",
  "now board",
  "bring back the board",
  "bring the board back",
]);

const hideWords: ReadonlySet<string> = new Set([
  "hide the board",
  "hide board",
  "unpin the board",
  "unpin board",
  "take the board down",
  "turn off the board",
  "no board",
  "stop the board",
  "remove the board",
]);

/**
 * A whole message that asks for the board or asks it gone, which is read with no model. Anything
 * more is them saying something, and that is a model's to read.
 */
export function boardWordsIn(text: string): "show" | "hide" | undefined {
  const said = text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(/^(?:please |pls |can you |could you )/u, "")
    .replace(/ please$/u, "");
  if (hideWords.has(said)) return "hide";
  if (showWords.has(said)) return "show";
  return undefined;
}
