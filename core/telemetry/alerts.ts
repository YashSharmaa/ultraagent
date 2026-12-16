/**
 * The operators' alerts, as pure decisions (decision OV13). What the alert job measured each
 * minute and the clock go in, with each rule's state from the minute before; the new states and
 * what changed come out. Nothing here reads a database or a clock of its own, so a test can walk
 * an hour in a line. A scope is a code such as `market:in` or `adapter:openai`, never a person.
 *
 * A rule fires at the highest severity whose condition has held for its own time, a page is said
 * again every six hours while it fires, and it clears only after its condition has been clear for
 * its own minutes. While a rule that inhibits another fires, the other still keeps its state but
 * says nothing, so a vendor refusing the account pages once and not again through the P0 rule.
 * The hold is scoped: a cell-wide rule is held back by its inhibitor anywhere, any other rule
 * only by its inhibitor in its own scope, so one adapter's account never mutes another adapter's
 * errors. A page held back is not said, so it is still owed: the first minute nothing holds it, it
 * goes (telemetry-privacy I3, decision AA1).
 *
 * An operator can acknowledge a page (decision SQ7): `pnpm ctl alerts ack`, on the ledger first,
 * with a reason code and an expiry. While it holds, that firing of that rule in that scope is not
 * said again; the rule itself stays on, and so does every other scope, a new firing, an
 * escalation and the clear. At the expiry, if it still fires, its page is owed and goes at once.
 */
import { binomialAtMost } from "../control-plane/attack-evals";
import type {
  AlertRule,
  AlertRuleId,
  AlertSeverity,
} from "../control-plane/alerts";
import { wilsonInterval } from "./binomial";
import { bernoulliCusum, ewmaPace, paceHours, shareDrift } from "./cusum";
import type { BernoulliChart, MinuteCount, ShareCount } from "./cusum";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;

/**
 * `cell`, or a kind and a code: `market:us`, `adapter:openai`, `class:agent`, `place:x.y`, or a
 * model route that moved, `route:reply.openrouter.openai.out_of_credit` (AL22).
 */
const scopePattern =
  /^(?:cell|(?:market|adapter|class|place|target|metric|route):[a-z0-9][a-z0-9_.-]{0,63})$/u;

export function isAlertScope(value: string) {
  return scopePattern.test(value);
}

/** Turns good and in all, over the last so many minutes, for the burn rate against `turn_ok`. */
export interface TurnWindow {
  readonly minutes: number;
  readonly good: number;
  readonly total: number;
}

/** What the alert job measured for one rule in one scope, each minute. Counts and codes only. */
export type AlertMeasure =
  | {
      readonly rule: "AL1";
      readonly scope: string;
      /** Undefined until the founders set the market's budget. */
      readonly budgetMicros: number | undefined;
      readonly monthToDateMicros: number;
      readonly lastHourMicros: number;
      /**
       * The hourly spend's smoothed pace, `ewmaPace` over the last hours (TP-AL1-EWMA). Where it is
       * there, the page reads it in place of the last hour alone (decision SQ1).
       */
      readonly paceMicrosPerHour?: number | undefined;
      readonly monthElapsedMs: number;
      readonly monthLengthMs: number;
    }
  | {
      readonly rule: "AL2";
      readonly scope: string;
      readonly activeAccounts: number;
      readonly atDegradeOrCeiling: number;
    }
  | {
      readonly rule: "AL3";
      readonly scope: string;
      readonly calls: number;
      readonly unpriced: number;
    }
  | {
      readonly rule: "AL4";
      readonly scope: string;
      /** `turn_ok`'s objective, the share of turns that should not fail. */
      readonly objective: number;
      readonly windows: readonly TurnWindow[];
      /** "Something broke" replies in the P0 rule's window. */
      readonly brokenReplies: number;
      readonly traces: readonly string[];
    }
  | {
      readonly rule: "AL5";
      readonly scope: string;
      readonly errors: number;
      readonly calls: number;
      /** That hour of the week's errors per window over the history, where there is one. */
      readonly baseline: number | undefined;
      readonly historyDays: number;
      /**
       * For the CUSUM (DOP3), where the rule has one: errors out of tries in each minute of its
       * window, oldest first; the adapter's errors and tries over the history; and the line a
       * bootstrap of that history set, where one has been worked out.
       */
      readonly cusum?:
        | {
            readonly perMinute: readonly MinuteCount[];
            readonly history: ShareCount;
            readonly line: number | undefined;
          }
        | undefined;
    }
  | {
      readonly rule: "AL6";
      readonly scope: string;
      readonly incidentOpen: boolean;
      readonly unauthorized: number;
    }
  | {
      readonly rule: "AL7";
      readonly scope: string;
      readonly targetMs: number;
      readonly p50: number | undefined;
      readonly p95: number | undefined;
      readonly samples: number;
    }
  | { readonly rule: "AL8"; readonly scope: string; readonly count: number }
  | {
      readonly rule: "AL9";
      /** One part each (decision AA4): `metric:audit.refused`, `.unrecorded` or the checkpoint. */
      readonly scope: string;
      /** Actions refused because the ledger could not record them first. */
      readonly writeFailures: number;
      /** Things that went ahead whose record could not be written. */
      readonly gaps: number;
      readonly checkpointAgeSeconds: number | undefined;
    }
  | {
      readonly rule: "AL10";
      readonly scope: string;
      readonly memoryShare?: number | undefined;
      readonly oomKills?: number | undefined;
      readonly crashes?: number | undefined;
      readonly diskFreeShare?: number | undefined;
      readonly connections?: number | undefined;
      readonly queueOldestSeconds?: number | undefined;
      /**
       * 1 while a code runner refuses new machines because two disk measurements in a row failed
       * (`compute.disk_unmeasured`, cold audit 147, B2V22): pages at once.
       */
      readonly computeDiskUnmeasured?: number | undefined;
    }
  | {
      readonly rule: "AL11";
      readonly scope: string;
      readonly minutesSinceLastTurn: number | undefined;
      /** The market's longest gap at this hour over the history, where there is one. */
      readonly longestGapMinutes: number | undefined;
      readonly historyDays: number;
      readonly activeRecently: boolean;
      /**
       * Accounts with a billed call in the market over the rule's recent days. Under the rule's
       * floor a quiet spell says nothing: with two founders it paged every evening (2026-11-30).
       */
      readonly activeAccounts: number;
    }
  | {
      readonly rule: "AL12";
      readonly scope: string;
      readonly accountsNearCeiling: number;
    }
  | {
      readonly rule: "AL13";
      readonly scope: string;
      readonly watermarkLagMinutes: number | undefined;
      readonly drift: number | undefined;
    }
  | {
      readonly rule: "AL14";
      readonly scope: string;
      readonly dropped: number;
      readonly exportFailed: number;
    }
  | {
      readonly rule: "AL15";
      readonly scope: string;
      readonly reviewDaysLeft?: number | undefined;
      readonly pastValidUntil?: boolean | undefined;
      readonly reconciliationGap?: number | undefined;
    }
  | {
      readonly rule: "AL16";
      readonly scope: string;
      readonly errors: number;
      readonly calls: number;
    }
  | {
      readonly rule: "AL17";
      readonly scope: string;
      /** The place's failures in each of the last minutes, oldest first. */
      readonly perMinute: readonly number[];
    }
  | {
      readonly rule: "AL18";
      readonly scope: string;
      readonly failedJobs: number;
      /** Jobs that finished in the same window, done or failed: the share's denominator. */
      readonly endedJobs: number;
      /**
       * Of the failed ones, code jobs the content screen held (`screen_hold`): the screen doing its
       * work, not a failure, so out of the count and the share alike (W13, decision KJ5). Left out,
       * none are taken off.
       */
      readonly heldJobs?: number | undefined;
      readonly traces: readonly string[];
    }
  | {
      readonly rule: "AL19";
      /** `market:<id>`, or `adapter:<id>` for the turns whose route that adapter's reading chose. */
      readonly scope: string;
      /** Each share watched, in its family, counted in the reference week and since the anchor. */
      readonly shares: readonly DriftShare[];
    }
  | {
      readonly rule: "AL20";
      readonly scope: string;
      /** E12's stop chart (`followUpStopChart`) as it stands, and its line. */
      readonly statistic: number;
      readonly line: number;
      /** The last seven days' share of follow-ups followed by a stop, for the line. */
      readonly weekShare: number | undefined;
    }
  | {
      readonly rule: "AL21";
      readonly scope: string;
      /** Accounts whose counted spend today is past their ceiling and K. A count, never who. */
      readonly overCeiling: number;
    }
  | {
      readonly rule: "AL22";
      /** `route:<route>.<moved off>.<answered by>.<reason>`, each a code (decision BM4). */
      readonly scope: string;
      /** Calls on the route that moved in the rule's window. */
      readonly moved: number;
    };

/**
 * One share AL19 watches: the route a turn took (`chat`, `tools`), how its danger reading landed
 * (`late`, `failed`), or which adapter answered triage (its id), each in a family whose shares
 * split the family's false-alarm chance between them.
 */
export interface DriftShare {
  readonly family: "route" | "timing" | "answered";
  readonly name: string;
  readonly reference: ShareCount;
  readonly watch: ShareCount;
}

/** What one measure says against its rule, before time is taken into account. */
/** Which percentile a latency alert's value is (F22, decision OPS3-6): AL7 quotes what fired. */
export const alertQuotes = ["p50", "p95"] as const;
export type AlertQuoted = (typeof alertQuotes)[number];

interface AlertJudgement {
  /** Nothing to judge on: the state stays as it was. */
  readonly known: boolean;
  readonly page: boolean;
  readonly ticket: boolean;
  /** How long each condition has to hold before it fires. */
  readonly pageAfterMinutes: number;
  readonly ticketAfterMinutes: number;
  readonly value: number | undefined;
  /** What `value` is, where a rule can quote more than one figure. */
  readonly quoted?: AlertQuoted | undefined;
}

const unknown: AlertJudgement = Object.freeze({
  known: false,
  page: false,
  ticket: false,
  pageAfterMinutes: 0,
  ticketAfterMinutes: 0,
  value: undefined,
});

function judged(
  page: boolean,
  ticket: boolean,
  value: number | undefined,
  timing: {
    readonly page?: number;
    readonly ticket?: number;
    readonly quoted?: AlertQuoted;
  } = {}
): AlertJudgement {
  return {
    known: true,
    page,
    ticket,
    pageAfterMinutes: timing.page ?? 0,
    ticketAfterMinutes: timing.ticket ?? 0,
    value,
    quoted: timing.quoted,
  };
}

/**
 * AL5's chart for one adapter (DOP3, telemetry-privacy I1 step 2): the share at rest is its own
 * errors out of tries over the history at the Wilson upper 95% bound, since a 28-day estimate at the
 * low end of its interval gave 4.5 times the planned false pages; the share looked
 * for is `factor` times it, at most `p1Cap`. Nothing where no try was counted, or where the share
 * at rest is already at the cap: the share arm alone speaks for that adapter.
 */
export function vendorErrorChart(
  history: ShareCount,
  input: { readonly factor: number; readonly p1Cap: number; readonly h: number }
): BernoulliChart | undefined {
  if (history.n <= 0) return undefined;
  const p0 = wilsonInterval(
    Math.min(history.k, history.n),
    history.n,
    0.9
  ).high;
  const p1 = Math.min(input.p1Cap, input.factor * p0);
  return p0 > 0 && p1 > p0 && p1 < 1 ? { p0, p1, h: input.h } : undefined;
}

function shareOf(part: number, whole: number) {
  return whole > 0 ? part / whole : 0;
}

/**
 * The chance of `count` or more of `of` going wrong when each does at `share`: the exact binomial
 * upper tail, AL18's test of a failed share against the usual one (orchestration I7).
 */
export function chanceOfAtLeast(count: number, of: number, share: number) {
  if (count <= 0) return 1;
  if (count > of) return 0;
  return Math.max(0, 1 - binomialAtMost(count - 1, of, share));
}

/** How many times faster than the objective allows the window spent its error budget. */
export function burnRate(window: TurnWindow | undefined, objective: number) {
  if (!window || window.total <= 0) return 0;
  const bad = 1 - window.good / window.total;
  return bad / (1 - objective);
}

/** One rule's numbers against one measure. A measure for another rule is nothing to go on. */
function judgeAlert(rule: AlertRule, measure: AlertMeasure): AlertJudgement {
  if (measure.rule !== rule.id) return unknown;
  switch (rule.kind) {
    case "budget": {
      if (measure.rule !== "AL1") return unknown;
      const budget = measure.budgetMicros;
      if (budget === undefined || budget <= 0) return unknown;
      const elapsed = Math.max(measure.monthElapsedMs, hourMs);
      const projected =
        (measure.monthToDateMicros / elapsed) * measure.monthLengthMs;
      // The smoothed pace where the job read one (TP-AL1-EWMA, decision SQ1), else the last hour.
      const hourPace =
        (measure.paceMicrosPerHour ?? measure.lastHourMicros) *
        (measure.monthLengthMs / hourMs);
      return judged(
        measure.monthToDateMicros >= rule.pageMonthToDateOver * budget ||
          hourPace >= rule.pageHourPaceOver * budget,
        projected > rule.ticketProjectionOver * budget,
        measure.monthToDateMicros / budget
      );
    }
    case "ceiling_pressure": {
      if (measure.rule !== "AL2") return unknown;
      const share = shareOf(measure.atDegradeOrCeiling, measure.activeAccounts);
      return judged(false, share > rule.ticketShareOver, share);
    }
    case "unpriced": {
      if (measure.rule !== "AL3") return unknown;
      const share = shareOf(measure.unpriced, measure.calls);
      return judged(
        false,
        measure.calls >= rule.minCalls && share > rule.ticketShareOver,
        share
      );
    }
    case "burn_rate": {
      if (measure.rule !== "AL4") return unknown;
      const windowOf = (minutes: number) =>
        measure.windows.find((window) => window.minutes === minutes);
      const longest = Math.max(
        ...rule.pages.map((pair) => pair.longMinutes),
        ...rule.tickets.map((pair) => pair.longMinutes)
      );
      // Too few turns for a rate to mean anything: the P0 rule's replies half stands in.
      if ((windowOf(longest)?.total ?? 0) < rule.lowVolumeTurns) {
        return judged(
          measure.brokenReplies >= rule.brokenReplies,
          false,
          measure.brokenReplies
        );
      }
      const burning = (pair: (typeof rule.pages)[number]) =>
        burnRate(windowOf(pair.longMinutes), measure.objective) >= pair.rate &&
        burnRate(windowOf(pair.shortMinutes), measure.objective) >= pair.rate;
      const fastest = Math.max(
        ...[...rule.pages, ...rule.tickets].map((pair) =>
          burnRate(windowOf(pair.longMinutes), measure.objective)
        )
      );
      return judged(
        rule.pages.some(burning),
        rule.tickets.some(burning),
        Math.round(fastest * 10) / 10
      );
    }
    case "vendor_errors": {
      if (measure.rule !== "AL5") return unknown;
      const chart =
        rule.cusum !== undefined &&
        measure.cusum !== undefined &&
        measure.historyDays >= rule.historyDays
          ? vendorErrorChart(measure.cusum.history, {
              factor: rule.baselineFactor,
              p1Cap: rule.cusum.p1Cap,
              h: Math.max(rule.cusum.h, measure.cusum.line ?? 0),
            })
          : undefined;
      if (chart !== undefined && measure.cusum !== undefined) {
        // The share arm is the outage arm at every history length; the chart finds a rise.
        const outage =
          measure.errors >= rule.minErrors &&
          shareOf(measure.errors, Math.max(measure.calls, measure.errors)) >
            rule.fallbackShareOver;
        const { alarmed } = bernoulliCusum(measure.cusum.perMinute, chart);
        return judged(outage || alarmed, false, measure.errors);
      }
      if (measure.errors < rule.minErrors) {
        return judged(false, false, measure.errors);
      }
      const page =
        measure.historyDays >= rule.historyDays &&
        measure.baseline !== undefined
          ? measure.errors >= rule.baselineFactor * measure.baseline
          : shareOf(measure.errors, Math.max(measure.calls, measure.errors)) >
            rule.fallbackShareOver;
      return judged(page, false, measure.errors);
    }
    case "vendor_account": {
      if (measure.rule !== "AL6") return unknown;
      return judged(
        measure.incidentOpen || measure.unauthorized >= rule.unauthorizedBurst,
        false,
        Math.max(measure.unauthorized, measure.incidentOpen ? 1 : 0)
      );
    }
    case "latency": {
      if (measure.rule !== "AL7") return unknown;
      if (measure.samples < rule.minSamples || measure.p50 === undefined) {
        return judged(false, false, measure.p50);
      }
      const medianPages = measure.p50 > rule.pageP50Factor * measure.targetMs;
      const tailPages =
        measure.p95 !== undefined &&
        measure.p95 > rule.pageP95Factor * measure.targetMs;
      // The line quotes what fired: the 95th percentile when it alone pages, else the median
      // (wave 9's leftover, 9F; EQ69), and the event keeps which one it is (OPS3-6).
      const tailAlone = tailPages && !medianPages;
      return judged(
        medianPages || tailPages,
        measure.p50 > measure.targetMs,
        tailAlone ? measure.p95 : measure.p50,
        { ticket: rule.ticketAfterMinutes, quoted: tailAlone ? "p95" : "p50" }
      );
    }
    case "must_stay_zero": {
      if (measure.rule !== "AL8") return unknown;
      return judged(measure.count > 0, false, measure.count);
    }
    case "ledger_health": {
      if (measure.rule !== "AL9") return unknown;
      const stale =
        measure.checkpointAgeSeconds !== undefined &&
        measure.checkpointAgeSeconds > rule.checkpointOlderThanSeconds;
      return judged(
        measure.writeFailures > 0 || measure.gaps > 0 || stale,
        false,
        measure.writeFailures + measure.gaps
      );
    }
    case "capacity": {
      if (measure.rule !== "AL10") return unknown;
      const now =
        (measure.oomKills ?? 0) > 0 ||
        (measure.crashes ?? 0) >= rule.crashes ||
        (measure.diskFreeShare !== undefined &&
          measure.diskFreeShare < rule.diskFreeUnder) ||
        (measure.connections !== undefined &&
          measure.connections >
            rule.connectionsShareOver * rule.maxConnections) ||
        (measure.queueOldestSeconds !== undefined &&
          measure.queueOldestSeconds > rule.queueOldestOverSeconds) ||
        (measure.computeDiskUnmeasured ?? 0) > 0;
      const memory =
        measure.memoryShare !== undefined &&
        measure.memoryShare > rule.memoryShareOver;
      const anything = [
        measure.memoryShare,
        measure.oomKills,
        measure.crashes,
        measure.diskFreeShare,
        measure.connections,
        measure.queueOldestSeconds,
        measure.computeDiskUnmeasured,
      ].some((value) => value !== undefined);
      if (!anything) return unknown;
      return judged(now || memory, false, measure.memoryShare, {
        page: now ? 0 : rule.memoryForMinutes,
      });
    }
    case "silence": {
      if (measure.rule !== "AL11") return unknown;
      const since = measure.minutesSinceLastTurn;
      if (since === undefined) return judged(false, false, undefined);
      // Too few people for their quiet to mean anything: never raised, whatever the baseline.
      const ticket =
        measure.activeAccounts >= rule.minActiveAccounts &&
        (measure.historyDays >= rule.historyDays &&
        measure.longestGapMinutes !== undefined
          ? since >=
            Math.max(
              rule.gapFactor * measure.longestGapMinutes,
              rule.minSilenceMinutes
            )
          : measure.activeRecently && since >= rule.fallbackSilenceMinutes);
      return judged(false, ticket, since);
    }
    case "near_ceiling": {
      if (measure.rule !== "AL12") return unknown;
      return judged(
        false,
        measure.accountsNearCeiling > 0,
        measure.accountsNearCeiling
      );
    }
    case "rollups": {
      if (measure.rule !== "AL13") return unknown;
      if (
        measure.watermarkLagMinutes === undefined &&
        measure.drift === undefined
      )
        return unknown;
      return judged(
        false,
        (measure.watermarkLagMinutes ?? 0) > rule.lagOverMinutes ||
          (measure.drift ?? 0) > rule.driftOver,
        measure.watermarkLagMinutes
      );
    }
    case "telemetry_written": {
      if (measure.rule !== "AL14") return unknown;
      const dropped = measure.dropped > 0;
      return judged(
        dropped || measure.exportFailed > 0,
        false,
        measure.dropped + measure.exportFailed,
        { page: dropped ? 0 : rule.sinkFailingMinutes }
      );
    }
    case "prices": {
      if (measure.rule !== "AL15") return unknown;
      const { reviewDaysLeft, pastValidUntil, reconciliationGap } = measure;
      if (
        reviewDaysLeft === undefined &&
        pastValidUntil === undefined &&
        reconciliationGap === undefined
      ) {
        return unknown;
      }
      return judged(
        false,
        (reviewDaysLeft !== undefined && reviewDaysLeft <= 0) ||
          pastValidUntil === true ||
          (reconciliationGap !== undefined &&
            reconciliationGap > rule.reconciliationGapOver),
        reviewDaysLeft
      );
    }
    case "request_errors": {
      if (measure.rule !== "AL16") return unknown;
      return judged(
        false,
        measure.errors >= rule.minErrors &&
          shareOf(measure.errors, Math.max(measure.calls, measure.errors)) >
            rule.shareOver,
        measure.errors
      );
    }
    case "failing_place": {
      if (measure.rule !== "AL17") return unknown;
      const recent = measure.perMinute.slice(-rule.minutesRunning);
      const running =
        recent.length >= rule.minutesRunning &&
        recent.every((count) => count > 0);
      const place = measure.scope.startsWith("place:")
        ? measure.scope.slice("place:".length)
        : "";
      const pages = rule.pagePlaces.includes(place);
      return judged(
        running && pages,
        running && !pages,
        running ? rule.minutesRunning : 0
      );
    }
    case "failed_jobs": {
      if (measure.rule !== "AL18") return unknown;
      // A hold is no failure: it leaves the count and the jobs ended alike (W13).
      const held = Math.min(
        Math.max(0, measure.heldJobs ?? 0),
        measure.failedJobs
      );
      const failed = measure.failedJobs - held;
      const ended = Math.max(measure.endedJobs - held, failed);
      return judged(
        failed >= rule.failed &&
          chanceOfAtLeast(failed, ended, rule.usualFailedShare) <
            rule.pageBelowChance,
        false,
        failed
      );
    }
    case "decision_drift": {
      if (measure.rule !== "AL19") return unknown;
      const reading = decisionDriftOf(rule, measure.shares);
      // No reference big enough to compare with is nothing past a bound, so a ticket clears.
      if (reading.judged === 0) return judged(false, false, undefined);
      return judged(false, reading.drifted.length > 0, reading.largestGap);
    }
    case "stop_share": {
      if (measure.rule !== "AL20") return unknown;
      return judged(
        false,
        measure.statistic >= measure.line,
        measure.weekShare
      );
    }
    case "ceiling_broken": {
      if (measure.rule !== "AL21") return unknown;
      return judged(measure.overCeiling > 0, false, measure.overCeiling);
    }
    case "route_moved": {
      if (measure.rule !== "AL22") return unknown;
      return judged(measure.moved > 0, false, measure.moved);
    }
  }
  return unknown;
}

/**
 * AL19's reading of its shares (DC-DRIFT-ALARM): each family with a reference of at least
 * `minReferenceTurns` is judged, each of its shares at the family's chance split evenly, by the
 * two-sample bound of `shareDrift`. What drifted, and the largest gap among them, or among all
 * that were judged when none did.
 */
export function decisionDriftOf(
  rule: Extract<AlertRule, { kind: "decision_drift" }>,
  shares: readonly DriftShare[]
) {
  const families = new Map<string, DriftShare[]>();
  for (const each of shares) {
    families.set(each.family, [...(families.get(each.family) ?? []), each]);
  }
  const drifted: { readonly name: string; readonly gap: number }[] = [];
  let judgedShares = 0;
  let largest = 0;
  for (const members of families.values()) {
    for (const member of members) {
      if (member.reference.n < rule.minReferenceTurns) continue;
      judgedShares += 1;
      const reading = shareDrift({
        reference: member.reference,
        watch: member.watch,
        alpha: rule.falseAlarm / members.length,
        watchShare: rule.watchShare,
        rho: rule.mixtureRho,
      });
      if (reading.drifted)
        drifted.push({ name: member.name, gap: reading.gap });
      largest = Math.max(largest, Math.abs(reading.gap));
    }
  }
  const largestDrifted = Math.max(
    0,
    ...drifted.map((each) => Math.abs(each.gap))
  );
  return {
    judged: judgedShares,
    drifted,
    largestGap: drifted.length > 0 ? largestDrifted : largest,
  };
}

/** One rule in one scope, as the alert tables keep it. */
export interface AlertState {
  readonly rule: AlertRuleId;
  readonly scope: string;
  /** What it fires at, or nothing while it is quiet. */
  readonly firing: AlertSeverity | undefined;
  /** Epoch ms: when it started firing. */
  readonly since: number | undefined;
  /** When each condition started holding without a break. */
  readonly pageHeldSince: number | undefined;
  readonly ticketHeldSince: number | undefined;
  /** Firing, and clear since then. */
  readonly clearSince: number | undefined;
  /** When its page was last said. Unset while it fires at page means the page is owed. */
  readonly lastPagedAt: number | undefined;
  readonly value: number | undefined;
  readonly evaluatedAt: number;
}

type AlertEventKind = "fired" | "escalated" | "repeated" | "cleared";

/** Something that changed, for the history and, if it is a page, for the founders. */
export interface AlertEvent {
  readonly rule: AlertRuleId;
  readonly scope: string;
  readonly kind: AlertEventKind;
  readonly severity: AlertSeverity;
  /** Epoch ms. */
  readonly at: number;
  readonly value: number | undefined;
  /** Which percentile `value` is, for a rule that can quote more than one (AL7; OPS3-6). */
  readonly quoted?: AlertQuoted | undefined;
  /** Random trace ids of failed jobs or turns, which may go in a line (the named exception). */
  readonly traces: readonly string[];
  /** Another rule that covers the same cause is firing, so this one says nothing. */
  readonly inhibited: boolean;
}

/**
 * K, how far past its daily ceiling an account's counted spend may go before AL21 calls the ceiling
 * broken (TP-AL1-EWMA's second arm; decision SQ2): what the code itself lets through. A chat turn's
 * call that started under the ceiling, and the danger readings no ceiling stops, are the rule's
 * `allowanceMicros`; each worker a person may run can pass its reservation by one step, and the
 * market says how many there are and what a step's margin is (`core/orchestration/limits.ts`).
 */
export function ceilingOvershootMicros(
  rule: Extract<AlertRule, { kind: "ceiling_broken" }>,
  tasks: {
    readonly workersPerPerson: number;
    readonly stepMarginMicros: number;
  }
) {
  return rule.allowanceMicros + tasks.workersPerPerson * tasks.stepMarginMicros;
}

/** Where AL19's anchors are counted from: a Monday, 00:00 UTC. */
const driftEpochOrigin = Date.UTC(2026, 0, 5);
const dayMs = 24 * hourMs;

/**
 * What AL19 compares since (decision SQ5): the newest agent replica's start, which a deploy is,
 * or the start of the current run of `everyDays` days, whichever is newer. A change on our side
 * starts a watch of its own; a change on a vendor's side, which no deploy marks, is caught within
 * the run it falls in, against the week before that run.
 */
export function driftAnchor(
  now: number,
  lastStart: number | undefined,
  everyDays: number
) {
  const period = everyDays * dayMs;
  const epoch =
    driftEpochOrigin + Math.floor((now - driftEpochOrigin) / period) * period;
  return lastStart !== undefined && lastStart > epoch && lastStart <= now
    ? lastStart
    : epoch;
}

/** How many a tally counted in all. */
function totalOf(tally: ReadonlyMap<string, number>) {
  return [...tally.values()].reduce((sum, count) => sum + count, 0);
}

/**
 * AL19's shares in one family from two tallies by value (the reference and the watch): each named
 * value's count out of all counted. A family with nothing counted on either side gives nothing.
 */
export function driftShares(input: {
  readonly family: DriftShare["family"];
  readonly names: readonly string[];
  readonly reference: ReadonlyMap<string, number>;
  readonly watch: ReadonlyMap<string, number>;
}): DriftShare[] {
  const referenceN = totalOf(input.reference);
  const watchN = totalOf(input.watch);
  if (referenceN === 0 || watchN === 0) return [];
  return input.names.map((name) => ({
    family: input.family,
    name,
    reference: { n: referenceN, k: input.reference.get(name) ?? 0 },
    watch: { n: watchN, k: input.watch.get(name) ?? 0 },
  }));
}

/** The verdicts a rule needs before its precision is said: 10 of 10 is still 72.2% at the low end. */
export const verdictFloor = 10;

/**
 * One rule's precision from the founders' verdicts on its events (TP-VERDICT-COLUMN): the share
 * judged real, with Wilson's 95% score interval, and nothing under `verdictFloor` judged. "Unsure"
 * is no verdict either way, so it counts in neither.
 */
export function alertPrecision(verdicts: {
  readonly real: number;
  readonly falseAlarm: number;
}) {
  const counted = verdicts.real + verdicts.falseAlarm;
  if (counted < verdictFloor) return undefined;
  const z = 1.959963984540054;
  const share = verdicts.real / counted;
  const denominator = 1 + z ** 2 / counted;
  const centre = share + z ** 2 / (2 * counted);
  const margin =
    z *
    Math.sqrt((share * (1 - share)) / counted + z ** 2 / (4 * counted ** 2));
  // At either end the interval reaches that end exactly, where the sum would miss it in the last
  // digit.
  return {
    judged: counted,
    share,
    low: verdicts.real === 0 ? 0 : Math.max(0, (centre - margin) / denominator),
    high:
      verdicts.falseAlarm === 0
        ? 1
        : Math.min(1, (centre + margin) / denominator),
  };
}

/** Whether an event is one the founders hear at once. Tickets wait for the digest. */
export function pagesNow(event: AlertEvent) {
  return (
    !event.inhibited &&
    event.severity === "page" &&
    (event.kind === "fired" ||
      event.kind === "escalated" ||
      event.kind === "repeated")
  );
}

function quiet(rule: AlertRuleId, scope: string, now: number): AlertState {
  return {
    rule,
    scope,
    firing: undefined,
    since: undefined,
    pageHeldSince: undefined,
    ticketHeldSince: undefined,
    clearSince: undefined,
    lastPagedAt: undefined,
    value: undefined,
    evaluatedAt: now,
  };
}

function tracesOf(measure: AlertMeasure | undefined) {
  return measure && "traces" in measure ? measure.traces.slice(0, 3) : [];
}

/** One rule in one scope after a minute: its new state, and what changed. */
interface AlertStep {
  readonly state: AlertState;
  readonly events: readonly AlertEvent[];
}

/** One rule in one scope, one minute on. */
function stepAlert(
  rule: AlertRule,
  previous: AlertState | undefined,
  scope: string,
  judgement: AlertJudgement,
  now: number,
  measure?: AlertMeasure
): AlertStep {
  const before = previous ?? quiet(rule.id, scope, now);
  if (!judgement.known) {
    return { state: { ...before, evaluatedAt: now }, events: [] };
  }
  const pageHeldSince = judgement.page
    ? (before.pageHeldSince ?? now)
    : undefined;
  const ticketHeldSince = judgement.ticket
    ? (before.ticketHeldSince ?? now)
    : undefined;
  const pageDue =
    pageHeldSince !== undefined &&
    now - pageHeldSince >= judgement.pageAfterMinutes * minuteMs;
  const ticketDue =
    ticketHeldSince !== undefined &&
    now - ticketHeldSince >= judgement.ticketAfterMinutes * minuteMs;
  const due: AlertSeverity | undefined = pageDue
    ? "page"
    : ticketDue
      ? "ticket"
      : undefined;
  const event = (
    kind: AlertEventKind,
    severity: AlertSeverity
  ): AlertEvent => ({
    rule: rule.id,
    scope,
    kind,
    severity,
    at: now,
    value: judgement.value,
    quoted: judgement.quoted,
    traces: tracesOf(measure),
    inhibited: false,
  });
  const held = {
    pageHeldSince,
    ticketHeldSince,
    value: judgement.value,
    evaluatedAt: now,
  };
  if (before.firing === undefined) {
    if (due === undefined) {
      return { state: { ...before, ...held }, events: [] };
    }
    return {
      state: {
        ...before,
        ...held,
        firing: due,
        since: now,
        clearSince: undefined,
        lastPagedAt: due === "page" ? now : undefined,
      },
      events: [event("fired", due)],
    };
  }
  if (judgement.page || judgement.ticket) {
    // Still holding, at some level: it does not start to clear.
    if (due === "page" && before.firing === "ticket") {
      return {
        state: {
          ...before,
          ...held,
          firing: "page",
          clearSince: undefined,
          lastPagedAt: now,
        },
        events: [event("escalated", "page")],
      };
    }
    const repeatDue =
      before.firing === "page" &&
      (before.lastPagedAt === undefined ||
        now - before.lastPagedAt >= rule.repeatPageHours * hourMs);
    return {
      state: {
        ...before,
        ...held,
        clearSince: undefined,
        lastPagedAt: repeatDue ? now : before.lastPagedAt,
      },
      events: repeatDue ? [event("repeated", "page")] : [],
    };
  }
  const clearSince = before.clearSince ?? now;
  if (now - clearSince >= rule.clearAfterMinutes * minuteMs) {
    return {
      state: quiet(rule.id, scope, now),
      events: [event("cleared", before.firing)],
    };
  }
  return { state: { ...before, ...held, clearSince }, events: [] };
}

function keyOf(rule: AlertRuleId, scope: string) {
  return `${rule}|${scope}`;
}

/**
 * An operator's acknowledgement of one firing of one rule in one scope (decision SQ7), as
 * `pnpm ctl alerts ack` keeps it after its ledger row: which firing (the state's `since` when it
 * was given) and until when. A later firing of the same rule is news, and is not covered.
 */
/** The reasons a route moved that are its account's own: a 402, a spent key, a refused key. */
const accountMoves: ReadonlySet<string> = new Set([
  "out_of_credit",
  "key_refused",
]);

/**
 * The adapter scope a route's move is held back in (ORV5): `adapter:<moved off>` for an AL22 scope
 * (`route:<route>.<moved off>[.<answered by>].<reason>`) whose reason is the account's own, which
 * AL6 already pages once for that adapter however many routes moved. A move for any other reason,
 * and every other scope, has none, so a forgotten AL6 incident never mutes an outage's line.
 */
function accountScopeOf(scope: string) {
  if (!scope.startsWith("route:")) return undefined;
  const [, movedOff, ...rest] = scope.slice("route:".length).split(".");
  const reason = rest.at(-1);
  return movedOff !== undefined &&
    reason !== undefined &&
    accountMoves.has(reason)
    ? `adapter:${movedOff}`
    : undefined;
}

export interface AlertAck {
  readonly rule: AlertRuleId;
  readonly scope: string;
  /** Epoch ms: the `since` of the firing it covers. */
  readonly since: number;
  /** Epoch ms: when it stops covering it. */
  readonly until: number;
}

/**
 * Every rule, one minute on. A scope that was firing and has no measure this minute counts as
 * clear, so a vendor nobody calls any more does not page for ever. A quiet one with no measure
 * is left as it was. A measure in a scope that is not a code is ignored.
 */
export interface AlertMinute {
  readonly states: readonly AlertState[];
  readonly events: readonly AlertEvent[];
}

export function evaluateAlerts(input: {
  readonly rules: readonly AlertRule[];
  readonly measures: readonly AlertMeasure[];
  readonly states: readonly AlertState[];
  readonly now: number;
  /** Acknowledgements given by an operator; one past its `until` covers nothing. */
  readonly acks?: readonly AlertAck[] | undefined;
}): AlertMinute {
  const previous = new Map(
    input.states.map((state) => [keyOf(state.rule, state.scope), state])
  );
  const next = new Map<string, AlertState>();
  const events: AlertEvent[] = [];
  const rules = new Map(input.rules.map((rule) => [rule.id, rule]));
  for (const measure of input.measures) {
    const rule = rules.get(measure.rule);
    if (!rule || !isAlertScope(measure.scope)) continue;
    const key = keyOf(rule.id, measure.scope);
    const stepped = stepAlert(
      rule,
      next.get(key) ?? previous.get(key),
      measure.scope,
      judgeAlert(rule, measure),
      input.now,
      measure
    );
    next.set(key, stepped.state);
    events.push(...stepped.events);
  }
  for (const [key, state] of previous) {
    if (next.has(key)) continue;
    const rule = rules.get(state.rule);
    if (!rule) continue;
    if (state.firing === undefined) {
      next.set(key, state);
      continue;
    }
    const stepped = stepAlert(
      rule,
      state,
      state.scope,
      judged(false, false, undefined),
      input.now
    );
    next.set(key, stepped.state);
    events.push(...stepped.events);
  }
  // Where each rule fires after this minute, which is what holds another back.
  const firingIn = new Map<AlertRuleId, Set<string>>();
  for (const state of next.values()) {
    if (state.firing === undefined) continue;
    const scopes = firingIn.get(state.rule) ?? new Set<string>();
    scopes.add(state.scope);
    firingIn.set(state.rule, scopes);
  }
  const heldBack = (event: AlertEvent) =>
    rules.get(event.rule)?.inhibitedBy.some((other) => {
      const scopes = firingIn.get(other);
      if (scopes === undefined) return false;
      // A cell-wide rule is held back by its inhibitor anywhere; any other only by its inhibitor
      // in its own scope or cell-wide, so AL6 for one adapter never mutes AL5 or AL16 for another
      // (decision AA1). A route's move its account caused is held back by AL6 for the adapter it
      // moved off, which says that cause once (ORV5).
      const account = accountScopeOf(event.scope);
      return (
        event.scope === "cell" ||
        scopes.has(event.scope) ||
        scopes.has("cell") ||
        (account !== undefined && scopes.has(account))
      );
    }) === true;
  // A repeat of a firing an operator acknowledged is not said while the acknowledgement holds
  // (decision SQ7). Its state keeps the last time it was said, so at the expiry, if it still
  // fires, its page is due and goes at once. Nothing is written for it, as for any held repeat.
  const acknowledged = (event: AlertEvent) => {
    if (event.kind !== "repeated" || event.severity !== "page") return false;
    const state = next.get(keyOf(event.rule, event.scope));
    return (input.acks ?? []).some(
      (ack) =>
        ack.rule === event.rule &&
        ack.scope === event.scope &&
        ack.since === state?.since &&
        input.now < ack.until
    );
  };
  const marked: AlertEvent[] = [];
  for (const event of events) {
    if (acknowledged(event)) {
      const key = keyOf(event.rule, event.scope);
      const state = next.get(key);
      if (state !== undefined) {
        next.set(key, {
          ...state,
          lastPagedAt: previous.get(key)?.lastPagedAt,
        });
      }
      continue;
    }
    const inhibited = heldBack(event);
    if (inhibited && event.severity === "page" && event.kind !== "cleared") {
      // A page held back was not said, so it is still owed: its state forgets that it paged, and
      // the first minute nothing holds it back it is said as `repeated`. A fired or escalated
      // one stays in the history as held back. A repeat is no news, so nothing is written for
      // it, and nothing for each minute the page waits.
      const key = keyOf(event.rule, event.scope);
      const state = next.get(key);
      if (state !== undefined)
        next.set(key, { ...state, lastPagedAt: undefined });
      if (event.kind === "repeated") continue;
    }
    marked.push({
      rule: event.rule,
      scope: event.scope,
      kind: event.kind,
      severity: event.severity,
      at: event.at,
      value: event.value,
      quoted: event.quoted,
      traces: event.traces,
      inhibited,
    });
  }
  return {
    states: [...next.values()].filter(
      (state) =>
        state.firing !== undefined ||
        state.pageHeldSince !== undefined ||
        state.ticketHeldSince !== undefined
    ),
    events: marked,
  };
}

/** The month a moment falls in, in UTC: its start and its length. */
function utcMonthOf(at: number) {
  const date = new Date(at);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  return { start, length: end - start };
}

/**
 * AL1 walked minute by minute over recorded or simulated spend, through the real evaluator, as the
 * alert job would have judged it (TP-AL1-EWMA's replay; decision SQ1): with `smoothed`, the page
 * reads the pace as the job now measures it (`ewmaPace` over the last 36 hours, each ending at
 * the minute), and without it the last hour alone, as before. `perMinute[i]` is the spend in the
 * minute starting `from + i` minutes; the month to date counts from the later of `from` and the
 * minute's month start, so a replay should start at a month's start or say what came before it in
 * `monthBeforeMicros`. Only minutes from `judgeFrom` on are judged: the ones before warm the pace.
 * Pages are what `pagesNow` would send: fired, escalated and repeated, at page.
 */
export function replayBudget(input: {
  readonly rule: Extract<AlertRule, { kind: "budget" }>;
  readonly budgetMicros: number;
  readonly from: number;
  readonly perMinute: readonly number[];
  readonly judgeFrom: number;
  readonly smoothed: boolean;
  readonly monthBeforeMicros?: number | undefined;
}) {
  const prefix = new Float64Array(input.perMinute.length + 1);
  for (const [index, spent] of input.perMinute.entries()) {
    prefix[index + 1] = (prefix[index] ?? 0) + spent;
  }
  const sumOf = (from: number, to: number) =>
    (prefix[Math.max(0, Math.min(to, input.perMinute.length))] ?? 0) -
    (prefix[Math.max(0, Math.min(from, input.perMinute.length))] ?? 0);
  let states: readonly AlertState[] = [];
  let pages = 0;
  let firstPageAt: number | undefined;
  for (let index = 0; index < input.perMinute.length; index += 1) {
    const now = input.from + (index + 1) * minuteMs;
    const end = index + 1;
    const month = utcMonthOf(now - 1);
    const monthIndex = Math.ceil((month.start - input.from) / minuteMs);
    const monthToDate =
      sumOf(Math.max(0, monthIndex), end) +
      (monthIndex <= 0 ? (input.monthBeforeMicros ?? 0) : 0);
    if (now < input.judgeFrom) continue;
    const hourly = input.smoothed
      ? Array.from({ length: paceHours }, (_, hour) =>
          sumOf(end - (hour + 1) * 60, end - hour * 60)
        )
      : [];
    const minute = evaluateAlerts({
      rules: [input.rule],
      measures: [
        {
          rule: "AL1",
          scope: "market:replay",
          budgetMicros: input.budgetMicros,
          monthToDateMicros: monthToDate,
          lastHourMicros: sumOf(end - 60, end),
          paceMicrosPerHour: input.smoothed
            ? ewmaPace(hourly, input.rule.paceHalfLifeHours)
            : undefined,
          monthElapsedMs: now - month.start,
          monthLengthMs: month.length,
        },
      ],
      states,
      now,
    });
    states = minute.states;
    for (const event of minute.events) {
      if (!pagesNow(event)) continue;
      pages += 1;
      firstPageAt ??= event.at;
    }
  }
  return { pages, firstPageAt };
}
