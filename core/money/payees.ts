/**
 * Someone they pay on a day every month (MY-02; decision MO7): "pay Sunita ₹8,000 on the 1st". The
 * day is theirs; a month without it (the 31st in November) uses its last day. On that day, at the
 * desk's minute on their clock, one message says it is due, with a [Pay] that opens their own UPI
 * app (where the money last mile is on) and [Paid]. Nothing is paid from here. Pure.
 */
import { addDays, lastDayOfMonth, partsOf } from "./model";

/** The day a payee falls on in a month: their day, or the month's last when it is shorter. */
function occurrenceIn(everyDay: number, year: number, month: number) {
  const day = Math.min(everyDay, lastDayOfMonth(year, month));
  return `${String(year)}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The first time the payee falls on or after this day. */
export function nextOccurrence(everyDay: number, from: string) {
  const { year, month } = partsOf(from);
  const thisMonth = occurrenceIn(everyDay, year, month);
  if (thisMonth >= from) return thisMonth;
  return month === 12
    ? occurrenceIn(everyDay, year + 1, 1)
    : occurrenceIn(everyDay, year, month + 1);
}

/** The last time it fell on or before this day. */
export function lastOccurrence(everyDay: number, onOrBefore: string) {
  const { year, month } = partsOf(onOrBefore);
  const thisMonth = occurrenceIn(everyDay, year, month);
  if (thisMonth <= onOrBefore) return thisMonth;
  return month === 1
    ? occurrenceIn(everyDay, year - 1, 12)
    : occurrenceIn(everyDay, year, month - 1);
}

/**
 * Where a payee stands on a day: due within the next week and not yet paid, overdue (its last day
 * passed in the past week and it was never marked paid), or settled.
 */
export function payeeStanding(input: {
  readonly everyDay: number;
  readonly paidDay?: string | undefined;
  /** When it was set up: nothing before this is owed. */
  readonly since: string;
  readonly today: string;
}) {
  const last = lastOccurrence(input.everyDay, input.today);
  const next = nextOccurrence(input.everyDay, input.today);
  const paid = (occurrence: string) =>
    input.paidDay !== undefined && input.paidDay >= occurrence;
  if (
    last < input.today &&
    last >= input.since &&
    last >= addDays(input.today, -7) &&
    !paid(last)
  ) {
    return { state: "overdue" as const, day: last };
  }
  if (next <= addDays(input.today, 6) && !paid(next)) {
    return { state: "due" as const, day: next };
  }
  return { state: "settled" as const, day: next };
}
