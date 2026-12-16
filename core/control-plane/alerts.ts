/**
 * The shape of the operators' alert rules (decision OV13), so `config/settings.ts` holds them as
 * data and a reviewed deploy is the only way one changes. Each rule is one of twenty-two kinds,
 * each kind with its own numbers, and `core/telemetry/alerts.ts` is the one place that reads them.
 * Ids are `AL1` to `AL22`, so they never clash with the acquisition KPIs `A1` to `A8`. AL19 to AL21
 * are BG4-A's sequential alarms: decisions drifting, follow-ups stopped, and a ceiling broken.
 * AL22 is a model route moved off its first adapter, such as the founders' routes moving from
 * OpenAI to OpenRouter behind it (decisions BM4, ORV11).
 */
import { z } from "zod";

export const alertRuleIds = [
  "AL1",
  "AL2",
  "AL3",
  "AL4",
  "AL5",
  "AL6",
  "AL7",
  "AL8",
  "AL9",
  "AL10",
  "AL11",
  "AL12",
  "AL13",
  "AL14",
  "AL15",
  "AL16",
  "AL17",
  "AL18",
  "AL19",
  "AL20",
  "AL21",
  "AL22",
] as const;
const alertRuleIdSchema = z.enum(alertRuleIds);
export type AlertRuleId = z.infer<typeof alertRuleIdSchema>;

const alertSeverities = ["page", "ticket"] as const;
export type AlertSeverity = (typeof alertSeverities)[number];

/** What the number behind a rule is, so a line can tell a count, which may not leave small, apart. */
const alertValueKinds = [
  "count",
  "share",
  "ratio",
  "ms",
  "micros",
  "minutes",
  "seconds",
  "days",
] as const;

const minutes = z.number().int().positive();
const count = z.number().int().positive();
const share = z.number().positive().max(1);
const factor = z.number().positive();

/** A failure place the ledger, the rollups or the usage meter depend on pages instead of tickets. */
const placeSchema = z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/u);

const base = Object.freeze({
  /** A code for the rule, used where a line or an answer names it. */
  name: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/u),
  /** How long a firing rule must stay clear before it clears. */
  clearAfterMinutes: minutes.default(5),
  /** A page is said again this often while it fires. */
  repeatPageHours: z.number().positive().default(6),
  /**
   * While one of these fires, this one says nothing, so one cause pages once: in the whole cell
   * for a cell-wide rule, and only in its own scope for any other, so one vendor's account never
   * mutes another vendor's errors (telemetry-privacy I3). A page held back is still owed, and is
   * said the first minute nothing holds it.
   */
  inhibitedBy: z.array(alertRuleIdSchema).default([]),
  value: z.enum(alertValueKinds),
});

const budget = z.strictObject({
  ...base,
  id: z.literal("AL1"),
  kind: z.literal("budget"),
  /** A ticket once the month's projection passes the budget times this. */
  ticketProjectionOver: factor,
  /** A page once the month to date passes this share of the budget. */
  pageMonthToDateOver: share,
  /** A page once the hourly pace, run on for the month, passes the budget times this. */
  pageHourPaceOver: factor,
  /**
   * The pace is the hourly spend's exponentially weighted mean with this half-life, in hours, not
   * the last hour alone (TP-AL1-EWMA; decision SQ1): two jobs in one hour no longer page.
   */
  paceHalfLifeHours: z.number().positive(),
});

const ceilingPressure = z.strictObject({
  ...base,
  id: z.literal("AL2"),
  kind: z.literal("ceiling_pressure"),
  ticketShareOver: share,
});

const unpriced = z.strictObject({
  ...base,
  id: z.literal("AL3"),
  kind: z.literal("unpriced"),
  ticketShareOver: share,
  minCalls: count,
});

const burnWindow = z.strictObject({
  longMinutes: minutes,
  shortMinutes: minutes,
  rate: factor,
});

const burnRate = z.strictObject({
  ...base,
  id: z.literal("AL4"),
  kind: z.literal("burn_rate"),
  // The objective is `turn_ok`'s own, in `core/telemetry/slo.ts`, so the page and this agree.
  pages: z.array(burnWindow).min(1),
  tickets: z.array(burnWindow).min(1),
  /** While the longest window holds fewer turns than this, the P0 rule stands in. */
  lowVolumeTurns: count,
  /** The P0 rule's replies half: this many "Something broke" replies in the window is a page. */
  brokenReplies: count,
  brokenWindowMinutes: minutes,
});

const vendorErrors = z.strictObject({
  ...base,
  id: z.literal("AL5"),
  kind: z.literal("vendor_errors"),
  minErrors: count,
  windowMinutes: minutes,
  baselineFactor: factor,
  historyDays: count,
  /** Before there is that much history: a share of that adapter's calls instead. */
  fallbackShareOver: share,
  /**
   * From that much history, errors out of tries a minute on a window-limited Bernoulli CUSUM in
   * place of "the factor times the week-back baseline" (`TP-AL5-ALIVE.2`, decision DOP3): the share
   * at rest is the adapter's own over `historyDays` at its Wilson upper 95% bound, the share looked
   * for `baselineFactor` times it, at most `p1Cap`. The line is `h`, or higher where a moving-block
   * bootstrap of the adapter's own history says its bursts need it. The share arm stays, at every
   * history length, as the outage arm. Left out, the week-back arm stands.
   */
  cusum: z
    .strictObject({
      p1Cap: share,
      h: factor,
      windowMinutes: minutes,
      blockMinutes: minutes,
      replicates: count,
      /** The share of resampled windows allowed past the line: 1 in 360 is a false page in 90 days. */
      windowFalseShare: share,
    })
    .optional(),
});

const vendorAccount = z.strictObject({
  ...base,
  id: z.literal("AL6"),
  kind: z.literal("vendor_account"),
  /** `connector.unauthorized` this many times from one adapter points at our own client. */
  unauthorizedBurst: count,
  windowMinutes: minutes,
});

const latency = z.strictObject({
  ...base,
  id: z.literal("AL7"),
  kind: z.literal("latency"),
  minSamples: count,
  ticketAfterMinutes: minutes,
  pageP50Factor: factor,
  pageP95Factor: factor,
});

const mustStayZero = z.strictObject({
  ...base,
  id: z.literal("AL8"),
  kind: z.literal("must_stay_zero"),
});

const ledgerHealth = z.strictObject({
  ...base,
  id: z.literal("AL9"),
  kind: z.literal("ledger_health"),
  checkpointOlderThanSeconds: count,
});

const capacity = z.strictObject({
  ...base,
  id: z.literal("AL10"),
  kind: z.literal("capacity"),
  memoryShareOver: share,
  memoryForMinutes: minutes,
  crashes: count,
  crashWindowMinutes: minutes,
  diskFreeUnder: share,
  connectionsShareOver: share,
  /** Postgres's `max_connections` in `compose.yaml`. */
  maxConnections: count,
  queueOldestOverSeconds: count,
});

const silence = z.strictObject({
  ...base,
  id: z.literal("AL11"),
  kind: z.literal("silence"),
  gapFactor: factor,
  minSilenceMinutes: minutes,
  historyDays: count,
  fallbackSilenceMinutes: minutes,
  fallbackActiveDays: count,
  /** Fewer accounts active in the market than this, and its quiet is never raised. */
  minActiveAccounts: count,
});

const nearCeiling = z.strictObject({
  ...base,
  id: z.literal("AL12"),
  kind: z.literal("near_ceiling"),
  ceilingShare: share,
  daysRunning: count,
});

const rollups = z.strictObject({
  ...base,
  id: z.literal("AL13"),
  kind: z.literal("rollups"),
  lagOverMinutes: minutes,
  driftOver: share,
});

const telemetryWritten = z.strictObject({
  ...base,
  id: z.literal("AL14"),
  kind: z.literal("telemetry_written"),
  sinkFailingMinutes: minutes,
});

const prices = z.strictObject({
  ...base,
  id: z.literal("AL15"),
  kind: z.literal("prices"),
  reconciliationGapOver: share,
});

const requestErrors = z.strictObject({
  ...base,
  id: z.literal("AL16"),
  kind: z.literal("request_errors"),
  minErrors: count,
  windowMinutes: minutes,
  shareOver: share,
  statuses: z.array(z.number().int().min(400).max(499)).min(1),
});

const failingPlace = z.strictObject({
  ...base,
  id: z.literal("AL17"),
  kind: z.literal("failing_place"),
  minutesRunning: minutes,
  /** Places a schedule the ledger, the rollups or the usage meter depend on: these page. */
  pagePlaces: z.array(placeSchema),
});

/**
 * A count of failed jobs pages more often the busier a cell is: three in ten minutes is 35% of
 * ordinary windows at 3,000 jobs a day with one in ten failing (orchestration I7, C11). So the
 * failures have to be unlikely at the usual share as well, an exact binomial chance under
 * `pageBelowChance`, and `failed` stays as the floor under which nothing pages: at a founder's
 * volume three failures among five jobs still page, as the P0 rule always has.
 */
const failedJobs = z.strictObject({
  ...base,
  id: z.literal("AL18"),
  kind: z.literal("failed_jobs"),
  failed: count,
  windowMinutes: minutes,
  /** The share of finished jobs that fail on an ordinary day: the binomial test's null. */
  usualFailedShare: share,
  /** A page only when that many failures would come by chance less often than this. */
  pageBelowChance: share,
});

/**
 * The mix of what triage decided, against a reference week before the last change (DC-DRIFT-ALARM,
 * decisions 5; decision SQ5): the route shares, how often the danger reading was late or failed,
 * and which adapter answered. A family of shares is past its bound when one share is, at
 * `falseAlarm / shares` each, so a steady family crosses at most `falseAlarm` of the time from one
 * anchor, ever. It tickets: what it asks for is a run of `pnpm eval:decide` against the baseline.
 */
const decisionDrift = z.strictObject({
  ...base,
  id: z.literal("AL19"),
  kind: z.literal("decision_drift"),
  /** The chance a steady family of shares ever crosses its bound, from one anchor. */
  falseAlarm: share,
  /** The part of each share's chance the watch's sequence takes; its reference takes the rest. */
  watchShare: share,
  /** The mixture's precision: small is tight at the first hundred turns. */
  mixtureRho: factor,
  /** The reference: the days before the anchor. */
  referenceDays: count,
  /** An anchor is a deploy (an agent replica's start) or this many days, whichever is newer. */
  anchorEveryDays: count,
  /** Fewer turns than this in a reference judges nothing: its interval is too wide to mean much. */
  minReferenceTurns: count,
});

/**
 * People stopping check-ins after our follow-ups (EQ-STOP-CUSUM, eq A3b; decision SQ6): E12's
 * Bernoulli CUSUM per market, past its line, tickets. The chart itself is E12's own, in
 * `core/telemetry/eq.ts`, and dark below 20 accounts.
 */
const stopShare = z.strictObject({
  ...base,
  id: z.literal("AL20"),
  kind: z.literal("stop_share"),
});

/**
 * An account past its daily ceiling by more than the code allows (TP-AL1-EWMA's second arm,
 * telemetry-privacy I2; decision SQ2): an invariant, so it pages. The overshoot allowed, K, is one
 * chat call and the danger readings that go past a ceiling (`allowanceMicros`), and one step of
 * each worker a person may run, from the market's own task limits.
 */
const ceilingBroken = z.strictObject({
  ...base,
  id: z.literal("AL21"),
  kind: z.literal("ceiling_broken"),
  /** One chat call past the ceiling, and the danger readings no ceiling stops. */
  allowanceMicros: count,
});

/**
 * A model route that went to the next adapter in its chain because its first could not answer
 * (decision BM4): the founders' replies moving from OpenAI to OpenRouter behind it (ORV11), for
 * want of credit, a key, an attestation, a private endpoint or a working vendor. It pages on the
 * first move, once per route, adapters and reason, and stays firing while moves keep coming, so a
 * founder hears it once and can top up or fix it.
 */
const routeMoved = z.strictObject({
  ...base,
  id: z.literal("AL22"),
  kind: z.literal("route_moved"),
  /** Moves in this many minutes keep it firing. */
  windowMinutes: minutes,
});

const alertRuleSchema = z.discriminatedUnion("kind", [
  budget,
  ceilingPressure,
  unpriced,
  burnRate,
  vendorErrors,
  vendorAccount,
  latency,
  mustStayZero,
  ledgerHealth,
  capacity,
  silence,
  nearCeiling,
  rollups,
  telemetryWritten,
  prices,
  requestErrors,
  failingPlace,
  failedJobs,
  decisionDrift,
  stopShare,
  ceilingBroken,
  routeMoved,
]);
export type AlertRule = z.output<typeof alertRuleSchema>;

/**
 * Every rule once, each under its own id, and nothing inhibited by itself or by a rule that is
 * not there. A rule set that fails this is a deploy that does not start.
 */
export const alertRulesSchema = z
  .array(alertRuleSchema)
  .superRefine((rules, context) => {
    const ids = rules.map((rule) => rule.id);
    for (const id of alertRuleIds) {
      if (!ids.includes(id)) {
        context.addIssue({ code: "custom", message: `No rule ${id}.` });
      }
    }
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", message: "A rule id repeats." });
    }
    for (const rule of rules) {
      for (const other of rule.inhibitedBy) {
        if (other === rule.id) {
          context.addIssue({
            code: "custom",
            message: `${rule.id} inhibits itself.`,
          });
        }
      }
    }
  });

/** For `config/settings.ts`: the rules, checked, or a thrown error that names what is wrong. */
export function defineAlertRules(rules: z.input<typeof alertRulesSchema>) {
  return alertRulesSchema.parse(rules);
}
