/**
 * The errands note (decision ER4): what a model is told on every turn about what we carry for this
 * person, in place of the open-tasks note. Open errands with their #n, the ones finished in the
 * last 48 hours with the picks they kept, what waits on them, and watches with their last value,
 * in about 1,500 characters, so a model can name each by its handle, act on the right one, and take
 * "get me the second one" back to a pick days later. Pure.
 */
import { dayIn } from "../actions/values";
import { joinRegistered } from "../control-plane/registry/join";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";
import { asUntrustedData } from "../safety/untrusted";
import { shortTaskId } from "../orchestration/task";
import { spokenClock, spokenDate } from "../turn/timezone/clock";
import { errandHasEnded, handleText } from "./model";
import type { ErrandView, OfferView } from "./model";

/** What the note may hold: it rides on every turn while anything is carried. */
const mostChars = 1500;
/** How far back a finished errand is still in front of a model. */
export const finishedShownMs = 48 * 60 * 60_000;
const mostOpen = 10;
const mostFinished = 4;
const mostPicks = 4;

const kindWords: Readonly<Record<ErrandView["kind"], string>> = {
  job: "job",
  watch: "watch",
  routine: "routine",
  reminder: "reminder",
  loop: "loose end",
  chain: "chain of steps",
  automation: "automation",
  trip: "trip",
};

/** "in 2 min", "4 min in"; minutes past 90 seconds, seconds before. */
export function elapsedText(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 90
    ? `${String(seconds)}s`
    : `${String(Math.round(seconds / 60))} min`;
}

/**
 * When something next happens, on their clock: "today at 5:30 pm", "tomorrow at 8:00 am",
 * "12 November at 9:00 am". UTC where their zone is not known.
 */
export function whenText(at: number, now: number, zone: string | undefined) {
  const where = zone ?? "UTC";
  const day = (time: number) => spokenDate(time, where);
  const clock = spokenClock(at, where);
  if (day(at) === day(now)) return `today at ${clock}`;
  if (day(at) === day(now + 24 * 60 * 60_000)) return `tomorrow at ${clock}`;
  return `${day(at)} at ${clock}`;
}

/** Where an errand is, in code's words, for the note. */
function detailOf(errand: ErrandView, now: number, zone: string | undefined) {
  if (errand.detail) return errand.detail;
  const progress = errand.progress;
  if (errand.state === "running" && progress) {
    if (progress.stage === "queued") return "waiting its turn";
    if (progress.stage === "checking") return "checking what it found";
    const parts =
      progress.partsTotal === undefined
        ? ""
        : `, ${String(progress.partsDone ?? 0)} of ${String(progress.partsTotal)} parts done`;
    return `${elapsedText(now - progress.since)} in, ${String(progress.sourcesRead)} sources read${parts}`;
  }
  if (errand.state === "running" && errand.runningRun) return "running now";
  if (errand.state === "watching" && errand.lastValue) {
    return `last ${errand.lastValue}`;
  }
  if (errand.state === "scheduled" && errand.nextAt !== undefined) {
    return whenText(errand.nextAt, now, zone);
  }
  return undefined;
}

function stateWords(errand: ErrandView, now: number, zone: string | undefined) {
  const detail = detailOf(errand, now, zone);
  switch (errand.state) {
    case "running":
      return detail ? `running, ${detail}` : "running";
    case "waiting":
      return errand.question
        ? `waiting on their answer to: ${errand.question}`
        : "waiting on them";
    case "paused":
      return "paused";
    case "watching":
      return detail ? `watching, ${detail}` : "watching";
    case "scheduled":
      return detail ? `next ${detail}` : "scheduled";
    default:
      return errand.state;
  }
}

function agoWords(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 90) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 36
    ? `${String(hours)} h ago`
    : `${String(Math.round(hours / 24))} days ago`;
}

/** Within this many days of today, or past it, a loose end goes to the top (ON-DUE-OWED). */
const dueSoonDays = 2;
const dayMs = 24 * 60 * 60_000;

/** Days from their today to a due day, on their clock: 0 today, 1 tomorrow, -2 two days late. */
function daysUntil(dueOn: string, now: number, zone: string | undefined) {
  const [year, month, day] = dueOn.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    return undefined;
  }
  const today = dayIn(now, zone ?? "UTC");
  const due = Date.UTC(year, month - 1, day);
  if (Number.isNaN(due)) return undefined;
  return Math.round(
    (due - Date.UTC(today.year, today.month - 1, today.day)) / dayMs
  );
}

/**
 * When it is due, in code's words, with their own words beside it so a wrong reading shows: "due
 * tomorrow ("kal")", "overdue by 2 days ("Friday")", "due Fri 14 Nov ("14th")".
 */
function dueWords(errand: ErrandView, now: number, zone: string | undefined) {
  if (errand.dueOn === undefined) return "";
  const days = daysUntil(errand.dueOn, now, zone);
  if (days === undefined) return "";
  const [year, month, day] = errand.dueOn.split("-").map(Number);
  const when =
    days < 0
      ? `overdue by ${String(-days)} ${days === -1 ? "day" : "days"}`
      : days === 0
        ? "due today"
        : days === 1
          ? "due tomorrow"
          : `due ${new Intl.DateTimeFormat("en-GB", {
              weekday: "short",
              day: "numeric",
              month: "short",
              timeZone: "UTC",
            }).format(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1))}`;
  const said =
    errand.dueSaid === undefined ? "" : ` ("${errand.dueSaid.slice(0, 40)}")`;
  return `, ${when}${said}`;
}

/** Overdue or due within two days, on their clock. */
function dueSoon(errand: ErrandView, now: number, zone: string | undefined) {
  if (errand.dueOn === undefined) return false;
  const days = daysUntil(errand.dueOn, now, zone);
  return days !== undefined && days <= dueSoonDays;
}

/**
 * What a tool needs to name it, beside its #n: a job's key for adjust_task, and a reminder's or a
 * routine's schedule id for schedules-update, so a new time needs no list call first (RMV2).
 */
function idOf(errand: ErrandView) {
  if (errand.kind === "job") return ` [id ${shortTaskId(errand.sourceId)}]`;
  return errand.kind === "reminder" || errand.kind === "routine"
    ? ` [id ${errand.sourceId}]`
    : "";
}

function openLine(errand: ErrandView, now: number, zone: string | undefined) {
  const id = idOf(errand);
  const parts =
    errand.steps && errand.steps.length > 1
      ? ` Parts: ${errand.steps.map((step) => `${String(step.place)}. ${step.label} (${step.state})`).join("; ")}.`
      : "";
  const owed =
    errand.owedTo === undefined
      ? ""
      : `, owed to ${errand.owedTo.slice(0, 60)}`;
  return `${handleText(errand.handle)} ${errand.label}: ${kindWords[errand.kind]}, ${stateWords(errand, now, zone)}${owed}${dueWords(errand, now, zone)}${id}.${parts}`;
}

function finishedLine(errand: ErrandView, now: number) {
  const when =
    errand.endedAt === undefined ? "" : `, ${agoWords(now - errand.endedAt)}`;
  const picks = (errand.picks ?? [])
    .slice(0, mostPicks)
    .map(
      (pick) =>
        `${String(pick.number)}. ${[pick.title, pick.price, pick.site].filter(Boolean).join(" · ")} · ${pick.link}`
    );
  const kept =
    picks.length > 0 ? ` Its picks: ${asUntrustedData(picks.join("; "))}` : "";
  // After a press that commits them, nothing invites a restart (TF25): a redo could order twice.
  const more =
    errand.afterPress === true
      ? " Something that commits them was pressed on it, so never offer to do it again."
      : errand.mayKeepGoing === true
        ? " It can be picked up again."
        : "";
  return `${handleText(errand.handle)} ${errand.label}: ${errand.state}${when}.${more}${kept}`;
}

export interface ErrandsNoteInput {
  readonly errands: readonly ErrandView[];
  readonly now: number;
  /** Their zone, for when a routine or a reminder next goes. */
  readonly zone?: string | undefined;
  /** Offers still standing that are not the last thing we said, newest first. */
  readonly offers?: readonly OfferView[] | undefined;
  /** This message replied to, or was sent in the topic of, this errand. */
  readonly about?: ErrandView | undefined;
  /** They asked how their work is going a moment before this message, and nothing answered yet. */
  readonly statusAsked?: boolean | undefined;
}

/**
 * One line of the note before its closing instruction: the head with the open errands under it,
 * how many more are open, the finished ones under their own head, a standing offer, what this
 * message is about, and the status they asked for. Each is filled from its artifact, its errands'
 * lines (code's words of where each stands) in a slot of its own.
 */
type NoteLine =
  | { readonly kind: "head" }
  | { readonly kind: "open"; readonly text: string }
  | { readonly kind: "more"; readonly count: number }
  | { readonly kind: "finished-head" }
  | { readonly kind: "finished"; readonly text: string }
  | {
      readonly kind: "offer";
      readonly source: OfferView["source"];
      readonly about: string;
      readonly line: string;
    }
  | { readonly kind: "about"; readonly errand: string }
  | { readonly kind: "status" };

/** A line past this many characters is cut when the note is over its room. */
const longestKept = 220;

/** The line as the note says it, whole, or cut to `longestKept` with a "…" where it is over its room. */
function lineText(prompts: RegistryView, line: NoteLine): string {
  switch (line.kind) {
    case "head":
      return prompts.text("note/errands.head").text;
    case "open":
    case "finished":
      return line.text;
    case "more":
      return prompts.text("note/errands.more", { count: line.count }).text;
    case "finished-head":
      return prompts.text("note/errands.finished-head").text;
    case "offer":
      return prompts.text("note/errands.offer", {
        source: line.source,
        about: line.about,
        line: line.line,
      }).text;
    case "about":
      return prompts.text("note/errands.about", { errand: line.errand }).text;
    default:
      return prompts.text("note/errands.status").text;
  }
}

/**
 * A line cut as `fitted` cuts it, as registered text: a data line's words are cut where they stand,
 * a standing offer's in its own words' slot, where the cut always falls (its label is at most 120
 * characters, `keepOffer`, so its line starts by the 164th), and the status line has a cut form of
 * its own. A head and the count are never as long as the cut, nor what the message is about: a
 * handle of at most ten digits and a label of at most 120 characters (`labelOf`) make 198.
 */
function cutLine(
  prompts: RegistryView,
  line: NoteLine
): NoteLine | "status-cut" {
  const whole = lineText(prompts, line);
  if (whole.length <= longestKept) return line;
  const kept = `${whole.slice(0, longestKept - 1)}…`;
  if (line.kind === "open" || line.kind === "finished") {
    return { ...line, text: kept };
  }
  if (line.kind === "status") return "status-cut";
  if (line.kind === "offer") {
    const before = whole.length - line.line.length;
    if (before < longestKept - 1) {
      return {
        ...line,
        line: `${line.line.slice(0, longestKept - 1 - before)}…`,
      };
    }
  }
  throw new RangeError(`The errands note cannot cut its ${line.kind} line.`);
}

/** The kept lines as the note's registered pieces, each data line under its own head. */
function piecesOf(
  prompts: RegistryView,
  lines: readonly (NoteLine | "status-cut")[]
): RegisteredText[] {
  const pieces: RegisteredText[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
    if (line === "status-cut") {
      pieces.push(prompts.text("note/errands.status-cut"));
      continue;
    }
    if (line.kind === "head" || line.kind === "finished-head") {
      const kind = line.kind === "head" ? "open" : "finished";
      const under: string[] = [];
      for (const next of lines.slice(index + 1)) {
        if (next === "status-cut" || next.kind !== kind) break;
        under.push(next.text);
      }
      index += under.length;
      const withLines =
        line.kind === "head" ? "note/errands.open" : "note/errands.finished";
      pieces.push(
        under.length === 0
          ? prompts.text(
              line.kind === "head"
                ? "note/errands.head"
                : "note/errands.finished-head"
            )
          : prompts.text(withLines, { lines: under.join("\n") })
      );
      continue;
    }
    if (line.kind === "more") {
      pieces.push(prompts.text("note/errands.more", { count: line.count }));
    } else if (line.kind === "offer") {
      pieces.push(
        prompts.text("note/errands.offer", {
          source: line.source,
          about: line.about,
          line: line.line,
        })
      );
    } else if (line.kind === "about") {
      pieces.push(prompts.text("note/errands.about", { errand: line.errand }));
    } else if (line.kind === "status") {
      pieces.push(prompts.text("note/errands.status"));
    }
  }
  return pieces;
}

/** Nothing when nothing is carried and nothing finished lately. */
export function errandsNote(
  prompts: RegistryView,
  input: ErrandsNoteInput
): RegisteredText | undefined {
  const { now } = input;
  // What is overdue or due within two days comes first, soonest first, so it is never one of the
  // "more open" below the first ten (ON-DUE-OWED); everything else by its #n, as before.
  const open = input.errands
    .filter(({ state }) => !errandHasEnded(state))
    .toSorted((a, b) => {
      const soonA = dueSoon(a, now, input.zone);
      const soonB = dueSoon(b, now, input.zone);
      if (soonA !== soonB) return soonA ? -1 : 1;
      if (soonA && soonB && a.dueOn !== b.dueOn) {
        return (a.dueOn ?? "") < (b.dueOn ?? "") ? -1 : 1;
      }
      return a.handle - b.handle;
    });
  const finished = input.errands
    .filter(
      ({ state, endedAt }) =>
        errandHasEnded(state) &&
        endedAt !== undefined &&
        now - endedAt <= finishedShownMs
    )
    .toSorted((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    .slice(0, mostFinished);
  const offers = input.offers ?? [];
  if (open.length === 0 && finished.length === 0 && offers.length === 0) {
    return undefined;
  }
  const lines: NoteLine[] = [{ kind: "head" }];
  const shownOpen = open.slice(0, mostOpen);
  lines.push(
    ...shownOpen.map((errand) => ({
      kind: "open" as const,
      text: openLine(errand, now, input.zone),
    }))
  );
  if (open.length > shownOpen.length) {
    lines.push({ kind: "more", count: open.length - shownOpen.length });
  }
  if (finished.length > 0) {
    lines.push({ kind: "finished-head" });
    lines.push(
      ...finished.map((errand) => ({
        kind: "finished" as const,
        text: finishedLine(errand, now),
      }))
    );
  }
  for (const offer of offers.slice(0, 2)) {
    lines.push({
      kind: "offer",
      source: offer.source,
      about: offer.label,
      line: asUntrustedData(offer.line),
    });
  }
  if (input.about) {
    lines.push({
      kind: "about",
      errand: `${handleText(input.about.handle)} ${input.about.label}`,
    });
  }
  if (input.statusAsked === true) lines.push({ kind: "status" });
  return fitted(prompts, lines);
}

/** Cut to fit, dropping the longest lines' tails first, never the closing instruction. */
function fitted(prompts: RegistryView, lines: readonly NoteLine[]) {
  const closing = prompts.text("note/errands.closing");
  const texts = lines.map((line) => lineText(prompts, line));
  const whole = [...texts, closing.text].join("\n");
  if (whole.length <= mostChars + 600) {
    return withClosing(piecesOf(prompts, lines), closing);
  }
  const kept: (NoteLine | "status-cut")[] = [];
  let length = closing.text.length;
  for (const line of lines) {
    const cut = cutLine(prompts, line);
    const text =
      cut === "status-cut"
        ? prompts.text("note/errands.status-cut").text
        : lineText(prompts, cut);
    if (length + text.length + 1 > mostChars + 600) break;
    kept.push(cut);
    length += text.length + 1;
  }
  return withClosing(piecesOf(prompts, kept), closing);
}

/** The kept pieces, a line each, and the closing instruction last, which is never left out. */
function withClosing(
  pieces: readonly RegisteredText[],
  closing: RegisteredText
) {
  const [first, ...rest] = pieces;
  return first === undefined
    ? closing
    : joinRegistered([first, ...rest, closing], "\n");
}
