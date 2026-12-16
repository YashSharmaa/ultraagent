/**
 * Whether a time a model wrote is one they named. A model turns "kal subah 8 baje" into an instant
 * and nothing records how, so this reads what they typed for what could have led to that instant:
 * a day, an hour, a part of the day, or a stretch from now. A day they named and did not give a
 * time for leaves the hour to the model, which is how a reminder gets a sensible one. Anything
 * else is not theirs, and what they are then asked shows the time resolved. Pure. It reads several
 * languages and is sure of none of them, so a miss costs a question. See docs/architecture.md
 * section 8.
 */
import { z } from "zod";
import { asItReads, digitValue } from "./card-guard";

const minuteMs = 60_000;
const dayMinutes = 24 * 60;
const dayMs = dayMinutes * minuteMs;
/** How far off "at 8" can reach, when it says nothing about the day. */
const nextOccurrenceMs = 36 * 60 * minuteMs;
/** A turn takes time, so "in 20 minutes" is an instant give or take this. */
const stretchSlackMs = 10 * minuteMs;

export type When =
  | {
      readonly kind: "once";
      readonly at: number;
      /** As its own clock reads it, in the offset it was written with. */
      readonly year: number;
      readonly month: number;
      readonly day: number;
      readonly weekday: number;
      readonly minutes: number | undefined;
      readonly offsetMinutes: number;
    }
  | {
      readonly kind: "repeat";
      readonly every: "day" | "weekdays" | "week";
      readonly weekday: number | undefined;
      readonly minutes: number;
    }
  | { readonly kind: "interval"; readonly everyMinutes: number };

type Once = Extract<When, { kind: "once" }>;

const isoInstant =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})(?:[T ](?<hour>\d{2}):(?<minute>\d{2})(?::\d{2}(?:\.\d+)?)?)?(?<zone>Z|[+-]\d{2}:?\d{2})?$/u;

function offsetOf(zone: string | undefined) {
  if (zone === undefined || zone === "Z") return 0;
  const digits = zone.replaceAll(/\D/gu, "");
  const size = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2));
  return zone.startsWith("-") ? -size : size;
}

function readInstant(text: string): When | undefined {
  const parts = isoInstant.exec(text.trim())?.groups;
  if (!parts) return undefined;
  const [year, month, day] = [
    Number(parts.year),
    Number(parts.month),
    Number(parts.day),
  ];
  const minutes =
    parts.hour === undefined
      ? undefined
      : Number(parts.hour) * 60 + Number(parts.minute);
  const offsetMinutes = offsetOf(parts.zone);
  const wall = Date.UTC(year, month - 1, day);
  return {
    kind: "once",
    at: wall + ((minutes ?? 0) - offsetMinutes) * minuteMs,
    year,
    month,
    day,
    weekday: new Date(wall).getUTCDay(),
    minutes,
    offsetMinutes,
  };
}

function clockMinutes(text: string) {
  const [hour, minute] = text.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

/**
 * The same instant as it reads on their clock, which is what they named and what they should be
 * shown. A model can write a time in any offset it likes, so what it wrote says nothing.
 */
export function whenOnTheirClock(when: When, zone: string | undefined) {
  if (when.kind !== "once" || zone === undefined) return when;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      timeZone: zone,
      year: "numeric",
    }).formatToParts(when.at);
  } catch {
    return when;
  }
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value);
  const [year, month, day] = [part("year"), part("month"), part("day")];
  const wall = Date.UTC(year, month - 1, day);
  const minutes = part("hour") * 60 + part("minute");
  return {
    ...when,
    year,
    month,
    day,
    weekday: new Date(wall).getUTCDay(),
    minutes: when.minutes === undefined ? undefined : minutes,
    offsetMinutes: Math.round(
      (wall + minutes * minuteMs - Math.floor(when.at / minuteMs) * minuteMs) /
        minuteMs
    ),
  };
}

/** A time as a tool's arguments hold one: an instant, a repeat, or a stretch between runs. */
export const writtenTimeSchema = z.union([
  z.string(),
  z.looseObject({
    at: z.string().optional(),
    everyMinutes: z.number().optional(),
    frequency: z.string().optional(),
    localTime: z.string().optional(),
    weekday: z.number().optional(),
  }),
]);

function everyOf(frequency: string | undefined) {
  if (frequency === "daily") return "day";
  return frequency === "weekdays" ? "weekdays" : "week";
}

/** What a written time says, once it is known to be one. */
export function readWhen(
  written: z.infer<typeof writtenTimeSchema>
): When | undefined {
  const instant = z.string().safeParse(written);
  if (instant.success) return readInstant(instant.data);
  const fields = writtenTimeSchema.options[1].safeParse(written);
  if (!fields.success) return undefined;
  const { at, everyMinutes, frequency, localTime, weekday } = fields.data;
  if (at !== undefined) return readInstant(at);
  if (everyMinutes !== undefined) return { kind: "interval", everyMinutes };
  if (localTime === undefined) return undefined;
  return {
    kind: "repeat",
    every: everyOf(frequency),
    weekday,
    minutes: clockMinutes(localTime),
  };
}

// The words for a day ---------------------------------------------------------------

/** Matches as a whole word in any script, which `\b` does not. */
function asWord(alternatives: string) {
  return new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{M}\\p{N}])`,
    "iu"
  );
}

/** Sunday first: English, romanised Hindi, Hindi, Spanish, Portuguese, Turkish, German, French, Indonesian. */
const weekdayWords: readonly string[] = [
  "sun|sunday|ravivar|raviwar|itwar|itvaar|itvar|रविवार|domingo|pazar|sonntag|dimanche|minggu",
  "mon|monday|somvar|somwar|सोमवार|lunes|segunda|segunda-feira|pazartesi|montag|lundi|senin",
  "tue|tues|tuesday|mangal|mangalvar|mangalwar|मंगलवार|martes|terça|terça-feira|salı|dienstag|mardi|selasa",
  "wed|wednesday|budh|budhvar|budhwar|बुधवार|miércoles|quarta|quarta-feira|çarşamba|mittwoch|mercredi|rabu",
  "thu|thur|thurs|thursday|guruvar|guruwar|brihaspativar|गुरुवार|jueves|quinta|quinta-feira|perşembe|donnerstag|jeudi|kamis",
  "fri|friday|shukra|shukravar|shukrawar|शुक्रवार|viernes|sexta|sexta-feira|cuma|freitag|vendredi|jumat",
  "sat|saturday|shani|shanivar|shaniwar|शनिवार|sábado|cumartesi|samstag|samedi|sabtu",
];

/** January first, in the same languages. */
const monthWords: readonly string[] = [
  "jan|january|जनवरी|enero|janeiro|ocak|januar|janvier|januari",
  "feb|february|फ़रवरी|फरवरी|febrero|fevereiro|şubat|februar|février|februari",
  "mar|march|मार्च|marzo|março|mart|märz|mars|maret",
  "apr|april|अप्रैल|abril|nisan|avril",
  "may|मई|mayo|maio|mayıs|mai|mei",
  "jun|june|जून|junio|junho|haziran|juni|juin",
  "jul|july|जुलाई|julio|julho|temmuz|juli|juillet",
  "aug|august|अगस्त|agosto|ağustos|août|agustus",
  "sep|sept|september|सितंबर|सितम्बर|septiembre|setembro|eylül|septembre",
  "oct|october|अक्टूबर|अक्तूबर|octubre|outubro|ekim|oktober|octobre",
  "nov|november|नवंबर|नवम्बर|noviembre|novembro|kasım|novembre",
  "dec|december|दिसंबर|दिसम्बर|diciembre|dezembro|aralık|dezember|décembre|desember",
];

const monthAlternatives = () => monthWords.join("|");

function monthNumberOf(name: string) {
  const word = name.toLowerCase();
  return monthWords.findIndex((names) => names.split("|").includes(word)) + 1;
}

/** A month or a day of the week, in any of the ways this reads one. It names nobody. */
export function isCalendarWord(word: string) {
  const lower = word.toLowerCase();
  return [...weekdayWords, ...monthWords].some((names) =>
    names.split("|").includes(lower)
  );
}

const relativeDays: readonly (readonly [string, number])[] = [
  [
    "today|tonight|aaj|आज|hoy|esta noche|hoje|bugün|bugun|heute|aujourd'hui|ce soir|hari ini",
    0,
  ],
  [
    "tomorrow|tmrw|tmr|tomo|kal|कल|mañana|manana|amanhã|amanha|yarın|yarin|morgen|demain|besok",
    1,
  ],
  [
    "day after tomorrow|day after|parso|parson|परसों|pasado mañana|depois de amanhã|öbür gün|übermorgen|après-demain",
    2,
  ],
];

/** Words that cover a run of days, from and to, counted from today. */
const daysOfRange: readonly (readonly [string, number, number])[] = [
  ["next week|agle hafte|अगले हफ्ते|próxima semana|gelecek hafta", 3, 14],
  ["this week|is hafte|इस हफ्ते|esta semana|bu hafta", 0, 7],
  ["next month|agle mahine|अगले महीने|próximo mes|próximo mês", 15, 45],
];

/** The minutes a part of the day covers, past midnight where it goes that far. */
const partsOfDay: readonly (readonly [string, number, number])[] = [
  [
    "morning|mornings|morn|mrng|subah|सुबह|mañana|manhã|manha|sabah|morgens|matin",
    4 * 60,
    12 * 60,
  ],
  ["breakfast|nashta|नाश्ता", 5 * 60, 11 * 60],
  ["noon|midday|lunch|dopahar|दोपहर|öğle", 11 * 60, 15 * 60],
  [
    "afternoon|afternoons|tarde|öğleden sonra|nachmittags|après-midi",
    12 * 60,
    18 * 60,
  ],
  [
    // "eve" only after a day ("tmrw eve", "friday eve"): alone it is a name as often ("call Eve
    // at 7"), and a name read as the evening sent the model a time they never said (KG10).
    "evening|evenings|(?:this|today|tmrw|tomorrow|kal|aaj|the|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\\s+eve|shaam|sham|शाम|tarde|akşam|aksam|abends|soir",
    16 * 60,
    22 * 60,
  ],
  ["dinner|raat ka khana", 18 * 60, 23 * 60],
  [
    "night|nights|nite|nites|tonight|raat|रात|noche|noite|gece|nachts|nuit",
    19 * 60,
    29 * 60,
  ],
  ["midnight|aadhi raat", 23 * 60, 25 * 60],
];

// The words for an hour -------------------------------------------------------------

/** A clock time as written: an hour, its minutes, and which half of the day if it said. */
const clockTime = () =>
  /(?<![\p{L}\p{N}.:])(?<hour>\d{1,2})(?!\d)(?:(?::|\.(?=\d{2}\s*(?:[ap]\.?m|baje|बजे)))(?<minute>\d{2})(?!\d))?\s*(?<half>[ap]\.?m\.?(?![\p{L}]))?/giu;
const clockMarkAfter =
  /^\s*(?:baje|bje|बजे|o'?clock|uhr|hs?(?![\p{L}])|saat(?![\p{L}]))/iu;
const clockMarkBefore =
  /(?:(?<![\p{L}])(?:at|@|by|till|until|around|a las|às|as|um|saat|à|vers)\s*)$/iu;

/**
 * A clock time in four figures, as a 24-hour clock writes it ("0530", "1730"), counted only beside
 * a word that makes it one ("at 0530", "0530 hrs", "1730 baje"), so "1500 rupees" or "in 2026" is
 * no time (EVA9).
 */
const fourFigureClock = () =>
  /(?<![\p{L}\p{N}.:])(?<hour>[01]\d|2[0-3])(?<minute>[0-5]\d)(?!\d)/gu;
const fourFigureMarkAfter = /^\s*(?:hrs?|hours|baje|bje|बजे)(?![\p{L}])/iu;

interface ClockTime {
  readonly hour: number;
  readonly minute: number;
  /** Whether it said which half of the day. */
  readonly settled: boolean;
  /** Written so that it can only be a time, and not just a number in a sentence. */
  readonly surely: boolean;
}

function clockTimes(text: string): readonly ClockTime[] {
  const found: ClockTime[] = [];
  for (const match of text.matchAll(clockTime())) {
    const { hour: hourText, minute, half } = match.groups ?? {};
    let hour = Number(hourText);
    const minutes = minute === undefined ? 0 : Number(minute);
    const wrongHalf = half !== undefined && (hour > 12 || hour === 0);
    if (hour <= 24 && minutes <= 59 && !wrongHalf) {
      const settled = half !== undefined || hour > 12;
      if (half !== undefined) {
        const afternoon = half.toLowerCase().startsWith("p");
        hour = (hour % 12) + (afternoon ? 12 : 0);
      }
      const after = text.slice(match.index + match[0].length, match.index + 40);
      const before = text.slice(Math.max(0, match.index - 12), match.index);
      found.push({
        hour: hour % 24,
        minute: minutes,
        settled,
        surely:
          minute !== undefined ||
          half !== undefined ||
          clockMarkAfter.test(after) ||
          clockMarkBefore.test(before),
      });
    }
  }
  for (const match of text.matchAll(fourFigureClock())) {
    const after = text.slice(match.index + match[0].length, match.index + 12);
    const before = text.slice(Math.max(0, match.index - 12), match.index);
    if (clockMarkBefore.test(before) || fourFigureMarkAfter.test(after)) {
      found.push({
        hour: Number(match.groups?.hour),
        minute: Number(match.groups?.minute),
        settled: true,
        surely: true,
      });
    }
  }
  return found;
}

const hindiHours: ReadonlyMap<string, number> = new Map([
  ["ek", 1],
  ["do", 2],
  ["teen", 3],
  ["char", 4],
  ["chaar", 4],
  ["paanch", 5],
  ["panch", 5],
  ["chhe", 6],
  ["che", 6],
  ["saat", 7],
  ["aath", 8],
  ["nau", 9],
  ["das", 10],
  ["gyarah", 11],
  ["barah", 12],
]);

function surelyAt(hour: number, minute: number): ClockTime {
  return {
    hour: ((hour % 24) + 24) % 24,
    minute,
    settled: false,
    surely: true,
  };
}

/** Hours said in words a digit reader does not know, and the fractions people say them with. */
function hoursInWords(text: string): readonly ClockTime[] {
  const found: ClockTime[] = [];
  for (const { groups } of text.matchAll(
    /(?<![\p{L}])(?<word>ek|do|teen|chaa?r|paa?nch|chhe|che|saat|aath|nau|das|gyarah|barah)\s*(?:baje|bje)(?![\p{L}])/giu
  )) {
    const hour = hindiHours.get(groups?.word?.toLowerCase() ?? "");
    if (hour !== undefined) found.push(surelyAt(hour, 0));
  }
  for (const { groups } of text.matchAll(
    /(?<![\p{L}])(?<how>half past|quarter past|quarter to|sadhe|saade|sade|साढ़े|sawa|सवा|paune|पौने)\s*(?<hour>\d{1,2})(?!\d)/giu
  )) {
    const hour = Number(groups?.hour);
    const how = groups?.how?.toLowerCase() ?? "";
    if (/half|sadhe|saade|sade|साढ़े/u.test(how)) found.push(surelyAt(hour, 30));
    else if (/past|sawa|सवा/u.test(how)) found.push(surelyAt(hour, 15));
    else found.push(surelyAt(hour - 1, 45));
  }
  if (/(?<![\p{L}])(?:dedh|डेढ़)(?![\p{L}])/iu.test(text)) {
    found.push(surelyAt(1, 30));
  }
  if (/(?<![\p{L}])(?:dhai|ढाई)(?![\p{L}])/iu.test(text)) {
    found.push(surelyAt(2, 30));
  }
  return found;
}

function halves(time: ClockTime) {
  const asWritten = time.hour * 60 + time.minute;
  if (time.settled) return [asWritten];
  return time.hour === 12
    ? [asWritten, time.minute]
    : [asWritten, asWritten + 12 * 60];
}

function asClock(minutes: number) {
  const inDay = minutes % dayMinutes;
  return `${String(Math.floor(inDay / 60))}:${String(inDay % 60).padStart(2, "0")}`;
}

/**
 * A time as it was written somewhere, for a later question about whether it was. `8:40`, `08:40`
 * and `8:40 am` are the same and `8:40 pm` is `20:40`. Only what can only be a time counts.
 */
export function clockTimesWrittenIn(text: string) {
  return clockTimes(text)
    .filter((time) => time.surely)
    .map((time) => asClock(time.hour * 60 + time.minute));
}

/** What someone who typed this could mean by a time, in either half of the day. */
export function clockTimesSaidIn(text: string) {
  return clockTimes(text)
    .filter((time) => time.surely)
    .flatMap((time) => halves(time).map(asClock));
}

// The numbers for a day -------------------------------------------------------------

function monthThenDay() {
  return new RegExp(
    `(?<![\\p{L}])(?<month>${monthAlternatives()})\\.?\\s+(?<day>\\d{1,2})(?:st|nd|rd|th)?(?!\\d)`,
    "giu"
  );
}

function dayThenMonth() {
  return new RegExp(
    `(?<![\\p{N}])(?<day>\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(?<month>${monthAlternatives()})(?![\\p{L}\\p{M}])`,
    "giu"
  );
}

const isoDays = () => /(?<!\d)\d{4}-(?<month>\d{2})-(?<day>\d{2})(?!\d)/gu;
const slashDays = () =>
  /(?<![\d/.-])(?<first>\d{1,2})[/.-](?<second>\d{1,2})(?:[/.-]\d{2,4})?(?![\d/.-])/gu;

function monthDay(month: number, day: number) {
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Every month and day a text names, as `MM-DD`. A slash can be read both ways, so it is. */
export function monthDaysIn(text: string) {
  return monthDaysWrittenIn(text).map(({ day }) => day);
}

/**
 * The same, each with the words it was read from ("26 November", "2026-11-26"), so a check that
 * found a day can take that day out of the text it found it in (SXS2-C2-8).
 */
export function monthDaysWrittenIn(text: string) {
  const found: { readonly day: string; readonly written: string }[] = [];
  const named = (month: number, day: number, written: string) => {
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      found.push({ day: monthDay(month, day), written });
    }
  };
  for (const pattern of [monthThenDay(), dayThenMonth()]) {
    for (const match of text.matchAll(pattern)) {
      named(
        monthNumberOf(match.groups?.month ?? ""),
        Number(match.groups?.day),
        match[0]
      );
    }
  }
  for (const match of text.matchAll(isoDays())) {
    named(Number(match.groups?.month), Number(match.groups?.day), match[0]);
  }
  for (const match of text.matchAll(slashDays())) {
    named(Number(match.groups?.first), Number(match.groups?.second), match[0]);
    named(Number(match.groups?.second), Number(match.groups?.first), match[0]);
  }
  return found;
}

const dayNumbers = () =>
  /(?<![\p{L}\p{N}])(?:on\s+the\s+)?(?<day>\d{1,2})(?:st|nd|rd|th|\s*(?:ko|tarikh|तारीख)(?![\p{L}]))(?![\p{L}\p{N}])|(?<![\p{L}])on\s+the\s+(?<also>\d{1,2})(?![\p{N}])/giu;

// Stretches and what comes round ----------------------------------------------------

const unitsOfTime: readonly (readonly [string, number])[] = [
  ["minutes?|mins?|minat|मिनट|dakika|minutos?", 1],
  ["hours?|hrs?|ghant[ae]|घंटे|घंटा|saat|horas?|stunden?", 60],
  ["days?|din|दिन|gün|días?|dias?|tage?", dayMinutes],
  ["weeks?|hafte|हफ्ते", 7 * dayMinutes],
];

const anyUnit = () => unitsOfTime.map(([unit]) => unit).join("|");

function minutesOfUnit(unit: string) {
  return (
    unitsOfTime.find(([pattern]) =>
      new RegExp(`^(?:${pattern})$`, "iu").test(unit)
    )?.[1] ?? 0
  );
}

/**
 * A stretch from now, its count in figures or in any word `lengthCounts` reads ("in an hour", "ek
 * ghante baad", "do ghante baad", "dedh ghante baad", "in a couple of hours"), so whether it is a
 * clock time of theirs goes by its unit, never by how its count was written (EVA12).
 */
function stretchFromNow() {
  const count = `\\d+(?:\\.\\d+)?|${countWords()}`;
  return new RegExp(
    `(?<![\\p{L}])(?:in|after|within)\\s+(?<count>${count})\\s*(?<unit>${anyUnit()})(?![\\p{L}])|(?<![\\p{L}\\p{N}])(?<after>${count})\\s*(?<afterUnit>${anyUnit()})\\s*(?:baad|bad|बाद|mein|me|में|later|from now|sonra)(?![\\p{L}])`,
    "giu"
  );
}

function everyStretch() {
  return new RegExp(
    `(?<![\\p{L}])(?:every|each|har|हर)\\s+(?:(?<count>\\d+)\\s*)?(?<unit>${anyUnit()})(?![\\p{L}])`,
    "giu"
  );
}

const halfAnHourWords =
  "half an hour|half hour|30 mins?|aadhe ghante|aadha ghanta|आधे घंटे|आधा घंटा";
const dailyWords =
  "every day|everyday|each day|daily|every morning|every evening|every night|each morning|each evening|mornings|evenings|roz|rozana|har din|हर दिन|रोज़|रोज|her gün|todos los días|todo dia|todos os dias";
const weekdaysWordsSaid =
  "weekdays?|every weekday|work ?days?|mon(?:day)?\\s*(?:to|-|through)\\s*fri(?:day)?";
const weeklyWords =
  "every week|weekly|once a week|har hafte|हर हफ्ते|her hafta|toda semana|cada semana";
const weekendWords = "(?:this )?weekend|hafte ke ant|fin de semana";

/**
 * Each stretch from now they said, in minutes, and the minutes of the unit they said it in, so
 * "in 24 hours" (a stretch of hours) is told from "in 1 day" (a day) though both are 1,440 (EVA9).
 */
function stretchesIn(text: string) {
  const found = [...text.matchAll(stretchFromNow())].map(({ groups }) => {
    const unit = minutesOfUnit(
      (groups?.after === undefined ? groups?.unit : groups.afterUnit) ?? ""
    );
    const count = countOf(groups?.after ?? groups?.count ?? "");
    return { minutes: count * unit, unit };
  });
  return asWord(halfAnHourWords).test(text)
    ? [...found, { minutes: 30, unit: 1 }]
    : found;
}

// The days their words name, on a turn's clock ----------------------------------------

/** How far ahead a day of the week they name can reach, as `namesThisDay` reads one. */
const weekdayReachDays = 14;

/**
 * Every day their words name relative to now, as `MM-DD` on their own clock (SXS2-C2-7): "today",
 * "tomorrow", "day after", "in 3 days", a day of the week up to two weeks on ("next Tuesday"),
 * "this week" and "next week", and a day of the month ("on the 26th") this month or next. A note
 * that writes their "met Priya at the meetup today" down as "26 November 2026" holds their day,
 * not one a page gave. Read against `now` in `zone`; with no zone known, none, since their day
 * cannot be told from the instant (fail closed: the day is judged as before).
 */
export function daysTheyNamed(
  own: string,
  now: number,
  zone: string | undefined
): readonly string[] {
  return namedDaysAhead(own, now, zone).map(({ key }) => key);
}

/**
 * The day their words name, as `daysTheyNamed` reads them, put back to them as a question says it
 * (RTW3): a day of the week as the name they gave ("Friday"), since "next Friday" may be either of
 * two; a stretch ("this week") as its first and last day; any other day as a person checks it on
 * their own clock ("Thu 10 Dec"), the soonest where two could be meant ("the 26th"). Undefined
 * where they name no day, or no zone is known.
 */
export function dayTheyNamedShown(
  own: string,
  now: number,
  zone: string | undefined
): string | undefined {
  const days = namedDaysAhead(own, now, zone).toSorted(
    (one, other) => one.days - other.days
  );
  const [first] = days;
  const last = days.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const heard = heardIn(own);
  const shown = (at: Date) =>
    `${weekdayNames[at.getUTCDay()]?.slice(0, 3) ?? ""} ${String(at.getUTCDate())} ${monthNames[at.getUTCMonth()] ?? ""}`;
  if (
    heard.relative.size === 0 &&
    heard.ranges.length === 0 &&
    heard.numbered.size === 0 &&
    !heard.weekend
  ) {
    return [...heard.weekdays]
      .toSorted((one, other) => one - other)
      .map((index) => weekdayNames[index] ?? "")
      .join(" or ");
  }
  return heard.ranges.length > 0 && first !== last
    ? `${shown(first.at)} to ${shown(last.at)}`
    : shown(first.at);
}

/** Each day their words name, how many days on from today it is, and that day (UTC midnight). */
function namedDaysAhead(
  own: string,
  now: number,
  zone: string | undefined
): readonly {
  readonly key: string;
  readonly days: number;
  readonly at: Date;
}[] {
  if (zone === undefined) return [];
  const heard = heardIn(own);
  const asWritten: When = {
    kind: "once",
    at: now,
    year: 1970,
    month: 1,
    day: 1,
    weekday: 4,
    minutes: 0,
    offsetMinutes: 0,
  };
  const today = whenOnTheirClock(asWritten, zone);
  // A name that is no zone comes back as it went: no day can be told from it.
  if (today.kind !== "once" || today === asWritten) return [];
  const base = Date.UTC(today.year, today.month - 1, today.day);
  const dayAhead = (days: number) => {
    const at = new Date(base + days * dayMs);
    return {
      key: monthDay(at.getUTCMonth() + 1, at.getUTCDate()),
      days,
      at,
      weekday: at.getUTCDay(),
      date: at.getUTCDate(),
    };
  };
  // By its key, in the order found, each day once.
  const found = new Map<string, ReturnType<typeof dayAhead>>();
  const add = (ahead: ReturnType<typeof dayAhead>) => {
    if (!found.has(ahead.key)) found.set(ahead.key, ahead);
  };
  for (const days of heard.relative) add(dayAhead(days));
  for (const [from, to] of heard.ranges) {
    for (let days = from; days <= to; days += 1) add(dayAhead(days));
  }
  for (let days = 0; days <= weekdayReachDays; days += 1) {
    const ahead = dayAhead(days);
    if (
      heard.weekdays.has(ahead.weekday) ||
      (heard.weekend && (ahead.weekday === 0 || ahead.weekday === 6))
    ) {
      add(ahead);
    }
  }
  for (let days = 0; days <= 62; days += 1) {
    const ahead = dayAhead(days);
    if (heard.numbered.has(ahead.date)) add(ahead);
  }
  return [...found.values()];
}

// How long something lasts ---------------------------------------------------------

const lengthCounts: readonly (readonly [string, number])[] = [
  ["an?|one|ek|एक", 1],
  ["two|do|दो|(?:a\\s+)?couple(?:\\s+of)?", 2],
  ["three|teen|तीन", 3],
  ["four|char|चार", 4],
  ["dedh|डेढ़|डेढ", 1.5],
  ["dhai|ढाई", 2.5],
];

/** The words `lengthCounts` reads, as one alternation, as NFKC writes them. */
function countWords() {
  // As `lengthsSaidIn` reads a text: a nukta letter ("ढ़") comes apart under NFKC.
  return lengthCounts
    .map(([names]) => names)
    .join("|")
    .normalize("NFKC");
}

/** A count in figures, or in a word `lengthCounts` reads; 0 for anything else. */
function countOf(said: string) {
  if (/^\d/u.test(said)) return Number(said);
  const plain = said.normalize("NFKC");
  return (
    lengthCounts.find(([names]) =>
      new RegExp(`^(?:${names.normalize("NFKC")})$`, "iu").test(plain)
    )?.[1] ?? 0
  );
}

function lengthPattern() {
  const words = countWords();
  return new RegExp(
    `(?<![\\p{L}\\p{N}.])(?<count>\\d+(?:\\.\\d+)?|${words})(?:\\s*|-)(?<unit>minutes?|mins?|hours?|hrs?|ghant[ae]|घंटे|घंटा|मिनट)(?![\\p{L}\\p{M}])|(?<![\\p{L}\\p{N}.])(?<short>\\d+)(?<shortUnit>h|m)(?![\\p{L}\\p{N}])`,
    "giu"
  );
}

const halfAnHourAlone =
  "half an hour|half hour|half-hour|aadha ghanta|aadhe ghante|आधा घंटा|आधे घंटे";
const hourAndAHalf =
  "an hour and a half|one hour and a half|hour and a half|1 and a half hours?";
const quarterOfAnHour = "quarter of an hour|quarter hour|15-minute";

/**
 * How long they said something lasts, in minutes (SXS2-C2-5): "1 hour", "an hour", "30 mins",
 * "90 minutes", "1.5 hours", "2h", "half an hour", "an hour and a half", "ek ghanta", "aadha
 * ghanta", "do ghante", "डेढ़ घंटा". Only lengths: "in 2 hours" is a time from now and still
 * reads as one here, which a caller only ever compares with a stretch a model worked out.
 */
export function lengthsSaidIn(text: string): readonly number[] {
  // NFKC alone: a reading for card digits drops the marks a Hindi word is spelled with.
  const plain = text.normalize("NFKC").toLowerCase().replaceAll("’", "'");
  const found = [...plain.matchAll(lengthPattern())].flatMap(({ groups }) => {
    if (groups?.short !== undefined) {
      const count = Number(groups.short);
      return [groups.shortUnit === "h" ? count * 60 : count];
    }
    const count = countOf(groups?.count ?? "");
    const unit = minutesOfUnit(groups?.unit ?? "");
    const minutes = count * unit;
    return minutes > 0 && Number.isFinite(minutes) ? [Math.round(minutes)] : [];
  });
  return [
    ...found,
    ...(asWord(halfAnHourAlone).test(plain) ? [30] : []),
    ...(asWord(hourAndAHalf).test(plain) ? [90] : []),
    ...(asWord(quarterOfAnHour).test(plain) ? [15] : []),
  ];
}

/**
 * Whether an end a model worked out is only its start and a length that is theirs (SXS2-C2-5):
 * one they gave ("a 1 hour hold"), or the event's own length where it is moved ("make it
 * Saturday 11am" of an hour-long event). Then the end says nothing their start and their length
 * do not, so it is never asked about on its own: "That date (Sat 28 Nov, 12:00 pm IST) looks like
 * it came from something I read" was the end of the hour they had asked for (scenario 17). The
 * start is still judged as it always was.
 */
export function endFollowsLength(
  start: When | undefined,
  end: When | undefined,
  lengths: readonly number[],
  eventMinutes?: number
) {
  if (
    start?.kind !== "once" ||
    end?.kind !== "once" ||
    start.minutes === undefined ||
    end.minutes === undefined ||
    end.at <= start.at
  ) {
    return false;
  }
  const minutes = Math.round((end.at - start.at) / minuteMs);
  return lengths.includes(minutes) || minutes === eventMinutes;
}

/** What they typed that could have led to a time, in one reading. */
function heardIn(own: string) {
  const text = asItReads(own).toLowerCase().replaceAll("’", "'");
  const times = [...clockTimes(text), ...hoursInWords(text)];
  const said = stretchesIn(text);
  const stretches = said.map(({ minutes }) => minutes);
  const inDays = stretches
    .filter((minutes) => minutes % dayMinutes === 0)
    .map((minutes) => minutes / dayMinutes);
  const present = (words: string) => asWord(words).test(text);
  return {
    surely: new Set(times.filter((time) => time.surely).flatMap(halves)),
    maybe: new Set(times.flatMap(halves)),
    parts: partsOfDay.flatMap(([words, from, to]) =>
      present(words) ? [[from, to] as const] : []
    ),
    relative: new Set([
      ...relativeDays.flatMap(([words, days]) =>
        present(words) ? [days] : []
      ),
      ...inDays,
    ]),
    ranges: daysOfRange.flatMap(([words, from, to]) =>
      present(words) ? [[from, to] as const] : []
    ),
    weekend: present(weekendWords),
    weekdays: new Set(
      weekdayWords.flatMap((names, index) =>
        present(`(?:${names})s?`) ? [index] : []
      )
    ),
    monthDays: new Set(monthDaysIn(text)),
    numbered: new Set(
      [...text.matchAll(dayNumbers())].map(({ groups }) =>
        Number(groups?.day ?? groups?.also)
      )
    ),
    stretches,
    /** The stretches said in minutes or hours: a clock time of theirs, however many days (EVA9). */
    clockStretches: said.flatMap(({ minutes, unit }) =>
      unit < dayMinutes ? [minutes] : []
    ),
    every: new Set(
      [...text.matchAll(everyStretch())].map(
        ({ groups }) =>
          Number(groups?.count ?? 1) * minutesOfUnit(groups?.unit ?? "")
      )
    ),
    hourly: present("hourly"),
    daily: present(dailyWords),
    onWeekdays: present(weekdaysWordsSaid),
    weekly: present(weeklyWords),
    repeatedWeekdays: new Set(
      weekdayWords.flatMap((names, index) => {
        const english = names.split("|").find((name) => name.endsWith("day"));
        return present(
          `(?:every|each|all|har|हर|her|cada|todos os|todas as)\\s+(?:${names})|${english ?? "x"}s`
        )
          ? [index]
          : [];
      })
    ),
  };
}

type Heard = ReturnType<typeof heardIn>;

function namesATime(heard: Heard) {
  return heard.surely.size > 0 || heard.parts.length > 0;
}

function namesADay(heard: Heard) {
  return (
    heard.relative.size > 0 ||
    heard.ranges.length > 0 ||
    heard.weekend ||
    heard.weekdays.size > 0 ||
    heard.monthDays.size > 0 ||
    heard.numbered.size > 0
  );
}

function coversMinutes(heard: Heard, minutes: number | undefined) {
  if (minutes === undefined) return true;
  return (
    heard.maybe.has(minutes) ||
    heard.parts.some(
      ([from, to]) =>
        (minutes >= from && minutes < to) ||
        (minutes + dayMinutes >= from && minutes + dayMinutes < to)
    )
  );
}

function daysFromNow(when: Once, now: number) {
  const shifted = new Date(now + when.offsetMinutes * minuteMs);
  const today = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate()
  );
  return (Date.UTC(when.year, when.month - 1, when.day) - today) / dayMs;
}

function namesThisDay(heard: Heard, when: Once, now: number) {
  const away = daysFromNow(when, now);
  return (
    heard.relative.has(away) ||
    heard.ranges.some(([from, to]) => away >= from && away <= to) ||
    (heard.weekend && (when.weekday === 0 || when.weekday === 6)) ||
    (heard.weekdays.has(when.weekday) && away >= 0 && away <= 14) ||
    heard.monthDays.has(monthDay(when.month, when.day)) ||
    heard.numbered.has(when.day)
  );
}

function intervalIsTheirs(heard: Heard, everyMinutes: number) {
  return (
    heard.every.has(everyMinutes) ||
    (heard.hourly && everyMinutes === 60) ||
    (heard.daily && everyMinutes === dayMinutes) ||
    (heard.weekly && everyMinutes === 7 * dayMinutes)
  );
}

function repeatIsTheirs(heard: Heard, when: Extract<When, { kind: "repeat" }>) {
  const asked =
    when.every === "day"
      ? heard.daily
      : when.every === "weekdays"
        ? heard.onWeekdays
        : (when.weekday !== undefined &&
            heard.repeatedWeekdays.has(when.weekday)) ||
          heard.weekly;
  return asked && (!namesATime(heard) || coversMinutes(heard, when.minutes));
}

function onceIsTheirs(heard: Heard, when: Once, now: number) {
  const soon =
    when.at >= now - stretchSlackMs && when.at <= now + nextOccurrenceMs;
  const fromNow = heard.stretches.some(
    (minutes) =>
      Math.abs(when.at - (now + minutes * minuteMs)) <= stretchSlackMs
  );
  if (fromNow) return true;
  if (namesADay(heard)) {
    return (
      namesThisDay(heard, when, now) &&
      (!namesATime(heard) || coversMinutes(heard, when.minutes))
    );
  }
  if (namesATime(heard)) return soon && coversMinutes(heard, when.minutes);
  return soon && when.minutes !== undefined && heard.maybe.has(when.minutes);
}

/**
 * Whether words name a time at all: a clock time, a part of the day, a day, a stretch from now or
 * something that comes round. A once-reminder is judged against their words since our last reply
 * where those name one, and against the session's only where they name none (W17): "make that
 * 8 pm" is about 8 pm, whatever time was said earlier in the chat.
 */
export function namesWhen(own: string) {
  const heard = heardIn(own);
  return (
    namesATime(heard) ||
    namesADay(heard) ||
    heard.stretches.length > 0 ||
    heard.every.size > 0 ||
    heard.hourly ||
    heard.daily ||
    heard.onWeekdays ||
    heard.weekly ||
    heard.repeatedWeekdays.size > 0
  );
}

/**
 * Whether their words name a clock time or a part of the day this once-time sits at, whatever
 * day they name: "make that 8 pm" for 20:00 on any day (KX16).
 */
export function clockIsTheirs(when: When, own: string) {
  if (when.kind !== "once" || when.minutes === undefined) return false;
  const heard = heardIn(own);
  return namesATime(heard) && coversMinutes(heard, when.minutes);
}

/**
 * What a change of time to something already set is said with, right before a bare hour (BHC1):
 * a verb, what it moves ("it", "that", "the bank reminder", "the time") and a word for where to.
 * Words between the verb and the hour must be these, so "change item to 9" or "make that #9" is
 * no hour.
 */
const hourChangeLead = new RegExp(
  [
    "(?<![\\p{L}'])",
    "(?:make|change|move|set|push|shift|switch|bump|reschedule)",
    "(?:\\s+(?:it|that|this|them|(?:(?:the|my|that|this)\\s+)?(?:[\\p{L}]+\\s+)?(?:reminder|alarm|one|time)))?",
    // "push it back to 9" is a clock; "push it back 9" counts hours, and is no hour (BHC1).
    "(?:\\s+(?:back|forward|up|ahead)\\s+(?:to|till|until|around)|\\s+(?:to|for|till|until|around))?",
    "\\s+$",
  ].join(""),
  "iu"
);
/** A word that turns the change around ("don't make that 9", "never move it to 7"). */
const hourChangeDenied = /(?:n't|(?<![\p{L}])(?:not|never))\s+$/iu;
/**
 * Hinglish, where the change's words come after the hour: "9 pe kar do", "isko 9 par rakh do",
 * "9 pe shift karo". The hour starts the clause or follows a word for what moves.
 */
const hourChangeBeforeHinglish =
  /(?:^|[\n,;:.!?(]\s*|(?<![\p{L}])(?:isko|isse|ise|usko|use|ye|yeh|wo|woh|reminder|time|accha|acha|achha|ok|okay|haan|han|bas|actually)\s+)$/iu;
const hourChangeAfterHinglish =
  /^\s*(?:pe|par|pr)\s+(?:(?:shift|move|set)\s+)?(?:kar|kr|rakh)\s*(?:do|de|dena|dijiye|dijie|o)?(?![\p{L}])/iu;
/** What may follow a bare hour in such a change and leave it an hour, up to the clause's end. */
const hourChangeAfter = new RegExp(
  [
    "^(?:\\s+(?:instead|then|please|pls|plz|sharp|o'?clock|oclock|today|tonight|tomorrow|tmrw|tmr|kal|aaj|(?:on\\s+)?(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?)",
    "|\\s*\\p{Extended_Pictographic}[\\u{FE0F}\\u{200D}\\p{Extended_Pictographic}]*)*",
    "\\s*(?:$|[.,!?;)\\n]|\\s(?:and|&|thanks|thx|ty|ok|okay)(?![\\p{L}]))",
  ].join(""),
  "iu"
);

/**
 * The one hour their words name for a change of time with a bare number (BHC1): "make that 9",
 * "move it to 7", "change it to 10:30", "9 pe kar do", typed in digits of any script. Fails
 * closed: undefined where the words hold any other number ("9 days later", "item 9", "#9", "9th",
 * "9 people", a price, a year, digits inside a longer number, two numbers), where the number
 * stands anywhere but right after such a change's words or before the Hinglish ones, where the
 * change is turned down ("don't make that 9"), and for a number written as a word ("nine"), which
 * the digit reader leaves as it is. An hour of 1 to 12, the half of the day left to whoever reads
 * it, since a bare hour names none.
 */
function bareHourIn(own: string) {
  const text = own
    .replace(/\p{Nd}/gu, (digit) => digitValue(digit) ?? digit)
    .toLowerCase()
    .replaceAll("’", "'");
  const numbers = [...text.matchAll(/\d+(?:[:.]\d+)*/gu)];
  const [only] = numbers;
  if (numbers.length !== 1 || only === undefined) return undefined;
  const parts = /^(?<hour>\d{1,2})(?:[:.](?<minute>\d{2}))?$/u.exec(only[0]);
  const hour = Number(parts?.groups?.hour);
  const minute = Number(parts?.groups?.minute ?? 0);
  if (parts === null || hour < 1 || hour > 12 || minute > 59) return undefined;
  const before = text.slice(0, only.index);
  const after = text.slice(only.index + only[0].length);
  const led = hourChangeLead.exec(before);
  const stands =
    (led !== null &&
      !hourChangeDenied.test(before.slice(0, led.index)) &&
      hourChangeAfter.test(after)) ||
    (hourChangeBeforeHinglish.test(before) &&
      hourChangeAfterHinglish.test(after) &&
      hourChangeAfter.test(after.replace(hourChangeAfterHinglish, "")));
  return stands ? { hour, minute } : undefined;
}

/**
 * Whether a once-time sits at the bare hour their words name for a change of time (BHC1): "make
 * that 9" for 9:00 or 21:00 on any day, as `clockIsTheirs` reads "make that 9 pm". Which half of
 * the day is the model's reading, and the line that says it is set shows it.
 */
export function bareHourIsTheirs(when: When, own: string) {
  if (when.kind !== "once" || when.minutes === undefined) return false;
  const said = bareHourIn(own);
  if (said === undefined) return false;
  const morning = (said.hour % 12) * 60 + said.minute;
  return when.minutes === morning || when.minutes === morning + 12 * 60;
}

/**
 * Whether their words could have led to a clock time at all, a bare number included ("make that
 * nine"), so a question may say what a time was read as (BHC2). Where they name none ("summarise
 * this page"), nothing of theirs was read as a time, and a question says only what our check saw.
 */
export function mayNameAClock(own: string) {
  const heard = heardIn(own);
  return (
    heard.maybe.size > 0 ||
    heard.parts.length > 0 ||
    heard.clockStretches.length > 0
  );
}

/**
 * A once-time's clock as it is said on their clock, "9:00 am", for a line that says what a time
 * was read as (BHC2). Undefined for a repeat, an interval or a day with no time.
 */
export function clockShownIn(when: When, zone: string | undefined) {
  if (when.kind !== "once") return undefined;
  const theirs = zone === undefined ? when : whenOnTheirClock(when, zone);
  return theirs.kind !== "once" || theirs.minutes === undefined
    ? undefined
    : clockSaid(theirs.minutes);
}

/**
 * Whether their words carry the clock time this goes at, not just its day (EVA1): a clock time or
 * a part of the day it sits in ("at 6 pm", "kal subah"), or a stretch said in minutes or hours
 * that lands on it ("in 2 hours", "90 minutes baad", "in 24 hours", EVA9), or one in minutes or
 * hours whatever its count, within how far that unit reaches (EVA15). Whole days or weeks
 * ("in 3 days", "3 din baad") name a day, so any clock time on it is one we chose, and it waits
 * for daytime as one does.
 */
export function clockTimeIsTheirs(when: When, own: string, now: number) {
  if (when.kind === "interval") return false;
  const heard = heardIn(own);
  if (namesATime(heard) && coversMinutes(heard, when.minutes)) return true;
  if (when.kind !== "once") return false;
  return (
    heard.clockStretches.some(
      (minutes) =>
        Math.abs(when.at - (now + minutes * minuteMs)) <= stretchSlackMs
    ) ||
    clockUnitStretchesIn(
      asItReads(own).toLowerCase().replaceAll("’", "'")
    ).some(
      (unit) =>
        when.at > now - stretchSlackMs &&
        when.at <= now + loosestStretchMinutes(unit) * minuteMs + stretchSlackMs
    )
  );
}

/**
 * Whether a once-time on their clock sits on the day a stretch of theirs in whole days or weeks
 * names ("in 3 days", "3 din baad", "ek din baad", "in 2 weeks"), with nothing else in their words
 * that could be a clock time (BHC5). Its clock time is then one we chose, and it goes as their day
 * starts on that day, whatever the hour it was asked at. A stretch of hours or minutes (EVA15), a
 * clock time or part of the day beside it ("in 3 days at 5 pm"), or any other number that could
 * be one, leaves it as it is; so does a time on another day.
 */
export function onTheirStretchOfDays(when: When, own: string, now: number) {
  if (when.kind !== "once") return false;
  const text = asItReads(own).toLowerCase().replaceAll("’", "'");
  const days = stretchesIn(text).flatMap(({ minutes, unit }) =>
    unit >= dayMinutes && minutes > 0 && minutes % dayMinutes === 0
      ? [minutes / dayMinutes]
      : []
  );
  return (
    days.includes(daysFromNow(when, now)) &&
    !mayNameAClock(text.replace(stretchFromNow(), " "))
  );
}

/**
 * The units of each stretch from now said in minutes or hours, whatever words give its count
 * (EVA15): "paune do ghante baad", "sava ghante mein", "in an hour and a half", "in a few hours",
 * "kuch minute baad". The rule is by unit (EVA12): such a stretch is a clock time of theirs, so a
 * time a model worked out from it keeps its exact time, within how far that unit reaches
 * (`loosestStretchMinutes`), even where its count was read exactly and the time is off it ("do
 * ghante baad" set for 3 hours on): this does not check the model's arithmetic. Words with
 * no unit ("thodi der mein", "in a bit") name no stretch. The units are `unitsOfTime`'s own, below a
 * day.
 */
function clockUnitStretchesIn(text: string) {
  const units = unitsOfTime.filter(([, minutes]) => minutes < dayMinutes);
  const unit = units.map(([names]) => names).join("|");
  const word = "[\\p{L}\\p{M}\\p{N}.]+";
  const before = new RegExp(
    `(?<![\\p{L}])(?:in|after|within)\\s+(?:${word}\\s+){0,4}?(?<unit>${unit})(?![\\p{L}])`,
    "giu"
  );
  const after = new RegExp(
    `(?<![\\p{L}])(?:${word}\\s+){1,3}?(?<unit>${unit})(?:\\s+and\\s+a\\s+half)?\\s*(?:baad|bad|बाद|mein|me|में|later|from now)(?![\\p{L}])`,
    "giu"
  );
  return [...text.matchAll(before), ...text.matchAll(after)].map(({ groups }) =>
    minutesOfUnit(groups?.unit ?? "")
  );
}

/**
 * How far ahead a stretch in a unit, its count not read exactly, may reach: a day for hours, three
 * hours for minutes. A time past it is no stretch of theirs.
 */
function loosestStretchMinutes(unit: number) {
  return unit === 1 ? 3 * 60 : dayMinutes;
}

/** Whether what they typed can have led to this time. See the top of this file. */
export function whenIsTheirs(when: When, own: string, now: number) {
  const heard = heardIn(own);
  if (when.kind === "interval") {
    return intervalIsTheirs(heard, when.everyMinutes);
  }
  return when.kind === "repeat"
    ? repeatIsTheirs(heard, when)
    : onceIsTheirs(heard, when, now);
}

// The time they said, where a model wrote another ---------------------------------------

/** A reminder set a little ahead of the time they named ("my call is at 3") is not a wrong time. */
const leadMinutes = 120;
/** Words that tie a time to something else, or to another clock: no time here is the reminder's. */
const timeTiedElsewhere =
  /(?<![\p{L}])(?:before|after|earlier|later|prior|ahead|pehle|baad|bad mein|पहले|बाद)(?![\p{L}])/iu;
const anotherClock =
  /(?<![\p{L}])(?:\p{L}+ time|time ?zones?|local)(?![\p{L}])|(?<![\p{L}])(?:UTC|GMT|[A-Z]{1,3}[SD]?T)(?![\p{L}])/u;

/** Minutes east of UTC for a zone at an instant, or undefined for a name that is not a zone. */
function zoneOffsetAt(at: number, zone: string) {
  const theirs = whenOnTheirClock(
    {
      kind: "once",
      at,
      year: 1970,
      month: 1,
      day: 1,
      weekday: 4,
      minutes: 0,
      offsetMinutes: 0,
    },
    zone
  );
  if (theirs.kind !== "once" || theirs.minutes === undefined) return undefined;
  const wall = Date.UTC(theirs.year, theirs.month - 1, theirs.day);
  return Math.round(
    (wall + theirs.minutes * minuteMs - Math.floor(at / minuteMs) * minuteMs) /
      minuteMs
  );
}

/** "2026-11-21T20:00:00+05:30" for a wall time on a zone's clock. */
function instantIn(
  day: { readonly year: number; readonly month: number; readonly day: number },
  minutes: number,
  zone: string
) {
  const wall = Date.UTC(day.year, day.month - 1, day.day) + minutes * minuteMs;
  const first = zoneOffsetAt(wall, zone);
  if (first === undefined) return undefined;
  const offset = zoneOffsetAt(wall - first * minuteMs, zone) ?? first;
  const size = Math.abs(offset);
  const sign = offset < 0 ? "-" : "+";
  const date = `${String(day.year)}-${String(day.month).padStart(2, "0")}-${String(day.day).padStart(2, "0")}`;
  return {
    at: wall - offset * minuteMs,
    iso: `${date}T${clockFace(minutes)}:00${sign}${String(Math.floor(size / 60)).padStart(2, "0")}:${String(size % 60).padStart(2, "0")}`,
  };
}

/** The days on their clock, counted from today. */
function dayAfter(
  today: {
    readonly year: number;
    readonly month: number;
    readonly day: number;
  },
  days: number
) {
  const date = new Date(
    Date.UTC(today.year, today.month - 1, today.day) + days * dayMs
  );
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

/**
 * Where a model wrote a once-time that is not a clock time they named in their words since our
 * last reply, the instants they did name, on their clock (W7, ruling R7): sent back to the model to
 * set, never asked of them. Undefined wherever their words cannot be tied to this time for sure,
 * which leaves the call to the gate as before (fail closed): no zone, no sure clock time or more
 * than one, a written time that is either half of theirs or inside a part of the day they named, a stretch
 * or something that comes round, a time tied to something else ("before", "after") or to another
 * clock ("New York time", "EST"), a part of the day that is not that clock time, a time they named
 * or a little ahead of one, or a day that would be in the past.
 */
export function rightClock(
  when: Once,
  own: string,
  zone: string | undefined,
  now: number
) {
  if (zone === undefined) return undefined;
  const text = asItReads(own).replaceAll("’", "'");
  if (timeTiedElsewhere.test(text) || anotherClock.test(text)) return undefined;
  const heard = heardIn(own);
  if (
    heard.stretches.length > 0 ||
    heard.every.size > 0 ||
    heard.hourly ||
    heard.daily ||
    heard.onWeekdays ||
    heard.weekly ||
    heard.repeatedWeekdays.size > 0 ||
    heard.ranges.length > 0 ||
    heard.weekend
  ) {
    return undefined;
  }
  const lower = asItReads(own).toLowerCase().replaceAll("’", "'");
  const sure = [...clockTimes(lower), ...hoursInWords(lower)].filter(
    (time) => time.surely
  );
  if (sure.length === 0) return undefined;
  // One time they said, and only one: two belong to two things, and code cannot tell which is
  // this one's ("make that 8 pm, and remind me on Sunday at 10 am"), so the gate decides (KX15).
  const said = new Set(sure.map((time) => halves(time).join(",")));
  if (said.size !== 1) return undefined;
  const inPart = (minutes: number) =>
    heard.parts.some(
      ([from, to]) =>
        (minutes >= from && minutes < to) ||
        (minutes + dayMinutes >= from && minutes + dayMinutes < to)
    );
  const theirsFirst = whenOnTheirClock(when, zone);
  if (theirsFirst.kind !== "once" || theirsFirst.minutes === undefined) {
    return undefined;
  }
  // A written time inside a part of the day they named ("again in the evening") may be that
  // part's, and only the gate reads which (KX15).
  if (inPart(theirsFirst.minutes)) return undefined;
  const named: number[] = [];
  for (const time of sure) {
    const both = halves(time).map((minutes) => minutes % dayMinutes);
    const fitting =
      heard.parts.length === 0
        ? both
        : both.filter((minutes) => inPart(minutes));
    // A part of the day that is not this clock time: the time is something else's.
    if (fitting.length === 0) return undefined;
    for (const minutes of fitting) {
      if (!named.includes(minutes)) named.push(minutes);
    }
  }
  const theirs = whenOnTheirClock(when, zone);
  if (theirs.kind !== "once" || theirs.minutes === undefined) return undefined;
  const today = whenOnTheirClock({ ...when, at: now, minutes: 0 }, zone);
  if (today.kind !== "once") return undefined;
  // One day they named in words of a day, and nothing else of a day: that day. Otherwise the date
  // the model wrote, as it wrote it, in its own offset, which is how "at 8 pm" goes tomorrow once
  // today's has passed, and how "make that 8 pm" keeps the day of the reminder it moves. Until KG9
  // it was that instant's day on their clock: "9 pm" written as 21:00 UTC is past their midnight
  // in India or Sydney, so the next day's 9 pm was sent back and set with no question.
  const days = [...heard.relative];
  const onlyRelative =
    days.length === 1 &&
    heard.weekdays.size === 0 &&
    heard.monthDays.size === 0 &&
    heard.numbered.size === 0;
  const dayNamed = onlyRelative && days[0] !== undefined;
  const target =
    dayNamed && days[0] !== undefined
      ? dayAfter(today, days[0])
      : { year: when.year, month: when.month, day: when.day };
  const sameDay =
    target.year === theirs.year &&
    target.month === theirs.month &&
    target.day === theirs.day;
  const written = theirs.minutes;
  // Either half of the time they said, on the day: it may be theirs ("at 9" written 09:00 beside
  // "again in the evening"), and the gate reads it (KX15).
  const eitherHalf = sure.flatMap((time) =>
    halves(time).map((minutes) => minutes % dayMinutes)
  );
  // Where they named no day, an instant that is a time they said on their clock is theirs, whatever
  // date its UTC writes: "9 pm" on a Saturday in New York is 02:00 UTC on Sunday, and until OG16 it
  // was sent back as Sunday's 9 pm, a day late.
  if (
    (sameDay || !dayNamed) &&
    [...named, ...eitherHalf].some(
      (minutes) =>
        minutes === written ||
        (written >= minutes - leadMinutes && written < minutes)
    )
  ) {
    return undefined;
  }
  const label = zoneShown(zone, when.at);
  const right = named.map((minutes) => {
    const instant = instantIn(target, minutes, zone);
    const weekday = new Date(
      Date.UTC(target.year, target.month - 1, target.day)
    ).getUTCDay();
    return instant === undefined
      ? undefined
      : {
          at: instant.at,
          iso: instant.iso,
          // The day only where they named it: the model's own day is never said as theirs (KX15).
          shown: `${clockSaid(minutes)}${dayNamed ? ` on ${weekdayNames[weekday]?.slice(0, 3) ?? ""} ${String(target.day)} ${monthNames[target.month - 1] ?? ""}` : ""}${label === undefined ? "" : ` ${label}`}`,
        };
  });
  // A time that would already have gone is one this cannot place: the model's own day stands.
  if (right.some((item) => item === undefined || item.at <= now)) {
    return undefined;
  }
  return right.flatMap((item) =>
    item === undefined ? [] : [{ iso: item.iso, shown: item.shown }]
  );
}

// Saying it -------------------------------------------------------------------------

const weekdayNames = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function clockFace(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function repeatShown(when: Extract<When, { kind: "repeat" }>) {
  if (when.every === "day") return "every day";
  if (when.every === "weekdays") return "on weekdays";
  return `every ${weekdayNames[when.weekday ?? -1] ?? "week"}`;
}

/** A time as someone can check it at a glance: never the instant a model wrote. */
export function whenShown(when: When) {
  if (when.kind === "interval") {
    return when.everyMinutes % 60 === 0
      ? `every ${String(when.everyMinutes / 60)} hours`
      : `every ${String(when.everyMinutes)} minutes`;
  }
  if (when.kind === "repeat") {
    return `${repeatShown(when)} at ${clockFace(when.minutes)}`;
  }
  const day = `${weekdayNames[when.weekday]?.slice(0, 3) ?? ""} ${String(when.day)} ${monthNames[when.month - 1] ?? ""}`;
  return when.minutes === undefined
    ? day
    : `${day}, ${clockFace(when.minutes)}`;
}

/** A time of day the way it is said: "1:00 pm". */
function clockSaid(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(twelve)}:${String(minutes % 60).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
}

/** Where a zone's everyday letters come from, in the order tried. */
const zoneLocales = [
  "en-IN",
  "en-AU",
  "en-US",
  "en-GB",
  "en-NZ",
  "en-SG",
  "en-CA",
  "en-ZA",
] as const;

/** "UTC", or "UTC+05:30", for an offset in minutes. */
function offsetShown(offset: number) {
  if (offset === 0) return "UTC";
  const size = Math.abs(offset);
  return `UTC${offset < 0 ? "-" : "+"}${String(Math.floor(size / 60)).padStart(2, "0")}:${String(size % 60).padStart(2, "0")}`;
}

/**
 * The letters people read a zone by at this instant ("IST", "AEDT", "PST"), or its city where no
 * English-speaking place gives it letters ("Tokyo time"). Undefined for a name that is not a zone.
 */
export function zoneShown(zone: string, at: number) {
  for (const locale of zoneLocales) {
    let name: string | undefined;
    try {
      name = new Intl.DateTimeFormat(locale, {
        timeZone: zone,
        timeZoneName: "short",
      })
        .formatToParts(at)
        .find((part) => part.type === "timeZoneName")?.value;
    } catch {
      return undefined;
    }
    if (name !== undefined && /^[A-Z]{2,5}$/u.test(name)) return name;
  }
  const city = zone.split("/").at(-1)?.replaceAll("_", " ");
  return city ? `${city} time` : undefined;
}

/**
 * A time on the person's own clock, with their zone named: "Fri 13 Nov, 1:00 pm IST", whatever
 * offset a model wrote it in (decision RH7). With no zone known, the time as written and its
 * offset named, so nothing is ever shown as a bare clock in an unnamed zone.
 */
export function whenShownIn(when: When, zone: string | undefined) {
  if (when.kind !== "once") return whenShown(when);
  const theirs = zone === undefined ? when : whenOnTheirClock(when, zone);
  if (theirs.kind !== "once") return whenShown(theirs);
  const day = `${weekdayNames[theirs.weekday]?.slice(0, 3) ?? ""} ${String(theirs.day)} ${monthNames[theirs.month - 1] ?? ""}`;
  if (theirs.minutes === undefined) return day;
  const named =
    (zone === undefined ? undefined : zoneShown(zone, when.at)) ??
    offsetShown(theirs.offsetMinutes);
  return `${day}, ${clockSaid(theirs.minutes)} ${named}`;
}

/**
 * A stretch on their own clock, as a question shows an event they asked for (SXS2-C2-6): "Fri 27
 * Nov, 3:00-4:00 pm IST" where it starts and ends in the same half of one day, "Sat 28 Nov, 11:30
 * am-12:30 pm IST" across noon, and both ends in full where it runs past midnight. An end that
 * does not read as a time, or comes before the start, leaves the start alone, as `whenShownIn`.
 */
export function whenRangeShownIn(
  start: When,
  end: When | undefined,
  zone: string | undefined
) {
  const from = zone === undefined ? start : whenOnTheirClock(start, zone);
  const to =
    end === undefined
      ? undefined
      : zone === undefined
        ? end
        : whenOnTheirClock(end, zone);
  if (
    from.kind !== "once" ||
    to?.kind !== "once" ||
    from.minutes === undefined ||
    to.minutes === undefined ||
    to.at <= from.at
  ) {
    return whenShownIn(start, zone);
  }
  const sameDay =
    from.year === to.year && from.month === to.month && from.day === to.day;
  if (!sameDay) {
    return `${whenShownIn(start, zone)} to ${whenShownIn(end ?? start, zone)}`;
  }
  const day = `${weekdayNames[from.weekday]?.slice(0, 3) ?? ""} ${String(from.day)} ${monthNames[from.month - 1] ?? ""}`;
  const named =
    (zone === undefined
      ? undefined
      : zoneShown(zone, start.kind === "once" ? start.at : 0)) ??
    offsetShown(from.offsetMinutes);
  const [startClock, startHalf] = clockSaid(from.minutes).split(" ");
  const endClock = clockSaid(to.minutes);
  const sameHalf = endClock.endsWith(` ${startHalf ?? ""}`);
  const opening = sameHalf ? startClock : clockSaid(from.minutes);
  return `${day}, ${opening ?? ""}-${endClock} ${named}`;
}

/** What a digest would hold of this time, had it been read: see `tokensToRemember`. */
export function whenTokens(when: When) {
  if (when.kind === "interval") return [];
  if (when.kind === "repeat") return [asClock(when.minutes)];
  return [
    `on:${monthDay(when.month, when.day)}`,
    ...(when.minutes === undefined ? [] : [asClock(when.minutes)]),
  ];
}
