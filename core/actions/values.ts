/**
 * What a forward or a photo's words say, read by code and never by a model (decision AC2): amounts
 * with their currency, the date something is due or happens, a UPI ID, a PayID or BPAY details, a
 * phone number, an email address and a link. Each value is read exactly as it is written, so a card
 * can show it and say where it came from, and a value nothing here can read is simply not on the card.
 * Pure.
 */
import { isPayeeAddress, readBpay, readPayId } from "../commerce/last-mile";
import { offsetMinutes } from "../turn/timezone/clock";
import { asciiDigits, numberPhrasesIn, rupeeMarksBefore } from "./numbers";
import type { NumberPhrase } from "./numbers";

export interface ReadAmount {
  /** In the currency's smallest unit: paise, cents. */
  readonly minor: number;
  readonly currency: "INR" | "AUD" | "USD" | "EUR" | "GBP";
  /** As it was written: "₹32,000". */
  readonly written: string;
  /**
   * The other reading of the same words, where they have two: "de do hazaar rupaye" is 1,000
   * given ("de do", then "hazaar") or 2,000 ("de", then "do hazaar"). A caller asks which.
   */
  readonly orMinor?: number | undefined;
}

export interface ReadDate {
  /** The day, on their clock. */
  readonly year: number;
  readonly month: number;
  readonly day: number;
  /** A time of day, where one was written with it, in minutes after midnight. */
  readonly minutes?: number | undefined;
  /** As it was written: "the 5th", "12 November". */
  readonly written: string;
}

export interface ReadValues {
  readonly amounts: readonly ReadAmount[];
  readonly dates: readonly ReadDate[];
  readonly upi: readonly string[];
  readonly payIds: readonly string[];
  readonly bpay?:
    | { readonly billerCode: string; readonly reference: string }
    | undefined;
  readonly phones: readonly string[];
  readonly emails: readonly string[];
  readonly links: readonly string[];
}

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

const monthOf = (word: string) => {
  const start = word.slice(0, 3).toLowerCase();
  const at = months.findIndex((month) => month === start);
  return at === -1 ? undefined : at + 1;
};

const currencies: readonly {
  readonly pattern: RegExp;
  readonly currency: ReadAmount["currency"];
}[] = [
  { pattern: /(?:₹|\brs\.?|\binr)\s?/iu, currency: "INR" },
  { pattern: /(?:\ba\$|\bau\$|\baud)\s?/iu, currency: "AUD" },
  { pattern: /(?:\bus\$|\busd|\$)\s?/iu, currency: "USD" },
  { pattern: /(?:€|\beur)\s?/iu, currency: "EUR" },
  { pattern: /(?:£|\bgbp)\s?/iu, currency: "GBP" },
];

const figure = String.raw`(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?\s?(k|lakh|l)?\b`;

function minorOf(
  whole: string,
  cents: string | undefined,
  scale: string | undefined
) {
  const units = Number(whole.replaceAll(",", ""));
  if (!Number.isFinite(units)) return undefined;
  const multiplier =
    scale === undefined ? 1 : scale.toLowerCase() === "k" ? 1000 : 100_000;
  const fraction = cents === undefined ? 0 : Number(cents.padEnd(2, "0"));
  const minor = Math.round((units * 100 + fraction) * multiplier);
  return minor > 0 && minor < 1e13 ? minor : undefined;
}

/** A currency's words after an amount, in any script it is written in. */
const currencyWordsAfter: readonly {
  readonly pattern: RegExp;
  readonly currency: ReadAmount["currency"];
}[] = [
  {
    pattern:
      /^\s?(?:rupees?|rupaye|rupay|rupaya|rupiya|rupaiya|rupaiye|rupiye|rs\.?|inr|\/-|रुपये|रुपए|रुपया|रुपयों|रुपैया|रु\.?)(?![\p{L}\p{M}])/iu,
    currency: "INR",
  },
  { pattern: /^\s?(?:dollars?|bucks)(?![\p{L}\p{M}])/iu, currency: "USD" },
  { pattern: /^\s?euros?(?![\p{L}\p{M}])/iu, currency: "EUR" },
  { pattern: /^\s?pounds?(?![\p{L}\p{M}])/iu, currency: "GBP" },
];

interface Placed extends ReadAmount {
  readonly start: number;
  readonly end: number;
}

/**
 * Amounts in words or with a scale word, in any script, with a rupee mark before or a currency's
 * word after: "दो हज़ार रुपए", "do hazaar rupaye", "2 hazar rupay", "dhai hazaar rupaye", "डेढ़ लाख
 * रुपये", "five thousand rupees", "2000 रुपये". A number with no currency word beside it is still
 * never an amount, so "do baje", "teen din" and "bhej do" are none.
 */
function amountsInWords(plain: string): readonly Placed[] {
  return numberPhrasesIn(plain).flatMap((phrase) => {
    const after = currencyWordsAfter
      .map(({ pattern, currency }) => ({
        currency,
        match: pattern.exec(plain.slice(phrase.end)),
      }))
      .find(({ match }) => match !== null);
    const before = rupeeMarksBefore.exec(plain.slice(0, phrase.start));
    if (!after?.match && !before) return [];
    if (phrase.minor <= 0 || phrase.minor >= 1e13) return [];
    const start = before ? before.index : phrase.start;
    const end = after?.match ? phrase.end + after.match[0].length : phrase.end;
    return [
      {
        minor: phrase.minor,
        currency: after?.match ? after.currency : "INR",
        written: plain.slice(start, end).trim(),
        orMinor: phrase.orMinor,
        start,
        end,
      },
    ];
  });
}

/**
 * Amounts with a currency on them: "₹32,000", "Rs. 2,340.00", "A$84.20", "32,000 rupees", "INR 1.2
 * lakh", and the same in any script's digits or in words (`amountsInWords`). A bare number is never
 * an amount: it could be a flat, a date or a code.
 */
export function amountsIn(
  text: string,
  marketCurrency?: ReadAmount["currency"]
): readonly ReadAmount[] {
  // Every script's digits read as ASCII; what was written is kept from the text as sent.
  const read = asciiDigits(text);
  const plain = read.text;
  const asWritten = (start: number, end: number) =>
    text.slice(read.from[start] ?? 0, read.from[end] ?? text.length).trim();
  const found: Placed[] = [];
  const seen = new Set<string>();
  for (const { pattern, currency } of currencies) {
    const before = new RegExp(`${pattern.source}${figure}`, "giu");
    for (const match of plain.matchAll(before)) {
      // "A$" and "AU$" are also "$": the longer reading wins.
      const at = match.index;
      if (
        currency === "USD" &&
        /a\$|au\$/iu.test(plain.slice(Math.max(0, at - 2), at + 1))
      ) {
        continue;
      }
      const minor = minorOf(match[1] ?? "", match[2], match[3]);
      if (minor === undefined) continue;
      const key = String(at);
      if (seen.has(key)) continue;
      seen.add(key);
      const end = at + match[0].length;
      found.push({
        minor,
        currency,
        written: asWritten(at, end),
        start: at,
        end,
      });
    }
  }
  const after = new RegExp(
    `${figure}\\s?(?:rupees|rupaye|rs\\.?|inr|/-)`,
    "giu"
  );
  for (const match of plain.matchAll(after)) {
    const minor = minorOf(match[1] ?? "", match[2], match[3]);
    if (minor === undefined) continue;
    const end = match.index + match[0].length;
    found.push({
      minor,
      currency: "INR",
      written: asWritten(match.index, end),
      start: match.index,
      end,
    });
  }
  // Words and scales: a longer reading of the same place wins ("₹5 hazaar" is 5,000, not 5), and
  // one that only repeats a figure already read adds nothing.
  for (const worded of amountsInWords(plain)) {
    const overlapping = found.findIndex(
      (other) => other.start < worded.end && worded.start < other.end
    );
    const placed = { ...worded, written: asWritten(worded.start, worded.end) };
    if (overlapping === -1) {
      found.push(placed);
      continue;
    }
    const other = found[overlapping];
    if (other && worded.end - worded.start > other.end - other.start) {
      found[overlapping] = placed;
    }
  }
  if (found.length === 0 && marketCurrency !== undefined) {
    // "Amount due: 2,340.00" on a bill in their own market's currency.
    const labelled = new RegExp(
      `(?:amount(?: due| payable)?|total(?: due)?|balance due|bill amount|pay)\\s*[:=-]?\\s*${figure}`,
      "giu"
    );
    for (const match of plain.matchAll(labelled)) {
      const minor = minorOf(match[1] ?? "", match[2], match[3]);
      if (minor !== undefined) {
        const end = match.index + match[0].length;
        found.push({
          minor,
          currency: marketCurrency,
          written: asWritten(match.index, end),
          start: match.index,
          end,
        });
      }
    }
  }
  return found.map((placed): ReadAmount => {
    const amount: ReadAmount = {
      minor: placed.minor,
      currency: placed.currency,
      written: placed.written,
    };
    return placed.orMinor === undefined
      ? amount
      : Object.assign(amount, { orMinor: placed.orMinor });
  });
}

/** The day an instant falls on, on a clock in this zone. */
export function dayIn(at: number, zone: string) {
  const { year, month, day } = todayIn(at, zone);
  return { year, month, day };
}

/** Their calendar's today, as a year, a month and a day. */
function todayIn(now: number, zone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? "";
  return {
    year: Number(part("year")),
    month: Number(part("month")),
    day: Number(part("day")),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
      part("weekday")
    ),
  };
}

const daysIn = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The day after `days` days, from a day. */
function addDays(
  day: { readonly year: number; readonly month: number; readonly day: number },
  days: number
) {
  const moved = new Date(Date.UTC(day.year, day.month - 1, day.day + days));
  return {
    year: moved.getUTCFullYear(),
    month: moved.getUTCMonth() + 1,
    day: moved.getUTCDate(),
  };
}

/** The next time this day of the month comes round, today included. */
function nextDayOfMonth(today: ReturnType<typeof todayIn>, dayOfMonth: number) {
  let { year, month } = today;
  if (dayOfMonth < today.day) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  if (dayOfMonth > daysIn(year, month)) return undefined;
  return { year, month, day: dayOfMonth };
}

/** The next time this month and day come round, today included. */
function nextDate(
  today: ReturnType<typeof todayIn>,
  month: number,
  day: number,
  year?: number
) {
  const chosen =
    year ??
    (month < today.month || (month === today.month && day < today.day)
      ? today.year + 1
      : today.year);
  if (day < 1 || day > daysIn(chosen, month)) return undefined;
  return { year: chosen, month, day };
}

const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** "7 pm", "7:30pm", "19:00", "7 baje". Minutes after midnight, or undefined. */
export function clockIn(text: string): number | undefined {
  const twelve = /\b(\d{1,2})(?::(\d{2}))?\s?(am|pm|a\.m\.|p\.m\.)/iu.exec(
    text
  );
  if (twelve) {
    const hour = Number(twelve[1]) % 12;
    const pm = /^p/iu.test(twelve[3] ?? "");
    const minutes = Number(twelve[2] ?? "0");
    if (hour <= 12 && minutes < 60)
      return (hour + (pm ? 12 : 0)) * 60 + minutes;
  }
  const day = /\b([01]?\d|2[0-3]):([0-5]\d)\b/u.exec(text);
  if (day) return Number(day[1]) * 60 + Number(day[2]);
  // Hindi and Hinglish: "7 baje", "shaam 7 baje" is the evening.
  const baje = /\b(\d{1,2})\s?baje\b/iu.exec(text);
  if (baje) {
    const hour = Number(baje[1]);
    if (hour >= 1 && hour <= 12) return onTheClock(hour, 0, text);
  }
  return bajeInWords(text)[0]?.minutes;
}

/**
 * An hour by "baje", in the afternoon or evening where the words say so ("shaam", "raat", "रात")
 * or, said bare, from 1 to 7; in the morning where they say that ("subah", "सुबह"), which before
 * read "subah 7 baje" as 7 in the evening (B3X9). Minutes after midnight.
 */
function onTheClock(hour: number, minutes: number, text: string) {
  const morning = /(?<![\p{L}\p{M}])(?:subah|subha|सुबह)(?![\p{L}\p{M}])/iu.test(
    text
  );
  const evening =
    !morning &&
    (/(?<![\p{L}\p{M}])(?:shaam|sham|raat|शाम|रात)(?![\p{L}\p{M}])/iu.test(
      text
    ) ||
      (hour >= 1 && hour <= 7));
  return ((hour % 12) + (evening ? 12 : 0)) * 60 + minutes;
}

/**
 * Times by "baje" with the hour in words, in either script: "रात नौ बजे", "saade chaar baje",
 * "sava das baje", "पौने तीन बजे" (B3X9; `numberPhrasesIn` reads the words and their quarters).
 */
function bajeInWords(text: string) {
  const found: {
    readonly at: number;
    readonly end: number;
    readonly minutes: number;
  }[] = [];
  const phrases = numberPhrasesIn(text);
  for (const match of text.matchAll(
    /(?<![\p{L}\p{M}])(?:baje|बजे)(?![\p{L}\p{M}])/giu
  )) {
    const before = text.slice(0, match.index).replace(/\s+$/u, "");
    const phrase = phrases.find(
      (candidate) =>
        candidate.end === before.length && candidate.words && !candidate.scaled
    );
    if (!phrase) continue;
    const hours = phrase.minor / 100;
    const hour = Math.floor(hours);
    const minutes = Math.round((hours - hour) * 60);
    if (hour < 1 || hour > 12 || minutes % 15 !== 0) continue;
    found.push({
      at: phrase.start,
      end: match.index + match[0].length,
      minutes: onTheClock(hour, minutes, text),
    });
  }
  return found;
}

const monthWords =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

/**
 * "The day after tomorrow" holds "tomorrow", so it is read first, or it reads a day early. Each
 * word stands on its own in any script: `\b` does not see Devanagari's vowel signs as letters.
 */
const dayWords = [
  [
    /(?<![\p{L}\p{M}])(?:day after tomorrow|parso|parson|परसों|परसो)(?![\p{L}\p{M}])/iu,
    2,
    "the day after tomorrow",
  ],
  [
    /(?<![\p{L}\p{M}])(?:tomorrow|tmrw|kal|कल)(?![\p{L}\p{M}])/iu,
    1,
    "tomorrow",
  ],
  [/(?<![\p{L}\p{M}])(?:today|tonight|aaj|आज)(?![\p{L}\p{M}])/iu, 0, "today"],
] as const;

/** What joins two days into a stretch: "from Monday until Thursday", "Monday se Thursday tak". */
const stretchJoin = /(?:until|till|til|to|through|thru|se|से|-|–)\s*$/iu;

/**
 * The days of the week in Hindi, Sunday first, in Latin letters and in Devanagari: whole names only,
 * since "mangal", "budh", "shukra" and "shani" alone are also planets and names (B3X9; the names
 * `when-said.ts` reads).
 */
const hindiWeekdays: readonly (readonly string[])[] = [
  ["ravivar", "raviwar", "itwar", "itvaar", "itvar", "रविवार", "इतवार"],
  ["somvar", "somwar", "somvaar", "सोमवार"],
  ["mangalvar", "mangalwar", "mangalvaar", "मंगलवार"],
  ["budhvar", "budhwar", "budhvaar", "बुधवार"],
  [
    "guruvar",
    "guruwar",
    "guruvaar",
    "brihaspativar",
    "गुरुवार",
    "बृहस्पतिवार",
    "वीरवार",
  ],
  ["shukravar", "shukrawar", "shukravaar", "शुक्रवार"],
  ["shanivar", "shaniwar", "shanivaar", "शनिवार"],
];

/** A weekday's number, Sunday 0, from an English name or its start, or a Hindi name. */
function weekdayOf(word: string) {
  const lower = word.toLowerCase();
  const english = weekdays.findIndex(
    (weekday) => weekday === lower.slice(0, 3)
  );
  if (/^(?:sun|mon|tue|wed|thu|fri|sat)/u.test(lower) && english !== -1) {
    return english;
  }
  return hindiWeekdays.findIndex((names) => names.includes(lower));
}

/** The months in Devanagari, January first, as Hindi writes them (B3X9). */
const hindiMonths: readonly (readonly string[])[] = [
  ["जनवरी"],
  ["फ़रवरी", "फरवरी"],
  ["मार्च"],
  ["अप्रैल"],
  ["मई"],
  ["जून"],
  ["जुलाई"],
  ["अगस्त"],
  ["सितंबर", "सितम्बर"],
  ["अक्टूबर", "अक्तूबर"],
  ["नवंबर", "नवम्बर"],
  ["दिसंबर", "दिसम्बर"],
];

/** A word standing alone, in any script: `\b` does not see Devanagari's vowel signs as letters. */
const alone = (alternatives: string) =>
  `(?<![\\p{L}\\p{M}\\p{N}_])(?:${alternatives})(?![\\p{L}\\p{M}\\p{N}_])`;

/** "the 25th" said in Hindi: "25 tarikh", "25 तारीख", "pachees tareekh". */
const tarikhWords = "tarikh|tareekh|tarik|तारीख़|तारीख|तारिख";

/** A day of the month written in words, read by `numberPhrasesIn`: 1 to 31, and no scale word. */
function dayNumberIn(phrases: readonly NumberPhrase[], end: number) {
  const phrase = phrases.find(
    (candidate) => candidate.end === end && candidate.words
  );
  if (!phrase || phrase.scaled || phrase.minor % 100 !== 0) return undefined;
  const day = phrase.minor / 100;
  return day >= 1 && day <= 31 ? { day, start: phrase.start } : undefined;
}

/** Every time of day in the words, in the order written, in minutes after midnight. */
function clocksIn(text: string): readonly number[] {
  const plain = asciiDigits(text).text;
  const found: {
    readonly at: number;
    readonly end: number;
    readonly minutes: number;
  }[] = [];
  const free = (at: number, end: number) =>
    found.every((other) => end <= other.at || at >= other.end);
  for (const match of plain.matchAll(
    /\b(\d{1,2})(?::(\d{2}))?\s?(am|pm|a\.m\.?|p\.m\.?)(?![\p{L}])/giu
  )) {
    const hour = Number(match[1]);
    const minutes = Number(match[2] ?? "0");
    if (hour < 1 || hour > 12 || minutes > 59) continue;
    const pm = /^p/iu.test(match[3] ?? "");
    found.push({
      at: match.index,
      end: match.index + match[0].length,
      minutes: ((hour % 12) + (pm ? 12 : 0)) * 60 + minutes,
    });
  }
  for (const match of plain.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/gu)) {
    const end = match.index + match[0].length;
    if (!free(match.index, end)) continue;
    found.push({
      at: match.index,
      end,
      minutes: Number(match[1]) * 60 + Number(match[2]),
    });
  }
  for (const match of plain.matchAll(/\b(\d{1,2})\s?baje\b/giu)) {
    const end = match.index + match[0].length;
    const minutes = clockIn(match[0]);
    if (minutes === undefined || !free(match.index, end)) continue;
    found.push({ at: match.index, end, minutes });
  }
  for (const worded of bajeInWords(plain)) {
    if (free(worded.at, worded.end)) found.push(worded);
  }
  return found.toSorted((a, b) => a.at - b.at).map(({ minutes }) => minutes);
}

/**
 * Whether a date that shows no order of its own (03/04) reads day first in this market: everywhere
 * but a US market, a state's own included (`us-ny`, `us-ca`, `us-co`), as the money desk reads
 * (SD1, B3Y2). With no market known, day first. It lives here, beside `datesIn`, and not beside
 * `isUsMarket` in `core/memory/moments.ts`, which is EQ state that money and documents must not
 * read (EQ18); `tests/agent/day-order.test.ts` holds the two to the same markets.
 */
export function readsDayFirst(market: string | undefined) {
  return market === undefined || !(market === "us" || market.startsWith("us-"));
}

/** "Next" before a weekday, in English and in Hindi: "next Friday", "agle somvar", "अगले सोमवार". */
const nextWords: ReadonlySet<string> = new Set(["next", "agle", "अगले"]);

/** A weekday by name, English or Hindi, with "next" or "this" before it in either language. */
const weekdayPattern = () =>
  new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])(?:(next|this|agle|अगले|is|इस)\\s)?((?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?|${hindiWeekdays.flat().join("|")})(?![\\p{L}\\p{M}\\p{N}_])`,
    "giu"
  );

/**
 * Days as Hindi writes them (B3X9): a month by its Devanagari name, with the day in digits or in
 * words ("5 दिसंबर", "दिसंबर 5", "छब्बीस जनवरी"), and a day of the month by तारीख, in digits or in
 * words ("25 तारीख", "25 tarikh tak", "पंद्रह तारीख"). Each is given to `found` as it was written.
 */
function hindiDates(
  text: string,
  found: (
    day: {
      readonly day: number;
      readonly month?: number | undefined;
      readonly year?: number | undefined;
    },
    written: string
  ) => void
) {
  const devanagariMonths = hindiMonths.flat().join("|");
  const monthOfHindi = (word: string) =>
    hindiMonths.findIndex((names) => names.includes(word)) + 1;
  const tarikh = `(?:(?:${tarikhWords})\\s?)?`;
  // Read once, and only where a month or तारीख is there to need them.
  let phrases: readonly NumberPhrase[] | undefined;
  // The day in digits, before or after the month.
  for (const match of text.matchAll(
    new RegExp(
      `${alone("(\\d{1,2})")}\\s?${tarikh}(${devanagariMonths})(?![\\p{L}\\p{M}])(?:,?\\s?(\\d{4}))?`,
      "giu"
    )
  )) {
    found(
      {
        day: Number(match[1]),
        month: monthOfHindi(match[2] ?? ""),
        year: match[3] === undefined ? undefined : Number(match[3]),
      },
      match[0]
    );
  }
  for (const match of text.matchAll(
    new RegExp(
      `(?<![\\p{L}\\p{M}])(${devanagariMonths})\\s?(\\d{1,2})(?![\\p{N}])(?:,?\\s?(\\d{4}))?`,
      "giu"
    )
  )) {
    found(
      {
        day: Number(match[2]),
        month: monthOfHindi(match[1] ?? ""),
        year: match[3] === undefined ? undefined : Number(match[3]),
      },
      match[0]
    );
  }
  // The day in words, before the month or before तारीख.
  for (const match of text.matchAll(
    new RegExp(
      `(?<![\\p{L}\\p{M}])(?:(?:${tarikhWords})\\s?)?(${devanagariMonths})(?![\\p{L}\\p{M}])|(?<![\\p{L}\\p{M}])(?:${tarikhWords})(?![\\p{L}\\p{M}])`,
      "giu"
    )
  )) {
    const before = text.slice(0, match.index).replace(/\s+$/u, "");
    phrases ??= numberPhrasesIn(text);
    const words = dayNumberIn(phrases, before.length);
    if (!words) continue;
    const month = match[1] === undefined ? undefined : monthOfHindi(match[1]);
    // A month after तारीख is read with the month, on its own pass.
    if (
      month === undefined &&
      new RegExp(`^\\s?(?:${devanagariMonths})(?![\\p{L}\\p{M}])`, "iu").test(
        text.slice(match.index + match[0].length)
      )
    ) {
      continue;
    }
    found(
      { day: words.day, month },
      text.slice(words.start, match.index + match[0].length)
    );
  }
  // The day in digits before तारीख, with no month after it: the next time that day comes round.
  for (const match of text.matchAll(
    new RegExp(
      `${alone("(\\d{1,2})")}\\s?(?:${tarikhWords})(?![\\p{L}\\p{M}])(?!\\s?(?:${devanagariMonths}))`,
      "giu"
    )
  )) {
    found({ day: Number(match[1]) }, match[0]);
  }
}

/**
 * Dates as people write them in a message: "the 5th", "on 5th", "5 December", "Dec 5", "12/11"
 * (day first, except in the US), "tomorrow", "kal", "परसों", "Friday", "Friday 27th", and in Hindi
 * a weekday ("somvar", "सोमवार"), a month ("5 दिसंबर") or a day by तारीख ("25 tarikh"). Each
 * resolves to the next time it comes round on their clock, and a weekday after another, joined as
 * a stretch ("from Monday until Thursday"), to the first one on or after it.
 */
export function datesIn(
  sent: string,
  now: number,
  zone: string,
  dayFirst = true
): readonly ReadDate[] {
  // Every script's digits read as ASCII: "१२/११" is "12/11".
  const text = asciiDigits(sent).text;
  const today = todayIn(now, zone);
  const found: ReadDate[] = [];
  const time = clockIn(text);
  const push = (
    day:
      | { readonly year: number; readonly month: number; readonly day: number }
      | undefined,
    written: string
  ) => {
    if (day) found.push({ ...day, minutes: time, written: written.trim() });
  };
  for (const match of text.matchAll(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s(?:of\s)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b,?\s?(\d{4})?/giu
  )) {
    const month = monthOf(match[2] ?? "");
    if (month === undefined) continue;
    push(
      nextDate(
        today,
        month,
        Number(match[1]),
        match[3] ? Number(match[3]) : undefined
      ),
      match[0]
    );
  }
  for (const match of text.matchAll(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s(\d{1,2})(?:st|nd|rd|th)?\b,?\s?(\d{4})?/giu
  )) {
    const month = monthOf(match[1] ?? "");
    if (month === undefined) continue;
    push(
      nextDate(
        today,
        month,
        Number(match[2]),
        match[3] ? Number(match[3]) : undefined
      ),
      match[0]
    );
  }
  // A slash, or a dash with a year after it: "7.30" is a time and "4.5" a rating, never a date.
  for (const match of text.matchAll(
    /\b(\d{1,2})(?:\/(\d{1,2})(?:\/(\d{2,4}))?|-(\d{1,2})-(\d{2,4}))\b/gu
  )) {
    const first = Number(match[1]);
    const second = Number(match[2] ?? match[4]);
    const [day, month] = dayFirst ? [first, second] : [second, first];
    if (month < 1 || month > 12) continue;
    const rawYear = match[3] ?? match[5];
    const year =
      rawYear === undefined
        ? undefined
        : rawYear.length === 2
          ? 2000 + Number(rawYear)
          : Number(rawYear);
    push(nextDate(today, month, day, year), match[0]);
  }
  hindiDates(text, (day, written) => {
    push(
      day.month === undefined
        ? nextDayOfMonth(today, day.day)
        : nextDate(today, day.month, day.day, day.year),
      written
    );
  });
  if (found.length === 0) {
    // "the 5th", "on 5th", "by the 5th": a day of the month with nothing else.
    for (const match of text.matchAll(
      /\b(?:on|by|before|due|the)\s(?:the\s)?(\d{1,2})(st|nd|rd|th)\b/giu
    )) {
      push(nextDayOfMonth(today, Number(match[1])), match[0]);
    }
  }
  const spoken = dayWords.find(([pattern]) => pattern.test(text));
  if (spoken) push(addDays(today, spoken[1]), spoken[2]);
  // A weekday that names its date ("Friday 27th", "Fri the 27th", "Friday 27 Nov") only describes
  // it: the date is the day meant, read here or with its month above (MF11's "Friday 27th").
  const namedDays = new Map<number, ReturnType<typeof nextDayOfMonth>>();
  for (const match of text.matchAll(
    /\b(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?,?\s(?:the\s)?(\d{1,2})(st|nd|rd|th)?\b/giu
  )) {
    const rest = text.slice(match.index + match[0].length);
    const withMonth = new RegExp(`^,?\\s?(?:of\\s)?(?:${monthWords})\\b`, "iu");
    if (withMonth.test(rest)) {
      namedDays.set(match.index, undefined);
      continue;
    }
    if (match[2] === undefined) continue;
    const day = nextDayOfMonth(today, Number(match[1]));
    namedDays.set(match.index, day);
    push(day, match[0]);
  }
  let earlier:
    | {
        readonly day: {
          readonly year: number;
          readonly month: number;
          readonly day: number;
        };
        readonly weekday: number;
      }
    | undefined;
  for (const match of text.matchAll(weekdayPattern())) {
    const target = weekdayOf(match[2] ?? "");
    if (target === -1 || today.weekday === -1) continue;
    if (namedDays.has(match.index)) {
      const day = namedDays.get(match.index);
      earlier = day === undefined ? undefined : { day, weekday: target };
      continue;
    }
    // The end of a stretch from an earlier weekday is the first such day on or after it.
    const before = text.slice(Math.max(0, match.index - 12), match.index);
    if (earlier && match[1] === undefined && stretchJoin.test(before)) {
      const ahead = (target - earlier.weekday + 7) % 7 || 7;
      const day = addDays(earlier.day, ahead);
      push(day, match[0]);
      earlier = { day, weekday: target };
      continue;
    }
    let ahead = (target - today.weekday + 7) % 7;
    if (nextWords.has(match[1]?.toLowerCase() ?? "") && ahead === 0) ahead = 7;
    const day = addDays(today, ahead);
    push(day, match[0]);
    earlier = { day, weekday: target };
  }
  // Each day once, in the order written.
  const seen = new Set<string>();
  return found.filter((date) => {
    const key = `${String(date.year)}-${String(date.month)}-${String(date.day)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * What a sentence says in figures: its amounts, its days and its times of day, each as a key that
 * reads the same however it was written ("₹5,000", "5000 rupees" and "five thousand rupees" are
 * one; so are "3 pm", "3:00 pm" and "15:00"). Days are read against one fixed day, so "tomorrow"
 * is the same day on both sides of a comparison.
 */
function figuresIn(text: string) {
  const fixedDay = Date.UTC(2026, 0, 7, 12);
  return {
    amounts: amountsIn(text).map(
      (amount) => `${amount.currency}:${String(amount.minor)}`
    ),
    days: datesIn(text, fixedDay, "UTC").map(
      (day) => `${String(day.year)}-${String(day.month)}-${String(day.day)}`
    ),
    times: clocksIn(text).map(String),
  };
}

function sameCounts(left: readonly string[], right: readonly string[]) {
  if (left.length !== right.length) return false;
  const pool = new Map<string, number>();
  for (const key of left) pool.set(key, (pool.get(key) ?? 0) + 1);
  return right.every((key) => {
    const remaining = pool.get(key) ?? 0;
    pool.set(key, remaining - 1);
    return remaining > 0;
  });
}

/**
 * Whether two sentences say the same figures: of each kind both read (amounts, days, times of
 * day), every one of one in the other, as many times (MM-NUMBERS-DAYS, the figure check). The
 * verbatim check leaves every figure out of the words it counts, so "Pay 5000 rupees on the 12th
 * at 3 pm" heard as "Pay 50000 rupees on the 21st at 9 pm" passed it; it does not pass this.
 * Writing alone never differs here: grouping, a symbol or a word for the currency, number words,
 * "3 pm" or "15:00", and either script's digits read the same. A kind only one side reads is not
 * held against it: "9:30" heard as "nine thirty" is a time the transcriber wrote in words, and the
 * word check has the say there.
 */
export function figuresAgree(intended: string, heard: string) {
  const meant = figuresIn(intended);
  const got = figuresIn(heard);
  const kinds = ["amounts", "days", "times"] as const;
  return kinds.every(
    (kind) =>
      meant[kind].length === 0 ||
      got[kind].length === 0 ||
      sameCounts(meant[kind], got[kind])
  );
}

/** The moment a day and a time of day are, on a clock in this zone. */
export function instantOf(
  day: { readonly year: number; readonly month: number; readonly day: number },
  minutes: number,
  zone: string
) {
  const asIfUtc = Date.UTC(
    day.year,
    day.month - 1,
    day.day,
    Math.floor(minutes / 60),
    minutes % 60
  );
  // Twice, so a day the clocks change on lands on the right side of it.
  const first = asIfUtc - offsetMinutes(asIfUtc, zone) * 60_000;
  return asIfUtc - offsetMinutes(first, zone) * 60_000;
}

/** Every value of these kinds in the words, each read as it was written. */
export function valuesIn(
  text: string,
  options: {
    readonly now: number;
    readonly zone: string;
    readonly dayFirst?: boolean | undefined;
    readonly currency?: ReadAmount["currency"] | undefined;
  }
): ReadValues {
  const upi = [
    ...new Set(
      (
        text.match(
          /\b[A-Za-z0-9][A-Za-z0-9._-]{1,63}@[A-Za-z][A-Za-z0-9]{1,63}\b(?!\.[a-z])/gu
        ) ?? []
      ).filter((address) => isPayeeAddress(address) && !address.includes(".."))
    ),
  ];
  const emails = [
    ...new Set(
      text.match(
        /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}\b/gu
      ) ?? []
    ),
  ];
  const payIds = [
    ...new Set(
      [
        ...text.matchAll(/payid\s*[:-]?\s*(\S+@\S+|[+0-9][0-9 ]{8,14})/giu),
      ].flatMap((match) => {
        const read = readPayId(match[1] ?? "");
        return read ? [read.id] : [];
      })
    ),
  ];
  const biller = /biller\s*code\s*[:-]?\s*(\d[\d ]{2,12})/iu.exec(text)?.[1];
  const reference =
    /\b(?:ref(?:erence)?|crn)\s*(?:no\.?|number)?\s*[:-]?\s*(\d[\d ]{1,24})/iu.exec(
      text
    )?.[1];
  const bpay =
    biller !== undefined && reference !== undefined
      ? readBpay(biller, reference)
      : undefined;
  const phones = [
    ...new Set(
      (text.match(/(?<![\w@])\+?\d[\d\s-]{8,15}\d(?![\w@])/gu) ?? [])
        // A date written with dashes is no number to call.
        .filter((raw) => !/^\d{4}-\d{1,2}-\d{1,2}$/u.test(raw.trim()))
        .map((raw) => raw.replaceAll(/[\s-]/gu, ""))
        .filter((digits) => /^\+?\d{10,15}$/u.test(digits))
    ),
  ];
  const links = [
    ...new Set(text.match(/https?:\/\/[^\s<>"'`)\]]+/giu) ?? []),
  ].map((link) => link.replace(/[.,;:!?]+$/u, ""));
  return {
    amounts: amountsIn(text, options.currency),
    dates: datesIn(text, options.now, options.zone, options.dayFirst ?? true),
    upi,
    payIds,
    bpay,
    phones,
    emails: emails.filter((address) => !upi.includes(address)),
    links,
  };
}
