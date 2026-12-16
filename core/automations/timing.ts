/**
 * When an automation runs next, and which dates a fare read looks at, on a clock the caller passes
 * in, so a test can run a month of Fridays in a millisecond. Worked out again after every run from
 * their zone as it is then, so a move or a clock change is followed (as briefs are, WT9). Pure.
 */
import { deliveryOf, nextWindowedRun } from "../compute/run-window";
import { localDay } from "../monitors/cadence";
import { localInstant } from "../monitors/chase";
import { nextPlaceLookAt } from "../presence/geofence";
import { automationLimits } from "./model";
import type {
  AutomationState,
  AutomationTrigger,
  CountdownSpec,
  FareDates,
  StandingSpec,
} from "./model";

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

function dayAfter(day: string, ahead: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + ahead * dayMs)
    .toISOString()
    .slice(0, 10);
}

function weekdayOf(day: string) {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

/** The next time on one of its days, where they are, after `now`. */
export function nextScheduleAt(input: {
  readonly trigger: Extract<AutomationTrigger, { kind: "schedule" }>;
  readonly zone: string;
  readonly now: number;
}) {
  const today = localDay(input.zone, input.now).day;
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const day = dayAfter(today, ahead);
    if (!input.trigger.days.includes(weekdayOf(day))) continue;
    const at = localInstant(`${day}T${input.trigger.at}`, input.zone);
    if (at !== undefined && at > input.now) return at;
  }
  return input.now + dayMs;
}

/** One date a fare read looks at, and the return with it where there is one. */
export interface FareDate {
  readonly date: string;
  readonly returnOn?: string | undefined;
}

/**
 * The dates a fare read looks at, where they are now: the next weekend (the first Friday or
 * Saturday at least three days ahead, back on the Sunday after), the next few of a weekday, or the
 * dates they gave that are still to come.
 */
export function fareDatesOf(input: {
  readonly dates: FareDates;
  readonly zone: string;
  readonly now: number;
}): readonly FareDate[] {
  const today = localDay(input.zone, input.now).day;
  const { dates } = input;
  if (dates.kind === "next_weekend") {
    for (let ahead = 3; ahead <= 10; ahead += 1) {
      const day = dayAfter(today, ahead);
      if (weekdayOf(day) !== dates.outDay) continue;
      const sunday = dayAfter(day, dates.outDay === 5 ? 2 : 1);
      return [{ date: day, returnOn: dates.back ? sunday : undefined }];
    }
    return [];
  }
  if (dates.kind === "weekday") {
    const found: FareDate[] = [];
    for (
      let ahead = 0;
      ahead <= 7 * 5 && found.length < dates.weeks;
      ahead += 1
    ) {
      const day = dayAfter(today, ahead);
      if (weekdayOf(day) === dates.weekday) found.push({ date: day });
    }
    return found;
  }
  const coming = [...new Set(dates.dates)]
    .filter((day) => day >= today)
    .toSorted()
    .slice(0, automationLimits.fareDates);
  return coming.map((date) => ({
    date,
    returnOn: coming.length === 1 ? dates.returnOn : undefined,
  }));
}

/**
 * A countdown's next moment: its next alarm still to ring, else the opening itself, else nothing
 * once it has opened. `rung` holds the alarms that already rang, in minutes before.
 */
export function nextCountdownAt(input: {
  readonly spec: CountdownSpec;
  readonly rung: readonly number[];
  readonly now: number;
}): { readonly at: number; readonly alarm: number | undefined } | undefined {
  const pending = input.spec.alarms
    .filter((minutes) => !input.rung.includes(minutes))
    .map((minutes) => ({
      at: input.spec.opensAt - minutes * minuteMs,
      alarm: minutes,
    }))
    .toSorted((one, other) => one.at - other.at);
  const next = pending[0];
  if (next !== undefined) return next;
  return input.spec.opensAt > input.now - minuteMs
    ? { at: input.spec.opensAt, alarm: undefined }
    : undefined;
}

/** "2 days 3 hours", "45 min", "now": how long until it opens, in a few words. */
export function timeLeftText(ms: number) {
  if (ms <= 30_000) return "now";
  const minutes = Math.round(ms / minuteMs);
  if (minutes < 60) return `${String(Math.max(1, minutes))} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) {
    return rest === 0 || hours >= 6
      ? `${String(hours)} ${hours === 1 ? "hour" : "hours"}`
      : `${String(hours)} h ${String(rest)} min`;
  }
  const days = Math.floor(hours / 24);
  const leftHours = hours % 24;
  const dayWords = `${String(days)} ${days === 1 ? "day" : "days"}`;
  return leftHours === 0
    ? dayWords
    : `${dayWords} ${String(leftHours)} ${leftHours === 1 ? "hour" : "hours"}`;
}

/** An alarm's lead, as a person says it: "1 day", "30 min", "2 min". */
export function leadText(minutes: number) {
  return timeLeftText(minutes * minuteMs);
}

/**
 * The time they named that a recipe's run started for (HX83, SR17): a run starts inside a window
 * before it, so the first of their times after its start is its own.
 */
export function codeDeliveryAt(input: {
  readonly trigger: Extract<AutomationTrigger, { kind: "schedule" }>;
  readonly zone: string;
  readonly startedAt: number;
}) {
  return deliveryOf({
    startedAt: input.startedAt,
    nextMoment: (after) =>
      nextScheduleAt({ trigger: input.trigger, zone: input.zone, now: after }),
  });
}

/** When a standing one runs or looks next, after now: its time, or a place's next look; never past its end. */
export function nextRunOf(input: {
  readonly spec: StandingSpec;
  readonly state: AutomationState;
  readonly zone: string;
  readonly now: number;
  readonly expiresAt: number;
}) {
  const { spec } = input;
  const { trigger, read } = spec;
  if (trigger.kind === "schedule" && read.kind === "code") {
    // A recipe starts in a window before their time, at a point of its own, so a Monday 9:00
    // herd spreads out and what it found is ready at 9:00 (SR17).
    const { startAt } = nextWindowedRun({
      key: read.recipe,
      now: input.now,
      nextMoment: (after) =>
        nextScheduleAt({ trigger, zone: input.zone, now: after }),
    });
    return Math.min(startAt, input.expiresAt);
  }
  const next =
    spec.trigger.kind === "schedule"
      ? nextScheduleAt({
          trigger: spec.trigger,
          zone: input.zone,
          now: input.now,
        })
      : nextPlaceLookAt({
          fallbackAt: spec.trigger.fallbackAt,
          zone: input.zone,
          now: input.now,
          firedToday:
            input.state.place?.firedDay === localDay(input.zone, input.now).day,
        });
  return Math.min(next, input.expiresAt);
}
