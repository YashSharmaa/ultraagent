/**
 * The coming fortnight as a small calendar, from the clock where they are (registry batch 3,
 * PRG101; its own module since the registry release, PRG210, so the booking fields' questions make
 * their trusted slot's words from this read alone): each day's ISO date and weekday, today's and
 * tomorrow's marked. Whatever it is handed, only that calendar comes out, and a day that is not a
 * date is refused rather than said back. Pure.
 */
const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * The coming fortnight as a small calendar from `today` (an ISO date), so a weekday or "in two
 * days" is read against dates, not worked out: on the first wording Jev read right dates as low
 * as 0.33 (decision SX3). Pure date arithmetic in UTC, which a calendar date needs.
 */
export function calendarFrom(today: string) {
  const start = Date.parse(`${today.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start)) {
    throw new RangeError("A calendar starts from a date.");
  }
  return Array.from({ length: 15 }, (_, offset) => {
    const day = new Date(start + offset * 86_400_000);
    const name = weekdays[day.getUTCDay()] ?? "";
    const note = offset === 0 ? " (today)" : offset === 1 ? " (tomorrow)" : "";
    return `${day.toISOString().slice(0, 10)} ${name}${note}`;
  }).join("\n");
}
