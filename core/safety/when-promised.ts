/**
 * When a desk says it will answer (ae-r1, AE5): "within 24-48 business hours", "in 7 working days",
 * "2-3 business days", "within 48 hours", "within a week", read as the upper end of what it
 * promised. `when-said.ts` reads clock times, month days and calendar words, and no business hours
 * or days (plan section 1), so this small reader sits beside it. It reads figures beside a promise
 * verb, and nothing else: it never decides what a mail is (a typed question does that), a window
 * with no promise verb in its sentence is no promise, and what it reads only ever moves a chase.
 *
 * Business days and business hours are counted on the calendar a caller hands over (esc-windows,
 * ESW9): each day read in the zones the person could be in, their own where it is known and every
 * zone their country spans where it is not (V7's rule: each zone counts on its own and the latest
 * end stands, so the count is never early anywhere they could be), with the sender's weekend off
 * (Saturday and Sunday, or Friday and Saturday where the sender's country keeps that weekend) and
 * the public holidays its market's own government lists (`holidaysIn`, from `config/trips.ts`):
 * the list of each state they could be in, each on its own, the latest end kept (`holidaysWhere`,
 * ESW15). A day is a calendar day where they are (ESW16): a count steps their own clock's dates, so
 * it ends at the same time of day whatever the clocks did between, and a working day's hours are
 * its 24 on the clock. With no zone it is UTC's days, as before ESW9. The limit, stated (critic low
 * 16): a holiday no list holds (a festival's, a region's, or a day past a market's last listed year,
 * `holidaysKnownThrough`, ESW17) counts as a working day; the escalation proof offers nothing that
 * ends past the lists (`beforeHolidaysEnd`), and a follow-up waits on their [Send] either way. Pure.
 */
import type { WorkingDaysBook } from "../control-plane/working-days";

export type PromiseUnit =
  | "hours"
  | "business_hours"
  | "days"
  | "business_days"
  | "weeks";

/** The upper end of one promised window. */
export interface PromisedWindow {
  readonly amount: number;
  readonly unit: PromiseUnit;
}

const numberWords: ReadonlyMap<string, number> = new Map([
  ["a", 1],
  ["an", 1],
  ["one", 1],
  ["two", 2],
  ["three", 3],
  ["four", 4],
  ["five", 5],
  ["six", 6],
  ["seven", 7],
  ["eight", 8],
  ["nine", 9],
  ["ten", 10],
  ["twelve", 12],
  ["fourteen", 14],
  ["fifteen", 15],
  ["twenty", 20],
  ["twenty-four", 24],
  ["thirty", 30],
  ["forty-eight", 48],
  ["seventy-two", 72],
]);

const amountWord =
  "\\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fourteen|fifteen|twenty-four|twenty|thirty|forty-eight|seventy-two";

/** A window: an amount or a range of two, a business word, and a unit. Made per call (/g). */
const windowPattern = () =>
  new RegExp(
    `(?:^|[^\\p{L}\\p{N}])(${amountWord})(?:\\s*(?:-|–|—|to|or|/)\\s*(${amountWord}))?\\s*(?:\\(\\d{1,3}\\)\\s*)?(business|working|work)?[\\s-]*(hours?|hrs?|days?|weeks?)(?![\\p{L}])`,
    "giu"
  );

/** A word that makes a window a promise of an answer. */
const promiseVerb =
  /\b(?:respond|response|reply|replies|revert|get back|getting back|answer|resolv|resolution|reach (?:out|you|back)|contact (?:you|back)|hear (?:back )?from|update you|be in touch|get in touch|look into|looking into|review|investigat|process|attend to|address (?:your|this|it)|turnaround|follow up|come back|assist|work on)/iu;

/** A window that is not a time to answer in: "24 hours a day", "3 days ago", "a 7-day return". */
const notAWindow =
  /^\s*(?:a|per|each|every)\s+(?:day|week)\b|^\s*(?:ago|old|later than)\b|^\s*(?:return|refund|trial)\b/iu;

/** Rough hours in each unit, for picking the longest of several windows. */
const unitHours: Readonly<Record<PromiseUnit, number>> = {
  hours: 1,
  business_hours: 1.4,
  days: 24,
  business_days: 34,
  weeks: 168,
};

/** The longest a promise is read as at all: anything past it is not a window. */
const longestHours = 90 * 24;

function amountOf(word: string | undefined) {
  if (word === undefined) return undefined;
  const lower = word.toLowerCase();
  const numeric = Number(lower);
  if (/^\d+$/u.test(lower) && Number.isFinite(numeric)) return numeric;
  return numberWords.get(lower);
}

function unitOf(business: string | undefined, unit: string): PromiseUnit {
  const lower = unit.toLowerCase();
  const isBusiness = business !== undefined;
  if (lower.startsWith("h")) return isBusiness ? "business_hours" : "hours";
  if (lower.startsWith("w")) return "weeks";
  return isBusiness ? "business_days" : "days";
}

/**
 * The longest window a text promises an answer in, as its upper end, or undefined where none is
 * promised. Sentence by sentence: a window counts only in a sentence that says they will answer.
 */
export function readPromise(text: string | undefined) {
  if (text === undefined) return undefined;
  const sentences = text
    .normalize("NFKC")
    .split(/(?<=[.!?])\s+|\n+/u)
    .filter((sentence) => promiseVerb.test(sentence));
  let longest: PromisedWindow | undefined;
  for (const sentence of sentences) {
    for (const match of sentence.matchAll(windowPattern())) {
      const after = sentence.slice(match.index + match[0].length);
      if (notAWindow.test(after)) continue;
      const low = amountOf(match[1]);
      const high = amountOf(match[2]);
      const unitWord = match[4];
      if (low === undefined || unitWord === undefined) continue;
      const amount = Math.max(low, high ?? low);
      if (amount <= 0) continue;
      const unit = unitOf(match[3], unitWord);
      const hours = amount * unitHours[unit];
      if (hours > longestHours) continue;
      if (
        longest === undefined ||
        hours > longest.amount * unitHours[longest.unit]
      ) {
        longest = { amount, unit };
      }
    }
  }
  return longest;
}

const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;

/** One list's test of a local date, `YYYY-MM-DD`: a public holiday there (`holidaysIn`). */
type HolidayTest = (date: string) => boolean;

/**
 * The days a count of working days leaves out (ESW9, ESW15): the weekend, as weekdays (0 Sunday),
 * and the public holidays of each place the person could be in, each read as the local date in each
 * of `zones`. No zone, UTC; no list, no holidays.
 */
export interface WorkingCalendar {
  readonly weekend: readonly number[];
  /** The zones the person could be in: each counts on its own, and the latest end stands (V7). */
  readonly zones?: readonly string[] | undefined;
  /**
   * The public holidays of each state or territory they could be in (`holidaysWhere`): each list
   * counts on its own, as each zone does, and the latest end stands, so a count is never early in any
   * state they could be in. Never one list of them all, which no one state keeps.
   */
  readonly holidays?: readonly HolidayTest[] | undefined;
}

/**
 * A market's public holidays, as one test of a local date (ESW9, ESW10): its national rows, and its
 * state's or territory's row where `region` names one, each a date listed for its years or a date
 * that falls every year. A market with no rows has none.
 */
export function holidaysIn(
  book: WorkingDaysBook,
  market: string,
  region?: string
): HolidayTest {
  const rows = book.holidays.filter(
    (row) =>
      row.market === market &&
      (row.region === undefined || row.region === region)
  );
  const dates = new Set(rows.flatMap((row) => row.dates));
  const yearly = new Set(rows.flatMap((row) => row.yearly ?? []));
  return (date: string) => dates.has(date) || yearly.has(date.slice(5));
}

/** The states and territories of a market that keep a zone: none for an unknown zone. */
function keepersOf(
  book: WorkingDaysBook,
  market: string,
  zone: string | undefined
) {
  if (zone === undefined) return [];
  return book.regions.filter(
    (each) => each.market === market && each.zones.includes(zone)
  );
}

/**
 * The state or territory a person's own time zone tells (ESW11): only a zone one state of the
 * market alone keeps; none for a zone two keep (Sydney's, New South Wales's and the ACT's), none
 * for an unknown one.
 */
export function regionOfZone(
  book: WorkingDaysBook,
  market: string,
  zone: string | undefined
) {
  const keepers = keepersOf(book, market, zone);
  return keepers.length === 1 ? keepers[0]?.region : undefined;
}

/**
 * The public holidays of every state a person in this market could be in, one list each, for a
 * calendar's `holidays` (ESW15): the states that keep their zone (Sydney's: New South Wales's and the
 * ACT's), or, where their zone is unknown or no state keeps it, every state of the market, each list
 * with the national days; for a market with no states, its national days alone.
 */
export function holidaysWhere(
  book: WorkingDaysBook,
  market: string,
  zone: string | undefined
): readonly HolidayTest[] {
  const keepers = keepersOf(book, market, zone);
  const states =
    keepers.length > 0
      ? keepers
      : book.regions.filter((each) => each.market === market);
  return states.length === 0
    ? [holidaysIn(book, market)]
    : states.map(({ region }) => holidaysIn(book, market, region));
}

/**
 * The last local date a market's public holiday lists hold in full (ESW17): 31 December of the
 * earliest last year any of its rows lists, past which a holiday they do not hold would count as a
 * working day. None where every row is dates that fall every year (India's), or there are none.
 */
export function holidaysKnownThrough(book: WorkingDaysBook, market: string) {
  const lasts = book.holidays
    .filter((row) => row.market === market && row.years.length > 0)
    .map((row) => Math.max(...row.years));
  return lasts.length === 0 ? undefined : `${String(Math.min(...lasts))}-12-31`;
}

/** How far ahead of UTC any zone's clock runs: UTC+14, Kiribati's Line Islands. */
const earliestDayMs = 14 * hourMs;

/**
 * Whether a moment comes before a market's last listed holiday date begins anywhere (ESW17): a count
 * that ends then read only days its lists hold, with that last day to spare wherever the person
 * could be. Always, for lists that never run out.
 */
export function beforeHolidaysEnd(
  book: WorkingDaysBook,
  market: string,
  at: number
) {
  const through = holidaysKnownThrough(book, market);
  return (
    through === undefined ||
    at < Date.parse(`${through}T00:00:00Z`) - earliestDayMs
  );
}

/** A clock reader for one zone, or none where the platform cannot read that zone. */
function formatterIn(zone: string) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    return undefined;
  }
}

/**
 * A zone's own clock (ESW16): a moment as its local date and time of day in one number, the fields
 * read as if they were UTC's, so a day on is the same time on the next local date whatever the
 * clocks do between, and back to the moment a local time names. Of two (the hour the clocks go
 * back), the later; of none (the hour they skip), the moment just after the gap, so a count ends
 * there a little late and never early. A zone the platform cannot read stands as UTC, as no zone
 * does.
 */
function clockIn(zone: string) {
  const format = formatterIn(zone);
  if (format === undefined) {
    return { local: (at: number) => at, moment: (time: number) => time };
  }
  const local = (at: number) => {
    const parts = new Map(
      format.formatToParts(at).map(({ type, value }) => [type, Number(value)])
    );
    const field = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? 0;
    return (
      Date.UTC(
        field("year"),
        field("month") - 1,
        field("day"),
        field("hour"),
        field("minute"),
        field("second")
      ) +
      (((at % 1000) + 1000) % 1000)
    );
  };
  // A moment is its local time less the zone's offset: the offsets a day before and a day after
  // are the two any one change of the clocks can give.
  const moment = (time: number) => {
    const near = [time - dayMs, time + dayMs].map(
      (at) => time - (local(at) - at)
    );
    const named = near.filter((at) => local(at) === time);
    return Math.max(...(named.length > 0 ? named : near));
  };
  return { local, moment };
}

/** Whether a local date, as a clock's number, is a day off: its weekend, or a holiday on one list. */
function offOn(
  local: number,
  weekend: readonly number[],
  holiday: HolidayTest
) {
  const date = new Date(local);
  return (
    weekend.includes(date.getUTCDay()) ||
    holiday(date.toISOString().slice(0, 10))
  );
}

const noHolidays: HolidayTest = () => false;

/**
 * The latest end of one count over every zone and every holiday list the calendar names (UTC, and
 * no holidays, where it names none): each counts on its own clock's dates (V7, ESW15, ESW16). A
 * count that took no step ends where it began.
 */
function latestOver(
  calendar: WorkingCalendar,
  from: number,
  count: (start: number, off: (local: number) => boolean) => number
) {
  const zones =
    calendar.zones === undefined || calendar.zones.length === 0
      ? ["UTC"]
      : calendar.zones;
  const lists =
    calendar.holidays === undefined || calendar.holidays.length === 0
      ? [noHolidays]
      : calendar.holidays;
  return Math.max(
    ...zones.flatMap((zone) => {
      const clock = clockIn(zone);
      const start = clock.local(from);
      return lists.map((holiday) => {
        const end = count(start, (local) =>
          offOn(local, calendar.weekend, holiday)
        );
        return end === start ? from : clock.moment(end);
      });
    })
  );
}

/**
 * So many working days after a moment, at the same time of day where the person is, each day off
 * skipped: the weekend and the public holidays, as dates in each of the calendar's zones, the latest
 * end kept (ESW9, ESW15, ESW16).
 */
export function afterBusinessDays(
  from: number,
  days: number,
  calendar: WorkingCalendar
) {
  const total = Math.max(0, Math.round(days));
  return latestOver(calendar, from, (start, off) => {
    let local = start;
    let left = total;
    // A bound, so a weekend of seven days can never loop.
    for (let step = 0; left > 0 && step < 400; step += 1) {
      local += dayMs;
      if (!off(local)) left -= 1;
    }
    return local;
  });
}

/**
 * So many working hours after a moment: hours that fall on a day off do not count, and a working
 * day's hours are its 24 on the clock, so 24 of them end at the same time on the next working day
 * there, the day the clocks change too (ESW16).
 */
function afterBusinessHours(
  from: number,
  hours: number,
  calendar: WorkingCalendar
) {
  const total = Math.max(0, Math.round(hours));
  return latestOver(calendar, from, (start, off) => {
    let local = start;
    let left = total;
    for (let step = 0; left > 0 && step < 24 * 400; step += 1) {
      local += hourMs;
      if (!off(local)) left -= 1;
    }
    return local;
  });
}

/**
 * So many days after a moment, at the same time of day where the person is (ESW16): their clock's
 * dates, whatever the clocks did between, in each of `zones` (UTC where none), the latest end kept.
 */
export function afterCalendarDays(
  from: number,
  days: number,
  zones?: readonly string[]
) {
  const total = Math.max(0, Math.round(days));
  return latestOver(
    { weekend: [], zones },
    from,
    (start) => start + total * dayMs
  );
}

/** The moment a promised window ends, counted from when the promise arrived. */
export function promisedInstant(input: {
  readonly window: PromisedWindow;
  readonly from: number;
  readonly calendar: WorkingCalendar;
}) {
  const { window, from, calendar } = input;
  switch (window.unit) {
    case "hours":
      return from + window.amount * hourMs;
    case "business_hours":
      return afterBusinessHours(from, window.amount, calendar);
    case "days":
      return afterCalendarDays(from, window.amount, calendar.zones);
    case "business_days":
      return afterBusinessDays(from, window.amount, calendar);
    case "weeks":
      return afterCalendarDays(from, window.amount * 7, calendar.zones);
  }
  return from;
}
