/**
 * Conditions compiled to code (decisions AT2 and AT3). What a run read
 * is judged here and nowhere else: "under ₹6,000" is the cheapest fare's minor units against
 * 600000, "only if it moved 0.5%" is the last run's figure against this one's, "only new" is the
 * times or lines the last run did not see, and rain is a chance figure against theirs. A model
 * writes the condition once, as typed data the tool checks, and never decides a run. A page's and
 * a booking page's words are judged by the same code a watch uses (`judgePage`, `judgeSlot`), so a
 * planted line never becomes a hit. Pure.
 */
import { readHeldBack } from "../browser/domains";
import type { SiteTable } from "../browser/domains";
import { judgePage, shownWords } from "../monitors/check";
import type { PriceSeen } from "../monitors/check";
import type { FareRead } from "../monitors/fare";
import { monitorStateSchema } from "../monitors/model";
import type { MonitorState, MonitorTarget } from "../monitors/model";
import { judgeSlot } from "../monitors/slot";
import type { SlotElement } from "../monitors/slot";
import { currencyDigits } from "../turn/disclosure";
import { automationLimits, conditionsOfRead, firstStepOfRead } from "./model";
import type {
  AutomationCondition,
  AutomationRead,
  AutomationSpec,
  AutomationState,
  StandingSpec,
} from "./model";
import { isScarceSite, namesScarceThing } from "./scarce";
import { fareDatesOf } from "./timing";
import { rainLikely, readWeather } from "./weather";
import type { WeatherReading } from "./weather";

// What a run read -------------------------------------------------------------------------------

export interface FareLook {
  readonly date: string;
  readonly returnOn?: string | undefined;
  readonly read: FareRead;
  /** The results page it was read on, for the offer. */
  readonly link?: string | undefined;
}

export type AutomationReading =
  | { readonly kind: "none" }
  | {
      readonly kind: "fare";
      readonly currency: string;
      readonly looks: readonly FareLook[];
    }
  | {
      readonly kind: "price";
      readonly seen: PriceSeen;
    }
  | {
      readonly kind: "page";
      readonly page: {
        readonly complete: boolean;
        readonly text: string;
        readonly title?: string | undefined;
      };
    }
  | {
      readonly kind: "slot";
      readonly page: {
        readonly complete: boolean;
        readonly text: string;
        readonly title?: string | undefined;
        readonly elements: readonly SlotElement[];
      };
    }
  | { readonly kind: "weather"; readonly text: string | undefined }
  | {
      /**
       * A recipe's run (HX83): its line in code's words from the figures that stood, the compared
       * figure's value, or that our own count held it back (HX20), and what it made. Nothing a run
       * printed is here.
       */
      readonly kind: "code";
      readonly run:
        | {
            readonly outcome: "done";
            readonly runId: string;
            readonly line: string;
            readonly value?: number | undefined;
            readonly held: boolean;
            readonly made: number;
          }
        | { readonly outcome: "failed"; readonly failure: string };
    };

// What it came to -------------------------------------------------------------------------------

interface FareOption {
  readonly date: string;
  readonly returnOn?: string | undefined;
  readonly priceMinor: number;
  readonly airline?: string | undefined;
  readonly stops?: string | undefined;
  readonly departs?: string | undefined;
  readonly link?: string | undefined;
}

/** What a run found that is worth saying, with what its words and its offer need. */
export type Found =
  | { readonly kind: "none" }
  | {
      readonly kind: "fare";
      readonly route?: string | undefined;
      readonly currency: string;
      readonly belowMinor?: number | undefined;
      /** Cheapest first, those that hold only. */
      readonly options: readonly FareOption[];
    }
  | {
      readonly kind: "price";
      readonly nowMinor: number;
      readonly wasMinor?: number | undefined;
      readonly currency: string;
      readonly name?: string | undefined;
      readonly belowMinor?: number | undefined;
    }
  | {
      readonly kind: "slot";
      readonly times: readonly string[];
      readonly title?: string | undefined;
    }
  | {
      readonly kind: "page";
      readonly how: "appears" | "disappears" | "changed";
      readonly phrase?: string | undefined;
      readonly line?: string | undefined;
    }
  | { readonly kind: "weather"; readonly reading: WeatherReading }
  | {
      readonly kind: "code";
      readonly runId: string;
      readonly line: string;
      readonly made: number;
    };

/** Why a run said nothing, for its line on the card. */
export type Quiet =
  | {
      readonly kind: "not_under";
      readonly cheapestMinor: number;
      readonly belowMinor: number;
      readonly currency: string;
    }
  | {
      readonly kind: "no_change";
      readonly nowMinor?: number | undefined;
      readonly currency?: string | undefined;
    }
  | { readonly kind: "nothing_new" }
  | { readonly kind: "first_look" }
  | { readonly kind: "no_dates" }
  | { readonly kind: "weather"; readonly reading: WeatherReading }
  /** A recipe's figure that did not cross their line, or did not move enough: its run's line. */
  | { readonly kind: "figure"; readonly line: string };

export type Verdict =
  | {
      readonly outcome: "holds";
      readonly state: AutomationState;
      readonly found: Found;
    }
  | {
      readonly outcome: "quiet";
      readonly state: AutomationState;
      readonly quiet: Quiet;
    }
  | { readonly outcome: "unreadable"; readonly reason: string };

function toMinor(amount: number, currency: string) {
  return Math.round(amount * 10 ** currencyDigits(currency));
}

/** Whether a figure moved by at least `percent` from the one before, the way the condition asks. */
function movedEnough(input: {
  readonly condition: Extract<AutomationCondition, { kind: "drop" | "moved" }>;
  readonly now: number;
  readonly before: number;
}) {
  if (input.before <= 0) return false;
  const share = (input.now - input.before) / input.before;
  const needed = input.condition.percent / 100;
  return input.condition.kind === "drop"
    ? share <= -needed
    : Math.abs(share) >= needed;
}

function judgeFigure(input: {
  readonly condition: AutomationCondition;
  readonly nowMinor: number;
  readonly lastMinor: number | undefined;
  readonly currency: string;
}): "holds" | Quiet {
  const { condition, nowMinor } = input;
  switch (condition.kind) {
    case "always":
      return "holds";
    case "under":
      return nowMinor < condition.minor
        ? "holds"
        : {
            kind: "not_under",
            cheapestMinor: nowMinor,
            belowMinor: condition.minor,
            currency: input.currency,
          };
    case "drop":
    case "moved":
      if (input.lastMinor === undefined) return { kind: "first_look" };
      return movedEnough({ condition, now: nowMinor, before: input.lastMinor })
        ? "holds"
        : { kind: "no_change", nowMinor, currency: input.currency };
    default:
      return { kind: "nothing_new" };
  }
}

function judgeFares(
  read: Extract<AutomationRead, { kind: "fare" }>,
  reading: Extract<AutomationReading, { kind: "fare" }>,
  condition: AutomationCondition,
  state: AutomationState
): Verdict {
  const readOnes = reading.looks.flatMap((look) =>
    look.read.outcome === "read" ? [{ look, page: look.read }] : []
  );
  if (readOnes.length === 0) {
    const reason = reading.looks.find(
      ({ read: page }) => page.outcome === "unreadable"
    )?.read;
    return {
      outcome: "unreadable",
      reason:
        reason?.outcome === "unreadable" ? `fare_${reason.reason}` : "fare",
    };
  }
  const route = shownWords(
    readOnes.find(({ page }) => page.route !== undefined)?.page.route,
    80
  );
  const options: FareOption[] = readOnes
    .map(({ look, page }) => {
      const cheapest =
        page.rows.find((row) => row.priceMinor === page.cheapestMinor) ??
        page.rows[0];
      return {
        date: look.date,
        returnOn: look.returnOn,
        priceMinor: page.cheapestMinor,
        airline: cheapest?.airline,
        stops: cheapest?.stops,
        departs: cheapest?.departs,
        link: look.link,
      };
    })
    .toSorted((one, other) => one.priceMinor - other.priceMinor);
  const cheapest = options[0]?.priceMinor ?? 0;
  const next: AutomationState = {
    ...state,
    lastMinor: cheapest,
    currency: read.currency,
  };
  const judged = judgeFigure({
    condition,
    nowMinor: cheapest,
    lastMinor: state.currency === read.currency ? state.lastMinor : undefined,
    currency: read.currency,
  });
  if (judged !== "holds")
    return { outcome: "quiet", state: next, quiet: judged };
  const holding =
    condition.kind === "under"
      ? options.filter((option) => option.priceMinor < condition.minor)
      : options;
  return {
    outcome: "holds",
    state: next,
    found: {
      kind: "fare",
      route,
      currency: read.currency,
      belowMinor: condition.kind === "under" ? condition.minor : undefined,
      options: holding.slice(0, automationLimits.fareDates),
    },
  };
}

function judgePriceRead(
  read: Extract<AutomationRead, { kind: "price" }>,
  reading: Extract<AutomationReading, { kind: "price" }>,
  condition: AutomationCondition,
  state: AutomationState
): Verdict {
  const { seen } = reading;
  if (!seen.complete) return { outcome: "unreadable", reason: "incomplete" };
  if (seen.amount === undefined || !Number.isFinite(seen.amount)) {
    return { outcome: "unreadable", reason: "no_price" };
  }
  const currency = (seen.currency ?? read.currency ?? "USD").toUpperCase();
  // A price in another currency is not a drop, and not one under their line either.
  if (read.currency !== undefined && currency !== read.currency) {
    return { outcome: "unreadable", reason: "currency" };
  }
  const nowMinor = toMinor(seen.amount, currency);
  const lastMinor = state.currency === currency ? state.lastMinor : undefined;
  const next: AutomationState = { ...state, lastMinor: nowMinor, currency };
  const judged = judgeFigure({ condition, nowMinor, lastMinor, currency });
  if (judged !== "holds")
    return { outcome: "quiet", state: next, quiet: judged };
  return {
    outcome: "holds",
    state: next,
    found: {
      kind: "price",
      nowMinor,
      wasMinor: lastMinor,
      currency,
      name: shownWords(seen.name, 120),
      belowMinor: condition.kind === "under" ? condition.minor : undefined,
    },
  };
}

function watchStateOf(state: AutomationState): MonitorState {
  return monitorStateSchema.safeParse(state.watch ?? {}).data ?? {};
}

function judgePageRead(
  read: Extract<AutomationRead, { kind: "page" }>,
  reading: Extract<AutomationReading, { kind: "page" }>,
  condition: AutomationCondition,
  state: AutomationState
): Verdict {
  const phrase =
    condition.kind === "appears" || condition.kind === "disappears"
      ? condition.phrase
      : read.watchFor;
  const target: Extract<MonitorTarget, { kind: "page" }> = {
    kind: "page",
    url: read.url,
    watchFor: phrase,
    when:
      condition.kind === "appears"
        ? "appears"
        : condition.kind === "disappears"
          ? "disappears"
          : "changes",
  };
  const before = watchStateOf(state);
  const judged = judgePage({ target, state: before, page: reading.page });
  if (judged.outcome === "unreadable") return judged;
  if (judged.outcome === "ended") {
    return { outcome: "quiet", state, quiet: { kind: "nothing_new" } };
  }
  const next: AutomationState = { ...state, watch: { ...judged.state } };
  if (judged.outcome === "quiet") {
    return {
      outcome: "quiet",
      state: next,
      quiet:
        before.page === undefined
          ? { kind: "first_look" }
          : { kind: "nothing_new" },
    };
  }
  const hit = judged.hit;
  if (hit.kind !== "page") {
    return { outcome: "quiet", state: next, quiet: { kind: "nothing_new" } };
  }
  return {
    outcome: "holds",
    state: next,
    found: { kind: "page", how: hit.how, phrase: hit.phrase, line: hit.line },
  };
}

function judgeSlotRead(
  read: Extract<AutomationRead, { kind: "slot" }>,
  reading: Extract<AutomationReading, { kind: "slot" }>,
  condition: AutomationCondition,
  state: AutomationState
): Verdict {
  const target: Extract<MonitorTarget, { kind: "slot" }> = {
    kind: "slot",
    url: read.url,
    times: read.times,
    from: read.from,
    until: read.until,
    date: read.date,
    party: read.party,
  };
  const before = watchStateOf(state);
  const judged = judgeSlot({ target, state: before, page: reading.page });
  if (judged.outcome === "unreadable") return judged;
  if (judged.outcome === "ended") {
    return { outcome: "quiet", state, quiet: { kind: "nothing_new" } };
  }
  const next: AutomationState = { ...state, watch: { ...judged.state } };
  const title = judged.state.slot?.title;
  if (condition.kind === "new") {
    if (judged.outcome === "hit" && judged.hit.kind === "slot") {
      return {
        outcome: "holds",
        state: next,
        found: { kind: "slot", times: judged.hit.times, title },
      };
    }
    return {
      outcome: "quiet",
      state: next,
      quiet:
        before.slot === undefined
          ? { kind: "first_look" }
          : { kind: "nothing_new" },
    };
  }
  // Every run: whatever wanted time is open now.
  const wanted = judged.state.slot?.wanted ?? [];
  return wanted.length > 0
    ? {
        outcome: "holds",
        state: next,
        found: { kind: "slot", times: wanted.slice(0, 6), title },
      }
    : { outcome: "quiet", state: next, quiet: { kind: "nothing_new" } };
}

function judgeWeatherRead(
  reading: Extract<AutomationReading, { kind: "weather" }>,
  condition: AutomationCondition,
  state: AutomationState
): Verdict {
  const weather =
    reading.text === undefined ? undefined : readWeather(reading.text);
  if (weather === undefined)
    return { outcome: "unreadable", reason: "no_weather" };
  const holds =
    condition.kind === "always" ||
    (condition.kind === "rain" && rainLikely(weather, condition.chance)) ||
    (condition.kind === "hotter" &&
      weather.highC !== undefined &&
      weather.highC > condition.celsius) ||
    (condition.kind === "colder" &&
      weather.lowC !== undefined &&
      weather.lowC < condition.celsius);
  return holds
    ? { outcome: "holds", state, found: { kind: "weather", reading: weather } }
    : { outcome: "quiet", state, quiet: { kind: "weather", reading: weather } };
}

/**
 * A recipe's run, judged in code (HX83): a run that failed is unreadable by its reason; `always`
 * says its line; above, below, drop and moved compare the one figure the read names, which must
 * have stood. A figure our own count held back never holds a condition, and is never said.
 */
function judgeCodeRead(
  read: Extract<AutomationRead, { kind: "code" }>,
  reading: Extract<AutomationReading, { kind: "code" }>,
  condition: AutomationCondition,
  state: AutomationState
): Verdict {
  const { run } = reading;
  if (run.outcome === "failed") {
    return { outcome: "unreadable", reason: `code_${run.failure}` };
  }
  const found: Found = {
    kind: "code",
    runId: run.runId,
    line: run.line,
    made: run.made,
  };
  if (condition.kind === "always") return { outcome: "holds", state, found };
  if (read.figure === undefined) {
    return { outcome: "unreadable", reason: "code_no_figure" };
  }
  if (run.held) return { outcome: "unreadable", reason: "code_figure_held" };
  if (run.value === undefined) {
    return { outcome: "unreadable", reason: "code_figure_missing" };
  }
  const value = run.value;
  const next: AutomationState = { ...state, lastFigure: value };
  const quiet: Verdict = {
    outcome: "quiet",
    state: next,
    quiet: { kind: "figure", line: run.line },
  };
  switch (condition.kind) {
    case "above":
      return value > condition.value
        ? { outcome: "holds", state: next, found }
        : quiet;
    case "below":
      return value < condition.value
        ? { outcome: "holds", state: next, found }
        : quiet;
    case "drop":
    case "moved":
      if (state.lastFigure === undefined) {
        return { outcome: "quiet", state: next, quiet: { kind: "first_look" } };
      }
      return movedEnough({ condition, now: value, before: state.lastFigure })
        ? { outcome: "holds", state: next, found }
        : quiet;
    default:
      return { outcome: "unreadable", reason: "mismatch" };
  }
}

/** One run's reading, judged against its condition, in code. */
export function judgeRun(input: {
  readonly spec: StandingSpec;
  readonly reading: AutomationReading;
  readonly state: AutomationState;
}): Verdict {
  const { spec, reading, state } = input;
  const { read, condition } = spec;
  if (read.kind === "none" || reading.kind === "none") {
    return { outcome: "holds", state, found: { kind: "none" } };
  }
  if (read.kind === "fare" && reading.kind === "fare") {
    if (reading.looks.length === 0) {
      return { outcome: "quiet", state, quiet: { kind: "no_dates" } };
    }
    return judgeFares(read, reading, condition, state);
  }
  if (read.kind === "price" && reading.kind === "price") {
    return judgePriceRead(read, reading, condition, state);
  }
  if (read.kind === "page" && reading.kind === "page") {
    return judgePageRead(read, reading, condition, state);
  }
  if (read.kind === "slot" && reading.kind === "slot") {
    return judgeSlotRead(read, reading, condition, state);
  }
  if (read.kind === "weather" && reading.kind === "weather") {
    return judgeWeatherRead(reading, condition, state);
  }
  if (read.kind === "code" && reading.kind === "code") {
    return judgeCodeRead(read, reading, condition, state);
  }
  return { outcome: "unreadable", reason: "mismatch" };
}

// Checking what was asked, before it is set --------------------------------------------------

export type SpecRefusal =
  /** That condition can't be read off that read: "under ₹6,000" on a page's words. */
  | "condition_for_read"
  /** That step can't follow that read: taking a page to checkout. */
  | "commit_for_read"
  /** A step named twice. */
  | "commit_twice"
  /** Scarce stock: counted down to and rung for, never booked (AT11). */
  | "scarce"
  /** A fare read whose dates have all gone by. */
  | "no_dates"
  /** A place reminder with nothing to remind them of. */
  | "say_needed"
  /** Something said at a time is a reminder: `schedules-create` sets those. */
  | "use_reminder"
  /** A countdown to a moment that has gone, or more than 120 days off. */
  | "countdown_time"
  /** A page nothing automated reads: LinkedIn until N21, a site the table holds back (XD3). */
  | "site_held_back"
  /** A recipe runs at a time on their days, in a window before it (SR17), never on a place. */
  | "code_trigger";

export type SpecCheck =
  | { readonly ok: true; readonly spec: AutomationSpec }
  | { readonly ok: false; readonly why: SpecRefusal };

function urlOf(read: AutomationRead) {
  return read.kind === "price" || read.kind === "page" || read.kind === "slot"
    ? read.url
    : undefined;
}

/**
 * Whether what was asked can be set as asked, checked in code before anything is kept: the
 * condition fits what is read, each commit step fits what it follows and is named once, nothing
 * scarce is ever booked, and a countdown is to a moment still to come.
 */
export function checkSpec(input: {
  readonly spec: AutomationSpec;
  readonly label: string;
  readonly zone: string;
  readonly now: number;
  /** The site table, so a read it holds back is refused when it is asked for, not at its run. */
  readonly sites?: SiteTable | undefined;
}): SpecCheck {
  const { spec, now } = input;
  if (spec.kind === "countdown") {
    const days = (spec.opensAt - now) / (24 * 60 * 60_000);
    if (
      spec.opensAt <= now + 60_000 ||
      days > automationLimits.countdownMaxDays
    ) {
      return { ok: false, why: "countdown_time" };
    }
    const alarms = [...new Set(spec.alarms)].toSorted(
      (one, other) => other - one
    );
    return { ok: true, spec: { ...spec, alarms } };
  }
  const { read, condition, commit, trigger } = spec;
  const readsAt = urlOf(read);
  if (readsAt !== undefined && readHeldBack(readsAt, input.sites)) {
    return { ok: false, why: "site_held_back" };
  }
  if (!conditionsOfRead[read.kind].includes(condition.kind)) {
    return { ok: false, why: "condition_for_read" };
  }
  if (read.kind === "code") {
    if (trigger.kind !== "schedule") return { ok: false, why: "code_trigger" };
    // A comparison needs the figure it compares.
    if (condition.kind !== "always" && read.figure === undefined) {
      return { ok: false, why: "condition_for_read" };
    }
  }
  if (read.kind === "none") {
    if (trigger.kind === "schedule") return { ok: false, why: "use_reminder" };
    if (spec.offer.say === undefined) return { ok: false, why: "say_needed" };
  }
  if (commit.length > 0) {
    const url = urlOf(read);
    if (
      (url !== undefined && isScarceSite(url)) ||
      namesScarceThing(input.label)
    ) {
      return { ok: false, why: "scarce" };
    }
    const kinds = commit.map((step) => step.kind);
    if (new Set(kinds).size !== kinds.length) {
      return { ok: false, why: "commit_twice" };
    }
    const first = firstStepOfRead[read.kind];
    for (const step of commit) {
      if (step.kind === "calendar") {
        // A calendar step needs a day: a fare's date or a booking page's.
        if (read.kind !== "fare" && read.kind !== "slot") {
          return { ok: false, why: "commit_for_read" };
        }
        continue;
      }
      if (step.kind !== first) return { ok: false, why: "commit_for_read" };
    }
    // What books comes before what goes on the calendar about it.
    const calendarAt = kinds.indexOf("calendar");
    if (calendarAt >= 0 && first !== undefined && kinds.includes(first)) {
      if (kinds.indexOf(first) > calendarAt) {
        return {
          ok: true,
          spec: {
            ...spec,
            commit: [
              ...commit.filter((step) => step.kind !== "calendar"),
              ...commit.filter((step) => step.kind === "calendar"),
            ],
          },
        };
      }
    }
  }
  if (
    read.kind === "fare" &&
    fareDatesOf({ dates: read.dates, zone: input.zone, now }).length === 0
  ) {
    return { ok: false, why: "no_dates" };
  }
  return { ok: true, spec };
}

/** Whether a run's offer carries a commit step a tap takes first. */
export function offersAStep(spec: StandingSpec) {
  return spec.commit.some((step) => step.kind !== "calendar");
}
