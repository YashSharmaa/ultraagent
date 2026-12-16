/**
 * A slot watch (decision WT3): "tell me if a table for 2 opens at 8pm on Saturday at Tavo". Each
 * check opens the booking page they gave, in our browser, and reads it here in code with no model:
 * the times it offers are the buttons and links whose label is a time of day and that can be
 * pressed. A disabled one, or one whose label says it is full, sold out or a waitlist, is not
 * open. The first look sets what was open; later, a time they wanted that was not open and is now
 * is worth one alert. Nothing is pressed: booking it is their yes, through the browser's own gate.
 * Pure.
 */
import type { MonitorJudgement } from "./check";
import { shownWords } from "./check";
import type { MonitorState, MonitorTarget } from "./model";

type SlotTarget = Extract<MonitorTarget, { kind: "slot" }>;

/** An element a booking page offers, as the browser's snapshot names it. */
export interface SlotElement {
  readonly role: string;
  readonly name: string;
  readonly disabled?: boolean | undefined;
}

/** Roles a booking page draws its times as. */
const pressable: ReadonlySet<string> = new Set([
  "button",
  "link",
  "option",
  "radio",
  "gridcell",
  "menuitem",
  "tab",
  "checkbox",
]);

/** A time that is shown but not to be had. */
const notOpen =
  /\b(?:sold\s*out|full(?:y booked)?|unavailable|not available|waitlist|wait\s*list|notify me|closed|booked)\b/iu;

/** "8:00 PM", "8 pm", "20:00", "8.30pm", read as "HH:MM" on a 24-hour clock. */
export function clockOfLabel(label: string): string | undefined {
  const match =
    /(?:^|[^\d:.])(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?![\d:])/iu.exec(
      label
    );
  if (!match) return undefined;
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? "0");
  const half = match[3]?.toLowerCase().replaceAll(".", "");
  // A bare number with no minutes and no am or pm is a count or a date, never a time.
  if (match[2] === undefined && half === undefined) return undefined;
  if (minutes > 59) return undefined;
  let hour = hours;
  if (half === "pm" && hours < 12) hour += 12;
  if (half === "am" && hours === 12) hour = 0;
  if (hour > 23 || (half !== undefined && hours > 12)) return undefined;
  return `${String(hour).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** The times a booking page offers to be pressed now, each once, earliest first. */
export function openTimesOf(elements: readonly SlotElement[]) {
  const open = new Set<string>();
  for (const element of elements) {
    if (!pressable.has(element.role.toLowerCase())) continue;
    if (element.disabled === true || notOpen.test(element.name)) continue;
    // A label longer than a time and a word or two is a link to something else that names a time.
    if (element.name.trim().length > 40) continue;
    const clock = clockOfLabel(element.name);
    if (clock !== undefined) open.add(clock);
  }
  return [...open].toSorted();
}

function minutesOf(clock: string) {
  const [hours = "0", minutes = "0"] = clock.split(":");
  return Number(hours) * 60 + Number(minutes);
}

/** Whether a time is one they would take: one they named, or inside the window they gave. */
function wantedTime(target: SlotTarget, clock: string) {
  if (target.times.length > 0) return target.times.includes(clock);
  const at = minutesOf(clock);
  const from = target.from === undefined ? 0 : minutesOf(target.from);
  const until =
    target.until === undefined ? 24 * 60 - 1 : minutesOf(target.until);
  return at >= from && at <= until;
}

export interface SlotHit {
  readonly kind: "slot";
  /** The wanted times that opened, "HH:MM", earliest first. */
  readonly times: readonly string[];
  readonly title?: string | undefined;
}

/**
 * One check of a slot watch. A page that drew no pressable time at all is unreadable rather than
 * "nothing open", unless it said so in words: a booking page that failed to load is not a full one.
 */
export function judgeSlot(input: {
  readonly target: SlotTarget;
  readonly state: MonitorState;
  readonly page: {
    readonly complete: boolean;
    readonly text: string;
    readonly title?: string | undefined;
    readonly elements: readonly SlotElement[];
  };
}): MonitorJudgement {
  const { target, page } = input;
  if (!page.complete || page.text.trim() === "") {
    return { outcome: "unreadable", reason: "incomplete" };
  }
  const open = openTimesOf(page.elements);
  const saysNone =
    /\b(?:no (?:tables?|times?|slots?|availability|shows?)|fully booked|sold out|nothing available)\b/iu.test(
      page.text
    );
  if (open.length === 0 && !saysNone) {
    return { outcome: "unreadable", reason: "no_times" };
  }
  const wanted = open.filter((clock) => wantedTime(target, clock));
  const title = shownWords(page.title, 120) ?? input.state.slot?.title;
  const state: MonitorState = {
    ...input.state,
    slot: { open: open.slice(0, 48), wanted, title },
  };
  const before = input.state.slot;
  if (!before) return { outcome: "quiet", state };
  const opened = wanted.filter((clock) => !before.wanted.includes(clock));
  return opened.length > 0
    ? { outcome: "hit", state, hit: { kind: "slot", times: opened, title } }
    : { outcome: "quiet", state };
}
