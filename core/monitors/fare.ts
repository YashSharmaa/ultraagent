/**
 * A fare watch (decision WT2): "watch Delhi to Sydney on Fridays under ₹45,000". Each check opens
 * Google Flights' own results page for each date, in our browser, and reads it here in code with
 * no model: the page's "Cheapest from ₹42,021", and each result's airline, stops and price, as its
 * text writes them. A page that is not that search's results (another route, a "No results", an
 * "Oops", a sign-in wall) is unreadable, never a fare. What reaches an alert is the cheapest's
 * price, airline and stops, each cleaned as every word from outside is (`shownWords`). Pure.
 */
import { amountOf } from "../browser/read-options";
import { shownWords } from "./check";
import { inCurrency } from "./price-text";
import type { MonitorJudgement } from "./check";
import type { MonitorState, MonitorTarget } from "./model";

type FareTarget = Extract<MonitorTarget, { kind: "fare" }>;

/** One result as the page wrote it. */
interface FareRow {
  readonly priceMinor: number;
  readonly priceShown: string;
  readonly airline?: string | undefined;
  readonly stops?: string | undefined;
  readonly departs?: string | undefined;
}

/** What one results page said, or why it said nothing a fare can be read from. */
export type FareRead =
  | {
      readonly outcome: "read";
      readonly cheapestMinor: number;
      readonly rows: readonly FareRow[];
      /** The route as the page names it: "New Delhi to Sydney". */
      readonly route?: string | undefined;
      /** Google's own word on it: low, typical or high. */
      readonly insight?: "low" | "typical" | "high" | undefined;
    }
  | {
      readonly outcome: "unreadable";
      readonly reason: "not_results" | "no_fares" | "wrong_route" | "currency";
    };

const priceLine =
  /^(?:[₹$€£¥]|A\$|C\$|NZ\$|S\$|(?:Rs\.?|INR|AUD|USD|EUR|GBP|CAD|SGD|NZD|AED)\s?)\s?\d[\d,]*(?:\.\d{1,2})?$/u;
const clockLine = /^\d{1,2}:\d{2}\s?(?:[AaPp][Mm])?(?:\+\d)?$/u;
const stopsLine = /^(?:nonstop|non-stop|direct|\d+\s+stops?)$/iu;
const durationLine = /^\d+\s*hr(?:\s+\d+\s*min)?$|^\d+\s*min$/iu;
const emissionsLine = /\bco2e?\b|emissions/iu;

/** A results page's route, as its own title or route lines give it, by airport codes. */
function routeOf(lines: readonly string[], from: string, to: string) {
  // "DEL–SYD": the page writes each result's route with an en dash, sometimes a hyphen.
  const wanted = new RegExp(`^${from}\\s*[–—-]\\s*${to}$`, "u");
  return lines.some((line) => wanted.test(line));
}

/**
 * The rows of a results page: each result is its times, its airline, its duration, its route,
 * its stops and its price, in that order, and ends at the price.
 */
function rowsOf(lines: readonly string[], currency: string): FareRow[] {
  const rows: FareRow[] = [];
  let since = 0;
  for (const [index, line] of lines.entries()) {
    if (!priceLine.test(line)) continue;
    const block = lines.slice(since, index);
    since = index + 1;
    const amount = amountOf(line, currency);
    if (amount === undefined) continue;
    // A price that ends a block with no times and no stops is a heading's, not a result's.
    const departs = block.find((each) => clockLine.test(each));
    const stops = block.find((each) => stopsLine.test(each));
    if (departs === undefined || stops === undefined) continue;
    const durationAt = block.findIndex((each) => durationLine.test(each));
    // The airline is the line just before the duration, after the arrival time.
    const airline =
      durationAt > 0
        ? block
            .slice(0, durationAt)
            .findLast(
              (each) =>
                !clockLine.test(each) &&
                !/^[–—-]$/u.test(each) &&
                !emissionsLine.test(each)
            )
        : undefined;
    rows.push({
      priceMinor: amount,
      priceShown: line,
      airline: shownWords(airline, 60),
      stops: shownWords(stops, 30),
      departs,
    });
  }
  return rows;
}

/**
 * One Google Flights results page, read: its route has to be the search's, it has to say it
 * returned results, and at least one result has to show a price. The cheapest is the page's own
 * "Cheapest from" where it says one, else the lowest row.
 */
export function readFarePage(input: {
  readonly text: string;
  readonly title?: string | undefined;
  readonly from: string;
  readonly to: string;
  readonly currency: string;
}): FareRead {
  const lines = input.text
    .split(/\n+/u)
    .map((line) => line.replaceAll(/\s+/gu, " ").trim())
    .filter((line) => line !== "");
  const joined = lines.join("\n");
  if (!/\bresults? returned\b|\bsearch results\b/iu.test(joined)) {
    return { outcome: "unreadable", reason: "not_results" };
  }
  if (!routeOf(lines, input.from, input.to)) {
    return { outcome: "unreadable", reason: "wrong_route" };
  }
  const rows = rowsOf(lines, input.currency);
  // A page in another currency than the watch's is not a fare of it, whatever its numbers say.
  if (
    rows.length > 0 &&
    !rows.every((row) => inCurrency(row.priceShown, input.currency))
  ) {
    return { outcome: "unreadable", reason: "currency" };
  }
  const lowest = rows.reduce<FareRow | undefined>(
    (best, row) =>
      best === undefined || row.priceMinor < best.priceMinor ? row : best,
    undefined
  );
  if (!lowest) return { outcome: "unreadable", reason: "no_fares" };
  const cheapestShown = /\bcheapest\b\s*(?:\n\s*)?from\s+([^\n]+)/iu.exec(
    joined
  )?.[1];
  const cheapest =
    cheapestShown === undefined
      ? undefined
      : amountOf(cheapestShown.trim(), input.currency);
  const insight = /\bprices are currently (low|typical|high)\b/iu
    .exec(joined)?.[1]
    ?.toLowerCase();
  const route = /^(.+?)\s+to\s+(.+?)\s*\|\s*google flights$/iu.exec(
    input.title?.trim() ?? ""
  );
  return {
    outcome: "read",
    // The page's own cheapest can only be one of its rows, or lower than all it showed.
    cheapestMinor:
      cheapest !== undefined && cheapest <= lowest.priceMinor
        ? cheapest
        : lowest.priceMinor,
    rows,
    route: route
      ? shownWords(`${route[1] ?? ""} to ${route[2] ?? ""}`, 80)
      : undefined,
    insight:
      insight === "low" || insight === "typical" || insight === "high"
        ? insight
        : undefined,
  };
}

/** A drop this size or more is worth telling, when they named no line (WT2). */
const dropShare = 0.05;

/** The weekday a date falls on, 0 Sunday to 6 Saturday. */
function weekdayOf(date: string) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function addDays(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * The dates a fare watch reads now: for a watch on a weekday, the next ones of that day from today
 * where they are, as many as it was set with; otherwise those of its dates still ahead.
 */
export function fareDatesFrom(input: {
  readonly target: FareTarget;
  readonly today: string;
  readonly most: number;
}) {
  if (input.target.weekday !== undefined) {
    return nextWeekdays({
      weekday: input.target.weekday,
      from: input.today,
      count: Math.min(Math.max(input.target.dates.length, 1), input.most),
    });
  }
  return input.target.dates
    .filter((date) => date >= input.today)
    .toSorted()
    .slice(0, input.most);
}

/** The next dates of a weekday from a day on, `count` of them, for a watch set up as "Fridays". */
export function nextWeekdays(input: {
  readonly weekday: number;
  readonly from: string;
  readonly count: number;
}) {
  const dates: string[] = [];
  let day = input.from;
  while (weekdayOf(day) !== input.weekday) day = addDays(day, 1);
  for (let index = 0; index < input.count; index += 1) {
    dates.push(day);
    day = addDays(day, 7);
  }
  return dates;
}

/** What a fare hit says: which date, what it is now, against what, and the cheapest's row. */
export interface FareHit {
  readonly kind: "fare";
  readonly how: "under" | "drop";
  readonly date: string;
  readonly route: string;
  readonly nowMinor: number;
  readonly wasMinor: number;
  readonly belowMinor?: number | undefined;
  readonly currency: string;
  readonly airline?: string | undefined;
  readonly stops?: string | undefined;
}

type FareState = NonNullable<MonitorState["fare"]>;
type FareDate = FareState["dates"][number];

/**
 * One check of a fare watch, over the dates it read. The first look at a date sets where it starts
 * from. A line they named is crossed when the cheapest goes under it from at or above it; with no
 * line, a drop of 5% or more from the last fare told (or first seen) is worth saying. At most one
 * date is told in a check, the cheapest of those that moved, so one check is one message.
 */
export function judgeFare(input: {
  readonly target: FareTarget;
  readonly state: MonitorState;
  /** The dates it watches now (`fareDatesFrom`), read or not this time. */
  readonly watching: readonly string[];
  readonly reads: readonly {
    readonly date: string;
    readonly read: FareRead;
  }[];
}): MonitorJudgement {
  const { target } = input;
  const before = new Map(
    (input.state.fare?.dates ?? []).map((each) => [each.date, each])
  );
  const read = input.reads.flatMap(({ date, read: page }) =>
    page.outcome === "read" ? [{ date, page }] : []
  );
  if (read.length === 0) {
    const reason = input.reads.find(
      ({ read: page }) => page.outcome === "unreadable"
    )?.read;
    return {
      outcome: "unreadable",
      reason:
        reason?.outcome === "unreadable" ? `fare_${reason.reason}` : "fare",
    };
  }
  const route = shownWords(read.find(({ page }) => page.route)?.page.route, 80);
  const next: FareDate[] = [];
  const hits: FareHit[] = [];
  for (const { date, page } of read) {
    const cheapest = page.rows.find(
      (row) => row.priceMinor === page.cheapestMinor
    );
    const was = before.get(date);
    const told = was?.toldMinor ?? was?.firstMinor;
    const entry: FareDate = {
      date,
      firstMinor: was?.firstMinor ?? page.cheapestMinor,
      lastMinor: page.cheapestMinor,
      toldMinor: was?.toldMinor,
      airline: cheapest?.airline,
      stops: cheapest?.stops,
    };
    if (was !== undefined) {
      const crossed =
        target.belowMinor !== undefined &&
        page.cheapestMinor < target.belowMinor &&
        was.lastMinor >= target.belowMinor;
      const dropped =
        target.belowMinor === undefined &&
        told !== undefined &&
        page.cheapestMinor <= told * (1 - dropShare);
      if (crossed || dropped) {
        hits.push({
          kind: "fare",
          how: crossed ? "under" : "drop",
          date,
          route: route ?? `${target.from} to ${target.to}`,
          nowMinor: page.cheapestMinor,
          wasMinor: crossed ? was.lastMinor : (told ?? was.lastMinor),
          belowMinor: target.belowMinor,
          currency: target.currency,
          airline: cheapest?.airline,
          stops: cheapest?.stops,
        });
      }
    }
    next.push(entry);
  }
  // Dates it did not read this time keep what they had, while they are still being watched.
  const readDates = new Set(next.map(({ date }) => date));
  for (const [date, kept] of before) {
    if (!readDates.has(date) && input.watching.includes(date)) next.push(kept);
  }
  const best = hits.reduce<FareHit | undefined>(
    (low, hit) =>
      low === undefined || hit.nowMinor < low.nowMinor ? hit : low,
    undefined
  );
  // The date it tells them of is told at that fare from now on.
  const dates: FareDate[] = [];
  for (const entry of next) {
    dates.push(
      best !== undefined && entry.date === best.date
        ? Object.assign({}, entry, { toldMinor: best.nowMinor })
        : entry
    );
  }
  dates.sort((one, other) => one.date.localeCompare(other.date));
  const state: MonitorState = {
    ...input.state,
    fare: { dates: dates.slice(-8), currency: target.currency },
  };
  return best
    ? { outcome: "hit", state, hit: best }
    : { outcome: "quiet", state };
}
