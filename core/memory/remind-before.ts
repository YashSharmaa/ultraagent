/**
 * The reminder offered before a date someone told us of (SXS2-5, acceptance scenario 04 of
 * 2026-11-26): "my sister Meera's birthday is 14 December" got "Saved all three." and diet advice,
 * and no offer of a reminder; now it offers one a few days before. The day it goes is a few days
 * before the date on their own clock, and never before tomorrow; there is none for a date too close
 * to be reminded ahead of, one already gone or more than a year off, or where nobody knows their
 * clock, since a time we cannot place on it is no time to offer. Pure: dates are calendar days,
 * counted here, so it reads no EQ state (EQ18, SXR2I-3): it only ever needed the moments module's
 * day arithmetic, never a moment.
 */
import { timeAt } from "../turn/timezone/clock";

/** How the day is chosen, from `reminderOffer` in the settings. */
interface RemindBeforeRule {
  /** How many days ahead of the date it goes, where the date is far enough off. */
  readonly daysBefore: number;
  /** The fewest days off a date may be and still get one: the day before it is then the day. */
  readonly leastDaysAhead: number;
  /** The most days off a date may be: past it, the next one is too far to offer now. */
  readonly mostDaysAhead: number;
  /** The time on their clock it goes at, as HH:MM. */
  readonly at: string;
}

interface RemindBefore {
  /** The day it goes, YYYY-MM-DD on their clock. */
  readonly day: string;
  /** When it goes, as an instant. */
  readonly instant: string;
}

const calendarDay = /^\d{4}-\d{2}-\d{2}$/u;
const dayMs = 86_400_000;

/** A day some days on, as a calendar day; empty where the day is not one. */
function daysOn(day: string, days: number) {
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(at)
    ? new Date(at + days * dayMs).toISOString().slice(0, 10)
    : "";
}

/** Whole days from one calendar day to another. */
function daysFrom(from: string, to: string) {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs
  );
}

/** The reminder before `date`, seen from `today` on their clock, or none. */
export function remindBefore(input: {
  readonly date: string;
  readonly today: string;
  readonly zone: string | undefined;
  readonly rule: RemindBeforeRule;
}): RemindBefore | undefined {
  const { date, today, zone, rule } = input;
  if (zone === undefined) return undefined;
  if (!calendarDay.test(date) || daysOn(date, 0) !== date) return undefined;
  if (!calendarDay.test(today) || daysOn(today, 0) !== today) return undefined;
  const ahead = daysFrom(today, date);
  if (ahead < rule.leastDaysAhead || ahead > rule.mostDaysAhead) {
    return undefined;
  }
  const day = daysOn(date, -Math.min(rule.daysBefore, ahead - 1));
  const read = timeAt({ now: 0, zone, at: `${day}T${rule.at}` });
  return "instant" in read ? { day, instant: read.instant } : undefined;
}
