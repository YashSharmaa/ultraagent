/**
 * How long this application's own records stay. Decision 29 and the audit design:
 * recommendations for a lawyer to confirm, not a legal
 * conclusion. A row's end is stamped on it when written, so a later change to these numbers
 * cannot make an old row disappear early.
 */
import type { AuditTier } from "./events";

const dayMs = 24 * 60 * 60 * 1000;

const tierMonths: Readonly<Record<AuditTier, number>> = {
  R13: 13,
  R24: 24,
  R60: 60,
};

/** Calendar months, so the same date a number of months on, as a person would count it. */
function addMonths(at: number, months: number) {
  const date = new Date(at);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.getTime();
}

/**
 * The months of each tier, shortest first: what the published schedule's ledger row says, and what
 * a market's `retention.auditMonths` has to equal, so the two cannot drift (PT10).
 */
export const auditTierMonths = [
  tierMonths.R13,
  tierMonths.R24,
  tierMonths.R60,
] as const;

export function auditExpiresAt(at: number, tier: AuditTier) {
  return addMonths(at, tierMonths[tier]);
}

/**
 * The classes the retention job ends, and when. Traces and what links to them last as long
 * as each other, so a link never points at something already gone.
 */
export const telemetryRetention = {
  spans: { days: 35 },
  deliveredMessages: { days: 35 },
  messageSources: { days: 35 },
  metricPoints: { days: 35 },
  /**
   * A clocked series' raw points (OV30): one a minute per series, carried on by the rollups,
   * so 3 days is enough to look at any one minute again.
   */
  clockedPoints: { days: 3 },
  /** Minute rollups, of spans and metrics, and the exact counts per objective. */
  minuteRollups: { days: 3 },
  /** Hour rollups, then the day rows carry them on (OV20). */
  hourRollups: { days: 35 },
  /** The day rows, merged upward past 35 days, and the daily peaks and KPIs (OV20). */
  metricRollups: { months: 25 },
  /** 15-minute load buckets and the boot rows of each replica. */
  loadBuckets: { days: 35 },
  serviceInstances: { days: 35 },
  costLedger: { months: 13 },
  /** What a policy decided, with a trace id and nobody on it. An operator's own record. */
  decisions: { months: 13 },
  /** Crisis and age counters. State reports ask for counts, and these hold nothing else. */
  legalCounters: { months: 60 },
  /** A checkpoint holds no personal data, and it is what proves the older rows. */
  checkpoints: { months: 84 },
} as const;

export type TelemetryRetentionClass = keyof typeof telemetryRetention;

/**
 * Counts a state report or an age record asks for, kept 5 years in their own hourly rows. None
 * of them goes into a minute rollup, an API answer or the stream, because in a small market one
 * minute's referral is one person's crisis (observability plan 3.2, D9).
 */
export const legalCounterMetrics = [
  "disclosure.sent",
  "crisis.referral",
  "age.attempt",
  "age.success",
  "age.reversed",
  "age.circumvention",
] as const;

/** Everything of this class from before this moment is past its time. */
export function telemetryCutoff(
  retentionClass: TelemetryRetentionClass,
  now: number
) {
  const period: { readonly days: number } | { readonly months: number } =
    telemetryRetention[retentionClass];
  return "days" in period
    ? now - period.days * dayMs
    : addMonths(now, -period.months);
}
