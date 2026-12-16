/**
 * What time it is somewhere, and what it will be. A model that does this in its head gets it
 * wrong: on the first phone test it told someone in India 1:43 pm for what was 1:13 pm, from
 * UTC, by hand. So nothing a person hears comes from a model's arithmetic. Pure.
 */

/** Whether this names a real zone. Letters like "EST" are in `stated.ts`, not here. */
export function isZone(zone: string) {
  if (zone !== "UTC" && !zone.includes("/")) return false;
  try {
    return (
      new Intl.DateTimeFormat("en-GB", { timeZone: zone }).format(0) !== ""
    );
  } catch {
    return false;
  }
}

/** Minutes ahead of UTC, in this zone, at this moment. */
export function offsetMinutes(at: number, zone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((candidate) => candidate.type === type)?.value ?? 0);
  const asIfUtc = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second")
  );
  return Math.round((asIfUtc - at) / 60_000);
}

function zoneName(at: number, zone: string) {
  return (
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "long" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value ?? zone
  );
}

const dayOf = (at: number, zone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(at);

const hourOf = (at: number, zone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(at);

/** The way a person says a time, somewhere, at some moment. */
function spokenTime(at: number, zone: string) {
  return {
    time: hourOf(at, zone),
    day: dayOf(at, zone),
    zoneName: zoneName(at, zone),
  };
}

/** A time on their clock, the way it would be said: "5:30 am". */
export function spokenClock(at: number, zone: string) {
  return hourOf(at, zone);
}

/** A date, the way it would be said: "1 December". */
export function spokenDate(at: number, zone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    day: "numeric",
    month: "long",
  }).format(at);
}

/** For the note a turn is told. `at` is the person's own now. */
export function nowLine(at: number, zone: string) {
  const year = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
  }).format(at);
  const { time, day, zoneName: name } = spokenTime(at, zone);
  return `${day} ${year} at ${time} ${name} (${zone})`;
}

/** The date for someone whose zone nobody knows. A day out is the most it can be wrong by. */
export function roughDate(at: number) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(at);
}

const wallClock =
  /^(?:(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})[T ])?(?<hour>\d{1,2}):(?<minute>\d{2})$/u;

/**
 * The moment a clock in this zone shows this. A time the clock skips, going to summer time,
 * comes out an hour on, and a time it shows twice, coming back, is the first of the two.
 */
function moment(text: string, zone: string, now: number): number | undefined {
  const groups = wallClock.exec(text.trim())?.groups;
  if (!groups) return undefined;
  const hour = Number(groups.hour);
  const minute = Number(groups.minute);
  if (hour > 23 || minute > 59) return undefined;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(
    now
  );
  const [year, month, day] = groups.year
    ? [Number(groups.year), Number(groups.month), Number(groups.day)]
    : today.split("-").map(Number);
  const naive = Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour, minute);
  const first = naive - offsetMinutes(naive, zone) * 60_000;
  const second = naive - offsetMinutes(first, zone) * 60_000;
  return second + offsetMinutes(second, zone) * 60_000 === naive
    ? second
    : first;
}

/**
 * The next time a clock in this zone shows a time with no date (the founders' rule, decision
 * DLN4): today if it is still to come, and the same time tomorrow if it has already passed, which
 * is said and never asked about. A time given with its date is that date's, past or not. The zone
 * is the person's own unless they said the time is another place's: a city named beside it in the
 * same message, such as one they asked the time in, does not move it.
 */
export function nextOnClock(
  text: string,
  zone: string,
  now: number
): { readonly at: number; readonly nextDay: boolean } | undefined {
  const read = moment(text, zone, now);
  if (read === undefined) return undefined;
  if (wallClock.exec(text.trim())?.groups?.year !== undefined || read > now) {
    return { at: read, nextDay: false };
  }
  const [year = 0, month = 1, day = 1] = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
  })
    .format(now)
    .split("-")
    .map(Number);
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1))
    .toISOString()
    .slice(0, 10);
  const clock = text.trim().padStart(5, "0");
  const next = moment(`${tomorrow}T${clock}`, zone, now);
  return next === undefined ? undefined : { at: next, nextDay: true };
}

/** A clock time `days` on from today on this zone's clock (EVA2), or undefined if unreadable. */
function onDay(
  days: number,
  clock: string | undefined,
  zone: string,
  now: number
) {
  if (clock === undefined || !/^\d{1,2}:\d{2}$/u.test(clock.trim())) {
    return undefined;
  }
  const [year = 0, month = 1, day = 1] = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
  })
    .format(now)
    .split("-")
    .map(Number);
  const on = new Date(Date.UTC(year, month - 1, day + days));
  // A day past what a date can hold is no day (EVA9), never a thrown RangeError.
  if (Number.isNaN(on.getTime())) return undefined;
  const date = on.toISOString().slice(0, 10);
  return moment(`${date}T${clock.trim().padStart(5, "0")}`, zone, now);
}

export type TimeAnswer =
  | {
      readonly time: string;
      readonly day: string;
      readonly zoneName: string;
      readonly zone: string;
      /** Whether that is still today for whoever is asking. */
      readonly today: boolean;
      /** The moment itself, to the second, for whatever has to happen then. */
      readonly instant: string;
      /** A time with no date that had already passed today, so this is tomorrow's (DLN4). */
      readonly nextDay?: true | undefined;
      /** The shown zone's offset at that moment, as "UTC+5:30". */
      readonly utcOffset: string;
      /**
       * How far the other city's clock is from theirs, worked out here (VCE3): "10 hours 30 minutes
       * behind theirs". Only where a second zone is in it and theirs is known.
       */
      readonly fromTheirs?: string | undefined;
    }
  /** So many minutes from now, with nobody's clock to read it on. It is still a moment. */
  | {
      readonly instant: string;
      readonly inMinutes: number;
      readonly zone?: undefined;
    }
  | { readonly problem: "no_zone" | "bad_time" | "bad_zone" };

/**
 * A time worked out properly. Now, or minutes from now, or a time on a clock somewhere, as it
 * reads in the person's own zone or in any other. With no zone to read it in there is no clock
 * time to give, because the only one left would be UTC, and that is nobody's time. Minutes from
 * now need no clock at all, so those come back as the moment itself.
 */
export function timeAt(input: {
  readonly now: number;
  /** Where the person is, when anyone knows. */
  readonly zone?: string | undefined;
  readonly inMinutes?: number | undefined;
  /**
   * Whole days from now on their clock (EVA2): that day at `at` where it gives a clock time, and
   * at `dayStartsAt` where it gives none, never the clock time it is now.
   */
  readonly inDays?: number | undefined;
  /** When their day starts, as `08:00`: the end of their quiet hours. */
  readonly dayStartsAt?: string | undefined;
  /** A time on a clock: `20:00`, the next time it shows that (`nextOnClock`), or `2026-11-05T20:00`. */
  readonly at?: string | undefined;
  /** Whose clock that is. Theirs, unless this says. */
  readonly atZone?: string | undefined;
  /** Where to read the answer. Theirs, unless this says. */
  readonly showIn?: string | undefined;
}): TimeAnswer {
  const { now, zone, at, atZone, showIn } = input;
  if ([atZone, showIn, zone].some((name) => name && !isZone(name))) {
    return { problem: "bad_zone" };
  }
  const { inDays } = input;
  // Whole days ahead, as the tool's own bounds say: never none, a part of one or one gone (EVA9).
  if (inDays !== undefined && !(Number.isSafeInteger(inDays) && inDays >= 1)) {
    return { problem: "bad_time" };
  }
  const dayClock = atZone ?? zone;
  // With no clock to read a day on, whole days are so many minutes from now.
  const inMinutes =
    inDays === undefined
      ? input.inMinutes
      : dayClock
        ? undefined
        : inDays * 24 * 60;
  let instant = now + (inMinutes ?? 0) * 60_000;
  // Past what a date can hold is no time, never a thrown RangeError (EVA9).
  if (Number.isNaN(new Date(instant).getTime())) return { problem: "bad_time" };
  let nextDay = false;
  if (inDays !== undefined && dayClock) {
    const read = onDay(inDays, at ?? input.dayStartsAt, dayClock, now);
    if (read === undefined) return { problem: "bad_time" };
    instant = read;
  } else if (at !== undefined) {
    const clockZone = atZone ?? zone;
    if (!clockZone) return { problem: "no_zone" };
    const read = nextOnClock(at, clockZone, now);
    if (read === undefined) return { problem: "bad_time" };
    instant = read.at;
    nextDay = read.nextDay;
  }
  const shownIn = showIn ?? zone ?? atZone;
  if (!shownIn) {
    return at === undefined && inMinutes !== undefined
      ? {
          instant: new Date(instant).toISOString(),
          inMinutes,
        }
      : { problem: "no_zone" };
  }
  const other =
    shownIn !== zone ? shownIn : atZone !== zone ? atZone : undefined;
  const gap =
    zone !== undefined && other !== undefined
      ? gapWords(offsetMinutes(instant, other) - offsetMinutes(instant, zone))
      : undefined;
  const answer = {
    ...spokenTime(instant, shownIn),
    zone: shownIn,
    utcOffset: offsetWords(offsetMinutes(instant, shownIn)),
    today: dayOf(instant, shownIn) === dayOf(now, shownIn),
    instant: new Date(instant).toISOString(),
  };
  const shown = gap === undefined ? answer : { ...answer, fromTheirs: gap };
  return nextDay ? { ...shown, nextDay: true } : shown;
}

/** An offset from UTC the way it is written: "UTC+5:30", "UTC-5", "UTC". */
function offsetWords(minutes: number) {
  if (minutes === 0) return "UTC";
  const size = Math.abs(minutes);
  const rest = size % 60;
  return `UTC${minutes > 0 ? "+" : "-"}${String(Math.floor(size / 60))}${rest === 0 ? "" : `:${String(rest).padStart(2, "0")}`}`;
}

/** How far another clock is from theirs, in words (VCE3): "10 hours 30 minutes behind theirs". */
function gapWords(minutes: number) {
  if (minutes === 0) return "the same as theirs";
  const size = Math.abs(minutes);
  const hours = Math.floor(size / 60);
  const rest = size % 60;
  const parts = [
    ...(hours > 0 ? [`${String(hours)} hour${hours === 1 ? "" : "s"}`] : []),
    ...(rest > 0 ? [`${String(rest)} minutes`] : []),
  ];
  return `${parts.join(" ")} ${minutes > 0 ? "ahead of" : "behind"} theirs`;
}
