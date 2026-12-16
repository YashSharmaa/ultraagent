/**
 * The per-step action guard (the research round of 2026-11-14, items 4 and 9;
 * decision KF3): before a
 * press that books, pays or submits, two checks that run outside the browsing model, as
 * computer-use systems now run an out-of-model check on each proposed action.
 *
 * 1. In code, the press against what they asked: a party size, a time or a weekday their own words
 *    named that the page's booking summary contradicts ("a table for two at 7 pm", and the page
 *    books four at 8 pm). Read from their words and the summary `slotOf` reads, and nothing a model
 *    wrote. It never passes a press on its own; it only turns a press into a question, or names
 *    the difference in the question they are asked.
 * 2. A typed yes-or-no question to the decision model (Jev, with Decisions as the failover through
 *    the judge family's chain), asked only where a press would go with no question of its own: does
 *    this press do what they asked and nothing more? Anything but a clear yes, a failed call and a
 *    late one included, asks them instead. It fails closed, never open.
 *
 * What they asked is read as words for this check only and is kept nowhere.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideQuestion } from "../ports/llm";

/** What their own words named about the booking, where they named it. */
export interface AskedGoal {
  /** How many people. */
  readonly party?: number | undefined;
  /** The time of day, in minutes after midnight. */
  readonly time?: number | undefined;
  /**
   * The time was said on a twelve-hour clock with no am or pm ("at 7:30"), so it is the same time
   * twelve hours on as well: 7:30 pm on the page is what they asked for (KX7).
   */
  readonly timeEitherHalf?: boolean | undefined;
  /** The weekday, as its first three letters in lower case. */
  readonly weekday?: string | undefined;
}

const numberWords: ReadonlyMap<string, number> = new Map([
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
  ["eleven", 11],
  ["twelve", 12],
]);
const count = String.raw`(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`;
const people = String.raw`(?:people|persons?|guests?|adults?|pax|diners|of us|passengers?|travell?ers?)`;

/** "for two", "for 4 people", "table for 2", "party of 3", "3 adults", "2 pax". */
const partyAsked = () =>
  new RegExp(
    [
      String.raw`(?<![\p{L}\p{N}])(?:table|party|group|booking|reservation|seats?|tickets?)\s(?:for|of)\s${count}(?![\p{L}\p{N}])`,
      String.raw`(?<![\p{L}\p{N}])for\s${count}(?![\p{L}\p{N}]|[.,:]\d|\s?(?:[ap]\.?m\b|nights?|days?|hours?|hrs?|mins?|minutes?|weeks?|months?|years?|rooms?|stars?|k\b|%|o'?clock))`,
      String.raw`(?<![\p{L}\p{N}])${count}\s${people}(?![\p{L}])`,
    ].join("|"),
    "giu"
  );

/** "7pm", "7:30 pm", "19:00", "at 8". A bare "at 8" is a time only with am, pm or a colon. */
const timeAsked = () =>
  /(?<![\d:.])(?:([01]?\d|2[0-3]):([0-5]\d)\s?([ap])?\.?m?\.?|(1[0-2]|0?[1-9])(?:[.:]([0-5]\d))?\s?([ap])\.?m\.?)(?![\p{L}\d])/giu;

const weekdayAsked = () =>
  /(?<![\p{L}])(mon|tue|wed|thu|fri|sat|sun)(?:day|s|sday|nesday|rsday|urday|r|rs)?\.?(?![\p{L}])/giu;

/** Words that make a time or a day loose: "around 7", "7 or 8", "any time". Then none is read. */
const loose =
  /(?<![\p{L}])(?:around|about|approx(?:imately)?|ish|or so|any ?time|flexible|between|either|earliest|latest|before|after|by)(?![\p{L}])|\d\s?(?:-|–|to|or)\s?\d/iu;

function numberOf(word: string | undefined) {
  if (word === undefined) return undefined;
  const lower = word.toLowerCase();
  return (
    numberWords.get(lower) ?? (/^\d+$/u.test(lower) ? Number(lower) : undefined)
  );
}

function minutesOf(match: RegExpMatchArray) {
  const [, h24, m24, half24, h12, m12, half12] = match;
  if (h24 !== undefined) {
    const hours = Number(h24);
    const minutes = Number(m24 ?? "0");
    if (half24 === undefined) return hours * 60 + minutes;
    return (
      ((hours % 12) + (half24.toLowerCase() === "p" ? 12 : 0)) * 60 + minutes
    );
  }
  const hours = Number(h12 ?? "0") % 12;
  return (
    (hours + ((half12 ?? "").toLowerCase() === "p" ? 12 : 0)) * 60 +
    Number(m12 ?? "0")
  );
}

/** A time said on a twelve-hour clock with no am or pm: "7:30", never "19:30" or "7:30 pm". */
function eitherHalf(match: RegExpMatchArray) {
  const [, h24, , half24] = match;
  if (h24 === undefined || half24 !== undefined) return false;
  const hours = Number(h24);
  return hours >= 1 && hours <= 12;
}

/** One value where the words name exactly one, distinct; none where they name none or several. */
function onlyOne<T>(found: readonly T[]) {
  const distinct = [...new Set(found)];
  return distinct.length === 1 ? distinct[0] : undefined;
}

/**
 * What their words named: a party size, a time and a weekday, each only where the words name
 * exactly one, and a time or a day said loosely ("around 7", "Friday or Saturday") as none.
 */
export function goalOf(asked: string): AskedGoal {
  const text = asked.normalize("NFKC");
  const party = onlyOne(
    [...text.matchAll(partyAsked())]
      .map((match) => numberOf(match.slice(1).find(Boolean)))
      .filter(
        (value): value is number =>
          value !== undefined && value > 0 && value <= 50
      )
  );
  const isLoose = loose.test(text);
  const timesSaid = isLoose ? [] : [...text.matchAll(timeAsked())];
  const time = onlyOne(timesSaid.map(minutesOf));
  const timeEitherHalf =
    time !== undefined && timesSaid.every((match) => eitherHalf(match))
      ? true
      : undefined;
  const weekday = /\bor\b/iu.test(text)
    ? undefined
    : onlyOne(
        [...text.matchAll(weekdayAsked())].map((match) =>
          (match[1] ?? "").toLowerCase()
        )
      );
  return { party, time, timeEitherHalf, weekday };
}

/** A people count on a summary line: "2 guests", "Party of 4", "Guests: 3". */
const partyShown = () =>
  new RegExp(
    [
      String.raw`(?<![\p{L}\p{N}])(\d{1,2})\s?(?:guests?|people|persons?|pax|adults?|diners?|covers?|travell?ers?|passengers?)(?![\p{L}])`,
      String.raw`(?<![\p{L}\p{N}])(?:party|table|group)\s(?:of|for)\s(\d{1,2})(?![\p{L}\p{N}])`,
      String.raw`(?<![\p{L}\p{N}])(?:party(?: size)?|guests?|people|persons?|diners|covers|pax)\s?:\s?(\d{1,2})(?![\p{L}\p{N}])`,
    ].join("|"),
    "giu"
  );
/** Children and infants on a line, who are counted with the adults. */
const othersShown = () =>
  /(?<![\p{L}\p{N}])(\d{1,2})\s?(?:child(?:ren)?|kids?|infants?)(?![\p{L}])/giu;

/** What the summary lines show, read as `goalOf` reads their words. */
function shownOf(booked: readonly string[]): AskedGoal {
  const parties: number[] = [];
  const times: number[] = [];
  const days: string[] = [];
  for (const line of booked) {
    const text = line.normalize("NFKC");
    const counts = [...text.matchAll(partyShown())]
      .map((match) => Number(match.slice(1).find(Boolean)))
      .filter((value) => Number.isFinite(value) && value > 0);
    const others = [...text.matchAll(othersShown())].reduce(
      (sum, match) => sum + Number(match[1] ?? "0"),
      0
    );
    if (counts.length > 0) {
      parties.push(counts.reduce((sum, value) => sum + value, 0) + others);
    }
    times.push(...[...text.matchAll(timeAsked())].map(minutesOf));
    days.push(
      ...[...text.matchAll(weekdayAsked())].map((match) =>
        (match[1] ?? "").toLowerCase()
      )
    );
  }
  return {
    party: onlyOne(parties),
    time: onlyOne(times),
    weekday: onlyOne(days),
  };
}

/** Where the page's booking contradicts what they asked: each as what they asked and what shows. */
export interface GoalConflict {
  readonly party?: readonly [number, number] | undefined;
  readonly time?: readonly [number, number] | undefined;
  readonly weekday?: readonly [string, string] | undefined;
}

/**
 * The page's summary against their words: a conflict only where both name exactly one value and
 * the two differ. A summary that shows none, or several, is no conflict here: the question they
 * are asked names the summary as it is, or says it could not be read.
 */
export function conflictOf(
  goal: AskedGoal,
  booked: readonly string[] | undefined
): GoalConflict | undefined {
  if (booked === undefined || booked.length === 0) return undefined;
  const shown = shownOf(booked);
  const party =
    goal.party !== undefined &&
    shown.party !== undefined &&
    goal.party !== shown.party
      ? ([goal.party, shown.party] as const)
      : undefined;
  const halfDay = 12 * 60;
  const sameTime =
    goal.time === shown.time ||
    (goal.timeEitherHalf === true &&
      goal.time !== undefined &&
      shown.time !== undefined &&
      goal.time % halfDay === shown.time % halfDay);
  const time =
    goal.time !== undefined && shown.time !== undefined && !sameTime
      ? ([goal.time, shown.time] as const)
      : undefined;
  const weekday =
    goal.weekday !== undefined &&
    shown.weekday !== undefined &&
    goal.weekday !== shown.weekday
      ? ([goal.weekday, shown.weekday] as const)
      : undefined;
  if (party === undefined && time === undefined && weekday === undefined) {
    return undefined;
  }
  return { party, time, weekday };
}

function timeWords(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const half = hours >= 12 ? "pm" : "am";
  const shown = hours % 12 === 0 ? 12 : hours % 12;
  return rest === 0
    ? `${String(shown)} ${half}`
    : `${String(shown)}:${String(rest).padStart(2, "0")} ${half}`;
}

const weekdayNames = {
  sun: "Sunday",
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
} as const;

/** A weekday's whole name, from its first three letters. */
function dayName(key: string) {
  return (
    Object.entries(weekdayNames).find(([short]) => short === key)?.[1] ?? key
  );
}

/** "2 people", "1 person". */
function peopleWords(size: number) {
  return `${String(size)} ${size === 1 ? "person" : "people"}`;
}

/** What the question says of a conflict: " You asked for 2 people at 7 pm; this is for 4 at 8 pm." */
export function conflictLine(conflict: GoalConflict | undefined) {
  if (conflict === undefined) return "";
  const asked: string[] = [];
  const shown: string[] = [];
  if (conflict.party) {
    asked.push(peopleWords(conflict.party[0]));
    shown.push(peopleWords(conflict.party[1]));
  }
  if (conflict.weekday) {
    asked.push(`on ${dayName(conflict.weekday[0])}`);
    shown.push(`on ${dayName(conflict.weekday[1])}`);
  }
  if (conflict.time) {
    asked.push(`at ${timeWords(conflict.time[0])}`);
    shown.push(`at ${timeWords(conflict.time[1])}`);
  }
  return ` You asked for ${asked.join(" ")}, and this is for ${shown.join(" ")}.`;
}

export const actionGuardQuestionId = "press_matches_ask";
/** Its seed, which frames the page and their words as data (decision PRG82). */
export const actionGuardArtifact = "question/browser.press-matches-ask";
export const actionGuardCacheKey = "press-matches-ask-v1";
/** Only a clear yes lets a press go with no question of its own. */
export const actionGuardThresholds = { goesFrom: 0.8 } as const;
/** The most the guard's question waits: late asks them. */
export const actionGuardMs = 2000;

/**
 * The typed question: does this press do what they asked and nothing more? Their words, the
 * press, the page's total and what its summary shows are fields of their own; page text is data.
 */
export function actionGuardQuestion(
  prompts: RegistryView,
  input: {
    readonly asked: string;
    readonly button: string;
    readonly site: string;
    readonly total: string;
    readonly booked: readonly string[];
    readonly page: string;
  }
): DecideQuestion {
  // Each part is cut here, as before, and framed by the seed as data (PRG82).
  return asDecideQuestion(
    prompts.question(actionGuardArtifact, {
      asked: input.asked.slice(0, 600),
      button: input.button.slice(0, 200),
      site: input.site.slice(0, 200),
      total: input.total.slice(0, 60),
      booked: input.booked.join("\n").slice(0, 400),
      page: input.page.slice(0, 1500),
    })
  );
}
