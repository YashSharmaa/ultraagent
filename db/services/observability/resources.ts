/**
 * Resources per service (`GET /ops/api/v1/resources` and `pnpm ctl resources`; observability plan
 * 3.6), one function per number (OV31). Each Node service samples its own cgroup every 15 seconds
 * and writes one point a minute; the scheduler reads Postgres's and Caddy's own slices, the
 * database, the queue and the disk. A service that has written nothing is "not measured", never
 * left out, so a missing sampler cannot pass for a quiet one. Machine time comes from the cost
 * ledger's `compute` rows. Nothing here names a person.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { costLedger } from "../../schema/audit";
import { serviceInstances } from "../../schema/telemetry";
import type { AuditDatabase } from "../audit/ledger";
import { latestByLabel, metricTotals } from "./series";

/** Every service the stack runs, whether or not it has reported. */
const serviceClasses = [
  "agent",
  "scheduler",
  "web",
  "browser",
  "postgres",
  "ingress",
] as const;

const perService = [
  "resource.cpu_seconds",
  "resource.memory_bytes",
  "resource.memory_limit_bytes",
  "resource.heap_bytes",
  "resource.event_loop_p99_ms",
  "network.bytes",
] as const;

const cellWide = [
  "db.bytes",
  "db.connections",
  "db.cache_hit_ratio",
  "db.deadlocks",
  "queue.due",
  "queue.oldest_seconds",
  "host.disk_free_bytes",
  "browser.open",
  "browser.memory_bytes",
] as const;

export async function resourcesView<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly since: Date; readonly now: number }
) {
  const recent = new Date(input.now - 5 * 60_000);
  const [
    latest,
    cell,
    peaks,
    oom,
    restarts,
    kills,
    browserSeconds,
    compute,
    starts,
  ] = await Promise.all([
    latestByLabel(database, {
      names: perService,
      since: recent,
      labels: ["class", "instance", "kind"],
    }),
    latestByLabel(database, {
      names: cellWide,
      since: recent,
      labels: ["class", "state", "kind"],
    }),
    metricTotals(database, {
      name: "resource.memory_bytes",
      since: input.since,
      labels: ["class", "instance"],
    }),
    metricTotals(database, {
      name: "resource.oom_kills",
      since: input.since,
      labels: ["class", "instance"],
    }),
    metricTotals(database, {
      name: "resource.restarts",
      since: input.since,
      labels: ["class", "instance", "kind"],
    }),
    metricTotals(database, {
      name: "browser.kills",
      since: input.since,
      labels: ["kind"],
    }),
    metricTotals(database, {
      name: "browser.seconds",
      since: input.since,
      labels: ["market"],
    }),
    database
      .select({
        market: costLedger.market,
        work: sql<string>`coalesce(${costLedger.work}, 'unattributed')`,
        uses: sql<number>`count(*)::int`,
        cpuSeconds: sql<number>`coalesce(sum(${costLedger.cpuSeconds}), 0)::float8`,
        memoryGbSeconds: sql<number>`coalesce(sum(${costLedger.memoryGbSeconds}), 0)::float8`,
        knownMicros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
        unknownCalls: sql<number>`count(*) FILTER (WHERE ${costLedger.costMicros} IS NULL)::int`,
      })
      .from(costLedger)
      .where(
        and(eq(costLedger.kind, "compute"), gte(costLedger.at, input.since))
      )
      .groupBy(costLedger.market, sql`2`),
    database
      .select({
        serviceClass: serviceInstances.serviceClass,
        instance: serviceInstances.instance,
        previousEnd: serviceInstances.previousEnd,
        starts: sql<number>`count(*)::int`,
      })
      .from(serviceInstances)
      .where(gte(serviceInstances.startedAt, input.since))
      .groupBy(
        serviceInstances.serviceClass,
        serviceInstances.instance,
        serviceInstances.previousEnd
      ),
  ]);
  const reported = new Set(
    latest.map((point) => point.labels.class).filter((name) => name !== "none")
  );
  return {
    services: serviceClasses.map((serviceClass) => ({
      serviceClass,
      measured: reported.has(serviceClass),
    })),
    latest,
    cell,
    peaks,
    oom,
    restarts,
    starts,
    kills,
    browserSeconds,
    compute,
  };
}
