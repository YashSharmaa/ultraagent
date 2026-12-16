/**
 * Days a memory line is about, worked out by code and never by a model (decision Z3), on the
 * person's own clock (MEM-LOCAL-DAY). Pure.
 *
 * - A line's `until`, written by a model, checked two ways before it is saved: one already past on
 *   their clock is asked about, never saved to be deleted at the next read (C14); one that differs
 *   from every day their own words this turn name is asked about once (B6).
 * - Where a stretch of time they asked to forget begins (B4): today, yesterday, a day, or so many
 *   minutes back, on their clock.
 */
import { datesIn, instantOf } from "../actions/values";
import { dayOnClock, memoryToday } from "../rights/memory";

/** What a check of a model's `until` found. */
type UntilCheck =
  | { readonly verdict: "ok" }
  | { readonly verdict: "past"; readonly today: string }
  | { readonly verdict: "differs"; readonly said: readonly string[] };

function isoOf(day: {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}) {
  return `${String(day.year).padStart(4, "0")}-${String(day.month).padStart(2, "0")}-${String(day.day).padStart(2, "0")}`;
}

/**
 * A model's `until` against their day and their words. Past their today (C14) is asked about,
 * whatever they said, because saving it would hide the line at once and delete it at the next
 * write. Otherwise, when their own words this turn name days that code can read and `until` is
 * none of them, it is asked about once (B6). With no zone known, B6 does not run: their "Friday"
 * could be either side of a day line, and a wrong question costs a turn.
 */
export function checkUntil(input: {
  readonly until: string;
  /** Their own words this turn, never something they forwarded or we read. */
  readonly words: string;
  readonly now: number;
  readonly zone: string | undefined;
  readonly dayFirst: boolean;
}): UntilCheck {
  const today = memoryToday(input.now, input.zone);
  if (input.until < today) return { verdict: "past", today };
  if (input.zone === undefined || input.words.trim() === "") {
    return { verdict: "ok" };
  }
  const said = datesIn(input.words, input.now, input.zone, input.dayFirst).map(
    isoOf
  );
  if (said.length === 0 || said.includes(input.until)) return { verdict: "ok" };
  return { verdict: "differs", said };
}

/**
 * How a stretch of time to forget is asked for: a day, which is "today", "yesterday" or a date as
 * YYYY-MM-DD on their clock, or so many minutes back.
 */
export type StretchAsked =
  | { readonly day: string }
  | { readonly minutes: number };

/** The first place on Earth to reach a day, fourteen hours ahead of UTC. */
const firstOnEarth = "Etc/GMT-14";
/** The last clock on Earth (UTC-12): where "today" is still the earliest it can be. */
const lastOnEarth = "Etc/GMT+12";

/** An instant on their clock, as they would read it: YYYY-MM-DD HH:MM. */
export function onTheirClock(at: number, zone: string | undefined) {
  const shown = zone ?? "UTC";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: shown,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? "00";
  return `${dayOnClock(at, shown)} ${part("hour")}:${part("minute")}${zone === undefined ? " UTC" : ""}`;
}

/**
 * Where a stretch they asked to forget begins (B4), or undefined for a day that is not one, is
 * still to come, or is further back than `oldestDays`. A day starts at their midnight; with no
 * zone known, "today" is the day on the last clock on Earth (UTC-12), the earliest anyone's today
 * can be, and it starts at that day's first midnight anywhere (UTC+14), so the stretch is never
 * shorter than they asked: forgetting a little more is the safe side of this, and a little less is
 * not (finding 114). A date already today somewhere is not one still to come.
 */
export function stretchStart(input: {
  readonly asked: StretchAsked;
  readonly now: number;
  readonly zone: string | undefined;
  readonly oldestDays: number;
}): { readonly from: Date; readonly onTheirClock: string } | undefined {
  const { asked, now, zone } = input;
  if ("minutes" in asked) {
    if (!Number.isInteger(asked.minutes) || asked.minutes < 1) return undefined;
    const from = now - asked.minutes * 60_000;
    return { from: new Date(from), onTheirClock: onTheirClock(from, zone) };
  }
  const clock = zone ?? firstOnEarth;
  const today = dayOnClock(now, zone ?? lastOnEarth);
  const newest = dayOnClock(now, clock);
  const day =
    asked.day === "today"
      ? today
      : asked.day === "yesterday"
        ? dayOnClock(Date.parse(`${today}T12:00:00Z`) - 86_400_000, "UTC")
        : asked.day;
  const parsed = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  if (!parsed || day > newest) return undefined;
  const at = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(at) || dayOnClock(at, "UTC") !== day) return undefined;
  if (Date.parse(`${today}T00:00:00Z`) - at > input.oldestDays * 86_400_000) {
    return undefined;
  }
  const from = instantOf(
    {
      year: Number(parsed[1]),
      month: Number(parsed[2]),
      day: Number(parsed[3]),
    },
    0,
    clock
  );
  return { from: new Date(from), onTheirClock: onTheirClock(from, zone) };
}
