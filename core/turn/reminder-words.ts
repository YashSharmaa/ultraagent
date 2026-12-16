/**
 * A plain reminder, read in code (GAP-31, decision FI13): "remind me in 2 minutes to stretch",
 * "remind me to call mum at 6", "remind me tomorrow at 9am to call the bank". Setting one took 4
 * to 9 s through a model and a tool; read here it is set and said back in under 2 s. Positive proof
 * only: anything with a repeat, a condition, someone else, a link or a number to ring goes on to a
 * model, which asks where it should (decision Y1). English only, and the model has the rest. Pure.
 */
import { offsetMinutes, spokenClock } from "./timezone/clock";

/** The message as one line to read: lower case, its politeness and end marks off, times kept. */
function asWords(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’`]/gu, "'")
    .replaceAll(/\b([ap])\.\s?m\.?(?=\s|$)/gu, "$1m")
    .replaceAll(/(\d)\.(\d)/gu, "$1:$2")
    .replaceAll(/[!?,;]+/gu, " ")
    .replaceAll(/\.(?=\s|$)/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(
      /^(?:(?:please|pls|plz|hey|hi|ok|okay|can you|could you|would you|can u)\s+)+/u,
      ""
    )
    .replace(/\s+(?:please|pls|plz|thanks|thank you)$/u, "");
}

export type ReminderWhen =
  | { readonly kind: "in"; readonly minutes: number }
  | {
      readonly kind: "at";
      readonly hour: number;
      readonly minute: number;
      /** Undefined where the clock time said no am or pm, and the next one is meant. */
      readonly half?: "am" | "pm" | undefined;
      readonly day: "today" | "tomorrow" | "next";
    };

export interface ReminderAsk {
  readonly when: ReminderWhen;
  /** What to be reminded of, in their words: "call mum". */
  readonly what: string;
}

const units = {
  min: 1,
  mins: 1,
  minute: 1,
  minutes: 1,
  m: 1,
  hr: 60,
  hrs: 60,
  hour: 60,
  hours: 60,
  h: 60,
} as const satisfies Readonly<Record<string, number>>;

const amounts = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  half: 0.5,
  "half an": 0.5,
} as const satisfies Readonly<Record<string, number>>;

/** A table's number for a word, read only from the table's own keys. */
function lookUp(table: Readonly<Record<string, number>>, word: string) {
  return Object.entries(table).find(([key]) => key === word)?.[1];
}

const amount = String.raw`(\d{1,3}|an?|one|two|three|four|five|ten|fifteen|twenty|thirty|half an)`;
const unit = String.raw`(min|mins|minutes?|m|hrs?|hours?|h)`;
const inPart = String.raw`in ${amount} ?${unit}`;
const clock = String.raw`(\d{1,2})(?::(\d{2}))? ?(am|pm)?`;
const dayPart = String.raw`(today|tonight|tomorrow|tmrw|tmr)`;
const atPart = String.raw`(?:${dayPart} )?(?:at )?${clock}(?: ${dayPart})?`;

/** "remind me in 2 minutes to stretch", and the same the other way round. */
const relative: readonly RegExp[] = [
  new RegExp(String.raw`^remind me ${inPart} (?:to |about |that )?(.+)$`, "u"),
  new RegExp(String.raw`^remind me (?:to |about |that )(.+?) ${inPart}$`, "u"),
  new RegExp(String.raw`^${inPart} remind me (?:to |about |that )?(.+)$`, "u"),
];

/** "remind me at 6pm to call mum", "remind me to call mum at 6", "remind me tomorrow at 9 to…". */
const absolute: readonly RegExp[] = [
  new RegExp(String.raw`^remind me ${atPart} (?:to |about |that )(.+)$`, "u"),
  new RegExp(
    String.raw`^remind me (?:to |about |that )(.+?) (?:at )${clock}(?: ${dayPart})?$`,
    "u"
  ),
  new RegExp(
    String.raw`^remind me (?:to |about |that )(.+?) ${dayPart} (?:at )?${clock}$`,
    "u"
  ),
];

/** Words that make it more than a plain reminder to them, so a model reads it. */
const notPlain =
  /\b(?:every|each|daily|weekly|weekdays?|monthly|if|unless|when|whenever|until|remind (?:him|her|them)|tell (?:him|her|them)|send|text|email|message|whatsapp|call (?:\+|\d))\b|https?:|www\.|@|\d{6,}/u;

const wordsOk = (what: string) =>
  what.length >= 2 && what.length <= 120 && !notPlain.test(what);

function amountOf(raw: string) {
  return lookUp(amounts, raw) ?? Number(raw);
}

function dayOf(raw: string | undefined): "today" | "tomorrow" | undefined {
  if (raw === undefined) return undefined;
  return raw === "today" || raw === "tonight" ? "today" : "tomorrow";
}

function halfOf(raw: string | undefined, day: string | undefined) {
  if (raw !== undefined) return raw.startsWith("a") ? "am" : "pm";
  return day === "tonight" ? "pm" : undefined;
}

/** A plain reminder this message is, or undefined where a model should read it. */
export function readReminder(text: string): ReminderAsk | undefined {
  if (/\n/u.test(text.trim())) return undefined;
  const words = asWords(text);
  for (const pattern of relative) {
    const match = pattern.exec(words);
    if (!match) continue;
    const [, first = "", second = "", third = ""] = match;
    // Either the amount and unit come first, or the words do.
    const [rawAmount, rawUnit, what] =
      /^(?:\d|a|an|one|two|three|four|five|ten|fifteen|twenty|thirty|half)/u.test(
        first
      ) && lookUp(units, second) !== undefined
        ? [first, second, third]
        : [second, third, first];
    const minutes =
      amountOf(rawAmount) * (lookUp(units, rawUnit) ?? Number.NaN);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60) {
      return undefined;
    }
    return wordsOk(what) ? { when: { kind: "in", minutes }, what } : undefined;
  }
  const [first, second, third] = absolute;
  const lead = first?.exec(words);
  if (lead) {
    const [, dayBefore, hour = "", minute, half, dayAfter, what = ""] = lead;
    return clockAsk({ hour, minute, half, day: dayBefore ?? dayAfter, what });
  }
  const trail = second?.exec(words);
  if (trail) {
    const [, what = "", hour = "", minute, half, day] = trail;
    return clockAsk({ hour, minute, half, day, what });
  }
  const dayFirst = third?.exec(words);
  if (dayFirst) {
    const [, what = "", day, hour = "", minute, half] = dayFirst;
    return clockAsk({ hour, minute, half, day, what });
  }
  return undefined;
}

function clockAsk(input: {
  readonly hour: string;
  readonly minute: string | undefined;
  readonly half: string | undefined;
  readonly day: string | undefined;
  readonly what: string;
}): ReminderAsk | undefined {
  const hour = Number(input.hour);
  const minute = input.minute === undefined ? 0 : Number(input.minute);
  const half = halfOf(input.half, input.day);
  if (
    minute > 59 ||
    hour > 23 ||
    (half !== undefined && (hour < 1 || hour > 12))
  ) {
    return undefined;
  }
  if (!wordsOk(input.what)) return undefined;
  return {
    when: {
      kind: "at",
      hour,
      minute,
      half: hour > 12 ? undefined : half,
      day: dayOf(input.day) ?? "next",
    },
    what: input.what,
  };
}

/** Midnight to midnight on their clock, as epoch ms, for a day so many days on from now. */
function wallClock(
  now: number,
  zone: string,
  daysOn: number,
  hour: number,
  minute: number
) {
  const offset = offsetMinutes(now, zone);
  const local = new Date(now + offset * 60_000);
  const guess = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate() + daysOn,
    hour,
    minute
  );
  // The offset on that day, which a change of clocks can move.
  return guess - offsetMinutes(guess - offset * 60_000, zone) * 60_000;
}

/**
 * When it goes, as epoch ms, on their own clock. A time with no am or pm is the next one of the
 * two; a time with no day is the next one that has not passed. Undefined where a clock time is
 * asked of someone whose zone nobody knows: the model asks them once instead.
 */
export function reminderAt(
  when: ReminderWhen,
  now: number,
  zone: string | undefined
): number | undefined {
  if (when.kind === "in") return now + when.minutes * 60_000;
  if (zone === undefined) return undefined;
  const hours =
    when.half === "am"
      ? [when.hour % 12]
      : when.half === "pm"
        ? [(when.hour % 12) + 12]
        : when.hour > 12 || when.hour === 0
          ? [when.hour]
          : [when.hour % 12, (when.hour % 12) + 12];
  const days =
    when.day === "today" ? [0] : when.day === "tomorrow" ? [1] : [0, 1];
  const candidates = days
    .flatMap((daysOn) =>
      hours.map((hour) => wallClock(now, zone, daysOn, hour, when.minute))
    )
    .filter((at) => at > now + 30_000)
    .toSorted((a, b) => a - b);
  return candidates[0];
}

/** Verbs a reminder starts with, which read as "Time to …". Anything else reads as "Reminder: …". */
const doing =
  /^(?:call|ring|take|drink|check|stretch|buy|pick|pay|book|go|leave|start|stop|eat|walk|feed|water|submit|finish|join|meet|reply|review|prepare|pack|charge|turn|put|get|bring|read|write|clean|cook|order|renew|cancel|wake|sleep|move|stand|breathe|log|file|print|post|collect|return|wash|empty|open|close|lock|switch|plug|send)\b/u;

/** What goes to them at the time, in their own words, with nothing a model wrote. */
export function reminderSay(what: string) {
  const words = what.replace(/[.!]+$/u, "");
  return doing.test(words) ? `⏰ Time to ${words}.` : `⏰ Reminder: ${words}.`;
}

/** Words that already say they are a reminder, as `reminderSay` or a person writes them. */
const framedAlready =
  /^(?:⏰|⏲️?|🔔|reminder\b|time to\b|don'?t forget\b|remember to\b)/iu;

/**
 * A reminder's words at the time it goes, however a model wrote them (decision SXS1-8). Its own
 * `say` went exactly as written: on the acceptance run of 2026-11-26 (scenario 05) "Call the
 * plumber." arrived bare, with nothing to tell it from an order of ours. Words that already say
 * they are a reminder go as they are. One of `doing`'s verbs, then a space, as a model writes it
 * at the start of a sentence, reads as the English path's own line does: "⏰ Time to call the
 * plumber.". Any other words go under the clock alone: "Reminder:" is English, and their words may
 * not be. Only a frame goes ahead of them: their words, and how they end, are as written.
 */
export function reminderFramed(say: string) {
  const words = say.trim();
  if (words === "" || framedAlready.test(words)) return words;
  const lowered = `${words.charAt(0).toLowerCase()}${words.slice(1)}`;
  // A verb and a space: "Check-in opens at 9" starts with no verb of a reminder.
  if (/^\p{L}+\s/u.test(lowered) && doing.test(lowered)) {
    return `⏰ Time to ${lowered}`;
  }
  return `⏰ ${words}`;
}

/** What they are told now: when it goes, on their clock, and what it is for. */
export function reminderSetLine(
  ask: ReminderAsk,
  at: number,
  now: number,
  zone: string | undefined
) {
  if (ask.when.kind === "in" || zone === undefined) {
    const minutes = Math.round((at - now) / 60_000);
    const span =
      minutes % 60 === 0 && minutes >= 60
        ? `${String(minutes / 60)} hour${minutes === 60 ? "" : "s"}`
        : `${String(minutes)} minute${minutes === 1 ? "" : "s"}`;
    return `⏰ Done. I'll remind you in ${span} to ${ask.what}.`;
  }
  const sameDay =
    new Date(at + offsetMinutes(at, zone) * 60_000).getUTCDate() ===
    new Date(now + offsetMinutes(now, zone) * 60_000).getUTCDate();
  return `⏰ Done. I'll remind you at ${spokenClock(at, zone)}${sameDay ? "" : " tomorrow"} to ${ask.what}.`;
}
