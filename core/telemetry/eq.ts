/**
 * The EQ round's counts, closed (plan 7.4; decisions EQ17 and EQ62). Two kinds, kept apart on
 * purpose, because `telemetry_points` keeps every point with its labels and its exact time for 35
 * days, and with two founders at `internal` a `heard` point at a given second is one person's
 * reading (OV18; review-safety S19).
 *
 * - **Points**, for what we did: a sentence trimmed, a fallback swapped in, a follow-up sent or
 *   held, check-ins stopped or resumed, a moment done. Timestamped like any point, with only the
 *   market, the population and one closed code, never a subject, a person ref or anyone's words.
 * - **Day counts**, for anything that comes from someone's words: the mode a reply took, the
 *   `ties` line, a boilerplate trim (it fires only on sad turns, so it would tell the mode), a swap
 *   by mode, a follow-up withheld and why, an objection, a moment kept. A day, a market, a closed
 *   code and a number, in the shape of the crisis counts (`crisis_referral_counts`), with no
 *   subject, no trace and no time of day. Nothing here reaches `telemetry_points` or a span.
 *
 * Every name, label and value is on a list below. The telemetry hub drops a label a name may not
 * carry and a value off its list, and counts each (`telemetry.unknown_attribute`,
 * `telemetry.content_canary`), as it does for the workspace's names (HX140). Any read covering
 * fewer than 20 accounts returns nothing, so the founders' own counts stay dark at `internal`.
 */
import { ownEntry } from "../control-plane/decide";
import type { MetricLabels } from "../ports/telemetry";
import { bernoulliCusum } from "./cusum";
import type { BernoulliChart } from "./cusum";
import { populations } from "./population";

/** `outcome` on `eq.trim`: which list a sentence came off (B's lists in `core/turn/eq/voice.ts`). */
const eqTrimKinds = [
  "opener",
  "closer",
  "hook",
  "feelings_question",
  "dependency",
  "leak",
] as const;
type EqTrimKind = (typeof eqTrimKinds)[number];

/**
 * `kind` on `eq.followup`: where the moment came from, or `before` for a line ahead of an event
 * (BMO7, FDX4), so lines before and after are counted apart.
 */
const eqFollowUpSources = ["calendar", "chat", "before"] as const;
type EqFollowUpSource = (typeof eqFollowUpSources)[number];

/**
 * `outcome` on `eq.followup`: sent, or held by quiet hours, the cap, a busy moment or an unknown
 * zone, paced out, stopped, or gone stale. Why a line was withheld for what someone said is a day
 * count, never one of these.
 */
const eqFollowUpOutcomes = [
  "sent",
  "held_quiet",
  "held_cap",
  "held_busy",
  "held_zone",
  "paced",
  "stopped",
  "stale",
] as const;
export type EqFollowUpOutcome = (typeof eqFollowUpOutcomes)[number];

/** `outcome` on `eq.checkins`: the narrow stop and its way back. */
const eqCheckinsOutcomes = ["stop", "resume"] as const;
type EqCheckinsOutcome = (typeof eqCheckinsOutcomes)[number];

/** `outcome` on `eq.moment`: a moment that has had its line or its turn, ran out, or was forgotten. */
const eqMomentOutcomes = ["done", "expired", "forgotten"] as const;
type EqMomentOutcome = (typeof eqMomentOutcomes)[number];

/** The points, each with the labels it may carry beside its market and population. */
const pointClosures = {
  "eq.trim": { outcome: eqTrimKinds },
  // A count with no mode: the mode it was swapped for is a day count.
  "eq.guard_swap": {},
  "eq.followup": { kind: eqFollowUpSources, outcome: eqFollowUpOutcomes },
  "eq.checkins": { outcome: eqCheckinsOutcomes },
  "eq.moment": { outcome: eqMomentOutcomes },
} as const satisfies Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
>;

export type EqPointName = keyof typeof pointClosures;

/** One point as an emitter gives it, its labels typed by its name. */
export type EqPoint =
  | { readonly name: "eq.trim"; readonly outcome: EqTrimKind }
  | { readonly name: "eq.guard_swap" }
  | {
      readonly name: "eq.followup";
      readonly kind: EqFollowUpSource;
      readonly outcome: EqFollowUpOutcome;
    }
  | { readonly name: "eq.checkins"; readonly outcome: EqCheckinsOutcome }
  | { readonly name: "eq.moment"; readonly outcome: EqMomentOutcome };
export const eqPointNames = [
  "eq.trim",
  "eq.guard_swap",
  "eq.followup",
  "eq.checkins",
  "eq.moment",
] as const satisfies readonly EqPointName[];

/** Every closed code an `eq.*` point can carry, for the operator API's `outcome` list. */
export const eqPointOutcomes: readonly string[] = [
  ...new Set([
    ...eqTrimKinds,
    ...eqFollowUpOutcomes,
    ...eqCheckinsOutcomes,
    ...eqMomentOutcomes,
  ]),
];

/**
 * `eq.mode`'s codes: the shape a reply took, and `late` for a turn whose later half was not in when
 * its note was built, which runs as `plain`. A `held` turn is not counted here: the crisis counts
 * already count it (plan 2.2).
 */
const eqModeCounts = [
  "plain",
  "care",
  "heard",
  "steady",
  "celebrate",
  "play",
  "repair",
  "farewell",
  "late",
] as const;

/**
 * Why a follow-up nobody asked for was withheld for what someone said, and `reacted` for one they
 * put a reaction on (E12's share with a reaction): a sensitive moment, news already told, hard
 * news, a moment not worth a line, a warmth hold, or an age reading.
 */
const eqFollowUpWithheld = [
  "sensitive",
  "already_told",
  "hard_news",
  "not_worth_it",
  "warmth_hold",
  "age",
  "reacted",
] as const;

/** The day counts, each with every code it may hold. */
const dayCountCodes = {
  "eq.mode": eqModeCounts,
  // The `ties` line went on a reply (EQ15).
  "eq.ties": ["added"],
  // Fires only on `care`, `heard` and `steady`, so it would tell the mode. `unprompted` is a
  // sentence Gate 10's typed check took out, and `unchecked` a check that failed or was late (WCR6).
  "eq.trim": ["boilerplate", "unprompted", "unchecked"],
  // The warm line a mode got in place of the cold disclaimer, by mode (EQ11).
  "eq.guard_swap": [
    "plain",
    "care",
    "heard",
    "steady",
    "celebrate",
    "play",
    "repair",
    "farewell",
  ],
  "eq.followup": eqFollowUpWithheld,
  // A 👎 or an objection to a follow-up that withdrew check-ins (F's `objectionStop`).
  "eq.checkins": ["objection"],
  // A moment taken down from what they said (D).
  "eq.moment": ["kept"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type EqDayCountName = keyof typeof dayCountCodes;
export const eqDayCountNames = [
  "eq.mode",
  "eq.ties",
  "eq.trim",
  "eq.guard_swap",
  "eq.followup",
  "eq.checkins",
  "eq.moment",
] as const satisfies readonly EqDayCountName[];

function isEqDayCountName(name: string): name is EqDayCountName {
  return Object.hasOwn(dayCountCodes, name);
}

/** One day count, as the writer takes it. Its code is checked against its name's own list. */
export type EqDayCount = {
  readonly [Name in EqDayCountName]: {
    readonly name: Name;
    readonly code: (typeof dayCountCodes)[Name][number];
  };
}[EqDayCountName];

/** Whether a name and a code make a day count this list allows. */
export function isEqDayCount(name: string, code: string) {
  if (!isEqDayCountName(name)) return false;
  const codes: readonly string[] = dayCountCodes[name];
  return codes.includes(code);
}

/** The fewest accounts a read of any `eq.*` figure covers before it shows anything (EQ17). */
const eqSmallestN = 20;

/** Whether a name belongs to this family. */
function isEqTelemetry(name: string) {
  return name.startsWith("eq.");
}

/** The labels every point in the family keeps, beside its own: a list, or a code from the plane. */
const everyPointLists = { population: populations } as const;
const everyPointCodes: ReadonlySet<string> = new Set(["market"]);

function closureOf(
  name: string
): Readonly<Record<string, readonly string[]>> | undefined {
  const own = ownEntry<Readonly<Record<string, readonly string[]>>>(
    pointClosures,
    name
  );
  return own === undefined ? undefined : { ...everyPointLists, ...own };
}

/**
 * An `eq.*` label's own list, for the rollups: an empty one for a label the name never carries,
 * and for any label of an `eq.*` name that is not a point at all. Undefined for a name outside
 * the family, and for the market, whose list lives with the plane.
 */
export function eqLabelList(
  metric: string,
  label: string
): readonly string[] | undefined {
  if (!isEqTelemetry(metric)) return undefined;
  if (everyPointCodes.has(label)) return undefined;
  return ownEntry(closureOf(metric) ?? {}, label) ?? [];
}

export interface EqClosed {
  readonly clean: MetricLabels;
  /** Labels this name may not carry at all. */
  readonly notAllowed: number;
  /** Values that are not on their label's list. */
  readonly offList: number;
}

/**
 * A point's labels, closed. A name outside the family comes back as it was. An `eq.*` name that is
 * not a point keeps nothing at all, since the only other `eq.*` names are day counts, which never
 * go out as points: each label it had is counted as one it may not carry.
 */
export function closeEqLabels(name: string, labels: MetricLabels): EqClosed {
  if (!isEqTelemetry(name)) return { clean: labels, notAllowed: 0, offList: 0 };
  const closure = closureOf(name);
  let notAllowed = 0;
  let offList = 0;
  const kept: [string, string][] = [];
  for (const [label, value] of Object.entries(labels)) {
    if (closure !== undefined && everyPointCodes.has(label)) {
      kept.push([label, value]);
      continue;
    }
    const list = closure === undefined ? undefined : ownEntry(closure, label);
    if (list === undefined) {
      notAllowed += 1;
      continue;
    }
    if (!list.includes(value)) {
      offList += 1;
      continue;
    }
    kept.push([label, value]);
  }
  return { clean: Object.fromEntries(kept), notAllowed, offList };
}

/** One market's day counts as a reader gets them: the counts, or nothing under the floor. */
export interface EqCountsShown {
  readonly market: string;
  readonly from: string;
  readonly to: string;
  /** Whether the read covered too few accounts to show anything (EQ17). */
  readonly suppressed: boolean;
  readonly counts: readonly {
    readonly name: EqDayCountName;
    readonly code: string;
    readonly count: number;
  }[];
}

/**
 * Day counts for a market and a run of days, shown only where the read covers at least
 * `eqSmallestN` accounts. `accountsCovered` is the fewest distinct accounts the read is known to
 * cover, so a figure nobody knows is treated as none: fail closed.
 */
export function shownEqCounts(input: {
  readonly market: string;
  readonly from: string;
  readonly to: string;
  readonly accountsCovered: number | undefined;
  readonly rows: readonly {
    readonly name: string;
    readonly code: string;
    readonly count: number;
  }[];
}): EqCountsShown {
  const suppressed = (input.accountsCovered ?? 0) < eqSmallestN;
  const totals = new Map<
    string,
    { name: EqDayCountName; code: string; count: number }
  >();
  for (const row of suppressed ? [] : input.rows) {
    const { name, code } = row;
    if (!isEqDayCountName(name) || !isEqDayCount(name, code)) continue;
    const key = `${name}\n${code}`;
    const total = totals.get(key) ?? { name, code, count: 0 };
    total.count += row.count;
    totals.set(key, total);
  }
  return {
    market: input.market,
    from: input.from,
    to: input.to,
    suppressed,
    counts: [...totals.values()].toSorted(
      (left, right) =>
        left.name.localeCompare(right.name) ||
        left.code.localeCompare(right.code)
    ),
  };
}

/** What E12 reads for one market over a week, all of it aggregate (plan 7.4). */
export interface FollowUpWeek {
  /** Follow-ups that went out. */
  readonly sent: number;
  /** Of those, how many had a message back from them within a day. */
  readonly answered: number;
  /** Reactions on a follow-up (the `eq.followup` day count `reacted`). */
  readonly reacted: number;
  /** "no check-ins" and every stop that withdrew check-ins, and objections, in the same days. */
  readonly stopped: number;
  /** Follow-ups that carried an offer, and the offers taken. */
  readonly offered: number;
  readonly taken: number;
  /** Weekly active accounts in the market, E12's denominator for the rate per account. */
  readonly activeAccounts: number;
  /**
   * Each day's follow-ups sent and stops, oldest first, up to and including the week's last day:
   * what E12's stop chart reads (EQ-STOP-CUSUM). A week read without them has no chart.
   */
  readonly days?: readonly StopDay[] | undefined;
}

/** One UTC day of one market's follow-ups, and the stops that followed them. */
export interface StopDay {
  /** The day, as `YYYY-MM-DD`, where the fold gave it. */
  readonly day?: string | undefined;
  readonly sent: number;
  readonly stopped: number;
}

export interface FollowUpShares {
  readonly perActiveAccount: number | null;
  readonly answered: number | null;
  readonly reacted: number | null;
  readonly stopped: number | null;
  readonly taken: number | null;
  /**
   * E12's guardrail: the stop chart past its line (EQ-STOP-CUSUM, decision SQ6), read only where
   * the market's week has 20 accounts behind it. A config row then lowers the weekly limit to one
   * (plan 7.4). A guardrail, never a target.
   */
  readonly guardrailTripped: boolean;
}

/**
 * E12's stop chart (EQ-STOP-CUSUM; eq review 1.4, A3b): a Bernoulli CUSUM over each day's
 * follow-ups for the share followed by a stop rising from 2% to 6%. The rule as built before it,
 * more than 5% of 20 or more in a 7-day window read daily, fired within 28 days on 19% to 43% of
 * healthy markets. At h = 4.25 the chart goes about 5,200 lines between false alarms at 2%, and
 * alarms within about 138 at 6% (the review's h ≈ 4.2 measured 4,880 here: decision SQ6).
 */
export const followUpStopChart = {
  p0: 0.02,
  p1: 0.06,
  h: 4.25,
} as const satisfies BernoulliChart;

/**
 * The stop chart over a market's days, oldest first: its statistic now and whether it is past the
 * line, or `undefined` while the market's week covers fewer than 20 accounts, so a founder's own
 * stops are never read as a market's (EQ17).
 */
export function followUpStopAlarm(
  days: readonly StopDay[],
  activeAccounts: number
) {
  if (activeAccounts < eqSmallestN) return undefined;
  const chart = bernoulliCusum(
    days.map((day) => ({ trials: day.sent, events: day.stopped })),
    followUpStopChart
  );
  return {
    statistic: chart.statistic,
    line: followUpStopChart.h,
    alarmed: chart.alarmed,
  };
}

function shareOf(part: number, whole: number) {
  return whole >= eqSmallestN ? part / whole : null;
}

/** E12's figures for a week, each needing 20 behind it (EQ17), and the guardrail's verdict. */
export function followUpShares(week: FollowUpWeek): FollowUpShares {
  return {
    perActiveAccount:
      week.activeAccounts >= eqSmallestN
        ? week.sent / week.activeAccounts
        : null,
    answered: shareOf(week.answered, week.sent),
    reacted: shareOf(week.reacted, week.sent),
    stopped: shareOf(week.stopped, week.sent),
    taken: shareOf(week.taken, week.offered),
    guardrailTripped:
      followUpStopAlarm(week.days ?? [], week.activeAccounts)?.alarmed === true,
  };
}
