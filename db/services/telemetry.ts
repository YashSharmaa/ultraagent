/**
 * Spans, metrics, delivered messages and what a turn read, in this cell's own Postgres. All
 * of it is closed names and keyed hashes, and every function takes its database handle, so
 * `pnpm ctl` can read it with no application environment.
 */
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  lt,
  notInArray,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { MetricPoint, SpanRecord } from "@core/ports/telemetry";
import {
  histogramOf,
  histogramSchema,
  mergeAll,
  quantile,
  totalCount,
} from "@core/telemetry/histogram";
import type { Histogram } from "@core/telemetry/histogram";
import { controlPlaneDecisions } from "../schema/control-plane";
import {
  crisisCountReviews,
  crisisReferralCounts,
  deliveredMessages,
  messageSources,
  telemetryPoints,
  telemetryRollups,
  telemetrySpans,
} from "../schema/audit";
import {
  metricRollupsDay,
  rollupWatermarks,
  sloCountsHour,
} from "../schema/telemetry";
import type { AuditDatabase } from "./audit/ledger";

function definedEntries<T>(record: Readonly<Record<string, T | undefined>>) {
  return Object.fromEntries(
    Object.entries(record).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value] as const]
    )
  );
}

export async function writeSpans<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, spans: readonly SpanRecord[]) {
  if (spans.length === 0) return;
  await database
    .insert(telemetrySpans)
    .values(
      spans.map((span) => ({
        traceId: span.traceId,
        spanId: span.spanId,
        parentSpanId: span.parentSpanId,
        name: span.name,
        startedAt: new Date(span.startedAt),
        durationMs: span.durationMs,
        outcome: span.outcome,
        errorTag: span.errorTag,
        attributes: definedEntries(span.attributes),
      }))
    )
    .onConflictDoNothing();
}

export async function writeMetricPoints<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, points: readonly MetricPoint[]) {
  if (points.length === 0) return;
  await database.insert(telemetryPoints).values(
    points.map((point) => ({
      name: point.name,
      value: point.value,
      labels: definedEntries(point.labels),
      at: new Date(point.at),
    }))
  );
}

export interface DeliveredRow {
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
  readonly turnKey?: string | undefined;
  readonly market: string;
  readonly channel: string;
  readonly adapter?: string | undefined;
  readonly providerMessageId?: string | undefined;
  readonly outcome: "native" | "degraded" | "skipped" | "blocked";
  readonly reason?: string | undefined;
  readonly contentCommit?: string | undefined;
  readonly kind: string;
}

export async function recordDeliveredMessages<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, rows: readonly DeliveredRow[]) {
  if (rows.length > 0)
    await database.insert(deliveredMessages).values([...rows]);
}

export interface SourceRow {
  readonly traceId: string;
  readonly toolCallId?: string | undefined;
  readonly sourceKind: (typeof messageSources.$inferInsert)["sourceKind"];
  readonly sourceRef: string;
  readonly tainted?: boolean | undefined;
}

export async function recordMessageSources<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, rows: readonly SourceRow[]) {
  if (rows.length === 0) return;
  await database.insert(messageSources).values(
    rows.map(({ tainted, ...row }) => ({
      ...row,
      tainted: tainted === true ? 1 : 0,
    }))
  );
}

/** A count, a state and a day, and nothing about who. */
export async function countCrisisReferral<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly state: string;
    readonly market: string;
    readonly at: number;
  }
) {
  await database
    .insert(crisisReferralCounts)
    .values({
      day: new Date(input.at).toISOString().slice(0, 10),
      state: input.state,
      market: input.market,
      referrals: 1,
    })
    .onConflictDoUpdate({
      target: [
        crisisReferralCounts.day,
        crisisReferralCounts.state,
        crisisReferralCounts.market,
      ],
      set: { referrals: sql`${crisisReferralCounts.referrals} + 1` },
    });
}

/** What a person looked at for a year, which is what may be published. Undefined until then. */
export async function readCrisisCountReview<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, year: number) {
  const [row] = await database
    .select()
    .from(crisisCountReviews)
    .where(eq(crisisCountReviews.year, year));
  return row;
}

/** Looking again replaces what was looked at before, because later referrals may have come in. */
export async function recordCrisisCountReview<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly year: number;
    readonly states: readonly {
      readonly state: string;
      readonly referrals: number;
    }[];
    readonly reviewedBy: string;
    readonly at: Date;
  }
) {
  const states = [...input.states].toSorted((a, b) =>
    a.state.localeCompare(b.state)
  );
  const values = {
    year: input.year,
    total: states.reduce((sum, row) => sum + row.referrals, 0),
    states,
    reviewedBy: input.reviewedBy,
    reviewedAt: input.at,
  };
  await database
    .insert(crisisCountReviews)
    .values(values)
    .onConflictDoUpdate({ target: crisisCountReviews.year, set: values });
  return values;
}

export async function crisisCountsForYear<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, year: number) {
  return database
    .select({
      state: crisisReferralCounts.state,
      referrals: sql<number>`sum(${crisisReferralCounts.referrals})::int`,
    })
    .from(crisisReferralCounts)
    .where(
      and(
        gte(crisisReferralCounts.day, `${String(year)}-01-01`),
        sql`${crisisReferralCounts.day} < ${`${String(year + 1)}-01-01`}`
      )
    )
    .groupBy(crisisReferralCounts.state);
}

/** Everything a trace holds, each kind in its own order. `pnpm ctl trace` merges them. */
export async function readTraceTimeline<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, traceId: string) {
  const [spans, delivered, sources, decisions] = await Promise.all([
    database
      .select()
      .from(telemetrySpans)
      .where(eq(telemetrySpans.traceId, traceId))
      .orderBy(asc(telemetrySpans.startedAt)),
    database
      .select()
      .from(deliveredMessages)
      .where(eq(deliveredMessages.traceId, traceId))
      .orderBy(asc(deliveredMessages.at)),
    database
      .select()
      .from(messageSources)
      .where(eq(messageSources.traceId, traceId))
      .orderBy(asc(messageSources.fetchedAt)),
    database
      .select()
      .from(controlPlaneDecisions)
      .where(eq(controlPlaneDecisions.traceId, traceId))
      .orderBy(asc(controlPlaneDecisions.createdAt)),
  ]);
  return { spans, delivered, sources, decisions };
}

/** Which trace a turn key or a provider's message id belongs to. */
export async function findTraceId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, reference: string) {
  const [byMessage] = await database
    .select({ traceId: deliveredMessages.traceId })
    .from(deliveredMessages)
    .where(
      sql`${deliveredMessages.providerMessageId} = ${reference} OR ${deliveredMessages.turnKey} = ${reference} OR ${deliveredMessages.id}::text = ${reference}`
    )
    .orderBy(desc(deliveredMessages.at))
    .limit(1);
  return byMessage?.traceId ?? undefined;
}

/** A delivered message and what lies behind it: its tool calls and what they read. */
export async function readProvenance<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, reference: string) {
  const [message] = await database
    .select()
    .from(deliveredMessages)
    .where(
      sql`${deliveredMessages.providerMessageId} = ${reference} OR ${deliveredMessages.id}::text = ${reference}`
    )
    .orderBy(desc(deliveredMessages.at))
    .limit(1);
  if (!message?.traceId)
    return message ? { message, tools: [], sources: [] } : undefined;
  const [tools, sources] = await Promise.all([
    database
      .select()
      .from(telemetrySpans)
      .where(
        and(
          eq(telemetrySpans.traceId, message.traceId),
          eq(telemetrySpans.name, "tool.execute")
        )
      )
      .orderBy(asc(telemetrySpans.startedAt)),
    database
      .select()
      .from(messageSources)
      .where(eq(messageSources.traceId, message.traceId))
      .orderBy(asc(messageSources.fetchedAt)),
  ]);
  return { message, tools, sources };
}

function labelFilter(
  column: AnyPgColumn,
  labels: Readonly<Record<string, string | undefined>>
) {
  return Object.entries(labels).flatMap(([name, value]) =>
    value === undefined ? [] : [sql`${column} ->> ${name} = ${value}`]
  );
}

/**
 * Which populations a read counts (OV26). Left out, everyone but synthetic accounts, which is the
 * default at `internal` where the founders are the only users; a reader at `beta` passes
 * `tester` and `public`. A point that never said its population counts as `none`.
 */
function populationFilter(
  column: AnyPgColumn,
  populations: readonly string[] | undefined
) {
  const population = sql`coalesce(${column} ->> 'population', 'none')`;
  if (populations === undefined) return [sql`${population} <> 'synthetic'`];
  if (populations.length === 0) return [sql`false`];
  return [
    sql`${population} IN (${sql.join(
      populations.map((value) => sql`${value}`),
      sql`, `
    )})`,
  ];
}

const hourMs = 3_600_000;

/** A rollup row as one part: its histogram where it holds every count, else its p50 and p95. */
function partOf(
  row: {
    readonly count: number;
    readonly min: number;
    readonly max: number;
    readonly hScale: number;
    readonly hZero: number;
    readonly hOffset: number;
    readonly hCounts: readonly number[];
  },
  p50: number,
  p95: number
) {
  const histogram = histogramSchema.safeParse({
    scale: row.hScale,
    zero: row.hZero,
    offset: row.hOffset,
    counts: row.hCounts,
  });
  const usable = histogram.success && totalCount(histogram.data) === row.count;
  return {
    count: row.count,
    min: row.min,
    max: row.max,
    histogram: usable ? histogram.data : undefined,
    p50,
    p95,
  };
}

/**
 * A target's exact counts by hour over a window (SPEED-CERT, decision SS1): samples at or under
 * its line, of how many, in each hour from the one `since` falls in, summed over the populations
 * asked for (all of them when none is). From `slo_counts_hour`, which the minute job keeps, so a
 * window that ends now runs the few minutes behind it that the job does. Counts only.
 */
export async function sloHourBlocks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly objective: string;
    readonly since: Date;
    readonly until?: Date | undefined;
    readonly market?: string | undefined;
    readonly populations?: readonly string[] | undefined;
    /** Markets a cell-wide read leaves out, each too small to show alone (TP-SMALL-CELLS). */
    readonly heldBack?: readonly string[] | undefined;
  }
) {
  const from = Math.floor(input.since.getTime() / hourMs) * hourMs;
  const rows = await database
    .select({
      hour: sloCountsHour.bucket,
      good: sql<number>`sum(${sloCountsHour.good})::bigint`.mapWith(Number),
      total: sql<number>`sum(${sloCountsHour.total})::bigint`.mapWith(Number),
    })
    .from(sloCountsHour)
    .where(
      and(
        eq(sloCountsHour.objective, input.objective),
        gte(sloCountsHour.bucket, new Date(from)),
        lt(sloCountsHour.bucket, input.until ?? new Date()),
        ...(input.market === undefined
          ? []
          : [eq(sloCountsHour.market, input.market)]),
        ...(input.populations === undefined
          ? []
          : [inArray(sloCountsHour.population, [...input.populations])]),
        ...(input.heldBack === undefined || input.heldBack.length === 0
          ? []
          : [notInArray(sloCountsHour.market, [...input.heldBack])])
      )
    )
    .groupBy(sloCountsHour.bucket)
    .orderBy(asc(sloCountsHour.bucket));
  return rows.map(({ good, total }) => ({ good, total }));
}

/**
 * One metric over a window, from one histogram merged across everything that window holds
 * (observability plan 3.5, OV2): the hour rows up to where the minute job has rolled, and the raw
 * points after that, so the count is the sum of both and nothing is counted twice. Past 35 days
 * the day rows answer. Percentiles come from the merged buckets and are within about 4.5%; they
 * are never averaged. `estimated` is true only where an hour row from before the histograms had
 * to be weighted by its count instead. The floors for showing a p90 or a p99 are the reader's
 * (`quantileFloors`); `count` is here for that.
 */
export async function metricSample<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly name: string;
    readonly labels: Readonly<Record<string, string | undefined>>;
    readonly since: Date;
    readonly until?: Date | undefined;
    readonly populations?: readonly string[] | undefined;
  }
) {
  const until = input.until ?? new Date();
  const since = input.since.getTime();
  const [mark] = await database
    .select({ watermark: rollupWatermarks.watermark })
    .from(rollupWatermarks)
    .where(eq(rollupWatermarks.source, "points"));
  // Raw points from the last hour the minute job has certainly finished with.
  const rolledTo = mark
    ? Math.floor(
        (Math.min(until.getTime(), mark.watermark.getTime()) - 5 * 60_000) /
          hourMs
      ) * hourMs
    : since;
  const rawFrom = Math.max(since, rolledTo);
  const hoursFrom = Math.ceil(since / hourMs) * hourMs;

  const [points, hours, days] = await Promise.all([
    database
      .select({ value: telemetryPoints.value })
      .from(telemetryPoints)
      .where(
        and(
          eq(telemetryPoints.name, input.name),
          gte(telemetryPoints.at, new Date(rawFrom)),
          lt(telemetryPoints.at, until),
          ...labelFilter(telemetryPoints.labels, input.labels),
          ...populationFilter(telemetryPoints.labels, input.populations)
        )
      ),
    rawFrom > hoursFrom
      ? database
          .select()
          .from(telemetryRollups)
          .where(
            and(
              eq(telemetryRollups.name, input.name),
              gte(telemetryRollups.hour, new Date(hoursFrom)),
              lt(telemetryRollups.hour, new Date(rawFrom)),
              ...labelFilter(telemetryRollups.labels, input.labels),
              ...populationFilter(telemetryRollups.labels, input.populations)
            )
          )
      : Promise.resolve([]),
    database
      .select()
      .from(metricRollupsDay)
      .where(
        and(
          eq(metricRollupsDay.name, input.name),
          gte(
            metricRollupsDay.bucket,
            new Date(Math.ceil(since / (24 * hourMs)) * 24 * hourMs)
          ),
          lt(metricRollupsDay.bucket, new Date(rawFrom - 24 * hourMs + 1)),
          eq(metricRollupsDay.merged, true),
          ...labelFilter(metricRollupsDay.labels, input.labels),
          ...populationFilter(metricRollupsDay.labels, input.populations)
        )
      ),
  ]);
  // Hours that are still here answer for their days; a merged day answers only where they don't.
  const hourDays = new Set(
    hours.map((row) => Math.floor(row.hour.getTime() / (24 * hourMs)))
  );
  const olderDays = days.filter(
    (row) => !hourDays.has(Math.floor(row.bucket.getTime() / (24 * hourMs)))
  );

  const parts: {
    readonly count: number;
    readonly min: number;
    readonly max: number;
    readonly histogram: Histogram | undefined;
    readonly p50: number;
    readonly p95: number;
  }[] = [];
  const rawValues = points
    .map((row) => row.value)
    .filter((value) => Number.isFinite(value));
  if (rawValues.length > 0) {
    const histogram = histogramOf(rawValues);
    const min = Math.min(...rawValues);
    const max = Math.max(...rawValues);
    parts.push({
      count: rawValues.length,
      min,
      max,
      histogram,
      p50: quantile(histogram, 0.5, { min, max }) ?? min,
      p95: quantile(histogram, 0.95, { min, max }) ?? max,
    });
  }
  for (const row of hours) parts.push(partOf(row, row.p50, row.p95));
  // A day row keeps no p50 or p95 of its own: its histogram is all it has.
  for (const row of olderDays) parts.push(partOf(row, Number.NaN, Number.NaN));
  const count = parts.reduce((sum, part) => sum + part.count, 0);
  if (count === 0) {
    return {
      count: 0,
      p50: undefined,
      p90: undefined,
      p95: undefined,
      p99: undefined,
      estimated: false,
    };
  }
  const bounds = {
    min: Math.min(...parts.map((part) => part.min)),
    max: Math.max(...parts.map((part) => part.max)),
  };
  const whole = parts.every((part) => part.histogram !== undefined);
  if (whole) {
    const merged = mergeAll(
      parts.flatMap((part) => (part.histogram ? [part.histogram] : []))
    );
    return {
      count,
      p50: quantile(merged, 0.5, bounds),
      p90: quantile(merged, 0.9, bounds),
      p95: quantile(merged, 0.95, bounds),
      p99: quantile(merged, 0.99, bounds),
      estimated: false,
    };
  }
  // An hour from before the histograms: what it kept was its p50 and p95, weighted by count.
  const weighted = (pick: (part: (typeof parts)[number]) => number) => {
    const known = parts.filter((part) => Number.isFinite(pick(part)));
    const total = known.reduce((sum, part) => sum + part.count, 0);
    return total === 0
      ? undefined
      : known.reduce((sum, part) => sum + pick(part) * part.count, 0) / total;
  };
  return {
    count,
    p50: weighted((part) => part.p50),
    p90: undefined,
    p95: weighted((part) => part.p95),
    p99: undefined,
    estimated: true,
  };
}
