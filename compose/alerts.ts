/**
 * The operators' alert job (decision OV13), run each minute by `agent/schedules/ops-alerts.ts`.
 * Every replica may run it: one claims the minute, reads what each of the twenty-one rules is
 * judged on and the acknowledgements that hold (decision SQ7), runs the pure evaluator in
 * `core/telemetry/alerts.ts`, and keeps the states and what changed.
 *
 * What already pages is reused, not rebuilt. A vendor refusing the account stays the existing
 * incident (AL6): a burst of `connector.unauthorized` from one adapter opens that same incident,
 * through the same callback the gate uses, so one cause is one incident and one line. The P0
 * rule's two halves are AL4's low-volume arm and AL18, and AL6 inhibits both. A page never goes to a
 * founder's own chat (W13, ruling R6): this job mails it to the confirmed alert list, each page
 * once, and `/ops` and `pnpm ctl alerts` show it; `tellOperators` mails the morning digest through
 * `mailOperators`. Every line is our own plain words, filled with codes and numbers only (OV23,
 * decision AA4).
 */
import type { AlertRule } from "@core/control-plane/alerts";
import type { ControlPlane } from "@core/control-plane/types";
import type { AgentMailPort } from "@core/ports/agent-mail";
import type { Ctl } from "@core/ports/common";
import { alertLine } from "@core/proactive/operators";
import {
  ceilingOvershootMicros,
  driftAnchor,
  driftShares,
  evaluateAlerts,
} from "@core/telemetry/alerts";
import { vendorErrorChart } from "@core/telemetry/alerts";
import type { AlertMeasure, DriftShare } from "@core/telemetry/alerts";
import { bootstrapCusumLine, ewmaPace, paceHours } from "@core/telemetry/cusum";
import type { MinuteCount } from "@core/telemetry/cusum";
import { followUpStopAlarm } from "@core/telemetry/eq";
import { errorTagOf } from "@core/telemetry/sanitize";
import { availabilityTargets, sloTargets } from "@core/telemetry/slo";
import type { AlertQueries } from "@db/services/alerts";
import type { AnchorStanding } from "@db/services/audit/checkpoint";
import type { NewestVerify } from "@db/services/audit/verify";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
/** A page older than this is history: it is never mailed late. */
const pageFreshMs = 6 * hourMs;
const mailMs = 15_000;

/** Error tags that mean our own account or bot was refused, not a person's connection. */
const ownKeyRefusals = ["telegram.unauthorized", "telegram.token_invalid"];

/**
 * How long a record that could not be written keeps AL9 firing: a gap in the ledger is a lasting
 * fact someone has to look at, so it pages through the next day's verify, as it always has.
 */
const ledgerGapMinutes = 26 * 60;

/**
 * How long the newest checkpoints may go with no copy outside before AL9 says so (decision OPH4).
 * The hourly job sends one seconds after signing it, and a store down for a moment is retried on
 * the next run, so this is past one of those and short of an hour.
 */
const unsentAfterMinutes = 15;

/** The stack's own rows a failed write loses, counted by `type` with no `kind` of their own. */
const stackRows = ["cost", "delivery"];

/**
 * Which adapter's reading `turn.route`'s `kind` names (ROUTE-READ): Jev's table is TypeSafe's, and
 * Decisions is OpenAI's, the message family's chain in `config/models.ts`. AL19 watches each
 * reading's route mix in that adapter's scope.
 */
const readingAdapters = { jev: "typesafe", decisions: "openai" } as const;

/** The routes AL19 watches; `work` is what is left of them, so it moves with them. */
const watchedRoutes = ["chat", "tools"];

/** How the danger reading landed that AL19 watches: the share late, and the share failed. */
const watchedTimings = ["late", "failed"];

/** A tally of one label's values, from rows the filter keeps. */
function tallyOf(
  rows: readonly {
    readonly labels: Readonly<Record<string, string>>;
    readonly sum: number;
  }[],
  label: string,
  keep: (labels: Readonly<Record<string, string>>) => boolean
) {
  const tally = new Map<string, number>();
  for (const row of rows) {
    if (!keep(row.labels)) continue;
    const value = row.labels[label] ?? "none";
    tally.set(value, (tally.get(value) ?? 0) + row.sum);
  }
  return tally;
}

function utcDayString(at: number) {
  return new Date(at).toISOString().slice(0, 10);
}

function sumOf(sums: ReadonlyMap<string, number>) {
  return [...sums.values()].reduce((sum, each) => sum + each, 0);
}

interface AlertMail {
  readonly port: Pick<AgentMailPort, "send" | "domain">;
}

export interface AlertJobsInput {
  readonly queries: AlertQueries;
  readonly rules: readonly AlertRule[];
  /** The running plane: which markets serve, and their spend ceilings. */
  readonly plane: () => Promise<ControlPlane>;
  /** Each market's month budget for AL1, where the founders set one. */
  readonly budgets: Readonly<Record<string, { readonly budgetMicros: number }>>;
  /** The gate's own path for a vendor refusing the account: an incident and its one line. */
  readonly onAccountFailure: (adapter: string, market: string) => void;
  /** The mail port where one may serve this deployment, or nothing. */
  readonly mail: () => Promise<AlertMail | undefined>;
  /** The founders' confirmed alert list (`pnpm ctl status alerts add`). */
  readonly operatorAddresses: () => Promise<readonly string[]>;
  /**
   * Where `/ops` opens on a phone, or undefined while there is no public host, when a line says
   * `pnpm ctl alerts` instead (the founders' ask of 2026-11-12). Left out, there is none. It may
   * be read when a page is mailed rather than at boot (decision B2X7).
   */
  readonly opsOrigin?:
    | (() => string | undefined | Promise<string | undefined>)
    | undefined;
  readonly productName: string;
  readonly now: () => number;
  readonly log?: ((line: string) => void) | undefined;
  /**
   * What the ledger's own tables say of its proof (decision OPH4): the newest verify and the
   * copies outside. AL9 reads them from there, not from a metric, so a verify that failed pages
   * until one passes, and checkpoints nobody outside holds page however fresh they are.
   */
  readonly ledgerProof?:
    | (() => Promise<{
        readonly anchors: AnchorStanding;
        readonly lastVerify: NewestVerify | undefined;
      }>)
    | undefined;
}

function utcDay(at: number) {
  return new Date(Math.floor(at / dayMs) * dayMs);
}

function monthBounds(at: number) {
  const date = new Date(at);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  return { start, length: end - start };
}

function serving(plane: ControlPlane) {
  return Object.entries(plane.markets).filter(
    ([, market]) =>
      market.status === "internal" ||
      market.status === "beta" ||
      market.status === "live"
  );
}

function ruleOf<T extends AlertRule["kind"]>(
  rules: readonly AlertRule[],
  kind: T
) {
  return rules.find(
    (rule): rule is Extract<AlertRule, { kind: T }> => rule.kind === kind
  );
}

function scopeCode(kind: string, value: string) {
  const code = value.toLowerCase();
  return /^[a-z0-9][a-z0-9_.-]{0,63}$/u.test(code)
    ? `${kind}:${code}`
    : undefined;
}

/**
 * AL22's scope for one move: `route:<route>.<moved off>.<answered by>.<reason>`, or without the
 * adapter that answered where all four would not fit a scope's 64 characters. Undefined for a
 * label that is not a code, which the hub would already have dropped.
 */
export function routeMoveScope(labels: Readonly<Record<string, string>>) {
  const { route = "none", adapter = "none", result = "none" } = labels;
  const reason = labels.kind ?? "other";
  return (
    scopeCode("route", `${route}.${adapter}.${result}.${reason}`) ??
    scopeCode("route", `${route}.${adapter}.${reason}`)
  );
}

/** The app connection counts AL8 reads (OLK23), each by app and market. */
const appConnectionCounts = [
  "apps.connect_unfinished",
  "apps.first_read_failed",
] as const;

/**
 * AL8's scope for one app connection count: `metric:<name>.<app>.<market>`, so its line names the
 * app and the market and nothing else. Undefined for a label that is not a code, which the hub
 * would already have dropped.
 */
function appConnectionScope(
  name: (typeof appConnectionCounts)[number],
  labels: Readonly<Record<string, string>>
) {
  const { app = "none", market = "none" } = labels;
  return scopeCode("metric", `${name}.${app}.${market}`);
}

/** One seed for every bootstrap, so the same history always gives the same line. */
const cusumSeed = 0x41_4c_35;

export function createAlertJobs(input: AlertJobsInput) {
  const { queries, rules } = input;
  const log =
    input.log ??
    ((line: string) => {
      console.warn(line);
    });
  /**
   * AL5's history and line for each adapter, read once an hour (DOP3): the history is 28 days of
   * minutes, and its bootstrap a few hundred thousand steps, both too much to redo every minute.
   */
  const cusumHistories = new Map<
    string,
    {
      readonly hour: number;
      readonly history: { readonly n: number; readonly k: number };
      readonly line: number | undefined;
    }
  >();

  /** What AL5's chart reads for each adapter with an error in its window, this minute. */
  async function al5Charts(
    now: number,
    rule: Extract<AlertRule, { kind: "vendor_errors" }> | undefined,
    historyDays: number
  ) {
    const cusum = rule?.cusum;
    const charts = new Map<
      string,
      NonNullable<Extract<AlertMeasure, { rule: "AL5" }>["cusum"]>
    >();
    if (!rule || !cusum || historyDays < rule.historyDays) return charts;
    const windowed = await queries.vendorMinutes({
      now,
      minutes: cusum.windowMinutes,
    });
    const hour = Math.floor(now / hourMs);
    const stale = [...windowed.keys()].filter(
      (adapter) => cusumHistories.get(adapter)?.hour !== hour
    );
    if (stale.length > 0) {
      // The history ends where the window starts, so what the chart watches is not its own rest.
      const histories = await queries.vendorMinutes({
        now: now - cusum.windowMinutes * minuteMs,
        minutes: rule.historyDays * 24 * 60,
        adapters: stale,
      });
      for (const adapter of stale) {
        const minutes: readonly MinuteCount[] = histories.get(adapter) ?? [];
        const history = minutes.reduce(
          (sum, minute) => ({
            n: sum.n + minute.trials,
            k: sum.k + minute.events,
          }),
          { n: 0, k: 0 }
        );
        const chart = vendorErrorChart(history, {
          factor: rule.baselineFactor,
          p1Cap: cusum.p1Cap,
          h: cusum.h,
        });
        cusumHistories.set(adapter, {
          hour,
          history,
          line:
            chart === undefined
              ? undefined
              : bootstrapCusumLine({
                  history: minutes,
                  chart,
                  windowMinutes: cusum.windowMinutes,
                  blockMinutes: cusum.blockMinutes,
                  replicates: cusum.replicates,
                  windowFalseShare: cusum.windowFalseShare,
                  floor: cusum.h,
                  seed: cusumSeed,
                }),
        });
      }
    }
    for (const [adapter, perMinute] of windowed) {
      const read = cusumHistories.get(adapter);
      if (read) {
        charts.set(adapter, {
          perMinute,
          history: read.history,
          line: read.line,
        });
      }
    }
    return charts;
  }

  /** What every rule is judged on this minute. Each reading is a count or a code. */
  async function measure(now: number): Promise<AlertMeasure[]> {
    const plane = await input.plane();
    const markets = serving(plane);
    const measures: AlertMeasure[] = [];
    const since = (minutes: number) => new Date(now - minutes * minuteMs);
    const history = await queries.firstPointAt();
    const historyDays =
      history === undefined ? 0 : Math.floor((now - history) / dayMs);

    // AL1: the month's spend against each budget the founders set, and the hourly pace smoothed
    // over the last 36 hours (TP-AL1-EWMA, decision SQ1).
    const al1 = ruleOf(rules, "budget");
    const month = monthBounds(now);
    const [monthSpend, hourSpend, hourly] = await Promise.all([
      queries.spendByMarket(new Date(month.start)),
      queries.spendByMarket(since(60)),
      queries.spendByMarketHours({ now, hours: paceHours }),
    ]);
    for (const [market] of markets) {
      const scope = scopeCode("market", market);
      if (!scope) continue;
      measures.push({
        rule: "AL1",
        scope,
        budgetMicros: input.budgets[market]?.budgetMicros,
        monthToDateMicros: monthSpend.get(market) ?? 0,
        lastHourMicros: hourSpend.get(market) ?? 0,
        paceMicrosPerHour: al1
          ? ewmaPace(hourly.get(market) ?? [], al1.paceHalfLifeHours)
          : undefined,
        monthElapsedMs: now - month.start,
        monthLengthMs: month.length,
      });
    }

    // AL2 and AL12: accounts against their market's daily ceiling, counted and never named.
    const degrade = new Map<string, number>();
    const near = new Map<string, number>();
    const al12 = ruleOf(rules, "near_ceiling");
    for (const [market, config] of markets) {
      const spend = config.spend;
      if (spend?.window !== "day") continue;
      // The ceiling the meter holds them to: the effective plane's, which already carries the
      // founders' own at internal (SC7). Reading internalCeilingMicros here disagreed with the meter
      // wherever a row had set the spend (H0).
      const ceiling = spend.ceilingMicros;
      degrade.set(market, spend.degradeAt * ceiling);
      near.set(market, (al12?.ceilingShare ?? 0.8) * ceiling);
    }
    const today = utcDay(now);
    const pressure = await queries.accountsNearCeiling({
      day: today,
      thresholdByMarket: degrade,
    });
    for (const [market] of markets) {
      const scope = scopeCode("market", market);
      if (!scope || !degrade.has(market)) continue;
      measures.push({
        rule: "AL2",
        scope,
        activeAccounts: pressure.active.get(market) ?? 0,
        atDegradeOrCeiling: pressure.near.get(market) ?? 0,
      });
    }
    if (al12) {
      const days = Array.from(
        { length: al12.daysRunning },
        (_, back) => new Date(today.getTime() - back * dayMs)
      );
      const running = await queries.accountsNearCeilingDaysRunning({
        days,
        thresholdByMarket: near,
      });
      for (const [market] of near) {
        const scope = scopeCode("market", market);
        if (!scope) continue;
        measures.push({
          rule: "AL12",
          scope,
          accountsNearCeiling: running.get(market) ?? 0,
        });
      }
    }

    // AL21: an account past its ceiling by more than the code lets through, today (decision SQ2).
    const al21 = ruleOf(rules, "ceiling_broken");
    if (al21) {
      const lines = new Map<
        string,
        { readonly lineMicros: number; readonly unknownCallMicros: number }
      >();
      for (const [market, config] of markets) {
        const spend = config.spend;
        if (spend?.window !== "day") continue;
        lines.set(market, {
          lineMicros:
            spend.ceilingMicros + ceilingOvershootMicros(al21, config.tasks),
          unknownCallMicros: spend.unknownCallMicros,
        });
      }
      const over = await queries.accountsOverCeiling({
        day: today,
        lineByMarket: lines,
      });
      for (const [market] of lines) {
        const scope = scopeCode("market", market);
        if (!scope) continue;
        measures.push({
          rule: "AL21",
          scope,
          overCeiling: over.get(market) ?? 0,
        });
      }
    }

    // AL22: a model route that moved off its first adapter in the window, by the route, the adapter
    // it moved off, the one that answered and the fixed reason, each its own scope (decision BM4).
    const al22 = ruleOf(rules, "route_moved");
    if (al22) {
      const moves = await queries.pointSumsBy({
        name: "model.route_moved",
        since: since(al22.windowMinutes),
        until: new Date(now),
        labels: ["route", "adapter", "result", "kind"],
      });
      for (const { labels, sum } of moves) {
        const scope = routeMoveScope(labels);
        if (scope && sum > 0) {
          measures.push({ rule: "AL22", scope, moved: sum });
        }
      }
    }

    // AL3: calls nobody could price, over the last hour.
    const lastHour = await queries.callsByAdapter(since(60));
    measures.push({
      rule: "AL3",
      scope: "cell",
      calls: lastHour.reduce((sum, row) => sum + row.calls, 0),
      unpriced: lastHour.reduce((sum, row) => sum + row.unpriced, 0),
    });

    // AL4 and AL18: the burn rate against `turn_ok`, and the P0 rule's two halves.
    const al4 = ruleOf(rules, "burn_rate");
    const al18 = ruleOf(rules, "failed_jobs");
    const turnOk = availabilityTargets.find(
      (target) => target.id === "turn_ok"
    );
    const p0Window = Math.max(
      al4?.brokenWindowMinutes ?? 10,
      al18?.windowMinutes ?? 10
    );
    const recent = await queries.foundersCounts({ since: since(p0Window) });
    if (al4 && turnOk) {
      const minutes = [
        ...new Set(
          [...al4.pages, ...al4.tickets].flatMap((pair) => [
            pair.longMinutes,
            pair.shortMinutes,
          ])
        ),
      ];
      measures.push({
        rule: "AL4",
        scope: "cell",
        objective: turnOk.objective,
        windows: await queries.turnWindows({ now, minutes, bad: turnOk.bad }),
        brokenReplies: recent.brokenTurns.reduce(
          (sum, each) => sum + each.count,
          0
        ),
        traces: recent.failedTraces,
      });
    }
    measures.push({
      rule: "AL18",
      scope: "cell",
      failedJobs: recent.failedJobs,
      // From the same rows and window as the failed ones: the share's denominator (AA3).
      endedJobs: await queries.jobsFinished(since(p0Window)),
      // Code jobs the content screen held are no failure (W13, KJ5).
      heldJobs: recent.stopReasons
        .filter(({ reason }) => reason === "screen_hold")
        .reduce((sum, { count }) => sum + count, 0),
      traces: recent.failedTraces,
    });

    // AL5, AL6 and AL16: what each vendor said, by adapter.
    const al5 = ruleOf(rules, "vendor_errors");
    const al6 = ruleOf(rules, "vendor_account");
    const al16 = ruleOf(rules, "request_errors");
    const errorWindow = al5?.windowMinutes ?? 10;
    const [errors, calls, unauthorized, ownRefusals, incidents, refusals] =
      await Promise.all([
        queries.pointSums({
          names: ["vendor.errors"],
          since: since(errorWindow),
          label: "adapter",
        }),
        queries.callsByAdapter(since(errorWindow)),
        queries.pointSums({
          names: ["vendor.errors"],
          since: since(al6?.windowMinutes ?? 15),
          label: "adapter",
          where: { error_tag: ["connector.unauthorized"] },
        }),
        queries.pointSums({
          names: ["vendor.errors"],
          since: since(al6?.windowMinutes ?? 15),
          label: "adapter",
          where: { error_tag: ownKeyRefusals },
        }),
        queries.openAccountIncidents(),
        queries.pointSums({
          names: ["vendor.refusals"],
          since: since(al16?.windowMinutes ?? 10),
          label: "adapter",
          where: {
            error_tag: (al16?.statuses ?? []).map(
              (status) => `status_${String(status)}`
            ),
          },
        }),
      ]);
    const callsOf = new Map(calls.map((row) => [row.adapter, row.calls]));
    const charts = await al5Charts(now, al5, historyDays);
    // The same window a week back, for each of the last four weeks: that hour's own baseline. Each
    // ends a week back: open to now, it held the errors it was compared with, so from day 28 no
    // count could reach three times it (telemetry-privacy I1 step 1, decision GA5).
    const weeks = Math.min(4, Math.floor(historyDays / 7));
    const baselines = await Promise.all(
      Array.from({ length: weeks }, (_, index) => {
        const back = (index + 1) * 7 * dayMs;
        return queries
          .pointSums({
            names: ["vendor.errors"],
            since: new Date(now - back - errorWindow * minuteMs),
            until: new Date(now - back),
            label: "adapter",
          })
          .then((sums) => ({ back, sums }));
      })
    );
    // The content screen is judged by reads, not requests (W13): one page it could not check in
    // time is up to about 17 timed-out guard requests, and nothing failed with them, as AL5's
    // request count said. Its errors are the reads that went unscreened in the window, out of every
    // read it was asked to check, under `metric:content_screen`, so its line says what happened.
    const screenAdapters = new Set(
      Object.values(plane.stacks).flatMap((stack) => stack["content-screen"])
    );
    if (al5 && screenAdapters.size > 0) {
      const reads = await queries.pointSums({
        names: ["content_screen.checks"],
        since: since(errorWindow),
        label: "outcome",
      });
      const unscreened = reads.get("unscreened") ?? 0;
      const read = [...reads.values()].reduce((sum, value) => sum + value, 0);
      if (read > 0) {
        measures.push({
          rule: "AL5",
          scope: "metric:content_screen",
          errors: unscreened,
          calls: read,
          // A request's history says nothing about reads: the share arm alone judges it.
          baseline: undefined,
          historyDays,
        });
      }
    }
    // An adapter the chart reads that had no error in the last ten minutes is judged too.
    for (const [adapter, count] of [
      ...errors,
      ...[...charts.keys()]
        .filter((charted) => !errors.has(charted))
        .map((charted) => [charted, 0] as const),
    ]) {
      if (screenAdapters.has(adapter)) continue;
      const scope = scopeCode("adapter", adapter);
      if (!scope) continue;
      measures.push({
        rule: "AL5",
        scope,
        cusum: charts.get(adapter),
        errors: count,
        calls: callsOf.get(adapter) ?? 0,
        baseline:
          weeks === 0
            ? undefined
            : baselines.reduce(
                (sum, week) => sum + (week.sums.get(adapter) ?? 0),
                0
              ) / weeks,
        historyDays,
      });
    }
    const accountAdapters = new Set([
      ...incidents.flatMap((incident) =>
        incident.adapter ? [incident.adapter] : []
      ),
      ...unauthorized.keys(),
      ...ownRefusals.keys(),
    ]);
    for (const adapter of accountAdapters) {
      const scope = scopeCode("adapter", adapter);
      if (!scope) continue;
      const own = (ownRefusals.get(adapter) ?? 0) > 0;
      measures.push({
        rule: "AL6",
        scope,
        incidentOpen:
          own || incidents.some((incident) => incident.adapter === adapter),
        // A person's own connection answering 401 is their token: only a burst points at ours.
        unauthorized: unauthorized.get(adapter) ?? 0,
      });
    }
    for (const [adapter, count] of refusals) {
      const scope = scopeCode("adapter", adapter);
      if (!scope) continue;
      measures.push({
        rule: "AL16",
        scope,
        errors: count,
        calls: callsOf.get(adapter) ?? 0,
      });
    }

    // AL7: each speed target over the last quarter hour.
    const al7 = ruleOf(rules, "latency");
    const latency = await Promise.all(
      sloTargets.map(async (target) => ({
        target,
        sample: await queries.latencyOf({
          name: target.metric,
          labels: target.labels,
          since: since(al7?.ticketAfterMinutes ?? 15),
        }),
      }))
    );
    for (const { target, sample } of latency) {
      const scope = scopeCode("target", target.id);
      if (!scope) continue;
      measures.push({
        rule: "AL7",
        scope,
        targetMs:
          target.unit === "s" ? target.targetP50 * 1000 : target.targetP50,
        p50:
          sample.p50 === undefined
            ? undefined
            : target.unit === "s"
              ? sample.p50 * 1000
              : sample.p50,
        p95:
          sample.p95 === undefined
            ? undefined
            : target.unit === "s"
              ? sample.p95 * 1000
              : sample.p95,
        samples: sample.samples,
      });
    }

    // AL8, AL9 and AL14: the counters that must stay at zero, the ledger, and the telemetry. A
    // mailbox whose pushes stopped reaching us is one (round 7's cold check): its watches read on
    // their own until a ping comes, so nothing is lost, but nothing else would say it.
    const zero = await queries.pointSums({
      names: [
        "telemetry.content_canary",
        "telemetry.unknown_attribute",
        "card.guard_hit",
        "mail_push.missed",
      ],
      since: since(2),
      label: undefined,
    });
    for (const name of [
      "telemetry.content_canary",
      "telemetry.unknown_attribute",
      "card.guard_hit",
      "mail_push.missed",
    ]) {
      const scope = scopeCode("metric", name);
      if (scope) {
        measures.push({ rule: "AL8", scope, count: zero.get(name) ?? 0 });
      }
    }
    // AL8 too, each its own scope by app and market and counts alone (OLK23): a connect whose code
    // never came within its hold, and an app whose first read after connecting failed as not
    // connected or refused, which is what we said on connecting set against what it can do.
    for (const name of appConnectionCounts) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two names, one query each.
      const byApp = await queries.pointSumsBy({
        name,
        since: since(2),
        until: new Date(now),
        labels: ["app", "market"],
      });
      for (const { labels, sum } of byApp) {
        const scope = appConnectionScope(name, labels);
        if (scope && sum > 0) measures.push({ rule: "AL8", scope, count: sum });
      }
    }
    // AL9 in three parts, each its own scope so its line says what it means (decision AA4):
    // actions refused because the ledger could not record them first (`require`, safe), things
    // that went ahead whose record could not be written (`record`, and the stack's cost and
    // delivery rows, a gap that stays a day), and a late signed checkpoint. A recent failure the
    // ledger marked neither way counts as unrecorded, never as the reassuring kind.
    const failuresSince = (minutes: number, label: string, type?: string[]) =>
      queries.pointSums({
        names: ["audit.write_failures"],
        since: since(minutes),
        label,
        where: type === undefined ? undefined : { type },
      });
    const [recentKinds, dayKinds, recentRows, dayRows, checkpointAge] =
      await Promise.all([
        failuresSince(2, "kind"),
        failuresSince(ledgerGapMinutes, "kind"),
        failuresSince(2, "type", stackRows),
        failuresSince(ledgerGapMinutes, "type", stackRows),
        queries.latestPoints({
          name: "audit.checkpoint_age_seconds",
          since: since(3 * 60),
          labels: ["outcome"],
        }),
      ]);
    const proof = await input.ledgerProof?.();
    // How old the newest signed checkpoint is, from the table itself where it is read, or else the
    // newest age the jobs wrote. An unanchored one's is how long nothing outside has held a new
    // copy, which its own scope says, so it is never read as a checkpoint that is late.
    const signedAge = proof
      ? proof.anchors.newest
        ? (now - proof.anchors.newest.at.getTime()) / 1000
        : undefined
      : ((): number | undefined => {
          const ages = [
            checkpointAge.get("none"),
            checkpointAge.get("anchored"),
          ].filter((age): age is number => age !== undefined);
          return ages.length === 0 ? undefined : Math.min(...ages);
        })();
    const unsent = proof?.anchors.unsent;
    const unmarkedRecently = Math.max(
      0,
      (recentKinds.get("none") ?? 0) - sumOf(recentRows)
    );
    measures.push(
      {
        rule: "AL9",
        scope: "metric:audit.refused",
        writeFailures: recentKinds.get("refused") ?? 0,
        gaps: 0,
        checkpointAgeSeconds: undefined,
      },
      {
        rule: "AL9",
        scope: "metric:audit.unrecorded",
        writeFailures: 0,
        gaps:
          (dayKinds.get("unrecorded") ?? 0) + sumOf(dayRows) + unmarkedRecently,
        checkpointAgeSeconds: undefined,
      },
      {
        rule: "AL9",
        scope: "metric:audit.checkpoint_age_seconds",
        writeFailures: 0,
        gaps: 0,
        checkpointAgeSeconds: signedAge,
      }
    );
    if (proof) {
      // The newest verify failed, counted by the errors it named, until one passes (OPH3, OPH4).
      const { lastVerify } = proof;
      measures.push(
        {
          rule: "AL9",
          scope: "metric:audit.verify_failed",
          writeFailures: 0,
          gaps: lastVerify?.failed ? Math.max(1, lastVerify.errors.length) : 0,
          checkpointAgeSeconds: undefined,
        },
        {
          rule: "AL9",
          scope: "metric:audit.unanchored",
          writeFailures: 0,
          gaps:
            unsent &&
            now - unsent.since.getTime() > unsentAfterMinutes * minuteMs
              ? unsent.count
              : 0,
          checkpointAgeSeconds: undefined,
        }
      );
    }
    const telemetrySums = await queries.pointSums({
      names: ["telemetry.dropped", "telemetry.export_failed"],
      since: since(2),
      label: undefined,
    });
    measures.push({
      rule: "AL14",
      scope: "cell",
      dropped: telemetrySums.get("telemetry.dropped") ?? 0,
      exportFailed: telemetrySums.get("telemetry.export_failed") ?? 0,
    });

    // AL10: each service's memory, its kills and crashes, and the database and queue.
    const al10 = ruleOf(rules, "capacity");
    const [
      memory,
      limits,
      oom,
      restarts,
      connections,
      queue,
      diskShare,
      diskUnmeasured,
    ] = await Promise.all([
      queries.latestPoints({
        name: "resource.memory_bytes",
        since: since(3),
        labels: ["class", "instance"],
      }),
      queries.latestPoints({
        name: "resource.memory_limit_bytes",
        since: since(10),
        labels: ["class", "instance"],
      }),
      queries.pointSums({
        names: ["resource.oom_kills"],
        since: since(2),
        label: "class",
      }),
      queries.pointSums({
        names: ["resource.restarts"],
        since: since(al10?.crashWindowMinutes ?? 10),
        label: "class",
        where: { kind: ["crash", "memory"] },
      }),
      queries.latestPoints({
        name: "db.connections",
        since: since(3),
        labels: ["state"],
      }),
      queries.latestPoints({
        name: "queue.oldest_seconds",
        since: since(3),
        labels: [],
      }),
      // The share of the cell's disk still free, written each minute (cold audit 82).
      queries.latestPoints({
        name: "host.disk_free_share",
        since: since(3),
        labels: [],
      }),
      // A code runner refusing new machines for want of a disk measurement (147, B2V22).
      queries.latestPoints({
        name: "compute.disk_unmeasured",
        since: since(3),
        labels: [],
      }),
    ]);
    const shares = new Map<string, number>();
    for (const [key, used] of memory) {
      const limit = limits.get(key);
      const serviceClass = key.split("|")[0] ?? "none";
      if (limit === undefined || limit <= 0) continue;
      shares.set(
        serviceClass,
        Math.max(shares.get(serviceClass) ?? 0, used / limit)
      );
    }
    for (const serviceClass of new Set([
      ...shares.keys(),
      ...oom.keys(),
      ...restarts.keys(),
    ])) {
      const scope = scopeCode("class", serviceClass);
      if (!scope || serviceClass === "none") continue;
      measures.push({
        rule: "AL10",
        scope,
        memoryShare: shares.get(serviceClass),
        oomKills: oom.get(serviceClass) ?? 0,
        crashes: restarts.get(serviceClass) ?? 0,
      });
    }
    if (
      connections.size > 0 ||
      queue.size > 0 ||
      diskShare.size > 0 ||
      diskUnmeasured.size > 0
    ) {
      measures.push({
        rule: "AL10",
        scope: "cell",
        connections:
          connections.size > 0
            ? [...connections.values()].reduce((sum, value) => sum + value, 0)
            : undefined,
        queueOldestSeconds: [...queue.values()][0],
        diskFreeShare: [...diskShare.values()][0],
        computeDiskUnmeasured: [...diskUnmeasured.values()][0],
      });
    }

    // AL11: a market gone quiet, where someone was active in the last days.
    const al11 = ruleOf(rules, "silence");
    const activeSince = since((al11?.fallbackActiveDays ?? 2) * 24 * 60);
    const [lastTurns, activeAccounts] = await Promise.all([
      queries.lastTurnByMarket(activeSince),
      queries.activeAccountsByMarket(activeSince),
    ]);
    for (const [market, last] of lastTurns) {
      const scope = scopeCode("market", market);
      if (!scope || market === "none") continue;
      measures.push({
        rule: "AL11",
        scope,
        minutesSinceLastTurn: (now - last) / minuteMs,
        // The baseline by hour of the week waits on the load rollups' empty buckets.
        longestGapMinutes: undefined,
        historyDays,
        activeRecently: true,
        // Under the rule's floor a quiet market is a quiet founder, never raised (2026-11-30).
        activeAccounts: activeAccounts.get(market) ?? 0,
      });
    }

    // AL13: the rollups' watermark and drift. The nightly job writes a drift for points, spans and
    // cost, each under its `type`; read without the label, only the newest of the three was judged.
    const [lag, drift] = await Promise.all([
      queries.rollupLagMinutes(now),
      queries.latestPoints({
        name: "telemetry.rollup_drift",
        since: since(26 * 60),
        labels: ["type"],
      }),
    ]);
    const drifts = [...drift.values()];
    measures.push({
      rule: "AL13",
      scope: "cell",
      watermarkLagMinutes: lag,
      drift: drifts.length === 0 ? undefined : Math.max(...drifts),
    });

    // AL15: each price table's days left.
    const priceDays = await queries.latestPoints({
      name: "price.review_days_left",
      since: since(2 * 24 * 60),
      labels: ["adapter"],
    });
    for (const [adapter, days] of priceDays) {
      const scope = scopeCode("adapter", adapter);
      if (!scope) continue;
      measures.push({ rule: "AL15", scope, reviewDaysLeft: days });
    }

    // AL17: a place in our own code that keeps failing, minute after minute.
    const al17 = ruleOf(rules, "failing_place");
    const failures = await queries.failuresByMinute({
      now,
      minutes: al17?.minutesRunning ?? 5,
    });
    for (const [place, perMinute] of failures) {
      const scope = scopeCode("place", place);
      if (!scope) continue;
      measures.push({ rule: "AL17", scope, perMinute });
    }

    // AL19: what triage decided, since the last deploy or the current run of days, against the
    // week before it (DC-DRIFT-ALARM, decision SQ5). Counts of closed codes only.
    const al19 = ruleOf(rules, "decision_drift");
    if (al19) {
      const anchor = driftAnchor(
        now,
        await queries.latestAgentStart(),
        al19.anchorEveryDays
      );
      const reference = {
        since: new Date(anchor - al19.referenceDays * dayMs),
        until: new Date(anchor),
      };
      const watch = { since: new Date(anchor), until: new Date(now) };
      const both = (name: string, labels: readonly string[]) =>
        Promise.all([
          queries.pointSumsBy({ name, ...reference, labels }),
          queries.pointSumsBy({ name, ...watch, labels }),
        ]);
      const [routes, timings, answered] = await Promise.all([
        both("turn.route", ["market", "kind", "route"]),
        both("crisis.read", ["market", "outcome"]),
        both("triage.answered", ["market", "adapter"]),
      ]);
      const sharesFor = (
        family: DriftShare["family"],
        rows: typeof routes,
        label: string,
        names: readonly string[] | undefined,
        keep: (labels: Readonly<Record<string, string>>) => boolean
      ) => {
        const [before, after] = [
          tallyOf(rows[0], label, keep),
          tallyOf(rows[1], label, keep),
        ];
        return driftShares({
          family,
          names: names ?? [...new Set([...before.keys(), ...after.keys()])],
          reference: before,
          watch: after,
        });
      };
      for (const [market] of markets) {
        const scope = scopeCode("market", market);
        if (!scope) continue;
        const inMarket = (labels: Readonly<Record<string, string>>) =>
          labels.market === market;
        const marketShares = [
          ...sharesFor("route", routes, "route", watchedRoutes, inMarket),
          ...sharesFor("timing", timings, "outcome", watchedTimings, inMarket),
          ...sharesFor("answered", answered, "adapter", undefined, inMarket),
        ];
        if (marketShares.length > 0) {
          measures.push({ rule: "AL19", scope, shares: marketShares });
        }
      }
      for (const [reading, adapter] of Object.entries(readingAdapters)) {
        const readingShares = sharesFor(
          "route",
          routes,
          "route",
          watchedRoutes,
          (labels) => labels.kind === reading
        );
        if (readingShares.length > 0) {
          measures.push({
            rule: "AL19",
            scope: `adapter:${adapter}`,
            shares: readingShares,
          });
        }
      }
    }

    // AL20: E12's stop chart per market, through yesterday's fold, dark below 20 accounts
    // (EQ-STOP-CUSUM, decision SQ6).
    if (ruleOf(rules, "stop_share")) {
      const yesterday = utcDayString(now - dayMs);
      const [stopDays, accounts] = await Promise.all([
        queries.stopDays(yesterday),
        queries.weekAccounts(yesterday),
      ]);
      for (const [market] of markets) {
        const scope = scopeCode("market", market);
        if (!scope) continue;
        const days = stopDays.get(market) ?? [];
        const alarm = followUpStopAlarm(days, accounts.get(market) ?? 0);
        if (!alarm) continue;
        const weekFrom = utcDayString(now - 7 * dayMs);
        const week = days.filter((each) => (each.day ?? "") >= weekFrom);
        const sent = week.reduce((sum, day) => sum + day.sent, 0);
        const stopped = week.reduce((sum, day) => sum + day.stopped, 0);
        measures.push({
          rule: "AL20",
          scope,
          statistic: alarm.statistic,
          line: alarm.line,
          weekShare: sent >= 20 ? Math.min(1, stopped / sent) : undefined,
        });
      }
    }
    return measures;
  }

  function nameOf(rule: string) {
    return rules.find((each) => each.id === rule);
  }

  /** Each page not yet mailed, to the confirmed alert list, once each. */
  async function mailPages(now: number) {
    const mail = await input.mail();
    const domain = mail?.port.domain();
    if (!mail || !domain) return 0;
    const owed = await queries.pagesOwed({
      since: new Date(now - pageFreshMs),
      channel: "mail",
    });
    if (owed.length === 0) return 0;
    const to = await input.operatorAddresses();
    if (to.length === 0) return 0;
    let sent = 0;
    /* oxlint-disable eslint/no-await-in-loop -- One mail at a time, each claimed before it goes. */
    for (const page of owed) {
      if (!(await queries.claimPageMail(page.id, now))) continue;
      const rule = nameOf(page.rule);
      const line = alertLine({
        rule: page.rule,
        name: rule?.name ?? "",
        severity: "page",
        kind: page.kind === "cleared" ? "cleared" : page.kind,
        scope: page.scope,
        value: page.value ?? undefined,
        valueKind: rule?.value ?? "count",
        traces: page.traces,
        opsOrigin: await input.opsOrigin?.(),
      });
      const ctl: Ctl = {
        market: "deployment",
        signal: AbortSignal.timeout(mailMs),
      };
      try {
        await mail.port.send(
          {
            from: {
              address: `alerts@${domain}`,
              name: `${input.productName} alerts`,
            },
            to: [...to],
            subject: `Operator alert ${page.rule}`,
            text: line,
            idempotencyKey: `ops-alert-${page.id}`,
          },
          ctl
        );
        sent += 1;
      } catch (cause) {
        await queries.releasePageMail(page.id);
        log(`[alerts] page not mailed: ${errorTagOf(cause)}`);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return sent;
  }

  /**
   * One mail to the confirmed alert list, where a mail door serves this deployment: the morning
   * digest (W13, ruling R6), which no longer goes to a founder's own chat. The key is the day's,
   * so a replica's second try is the same mail. Says whether it went.
   */
  async function mailOperators(message: {
    readonly subject: string;
    readonly text: string;
    readonly idempotencyKey: string;
  }) {
    const mail = await input.mail();
    const domain = mail?.port.domain();
    if (!mail || !domain) return false;
    const to = await input.operatorAddresses();
    if (to.length === 0) return false;
    await mail.port.send(
      {
        from: {
          address: `alerts@${domain}`,
          name: `${input.productName} alerts`,
        },
        to: [...to],
        subject: message.subject,
        text: message.text,
        idempotencyKey: message.idempotencyKey,
      },
      { market: "deployment", signal: AbortSignal.timeout(mailMs) }
    );
    return true;
  }

  /** One minute: claimed by one replica, evaluated, kept, and the second path sent. */
  async function tick() {
    const now = input.now();
    const claim = await queries.claimRun({ now, everyMs: 50_000 });
    if (!claim) return { evaluated: false, events: 0, mailed: 0 };
    const [previous, acks] = await Promise.all([
      queries.readStates(),
      queries.activeAcks(now),
    ]);
    const measures = await measure(now);
    const { states, events } = evaluateAlerts({
      rules,
      measures,
      states: previous,
      now,
      acks,
    });
    await queries.saveMinute({ states, events });
    // A burst from one adapter points at our own key or OAuth client, which is the account
    // path's: it opens that incident, if none is open, so its line goes once, from there.
    for (const event of events) {
      if (event.rule !== "AL6" || event.kind !== "fired") continue;
      input.onAccountFailure(
        event.scope.slice("adapter:".length),
        "deployment"
      );
    }
    const mailed = await mailPages(now).catch((cause: unknown) => {
      log(`[alerts] mail failed: ${errorTagOf(cause)}`);
      return 0;
    });
    if (claim.purgedAt === null || now - claim.purgedAt.getTime() >= hourMs) {
      await queries.purge(now);
    }
    return { evaluated: true, events: events.length, mailed };
  }

  return { tick, measure, mailOperators };
}
