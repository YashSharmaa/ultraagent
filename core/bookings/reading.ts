/**
 * Reading a confirmation in words: the times, dates and party sizes a page, an email or what the
 * other side said on a call names, so a proof can hold them against what was asked (decision
 * BKR3). Every reader returns what it found and nothing it guessed; the proof decides. Pure.
 */

const months = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

const pad = (value: number) => String(value).padStart(2, "0");

/** Every clock time the words name, as HH:MM on a 24-hour clock. */
export function timesIn(text: string): ReadonlySet<string> {
  const found = new Set<string>();
  const twelve =
    /\b(1[0-2]|0?[1-9])(?:[:.]([0-5]\d))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)(?![a-z])/giu;
  for (const match of text.matchAll(twelve)) {
    const hour = Number(match[1]) % 12;
    const minute = Number(match[2] ?? "0");
    const pm = (match[3] ?? "").toLowerCase().startsWith("p");
    found.add(`${pad(hour + (pm ? 12 : 0))}:${pad(minute)}`);
  }
  // A 24-hour clock, not a part of a twelve-hour one already read, nor a date or a price.
  const plain =
    /(?<![\d.:/,-])([01]?\d|2[0-3])[:h]([0-5]\d)(?!\s*(?:a\.?\s?m|p\.?\s?m)\b)(?![\d.:/])/giu;
  for (const match of text.matchAll(plain)) {
    found.add(`${pad(Number(match[1]))}:${match[2] ?? "00"}`);
  }
  return found;
}

/** Every calendar day the words name, as YYYY-MM-DD, a day with no year taken in `year`. */
export function datesIn(text: string, year: number): ReadonlySet<string> {
  const found = new Set<string>();
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/gu)) {
    found.add(`${match[1] ?? ""}-${match[2] ?? ""}-${match[3] ?? ""}`);
  }
  const monthOf = (word: string) =>
    months.findIndex((month) => month === word.slice(0, 3).toLowerCase());
  const named = (day: string, month: string, ofYear: string | undefined) => {
    const index = monthOf(month);
    const date = Number(day);
    if (index < 0 || date < 1 || date > 31) return;
    found.add(`${ofYear ?? String(year)}-${pad(index + 1)}-${pad(date)}`);
  };
  const monthWord =
    "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
  const dayFirst = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${monthWord}(?:,?\\s+(\\d{4}))?\\b`,
    "giu"
  );
  for (const match of text.matchAll(dayFirst)) {
    named(match[1] ?? "", match[2] ?? "", match[3]);
  }
  const monthFirst = new RegExp(
    `\\b${monthWord}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
    "giu"
  );
  for (const match of text.matchAll(monthFirst)) {
    named(match[2] ?? "", match[1] ?? "", match[3]);
  }
  return found;
}

const numberWords = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
} as const;

const countOf = (word: string) =>
  /^\d+$/u.test(word)
    ? Number(word)
    : Object.entries(numberWords).find(
        ([name]) => name === word.toLowerCase()
      )?.[1];

/** Every party size the words name: "2 people", "party of 4", "table for six", "4 guests". */
export function partiesIn(text: string): ReadonlySet<number> {
  const found = new Set<number>();
  const count =
    "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
  const patterns = [
    new RegExp(
      `\\b${count}\\s+(?:people|persons?|guests?|diners?|covers?|pax|adults?|seats?|tickets?)\\b`,
      "giu"
    ),
    new RegExp(
      `\\b(?:party|table|group|booking|reservation)\\s+(?:of|for)\\s+${count}\\b`,
      "giu"
    ),
    new RegExp(
      `\\b(?:guests?|party size|covers|people|diners)\\s*[:=-]?\\s*${count}\\b`,
      "giu"
    ),
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const value = countOf(match[1] ?? "");
      if (value !== undefined && value > 0 && value <= 50) found.add(value);
    }
  }
  return found;
}

/** The words a page uses when nothing was booked or the time is gone. */
export function saysNotBooked(text: string) {
  return /\b(?:no longer available|not available|unavailable|sold out|fully booked|already (?:been )?(?:taken|booked)|could(?:\s+not|n['’]t) (?:be )?(?:complete|book|confirm|process|reserve)|(?:booking|reservation|request) (?:has )?failed|something went wrong|try again|please select another|choose another time|slot (?:is )?gone)\b/iu.test(
    text
  );
}

/** A clock time's words for the person: "8:00 pm" from "20:00". */
export function clockWords(local: string) {
  const match = /T?(\d{2}):(\d{2})/u.exec(local);
  if (!match) return local;
  const hour = Number(match[1]);
  const minute = match[2] ?? "00";
  const half = hour >= 12 ? "pm" : "am";
  return `${String(hour % 12 === 0 ? 12 : hour % 12)}:${minute} ${half}`;
}

/** A local day's words for the person: "Fri 20 Nov". */
export function dayWords(local: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(local);
  if (!match) return local;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  })
    .format(at)
    .replace(",", "");
}
