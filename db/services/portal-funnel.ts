/**
 * The sign-up page's funnel, counted from the metrics it records (wave 7 leftover 13): each metric
 * over a window, by its labels, from the points while they last (35 days), or from the hourly
 * rollups where a metric has no point in the window; the rollups last 35 days too. A window that
 * reaches further back than that is counted from what is kept, and marked an estimate (cold audit
 * 326). Closed names and counts only. It takes its database handle, so `pnpm ctl` can read it with
 * no application environment.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { telemetryCutoff } from "@core/audit/retention";
import { funnelMetrics } from "@core/portal/funnel";
import type { FunnelCounts } from "@core/portal/funnel";
import { telemetryPoints, telemetryRollups } from "../schema/audit";
import type { AuditDatabase } from "./audit/ledger";

type Tally = Map<
  string,
  {
    readonly labels: Readonly<Record<string, string>>;
    readonly count: number;
  }[]
>;

function add(
  tally: Tally,
  name: string,
  labels: Readonly<Record<string, string>>,
  count: number
) {
  tally.set(name, [...(tally.get(name) ?? []), { labels, count }]);
}

function total(tally: Tally, name: string) {
  return (tally.get(name) ?? []).reduce((sum, row) => sum + row.count, 0);
}

function byLabel(tally: Tally, name: string, label: string) {
  const out: Record<string, number> = {};
  for (const row of tally.get(name) ?? []) {
    const value = row.labels[label] ?? "unknown";
    out[value] = (out[value] ?? 0) + row.count;
  }
  return out;
}

export async function portalFunnel<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly since: Date;
    readonly market?: string | undefined;
    readonly now?: Date | undefined;
  }
): Promise<FunnelCounts> {
  const tally: Tally = new Map();
  const nowMs = (input.now ?? new Date()).getTime();
  // Past both horizons nothing is kept: the count is the kept part of the window, an estimate.
  const kept = Math.min(
    telemetryCutoff("metricPoints", nowMs),
    telemetryCutoff("hourRollups", nowMs)
  );
  let estimated = input.since.getTime() < kept;
  // A proof says its market; the page's own steps happen before anyone's market is known.
  const marketOf = (name: string) =>
    input.market !== undefined && name === "portal.proof"
      ? [sql`${telemetryPoints.labels} ->> 'market' = ${input.market}`]
      : [];
  await Promise.all(
    funnelMetrics.map(async (name) => {
      const points = await database
        .select({
          labels: telemetryPoints.labels,
          count: sql<string>`count(*)`,
        })
        .from(telemetryPoints)
        .where(
          and(
            eq(telemetryPoints.name, name),
            gte(telemetryPoints.at, input.since),
            ...marketOf(name)
          )
        )
        .groupBy(telemetryPoints.labels);
      for (const row of points) add(tally, name, row.labels, Number(row.count));
      if (points.length > 0) return;
      const rollups = await database
        .select({
          labels: telemetryRollups.labels,
          count: telemetryRollups.count,
        })
        .from(telemetryRollups)
        .where(
          and(
            eq(telemetryRollups.name, name),
            gte(telemetryRollups.hour, input.since),
            ...(input.market !== undefined && name === "portal.proof"
              ? [sql`${telemetryRollups.labels} ->> 'market' = ${input.market}`]
              : [])
          )
        );
      if (rollups.length > 0) estimated = true;
      for (const row of rollups) add(tally, name, row.labels, row.count);
    })
  );
  return {
    views: total(tally, "portal.view"),
    taps: total(tally, "portal.tap"),
    refused: total(tally, "portal.start_refused"),
    proofs: total(tally, "portal.proof"),
    expired: total(tally, "portal.expired"),
    tapsByDevice: byLabel(tally, "portal.tap", "kind"),
    proofsByOutcome: byLabel(tally, "portal.proof", "outcome"),
    proofsByChannel: byLabel(tally, "portal.proof", "channel"),
    estimated,
  };
}
