/**
 * Which booking "move it to 8" or "cancel my table" means, and what the change is (decision BKR7).
 * The turn's model names the intent by calling the tool; this finds the record from the person's
 * own words, by code, and never guesses: two bookings that both fit are asked about, by name and
 * time, and a change or a cancel is never made on one picked at random. Pure.
 */
import { localInstant } from "../monitors/chase";
import type { BookingRecord, BookingVertical } from "./model";
import { isLive } from "./model";
import { clockWords, dayWords } from "./reading";

const hourMs = 3_600_000;

const verticalKinds: readonly BookingVertical[] = [
  "table",
  "flight",
  "stay",
  "event",
];

const verticalWords: Readonly<Record<BookingVertical, RegExp>> = {
  table:
    /\b(?:table|dinner|lunch|brunch|breakfast|restaurant|reservation|rez|res|meal|supper)\b/iu,
  flight: /\b(?:flight|plane|fly|flying)\b/iu,
  stay: /\b(?:hotel|room|stay|airbnb|apartment|check[- ]?in)\b/iu,
  event: /\b(?:tickets?|show|concert|gig|match|event)\b/iu,
  // Orders (ODC-2): found by the order tools, and by these words if a booking search meets one.
  food: /\b(?:food|order|delivery|takeaway|takeout)\b/iu,
  grocery: /\b(?:groceries|grocery|shopping|delivery)\b/iu,
  ride: /\b(?:ride|cab|taxi|auto)\b/iu,
};

const stopWords: ReadonlySet<string> = new Set([
  "the",
  "and",
  "restaurant",
  "bar",
  "cafe",
  "kitchen",
  "grill",
  "house",
  "table",
  "bistro",
  "dining",
]);

const pad = (value: number) => String(value).padStart(2, "0");

const weekdays = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

/** The day the words name, YYYY-MM-DD on the venue's clock, from now. */
export function dayNamed(
  words: string,
  now: number,
  zone: string
): string | undefined {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(
    now
  );
  const shift = (days: number) => {
    const at = Date.UTC(
      Number(today.slice(0, 4)),
      Number(today.slice(5, 7)) - 1,
      Number(today.slice(8, 10)) + days
    );
    return new Date(at).toISOString().slice(0, 10);
  };
  if (/\b(?:today|tonight|this evening)\b/iu.test(words)) return today;
  if (/\btomorrow\b/iu.test(words)) return shift(1);
  const weekday = weekdays.findIndex((day) =>
    new RegExp(`\\b${day.slice(0, 3)}(?:${day.slice(3)})?\\b`, "iu").test(words)
  );
  if (weekday < 0) return undefined;
  const todayIndex = new Date(`${today}T12:00:00Z`).getUTCDay();
  let ahead = (weekday - todayIndex + 7) % 7;
  if (/\bnext\b/iu.test(words) && ahead < 7) ahead = ahead === 0 ? 7 : ahead;
  return shift(ahead);
}

/**
 * The clock time a change names, read against the time already booked: "8" for a dinner at 7 pm
 * is 8 pm, and for a breakfast at 9 am is 8 am. "8:30", "8.30", "8pm", "20:00", "half 8".
 */
export function timeNamed(
  words: string,
  bookedClock: string
): string | undefined {
  const half = /\bhalf (?:past )?(\d{1,2})\b/iu.exec(words);
  const match =
    half === null
      ? /\b(?:to|at|for|till|until|around|about|by)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?![\d/])(?!\s*(?:people|persons?|guests?|of us|pax|diners?|covers?|seats?)\b)/giu
      : null;
  let hour: number | undefined;
  let minute = 0;
  let marker: string | undefined;
  if (half !== null) {
    hour = Number(half[1]);
    minute = 30;
  } else if (match !== null) {
    for (const found of words.matchAll(match)) {
      const value = Number(found[1]);
      if (value > 23) continue;
      // A bare number counts as a time only after a word that introduces one, or with a mark.
      const introduced = /\b(?:to|at|till|until|around|about|by|it)\s*$/iu.test(
        words.slice(0, found.index + found[0].indexOf(found[1] ?? ""))
      );
      if (found[2] === undefined && found[3] === undefined && !introduced) {
        continue;
      }
      hour = value;
      minute = Number(found[2] ?? "0");
      marker = found[3]?.toLowerCase();
      break;
    }
  }
  if (hour === undefined || minute > 59) return undefined;
  if (marker !== undefined) {
    const pm = marker.startsWith("p");
    if (hour > 12) return undefined;
    return `${pad((hour % 12) + (pm ? 12 : 0))}:${pad(minute)}`;
  }
  if (hour > 12 || hour === 0) return `${pad(hour)}:${pad(minute)}`;
  const booked =
    Number(bookedClock.slice(0, 2)) * 60 + Number(bookedClock.slice(3, 5));
  const morning = hour % 12;
  const evening = morning + 12;
  const distance = (candidate: number) =>
    Math.abs(candidate * 60 + minute - booked);
  const chosen = distance(evening) <= distance(morning) ? evening : morning;
  return `${pad(chosen)}:${pad(minute)}`;
}

/** The party size a change names: "for 4", "6 people", "make it six of us". */
export function partyNamed(words: string): number | undefined {
  const named = {
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
  } as const;
  const match =
    /\b(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s+(?:people|persons?|guests?|of us|pax|diners?|covers?|seats?)\b/iu.exec(
      words
    ) ??
    /\b(?:party|table) (?:of|for) (\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\b/iu.exec(
      words
    );
  if (!match) return undefined;
  const raw = (match[1] ?? "").toLowerCase();
  const value = /^\d+$/u.test(raw)
    ? Number(raw)
    : Object.entries(named).find(([word]) => word === raw)?.[1];
  return value !== undefined && value > 0 && value <= 50 ? value : undefined;
}

/** The weekday the words name, 0 for Sunday, where they name one. */
function weekdayNamed(words: string) {
  const index = weekdays.findIndex((day) =>
    new RegExp(`\\b${day.slice(0, 3)}(?:${day.slice(3)})?\\b`, "iu").test(words)
  );
  return index < 0 ? undefined : index;
}

/** The day with this weekday nearest a booked day, within three days either side, and not past. */
function nearestWeekday(
  booked: string,
  weekday: number,
  now: number,
  zone: string
) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(
    now
  );
  const base = Date.UTC(
    Number(booked.slice(0, 4)),
    Number(booked.slice(5, 7)) - 1,
    Number(booked.slice(8, 10))
  );
  for (const shift of [0, 1, -1, 2, -2, 3, -3]) {
    const at = new Date(base + shift * 86_400_000);
    const day = at.toISOString().slice(0, 10);
    if (at.getUTCDay() === weekday && day >= today) return day;
  }
  return undefined;
}

/** A meal's hours, by the hour a booking starts. */
function mealOf(words: string): ((hour: number) => boolean) | undefined {
  if (/\b(?:dinner|supper)\b/iu.test(words)) return (hour) => hour >= 17;
  if (/\blunch\b/iu.test(words)) return (hour) => hour >= 11 && hour < 16;
  if (/\bbrunch\b/iu.test(words)) return (hour) => hour >= 9 && hour < 15;
  if (/\bbreakfast\b/iu.test(words)) return (hour) => hour < 11;
  return undefined;
}

export interface Reference {
  readonly ownerRef: string;
  /** The person's own words, as the tool was called with them. */
  readonly words: string;
  readonly intent: "change" | "cancel" | "show";
  /** The booking this conversation last spoke about, where there is one: what "it" means. */
  readonly recentId?: string | undefined;
  readonly now: number;
}

export type Found =
  | { readonly kind: "one"; readonly record: BookingRecord }
  | {
      readonly kind: "ask";
      readonly candidates: readonly BookingRecord[];
      /** One line per candidate, for the question. */
      readonly lines: readonly string[];
    }
  | { readonly kind: "none" };

const startOf = (record: BookingRecord) =>
  localInstant(record.at, record.venue.timeZone) ?? 0;

/** A record's line in a question: "Lupa, Fri 20 Nov, 8:00 pm, 2 people". */
export function bookingLine(record: BookingRecord) {
  // An event's party is its tickets, not people at a table (round 2b, TX-6).
  const unit =
    record.vertical === "event"
      ? record.partySize === 1
        ? "ticket"
        : "tickets"
      : record.partySize === 1
        ? "person"
        : "people";
  return `${record.venue.name}, ${dayWords(record.at)}, ${clockWords(record.at)}, ${String(record.partySize)} ${unit}`;
}

function nameTokens(name: string) {
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 3 && !stopWords.has(token));
}

/**
 * The words a change brings in as the new value, which are no clue to which booking is meant:
 * "move dinner to 8 on friday" names Friday as the new day.
 */
function withoutNewValue(words: string, intent: Reference["intent"]) {
  if (intent !== "change") return words;
  return words.replace(/\b(?:to|until|till|for|into)\b.*$/iu, "");
}

export function findBooking(
  reference: Reference,
  records: readonly BookingRecord[]
): Found {
  // Ahead of them, or started within the last two hours (a table they are at may still be moved).
  const live = records
    .filter(
      (record) =>
        record.ownerRef === reference.ownerRef &&
        isLive(record) &&
        startOf(record) > reference.now - 2 * hourMs
    )
    .toSorted((left, right) => startOf(left) - startOf(right));
  if (live.length === 0) return { kind: "none" };
  const clue = withoutNewValue(reference.words, reference.intent);
  const lower = clue.toLowerCase();

  // A confirmation code said back is the strongest clue there is.
  const byCode = live.filter(
    (record) =>
      record.confirmationCode !== undefined &&
      record.confirmationCode.length >= 4 &&
      lower.includes(record.confirmationCode.toLowerCase())
  );
  if (byCode.length === 1 && byCode[0]) {
    return { kind: "one", record: byCode[0] };
  }

  let narrowed = live;
  const byName = narrowed.filter((record) =>
    nameTokens(record.venue.name).some((token) =>
      new RegExp(
        `\\b${token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\b`,
        "iu"
      ).test(lower)
    )
  );
  if (byName.length > 0) narrowed = byName;

  const verticals = verticalKinds.filter((vertical) =>
    verticalWords[vertical].test(clue)
  );
  if (verticals.length > 0 && byName.length === 0) {
    const byKind = narrowed.filter((record) =>
      verticals.includes(record.vertical)
    );
    if (byKind.length === 0) return { kind: "none" };
    narrowed = byKind;
  }

  // A meal names its time of day: "dinner" is not the lunch.
  const meal = mealOf(clue);
  if (meal !== undefined) {
    const byMeal = narrowed.filter((record) =>
      meal(Number(record.at.slice(11, 13)))
    );
    if (byMeal.length > 0) narrowed = byMeal;
  }

  // "today" and "tomorrow" are one day; a weekday is any booking on that weekday ahead.
  const weekday = weekdayNamed(clue);
  const day =
    weekday === undefined && narrowed[0]
      ? dayNamed(clue, reference.now, narrowed[0].venue.timeZone)
      : undefined;
  if (day !== undefined || weekday !== undefined) {
    const byDay = narrowed.filter((record) =>
      day !== undefined
        ? record.at.startsWith(day)
        : new Date(`${record.at.slice(0, 10)}T12:00:00Z`).getUTCDay() ===
          weekday
    );
    if (byDay.length === 0) return { kind: "none" };
    narrowed = byDay;
  }

  if (narrowed.length > 1 && /\b(?:it|that|this one)\b/iu.test(clue)) {
    const recent = narrowed.find((record) => record.id === reference.recentId);
    if (recent) return { kind: "one", record: recent };
  }
  if (narrowed.length === 1 && narrowed[0]) {
    return { kind: "one", record: narrowed[0] };
  }
  return {
    kind: "ask",
    candidates: narrowed,
    lines: narrowed.map(bookingLine),
  };
}

export interface ChangeAsked {
  /** Local, YYYY-MM-DDTHH:MM: the new moment, or undefined when only the party changes. */
  readonly at?: string | undefined;
  readonly partySize?: number | undefined;
}

/** What a change's words ask for, against the booking found. Nothing found is no change. */
export function changeAsked(
  words: string,
  record: BookingRecord,
  now: number
): ChangeAsked | undefined {
  const tail =
    /\b(?:to|until|till|for|into|at)\b.*$/iu.exec(words)?.[0] ?? words;
  const clock = timeNamed(tail, record.at.slice(11, 16));
  // A weekday is the one nearest the booked day ("Friday's dinner to Saturday" is the day after),
  // never one already past; "today", "tomorrow" and "next Friday" count from now.
  const weekday = /\bnext\b/iu.test(tail) ? undefined : weekdayNamed(tail);
  const day =
    weekday === undefined
      ? dayNamed(tail, now, record.venue.timeZone)
      : nearestWeekday(
          record.at.slice(0, 10),
          weekday,
          now,
          record.venue.timeZone
        );
  const partySize = partyNamed(words);
  if (clock === undefined && day === undefined && partySize === undefined) {
    // "an hour later", "half an hour earlier"
    const shift =
      /\b(?:(an?|one|two|\d)\s+)?(hour|half an hour|30 min(?:ute)?s?|15 min(?:ute)?s?)\s+(later|earlier)\b/iu.exec(
        words
      );
    if (!shift) return undefined;
    const amount =
      shift[2]?.startsWith("half") || shift[2]?.startsWith("30")
        ? 30
        : shift[2]?.startsWith("15")
          ? 15
          : 60 *
            (/^\d$/u.test(shift[1] ?? "")
              ? Number(shift[1])
              : shift[1] === "two"
                ? 2
                : 1);
    const minutes =
      Number(record.at.slice(11, 13)) * 60 +
      Number(record.at.slice(14, 16)) +
      (shift[3]?.toLowerCase() === "later" ? amount : -amount);
    if (minutes < 0 || minutes >= 24 * 60) return undefined;
    return {
      at: `${record.at.slice(0, 10)}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`,
    };
  }
  const at =
    clock === undefined && day === undefined
      ? undefined
      : `${day ?? record.at.slice(0, 10)}T${clock ?? record.at.slice(11, 16)}`;
  return { at, partySize };
}
