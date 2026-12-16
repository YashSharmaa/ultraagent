/**
 * Finding a time across companies and time zones (GAP-86, W-18 to W-20). Whoever's calendar can
 * be seen is held to it exactly: a slot never sits on anything they have. Everyone else is held to
 * working hours on their own clock, as well as can be: a slot inside everyone's hours comes first,
 * and where none exists that is said plainly, with who each slot stretches and how. Nobody is put
 * in their night if anything else is left. Every time is said on each person's own clock, with
 * their zone's letters and the day named, because 9 am on Thursday in Gurugram is Wednesday
 * evening in San Francisco. Pure.
 */
import { zoneShown } from "../safety/when-said";

export interface SlotPerson {
  readonly name: string;
  /** IANA, such as "Asia/Kolkata". */
  readonly zone: string;
  /** Minutes after their local midnight. 9:00 to 18:00 when nobody said. */
  readonly hours?: { readonly from: number; readonly to: number } | undefined;
  /** What their calendar holds, where it can be seen. Undefined where it cannot. */
  readonly busy?:
    | readonly { readonly start: number; readonly end: number }[]
    | undefined;
}

export interface SlotView {
  readonly name: string;
  /** "Thu 12 Nov, 9:00 am IST". */
  readonly shown: string;
  readonly inHours: boolean;
  /** Before their day starts, or after it ends, and by how much. */
  readonly stretch: "early" | "late" | "weekend" | "night" | undefined;
}

export interface FoundSlot {
  readonly start: number;
  readonly end: number;
  readonly people: readonly SlotView[];
}

export interface SlotSearch {
  readonly slots: readonly FoundSlot[];
  /** Some free time sat inside everyone's hours. When false, the answer has to say so. */
  readonly everyoneInHours: boolean;
  /** Free times that were weighed, for the record. */
  readonly weighed: number;
}

const defaultHours = { from: 9 * 60, to: 18 * 60 } as const;
/** Their night, on their own clock: a slot here is the last thing anyone gets. */
const night = { from: 22 * 60, to: 7 * 60 } as const;
const minuteMs = 60_000;

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const months = [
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

/** The wall clock in a zone at an instant. */
export function localParts(at: number, zone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(at).map((part) => [part.type, part.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: weekdays.findIndex((name) => name === parts.weekday),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function clockSaid(minutes: number) {
  const hour = Math.floor(minutes / 60) % 24;
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(twelve)}:${String(minutes % 60).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
}

/** "Thu 12 Nov, 9:00 am IST": the day and the clock where they are, with their zone named. */
export function shownIn(at: number, zone: string) {
  const local = localParts(at, zone);
  const letters = zoneShown(zone, at) ?? zone;
  return `${weekdays[local.weekday] ?? ""} ${String(local.day)} ${months[local.month - 1] ?? ""}, ${clockSaid(local.minutes)} ${letters}`;
}

const inNight = (minutes: number) =>
  minutes >= night.from || minutes < night.to;

/** How one person sits with a slot, and what it costs them. Zero is inside their day. */
function weigh(person: SlotPerson, start: number, end: number) {
  const hours = person.hours ?? defaultHours;
  const from = localParts(start, person.zone);
  const to = localParts(end - minuteMs, person.zone);
  const weekend = from.weekday === 0 || from.weekday === 6;
  const sameDay = from.day === to.day;
  const startsIn = from.minutes >= hours.from && from.minutes < hours.to;
  const endsIn = sameDay && to.minutes >= hours.from && to.minutes < hours.to;
  const inHours = !weekend && startsIn && endsIn;
  const dark = inNight(from.minutes) || inNight(to.minutes);
  let cost = 0;
  let stretch: SlotView["stretch"];
  if (!inHours) {
    if (dark) {
      cost = 10_000;
      stretch = "night";
    } else if (weekend) {
      cost = 5000;
      stretch = "weekend";
    } else if (from.minutes < hours.from) {
      cost = hours.from - from.minutes;
      stretch = "early";
    } else {
      cost = Math.max(1, to.minutes + 1 - hours.to);
      stretch = "late";
    }
  }
  return {
    cost,
    view: {
      name: person.name,
      shown: shownIn(start, person.zone),
      inHours,
      stretch,
    } satisfies SlotView,
  };
}

const overlaps = (
  busy: readonly { readonly start: number; readonly end: number }[] | undefined,
  start: number,
  end: number
) => (busy ?? []).some((block) => block.start < end && block.end > start);

/**
 * The best `count` slots of `minutes` between `from` and `to`, on a `stepMinutes` grid, each
 * free on every calendar that can be seen. One a day first, on the first person's clock, so three
 * slots are three choices and not one afternoon three ways.
 */
export function findSlots(request: {
  readonly people: readonly SlotPerson[];
  readonly from: number;
  readonly to: number;
  readonly minutes: number;
  readonly count: number;
  readonly now: number;
  readonly stepMinutes?: number | undefined;
}): SlotSearch {
  const step = (request.stepMinutes ?? 30) * minuteMs;
  const length = request.minutes * minuteMs;
  const earliest = Math.max(request.from, request.now + 60 * minuteMs);
  const first = Math.ceil(earliest / step) * step;
  const candidates: {
    start: number;
    worst: number;
    cost: number;
    views: SlotView[];
  }[] = [];
  for (let start = first; start + length <= request.to; start += step) {
    const end = start + length;
    if (request.people.some((person) => overlaps(person.busy, start, end))) {
      continue;
    }
    const weighed = request.people.map((person) => weigh(person, start, end));
    candidates.push({
      start,
      // The fairest first: nobody stretched far, then the least stretch in all.
      worst: Math.max(0, ...weighed.map(({ cost }) => cost)),
      cost: weighed.reduce((sum, { cost }) => sum + cost, 0),
      views: weighed.map(({ view }) => view),
    });
  }
  const everyoneInHours = candidates.some((candidate) => candidate.cost === 0);
  const ranked = candidates.toSorted(
    (left, right) =>
      left.worst - right.worst ||
      left.cost - right.cost ||
      left.start - right.start
  );
  const anchor = request.people[0]?.zone ?? "UTC";
  const dayOf = (at: number) => {
    const local = localParts(at, anchor);
    return `${String(local.year)}-${String(local.month)}-${String(local.day)}`;
  };
  const chosen: typeof candidates = [];
  const days = new Set<string>();
  for (const candidate of ranked) {
    if (chosen.length >= request.count) break;
    // A slot in someone's night only when nothing better is left at all.
    if (
      candidate.worst >= 10_000 &&
      ranked[0] !== undefined &&
      ranked[0].worst < 10_000
    ) {
      break;
    }
    const day = dayOf(candidate.start);
    if (days.has(day)) continue;
    days.add(day);
    chosen.push(candidate);
  }
  for (const candidate of ranked) {
    if (chosen.length >= request.count) break;
    if (!chosen.includes(candidate) && candidate.worst < 10_000) {
      chosen.push(candidate);
    }
  }
  return {
    slots: chosen
      .toSorted((left, right) => left.start - right.start)
      .map((candidate) => ({
        start: candidate.start,
        end: candidate.start + length,
        people: candidate.views,
      })),
    everyoneInHours,
    weighed: candidates.length,
  };
}

/** One instant someone proposed, said on everyone's clock, and whether it is free where we can see. */
export function slotAt(
  people: readonly SlotPerson[],
  start: number,
  minutes: number
): FoundSlot & { readonly free: boolean } {
  const end = start + minutes * minuteMs;
  return {
    start,
    end,
    people: people.map((person) => weigh(person, start, end).view),
    free: !people.some((person) => overlaps(person.busy, start, end)),
  };
}

/** A person's stretch in words, for the line that names who a slot stretches. */
export function stretchSaid(view: SlotView) {
  switch (view.stretch) {
    case "early":
      return `early for ${view.name}`;
    case "late":
      return `late for ${view.name}`;
    case "weekend":
      return `on the weekend for ${view.name}`;
    case "night":
      return `the middle of the night for ${view.name}`;
    default:
      return undefined;
  }
}

/** The wall time in a zone, as an instant: "Thursday 9am your time" read on the right clock. */
export function instantAt(
  local: {
    readonly year: number;
    readonly month: number;
    readonly day: number;
    readonly minutes: number;
  },
  zone: string
) {
  const guess = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    Math.floor(local.minutes / 60),
    local.minutes % 60
  );
  // Two passes settle the zone's offset, daylight saving included.
  let at = guess;
  for (let pass = 0; pass < 2; pass += 1) {
    const seen = localParts(at, zone);
    const seenAt = Date.UTC(
      seen.year,
      seen.month - 1,
      seen.day,
      Math.floor(seen.minutes / 60),
      seen.minutes % 60
    );
    at += guess - seenAt;
  }
  return at;
}
