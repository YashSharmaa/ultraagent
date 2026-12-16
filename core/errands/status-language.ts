/**
 * The errand status lines in the language they asked in (CV-7, decision KB9): the same fixed lines,
 * written in that language, and times said its way, so "9:00 am" never sits in a Hindi reply.
 * Keyed as `stillWorkingIn` is, by what `languageKeyOf` reads: a script, or Hindi in Latin letters.
 * Written here and not yet read by a native speaker (the founders' native reader, L350). A language
 * with no lines here gets the English ones, times included. Pure.
 */
import { z } from "zod";
import { spokenDate } from "../turn/timezone/clock";

const copyText = z.string().min(1);

/** The status lines one language has. Any left out stay in English. */
const statusLinesSchema = z.strictObject({
  statusJob: copyText.optional(),
  statusJobQueued: copyText.optional(),
  statusJobChecking: copyText.optional(),
  statusAsking: copyText.optional(),
  statusParts: copyText.optional(),
  statusPaused: copyText.optional(),
  statusWatch: copyText.optional(),
  statusWatchLast: copyText.optional(),
  statusTrip: copyText.optional(),
  statusRoutine: copyText.optional(),
  statusRoutineRunning: copyText.optional(),
  statusReminder: copyText.optional(),
  statusLoop: copyText.optional(),
  statusLoopOurs: copyText.optional(),
  statusMore: copyText.optional(),
});

/**
 * How a language says a time: seconds and minutes run, and a clock time with the part of the day
 * in front, as Hindi says "सुबह 9:00 बजे". `{{n}}`, `{{clock}}`, `{{day}}`, `{{period}}`, `{{time}}`.
 */
const timeWordsSchema = z.strictObject({
  seconds: copyText,
  minutes: copyText,
  today: copyText,
  tomorrow: copyText,
  onDay: copyText,
  clock: copyText,
  morning: copyText,
  afternoon: copyText,
  evening: copyText,
  night: copyText,
  /** What a date is written in, such as `hi-IN`: "12 नवंबर". */
  locale: copyText,
  /** Said where a routine has no time yet, and a reminder is set with none. */
  nextTime: copyText,
  set: copyText,
});

export const statusLanguageSchema = z.strictObject({
  lines: statusLinesSchema.prefault({}),
  time: timeWordsSchema,
});

type StatusLanguage = z.infer<typeof statusLanguageSchema>;

export const statusInDefaults = {
  Devanagari: {
    lines: {
      statusJob:
        "{{handle}} {{label}}: {{elapsed}} से चल रहा है, {{sources}} स्रोत पढ़े",
      statusJobQueued: "{{handle}} {{label}}: अपनी बारी का इंतज़ार",
      statusJobChecking: "{{handle}} {{label}}: जो मिला उसे जाँच रहा हूँ",
      statusAsking: "{{handle}} {{label}}: आपके जवाब का इंतज़ार: {{question}}",
      statusParts: "{{total}} में से {{done}} हिस्से पूरे",
      statusPaused: "{{handle}} {{label}}: रुका हुआ",
      statusWatch: "{{handle}} {{label}}: नज़र रख रहा हूँ",
      statusWatchLast:
        "{{handle}} {{label}}: नज़र रख रहा हूँ, पिछली बार {{value}}",
      statusTrip: "{{handle}} {{label}}: नज़र रख रहा हूँ, अगली {{detail}}",
      statusRoutine: "{{handle}} {{label}}: अगली बार {{when}}",
      statusRoutineRunning: "{{handle}} {{label}}: अभी चल रहा है",
      statusReminder: "{{handle}} {{label}}: {{when}}",
      statusLoop: "{{handle}} {{label}}: आपके जवाब का इंतज़ार",
      statusLoopOurs: "{{handle}} {{label}}: मेरी सूची में",
      statusMore: "और {{count}}",
    },
    time: {
      seconds: "{{n}} सेकंड",
      minutes: "{{n}} मिनट",
      today: "आज {{clock}}",
      tomorrow: "कल {{clock}}",
      onDay: "{{day}} को {{clock}}",
      clock: "{{period}} {{time}} बजे",
      morning: "सुबह",
      afternoon: "दोपहर",
      evening: "शाम",
      night: "रात",
      locale: "hi-IN",
      nextTime: "अगले तय समय पर",
      set: "तय है",
    },
  },
  hinglish: {
    lines: {
      statusJob:
        "{{handle}} {{label}}: {{elapsed}} se chal raha hai, {{sources}} sources padhe",
      statusJobQueued: "{{handle}} {{label}}: apni baari ka intezaar",
      statusJobChecking:
        "{{handle}} {{label}}: jo mila use check kar raha hoon",
      statusAsking:
        "{{handle}} {{label}}: aapke jawab ka intezaar: {{question}}",
      statusParts: "{{total}} mein se {{done}} parts poore",
      statusPaused: "{{handle}} {{label}}: ruka hua",
      statusWatch: "{{handle}} {{label}}: nazar rakh raha hoon",
      statusWatchLast:
        "{{handle}} {{label}}: nazar rakh raha hoon, pichhli baar {{value}}",
      statusTrip: "{{handle}} {{label}}: nazar rakh raha hoon, agli {{detail}}",
      statusRoutine: "{{handle}} {{label}}: agli baar {{when}}",
      statusRoutineRunning: "{{handle}} {{label}}: abhi chal raha hai",
      statusReminder: "{{handle}} {{label}}: {{when}}",
      statusLoop: "{{handle}} {{label}}: aapke jawab ka intezaar",
      statusLoopOurs: "{{handle}} {{label}}: meri list mein",
      statusMore: "aur {{count}}",
    },
    time: {
      seconds: "{{n}} second",
      minutes: "{{n}} minute",
      today: "aaj {{clock}}",
      tomorrow: "kal {{clock}}",
      onDay: "{{day}} ko {{clock}}",
      clock: "{{period}} {{time}} baje",
      morning: "subah",
      afternoon: "dopahar",
      evening: "shaam",
      night: "raat",
      locale: "en-GB",
      nextTime: "agle tay time par",
      set: "set hai",
    },
  },
} as const satisfies Readonly<Record<string, StatusLanguage>>;

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** The hour and minute on their clock, from 0 to 23. */
function hourAndMinute(at: number, zone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) =>
    Number(parts.find((each) => each.type === type)?.value ?? "0");
  return { hour: part("hour"), minute: part("minute") };
}

function periodOf(hour: number, time: StatusLanguage["time"]) {
  if (hour >= 4 && hour < 12) return time.morning;
  if (hour >= 12 && hour < 16) return time.afternoon;
  if (hour >= 16 && hour < 20) return time.evening;
  return time.night;
}

/** What the status lines say, and how they say a time, in the language they asked in. */
interface StatusWords<TCopy> {
  readonly copy: TCopy;
  /** "4 min", "4 मिनट". */
  elapsed(ms: number): string | undefined;
  /** "today at 5:30 pm", "आज शाम 5:30 बजे". Undefined where the English is the caller's own. */
  when(at: number, now: number, zone: string | undefined): string | undefined;
  /**
   * "रविवार, 22 नवंबर को रात 8:00 बजे": the weekday and the date, never "today" or "tomorrow", so a
   * line read after midnight still says the day it means (OH11). Undefined where `when` is.
   */
  on(at: number, zone: string): string | undefined;
  readonly nextTime: string | undefined;
  readonly set: string | undefined;
}

/**
 * The status lines and time words for a language, over the English ones. A language with none
 * returns the copy as it is, and undefined for each time, so the caller's own English goes.
 */
export function statusWordsIn<TCopy extends object>(
  copy: TCopy,
  languages: Readonly<Record<string, StatusLanguage>>,
  language: string | undefined
): StatusWords<TCopy> {
  const chosen =
    language !== undefined && Object.hasOwn(languages, language)
      ? languages[language]
      : undefined;
  if (!chosen) {
    return {
      copy,
      elapsed: () => undefined,
      when: () => undefined,
      on: () => undefined,
      nextTime: undefined,
      set: undefined,
    };
  }
  const { time } = chosen;
  // A line a language leaves out stays in English.
  const lines = Object.fromEntries(
    Object.entries(chosen.lines).flatMap(
      ([key, line]: [string, string | undefined]) =>
        line === undefined ? [] : [[key, line]]
    )
  );
  const clock = (at: number, zone: string) => {
    const { hour, minute } = hourAndMinute(at, zone);
    const twelve = hour % 12 === 0 ? 12 : hour % 12;
    return fill(time.clock, {
      period: periodOf(hour, time),
      time: `${String(twelve)}:${String(minute).padStart(2, "0")}`,
    });
  };
  const day = (at: number, zone: string) => {
    try {
      return new Intl.DateTimeFormat(time.locale, {
        timeZone: zone,
        day: "numeric",
        month: "long",
      }).format(at);
    } catch {
      return spokenDate(at, zone);
    }
  };
  return {
    copy: { ...copy, ...lines },
    elapsed: (ms) => {
      const seconds = Math.max(1, Math.round(ms / 1000));
      return seconds < 90
        ? fill(time.seconds, { n: String(seconds) })
        : fill(time.minutes, { n: String(Math.round(seconds / 60)) });
    },
    when: (at, now, zone) => {
      const where = zone ?? "UTC";
      const said = clock(at, where);
      // The English clock reads the same day the same way, so the day is compared as it does.
      const dayOf = (moment: number) => spokenDate(moment, where);
      if (dayOf(at) === dayOf(now)) return fill(time.today, { clock: said });
      if (dayOf(at) === dayOf(now + 24 * 60 * 60_000)) {
        return fill(time.tomorrow, { clock: said });
      }
      return fill(time.onDay, { day: day(at, where), clock: said });
    },
    on: (at, zone) => {
      let dated: string;
      try {
        dated = new Intl.DateTimeFormat(time.locale, {
          timeZone: zone,
          weekday: "long",
          day: "numeric",
          month: "long",
        }).format(at);
      } catch {
        dated = spokenDate(at, zone);
      }
      return fill(time.onDay, { day: dated, clock: clock(at, zone) });
    },
    nextTime: time.nextTime,
    set: time.set,
  };
}
