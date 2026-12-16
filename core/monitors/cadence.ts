/**
 * When a monitor looks next. Pure, on a clock the caller passes in, so a test can run a week of
 * checks in a millisecond. Each monitor gets its own fixed offset inside its interval, so a
 * thousand hourly monitors do not all knock at the top of the hour, and one that could not read
 * waits longer each time, up to four intervals, so a site that is down is not hammered (MN2, MN6).
 */
import { localInstant } from "./chase";
import { monitorLimits } from "./model";
import type { MonitorTarget } from "./model";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/** A number from 0 to 1 fixed by the monitor's id, so its place in the hour never moves. */
export function offsetOf(id: string) {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash / 0x1_00_00_00_00;
}

/** The first check's spread: a tenth of its interval, and never more than five minutes. */
function firstSpreadMs(everyMinutes: number) {
  return Math.min(5 * minuteMs, (everyMinutes * minuteMs) / 10);
}

/**
 * The next check after one at `now`. `failures` is how many in a row could not read: each doubles
 * the wait, up to four intervals. Never past when the monitor ends.
 *
 * Each monitor's place is spread over its whole interval (OR-WATCH-LEASES, decision RW7): with a
 * phase under five minutes every hourly watch fell due in one sweep, 600 at once at 600 watches.
 * The snap goes both ways, so the place is always within half an interval of the target: snapped
 * one way only, a watch whose place is in the last sweep of the hour runs just past it and its next
 * floor is a whole interval on, which skipped every other check of about 8% of hourly watches
 * (orchestration review F1). Every gap is then 0.5 to 1.5 intervals, and one after a check on time.
 */
export function nextCheckAt(input: {
  readonly id: string;
  readonly now: number;
  readonly everyMinutes: number;
  readonly failures?: number | undefined;
  readonly expiresAt: number;
}) {
  const failures = Math.max(0, input.failures ?? 0);
  const factor = 2 ** Math.min(failures, 2);
  const every = input.everyMinutes * minuteMs;
  const target = input.now + every * factor;
  // On its own grid, so a check that ran a little late does not push every later one along.
  const phase = Math.floor(offsetOf(input.id) * every);
  let slot = Math.floor(target / every) * every + phase;
  if (slot < target - every / 2) slot += every;
  if (slot > target + every / 2) slot -= every;
  return Math.min(slot, input.expiresAt);
}

/**
 * The first check of a new monitor: soon, but not in the same second as the reply saying it is set.
 * Within five minutes still, so a new watch looks soon; the one after snaps to its place (RW7).
 */
export function firstCheckAt(input: {
  readonly id: string;
  readonly now: number;
  readonly everyMinutes: number;
}) {
  return (
    input.now +
    Math.floor(offsetOf(input.id) * firstSpreadMs(input.everyMinutes))
  );
}

/** When a site that is at its hourly limit can be read again: the start of the next hour window. */
export function siteRetryAt(now: number) {
  return Math.floor(now / hourMs) * hourMs + hourMs + 30_000;
}

export function expiresAtFor(now: number, days: number) {
  return now + days * dayMs;
}

/** Whether it has run its time. */
export function hasExpired(input: {
  readonly now: number;
  readonly expiresAt: number;
}) {
  return input.now >= input.expiresAt;
}

/** Whether enough checks in a row have failed that it should tell them and stop. */
export function failedForGood(failures: number) {
  return failures >= monitorLimits.failuresBeforeStop;
}

/** How long it ran, in whole days, for the line that says it has stopped. */
export function daysRun(input: {
  readonly createdAt: number;
  readonly now: number;
}) {
  return Math.max(1, Math.round((input.now - input.createdAt) / dayMs));
}

/** The date it is where they are, YYYY-MM-DD, and its weekday, 0 Sunday to 6 Saturday. */
export function localDay(zone: string, at: number) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  return { day, weekday: new Date(`${day}T00:00:00Z`).getUTCDay() };
}

/**
 * When a brief goes next (decision WT9): its time on the next of its days where they are now,
 * after `now`. Worked out again each time it goes, from their zone as it is then, so a move, a
 * clock change or a second zone of theirs is followed.
 */
export function nextBriefAt(input: {
  readonly target: Extract<MonitorTarget, { kind: "brief" }>;
  readonly zone: string;
  readonly now: number;
}) {
  const today = localDay(input.zone, input.now).day;
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const day = new Date(Date.parse(`${today}T00:00:00Z`) + ahead * dayMs)
      .toISOString()
      .slice(0, 10);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (!input.target.days.includes(weekday)) continue;
    const at = localInstant(`${day}T${input.target.at}`, input.zone);
    if (at !== undefined && at > input.now) return at;
  }
  return input.now + dayMs;
}
