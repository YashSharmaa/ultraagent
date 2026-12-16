/**
 * A flight's status page, read in code with no model (decision TR5). The page has to name the
 * flight; what it says of it is read from its own words beside that name: a state from a closed
 * list (cancelled, diverted, landed, departed, boarding, delayed, on time, scheduled), the time it
 * now leaves where a label says which time it is, the delay as written or worked out from those
 * times, and the gate and terminal. A departures board that lists many flights is read only around
 * this one. A page that does not name the flight, or says nothing of it, is unreadable, never a
 * guess: the watch counts it as a failed read. Pure.
 */
import type { FlightState, TripLeg } from "./model";
import { clockOfWords } from "./ticket";
import { clockOfWall, minutesOfClock } from "./time";

export type StatusRead =
  | {
      readonly outcome: "read";
      readonly state: FlightState;
      /** When it now leaves (or left), "HH:MM" on the clock where it leaves. */
      readonly departs?: string | undefined;
      readonly delayMinutes?: number | undefined;
      readonly gate?: string | undefined;
      readonly terminal?: string | undefined;
    }
  | {
      readonly outcome: "unreadable";
      readonly reason: "no_flight" | "no_state";
    };

/** The state words, strongest first: a page that says "delayed" and "cancelled" is cancelled. */
const stateWords: readonly (readonly [FlightState, RegExp])[] = [
  ["cancelled", /\bcancel+ed\b/iu],
  ["diverted", /\bdiverted\b/iu],
  ["landed", /\b(?:landed|arrived)\b/iu],
  ["departed", /\b(?:departed|took off|airborne|in the air|en route)\b/iu],
  ["boarding", /\b(?:boarding|gate open|final call)\b/iu],
  ["delayed", /\bdelay(?:ed)?\b/iu],
  ["on_time", /\b(?:on time|on schedule)\b/iu],
];

const clock = String.raw`(\d{1,2}[:.]\d{2}(?:\s?[ap]\.?m\.?)?)`;
const scheduledLabel = new RegExp(
  String.raw`\b(?:scheduled|sched\.?|std|planned|originally|original(?:ly)? scheduled|was)\b[^\d\n]{0,24}${clock}`,
  "iu"
);
const estimatedLabel = new RegExp(
  String.raw`\b(?:estimated|expected|revised|new time|new departure|now departs|now|etd|est\.?|updated)\b[^\d\n]{0,24}${clock}`,
  "iu"
);
const actualLabel = new RegExp(
  String.raw`\b(?:actual|departed|took off|atd)\b[^\d\n]{0,24}${clock}`,
  "iu"
);

function lineOf(text: string) {
  return text.replaceAll(/\s+/gu, " ").trim();
}

/** A designator as the page may print this flight: "QF1", "QF 1", "QF 001", "QF-1". */
function designatorPattern(leg: Pick<TripLeg, "carrier" | "number">) {
  const digits = leg.number.replace(/[A-Z]$/u, "");
  const suffix = leg.number.slice(digits.length);
  return new RegExp(
    `(?<![A-Z0-9])${leg.carrier}\\s?-?0*${digits}${suffix}(?![0-9])`,
    "u"
  );
}

/**
 * Another flight's designator, which ends this one's part of a board. A duration such as "2H 10M"
 * is not one: a designator's number is never followed by a letter here.
 */
const anyDesignator =
  /(?<![A-Z0-9])(?:[A-Z][A-Z0-9]|[0-9][A-Z])\s?-?\d{1,4}(?![0-9A-Z])/u;

/** The lines that are about this flight: all of a page about it, or its own part of a board. */
function windowOf(
  lines: readonly string[],
  leg: Pick<TripLeg, "carrier" | "number">
) {
  const ours = designatorPattern(leg);
  const at = lines.findIndex((line) => ours.test(line.toUpperCase()));
  if (at === -1) return undefined;
  const after = lines.slice(at + 1);
  const next = after.findIndex(
    (line) =>
      anyDesignator.test(line.toUpperCase()) && !ours.test(line.toUpperCase())
  );
  const end = next === -1 ? lines.length : at + 1 + next;
  // A heading just above the flight can carry its state, but never another flight's.
  let start = at;
  while (start > 0 && at - start < 3) {
    const above = lines[start - 1] ?? "";
    if (anyDesignator.test(above.toUpperCase())) break;
    start -= 1;
  }
  return lines.slice(start, Math.min(end, at + 25));
}

/** "delayed 2h 10m", "delayed by 130 minutes", "2 hours late", as minutes. */
function writtenDelay(text: string) {
  const hours =
    /\bdelay(?:ed)?\s*(?:by\s*)?(\d{1,2})\s*(?:h|hrs?|hours?)\b(?:\s*(?:and\s*)?(\d{1,2})\s*(?:m|mins?|minutes?)\b)?/iu.exec(
      text
    ) ??
    /\b(\d{1,2})\s*(?:h|hrs?|hours?)\b(?:\s*(\d{1,2})\s*(?:m|mins?|minutes?)\b)?\s*(?:late|delay)/iu.exec(
      text
    );
  if (hours) return Number(hours[1]) * 60 + Number(hours[2] ?? "0");
  const minutes =
    /\bdelay(?:ed)?\s*(?:by\s*)?(\d{1,4})\s*(?:m|mins?|minutes?)\b/iu.exec(
      text
    ) ?? /\b(\d{1,4})\s*(?:m|mins?|minutes?)\s*(?:late|delay)/iu.exec(text);
  return minutes ? Number(minutes[1]) : undefined;
}

/** How far one clock is after another, across midnight either way. */
function minutesAfter(later: string, earlier: string) {
  let difference = minutesOfClock(later) - minutesOfClock(earlier);
  if (difference < -12 * 60) difference += 24 * 60;
  if (difference > 12 * 60) difference -= 24 * 60;
  return difference;
}

function cleanCode(value: string | undefined, most: number) {
  const code = value?.trim().toUpperCase();
  return code === undefined || code === "" || code.length > most
    ? undefined
    : code;
}

/** One status page's words, read for this leg. */
export function readStatusPage(input: {
  readonly text: string;
  readonly leg: Pick<TripLeg, "carrier" | "number" | "departs">;
}): StatusRead {
  const lines = input.text
    .split(/\n+/u)
    .map(lineOf)
    .filter((line) => line !== "");
  const window = windowOf(lines, input.leg);
  if (!window) return { outcome: "unreadable", reason: "no_flight" };
  const words = window.join("\n");
  const state = stateWords.find(([, pattern]) => pattern.test(words))?.[0];
  const ticketClock = clockOfWall(input.leg.departs);
  const scheduled =
    clockOfWords(scheduledLabel.exec(words)?.[1]) ?? ticketClock;
  const actual = clockOfWords(actualLabel.exec(words)?.[1]);
  const estimated = clockOfWords(estimatedLabel.exec(words)?.[1]);
  const departs = actual ?? estimated;
  const written = writtenDelay(words);
  const worked =
    departs === undefined
      ? undefined
      : Math.max(0, minutesAfter(departs, scheduled));
  const delayMinutes = written ?? worked;
  if (state === undefined && departs === undefined && written === undefined) {
    return { outcome: "unreadable", reason: "no_state" };
  }
  const read: FlightState =
    state ??
    ((delayMinutes ?? 0) >= 15
      ? "delayed"
      : departs === undefined
        ? "scheduled"
        : "on_time");
  const gate = cleanCode(
    /\bgate\s*:?\s*([A-Z]?\d{1,3}[A-Z]?)\b/iu.exec(words)?.[1],
    12
  );
  const terminal = cleanCode(
    /\b(?:terminal|term\.?)\s*:?\s*([A-Z0-9]{1,3})\b/iu.exec(words)?.[1] ??
      /(?<![A-Z0-9])T([1-9][A-Z]?)(?![A-Z0-9])/u.exec(words)?.[1],
    16
  );
  return {
    outcome: "read",
    state: read,
    departs,
    // A cancelled flight has no delay to say, and one on time has none.
    delayMinutes:
      read === "cancelled" || delayMinutes === undefined || delayMinutes <= 0
        ? undefined
        : Math.min(delayMinutes, 2880),
    gate,
    terminal,
  };
}
