/**
 * Raw spans and points, folded into minute, hour and day rollups (observability plan 3.2 to 3.7;
 * OV2, OV3, OV19, OV20, OV30). What a rollup holds is decided in `core/telemetry/rollup.ts`;
 * this reads the rows and writes what that returns.
 *
 * Exactly once, by recomputing (OV3). Each row arrives with `ingested_at` from the database's
 * own clock. A run finds the minutes that rows arrived in since its watermark (and a little
 * before it, for an insert that committed late), and recomputes each of those minutes whole from
 * the raw rows. A minute row is therefore a pure function of the raw rows in it, however many
 * times a run looks at it, so nothing is counted twice and nothing that committed is missed.
 * Hours are recomputed from minutes and days from hours. Where a finer tier is gone, a coarser
 * one is recomputed from the raw rows while they are all still there, which is known from the
 * horizon each purge records. A row too old for any of that is counted, never dropped silently.
 *
 * Past 35 days a day row is merged upward (`mergeUpDays`), and nothing recomputes it again.
 */
import { createHash } from "node:crypto";
import { and, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { telemetryCutoff } from "@core/audit/retention";
import { histogramSchema, quantile } from "@core/telemetry/histogram";
import type { Histogram } from "@core/telemetry/histogram";
import {
  aggregateSpans,
  aggregateValues,
  canonicalKey,
  cleanLabels,
  floorTo,
  hourlyOnlyMetrics,
  isClockedMetric,
  legalCounters,
  mergeAggregates,
  mergeSpanAggregates,
  mergedUpDims,
  mergedUpLabels,
  nothingKnown,
  patternOnly,
  sloCountsOf,
  spanDimsOf,
  tierMs,
  utcDay,
} from "@core/telemetry/rollup";
import type {
  ClosedLists,
  MergeUpLookups,
  MetricAggregate,
  RawPoint,
  RawSpan,
  SloCount,
  SpanAggregate,
  SpanDims,
  SpanRollupDimension,
} from "@core/telemetry/rollup";
import { availabilityTargets, sloTargets } from "@core/telemetry/slo";
import {
  costLedger,
  telemetryPoints,
  telemetryRollups,
  telemetrySpans,
} from "../schema/audit";
import {
  load15m,
  loadDaily,
  metricRollupsDay,
  metricRollupsMinute,
  rollupWatermarks,
  sloCountsDay,
  sloCountsHour,
  sloCountsMinute,
  spanRollupsDay,
  spanRollupsHour,
  spanRollupsMinute,
} from "../schema/telemetry";
import type { AuditDatabase } from "./audit/ledger";

type Tier = "minute" | "hour" | "day";

/** A run looks this far before its watermark again, for an insert that committed late. */
const defaultOverlapMs = 5 * 60_000;

/** Pairs per statement, so a long catch-up never builds one enormous query. */
const pairsPerStatement = 200;

/** The horizons a purge leaves: rows of this class from before it are gone. */
const horizonSources = {
  points: "purged.points",
  clocked: "purged.clocked",
  spans: "purged.spans",
  minutes: "purged.minutes",
  hours: "purged.hours",
} as const;
type HorizonClass = keyof typeof horizonSources;

/**
 * The watermarks of what has arrived, which the minute job moves. The table also holds the purge
 * horizons (`horizonSources`), which sit about 35 days back by design: AL13 reads these alone.
 */
export const ingestSources = { points: "points", spans: "spans" } as const;

function keyHash(key: string) {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function histogramColumns(histogram: Histogram) {
  return {
    scale: histogram.scale,
    zero: histogram.zero,
    offset: histogram.offset,
    counts: histogram.counts,
  };
}

function histogramFrom(row: {
  readonly scale: number;
  readonly zero: number;
  readonly offset: number;
  readonly counts: readonly number[];
}): Histogram {
  const parsed = histogramSchema.safeParse({ ...row, counts: [...row.counts] });
  return parsed.success
    ? parsed.data
    : { scale: row.scale, zero: 0, offset: 0, counts: [] };
}

/** The database's own clock, which is the one `ingested_at` was stamped with. */
async function databaseNow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const [row] = z
    .object({ rows: z.array(z.object({ now: z.coerce.date() })) })
    .parse(await database.execute(sql`SELECT now() AS now`)).rows;
  if (!row) throw new Error("The database gave no time.");
  return row.now;
}

async function readMarks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const rows = await database.select().from(rollupWatermarks);
  return new Map(rows.map((row) => [row.source, row.watermark.getTime()]));
}

async function writeMark<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  source: string,
  watermark: Date,
  lastRunMs?: number
) {
  await database
    .insert(rollupWatermarks)
    .values({ source, watermark, lastRunMs, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: rollupWatermarks.source,
      set: { watermark, lastRunMs, updatedAt: new Date() },
    });
}

/** A purge records how far it went, so a rollup knows which raw rows are still whole. */
export async function recordPurgeHorizon<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  horizon: HorizonClass,
  before: Date
) {
  await writeMark(database, horizonSources[horizon], before);
}

interface Context {
  readonly now: number;
  readonly lists: ClosedLists;
  readonly lookups: MergeUpLookups;
  /** Rows that arrived after this are new to this run, and their bad codes are counted. */
  readonly freshAfter: number;
  readonly horizons: Readonly<Record<HorizonClass, number>>;
}

/** A unit of work: one bucket of one name at one tier. */
interface Unit {
  readonly bucket: number;
  readonly name: string;
}

function unitKey(unit: Unit) {
  return `${String(unit.bucket)}\n${unit.name}`;
}

function uniqueUnits(units: Iterable<Unit>) {
  const byKey = new Map<string, Unit>();
  for (const unit of units) byKey.set(unitKey(unit), unit);
  return [...byKey.values()];
}

function chunks<T>(items: readonly T[], size = pairsPerStatement) {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    out.push(items.slice(start, start + size));
  }
  return out;
}

/** The finest tier still whole for a bucket, from the purge horizons and the job's own clock. */
function usableFrom(context: Context) {
  const minuteCutoff = floorTo.hour(
    telemetryCutoff("minuteRollups", context.now)
  );
  const hourCutoff = floorTo.day(telemetryCutoff("hourRollups", context.now));
  return {
    minuteCutoff,
    hourCutoff,
    minutes: Math.max(minuteCutoff, context.horizons.minutes),
    hours: Math.max(hourCutoff, context.horizons.hours),
    legalHours: telemetryCutoff("legalCounters", context.now),
  };
}

function rawHorizon(
  context: Context,
  source: "points" | "spans",
  name: string
) {
  if (source === "spans") return context.horizons.spans;
  return isClockedMetric(name)
    ? Math.max(context.horizons.clocked, context.horizons.points)
    : context.horizons.points;
}

interface Placed<TAggregate, TFields> {
  readonly key: string;
  readonly fields: TFields;
  readonly aggregate: TAggregate;
}

type Grouped<TAggregate, TFields> = Map<
  string,
  Map<string, Placed<TAggregate, TFields>>
>;

/**
 * One family of rollups: how its raw rows are read and grouped, and how each tier's rows are
 * read and replaced. Metrics and spans each have one.
 */
interface Family<TAggregate, TFields> {
  readonly source: "points" | "spans";
  readonly hasMinutes: (name: string) => boolean;
  readonly hasDays: (name: string) => boolean;
  readonly hourKeptFrom: (name: string, context: Context) => number;
  /** Raw rows of these units, grouped, and how many fresh values failed their lists. */
  fromRaw(
    tier: Tier,
    units: readonly Unit[],
    context: Context
  ): Promise<{
    readonly grouped: Grouped<TAggregate, TFields>;
    readonly suspect: number;
  }>;
  /** A finer tier's rows under each of these coarser units, keyed by the finer bucket. */
  read(
    tier: Tier,
    units: readonly Unit[],
    under: Tier
  ): Promise<Grouped<TAggregate, TFields>>;
  replace(
    tier: Tier,
    units: readonly Unit[],
    grouped: Grouped<TAggregate, TFields>,
    merged: boolean
  ): Promise<number>;
  readonly merge: (a: TAggregate, b: TAggregate) => TAggregate;
  /** The fields once merged upward past 35 days, and their key. */
  coarsen(fields: TFields, day: string): { key: string; fields: TFields };
}

function place<TAggregate, TFields>(
  grouped: Grouped<TAggregate, TFields>,
  unit: Unit,
  placed: Placed<TAggregate, TFields>,
  merge: (a: TAggregate, b: TAggregate) => TAggregate
) {
  const key = unitKey(unit);
  const groups =
    grouped.get(key) ?? new Map<string, Placed<TAggregate, TFields>>();
  const before = groups.get(placed.key);
  groups.set(
    placed.key,
    before
      ? { ...before, aggregate: merge(before.aggregate, placed.aggregate) }
      : placed
  );
  grouped.set(key, groups);
}

/** A finer tier's rows, gathered into the coarser tier's buckets. */
function regroup<TAggregate, TFields>(
  finer: Grouped<TAggregate, TFields>,
  tier: Tier,
  merge: (a: TAggregate, b: TAggregate) => TAggregate
) {
  const coarser: Grouped<TAggregate, TFields> = new Map();
  for (const [key, groups] of finer) {
    const [bucket = "0", name = ""] = key.split("\n");
    const unit = { bucket: floorTo[tier](Number(bucket)), name };
    for (const placed of groups.values()) place(coarser, unit, placed, merge);
  }
  return coarser;
}

function coarsenAll<TAggregate, TFields>(
  grouped: Grouped<TAggregate, TFields>,
  family: Family<TAggregate, TFields>
) {
  const merged: Grouped<TAggregate, TFields> = new Map();
  for (const [key, groups] of grouped) {
    const [bucket = "0", name = ""] = key.split("\n");
    const unit = { bucket: Number(bucket), name };
    for (const placed of groups.values()) {
      const coarse = family.coarsen(placed.fields, utcDay(unit.bucket));
      place(merged, unit, { ...placed, ...coarse }, family.merge);
    }
  }
  return merged;
}

interface FamilyReport {
  readonly minutes: number;
  readonly hours: number;
  readonly days: number;
  readonly suspect: number;
  readonly tooOld: number;
}

/**
 * One family, from the minutes that changed. Each tier is replaced whole for the units it
 * touches, from the finest source still whole for them.
 */
async function rollFamily<TAggregate, TFields>(
  family: Family<TAggregate, TFields>,
  dirty: readonly (Unit & { readonly rows: number })[],
  context: Context
): Promise<FamilyReport> {
  const usable = usableFrom(context);
  let suspect = 0;
  let tooOld = 0;

  // Minutes, for the names that have them and only while they are kept.
  const minuteUnits = uniqueUnits(
    dirty.filter(
      (unit) => family.hasMinutes(unit.name) && unit.bucket >= usable.minutes
    )
  );
  const minutes = await family.fromRaw("minute", minuteUnits, context);
  suspect += minutes.suspect;
  const minuteRows = await family.replace(
    "minute",
    minuteUnits,
    minutes.grouped,
    false
  );

  // Hours: from minutes where every minute of the hour is there, else from the raw rows.
  const hourUnits = uniqueUnits(
    dirty.map((unit) => ({
      bucket: floorTo.hour(unit.bucket),
      name: unit.name,
    }))
  );
  const fromMinutes: Unit[] = [];
  const fromRawHours: Unit[] = [];
  for (const unit of hourUnits) {
    const rawWhole =
      unit.bucket >= rawHorizon(context, family.source, unit.name);
    if (family.hasMinutes(unit.name) && unit.bucket >= usable.minutes) {
      fromMinutes.push(unit);
    } else if (
      unit.bucket >= family.hourKeptFrom(unit.name, context) &&
      rawWhole
    ) {
      fromRawHours.push(unit);
    }
  }
  const minuteGroups = await family.read("minute", fromMinutes, "hour");
  const hours = regroup(minuteGroups, "hour", family.merge);
  const rawHours = await family.fromRaw("hour", fromRawHours, context);
  suspect += rawHours.suspect;
  for (const [key, groups] of rawHours.grouped) hours.set(key, groups);
  const hourRows = await family.replace(
    "hour",
    [...fromMinutes, ...fromRawHours],
    hours,
    false
  );

  // Days: from hours inside 35 days, else from the raw rows and merged upward at once.
  const dayUnits = uniqueUnits(
    hourUnits
      .filter((unit) => family.hasDays(unit.name))
      .map((unit) => ({ bucket: floorTo.day(unit.bucket), name: unit.name }))
  );
  const fromHours: Unit[] = [];
  const fromRawDays: Unit[] = [];
  for (const unit of dayUnits) {
    if (unit.bucket >= usable.hours) fromHours.push(unit);
    else if (unit.bucket >= rawHorizon(context, family.source, unit.name)) {
      fromRawDays.push(unit);
    }
  }
  const hourGroups = await family.read("hour", fromHours, "day");
  const days = regroup(hourGroups, "day", family.merge);
  const dayRows = await family.replace("day", fromHours, days, false);
  // A minute that arrived after its hours had gone and its day was merged: counted, never placed.
  const rawDays = await family.fromRaw("day", fromRawDays, context);
  suspect += rawDays.suspect;
  const mergedDays = await family.replace(
    "day",
    fromRawDays,
    coarsenAll(rawDays.grouped, family),
    true
  );
  // Whatever changed and landed in no tier at all is counted, never dropped in silence.
  const placedMinutes = new Set(minuteUnits.map(unitKey));
  const placedHours = new Set([...fromMinutes, ...fromRawHours].map(unitKey));
  const placedDays = new Set([...fromHours, ...fromRawDays].map(unitKey));
  for (const unit of dirty) {
    const hour = { bucket: floorTo.hour(unit.bucket), name: unit.name };
    const day = { bucket: floorTo.day(unit.bucket), name: unit.name };
    if (
      !placedMinutes.has(unitKey(unit)) &&
      !placedHours.has(unitKey(hour)) &&
      !placedDays.has(unitKey(day))
    ) {
      tooOld += unit.rows;
    }
  }
  return {
    minutes: minuteRows,
    hours: hourRows,
    days: dayRows + mergedDays,
    suspect,
    tooOld,
  };
}

/** Where each tier's metric rows live. Hours are the existing `telemetry_rollups`. */
function metricFamily<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  context: Context
): Family<MetricAggregate, Readonly<Record<string, string>>> {
  const fromRaw: Family<
    MetricAggregate,
    Readonly<Record<string, string>>
  >["fromRaw"] = async (tier, units) => {
    const grouped: Grouped<
      MetricAggregate,
      Readonly<Record<string, string>>
    > = new Map();
    let suspect = 0;
    const wanted = new Set(units.map(unitKey));
    const byName = Map.groupBy(units, (unit) => unit.name);
    for (const [name, named] of byName) {
      const from = Math.min(...named.map((unit) => unit.bucket));
      const to = Math.max(...named.map((unit) => unit.bucket)) + tierMs[tier];
      // oxlint-disable-next-line eslint/no-await-in-loop -- One name at a time keeps each read small.
      const rows = await database
        .select({
          value: telemetryPoints.value,
          labels: telemetryPoints.labels,
          at: telemetryPoints.at,
          fresh: sql<boolean>`${telemetryPoints.ingestedAt} > ${new Date(context.freshAfter)}`,
        })
        .from(telemetryPoints)
        .where(
          and(
            eq(telemetryPoints.name, name),
            gte(telemetryPoints.at, new Date(from)),
            lt(telemetryPoints.at, new Date(to))
          )
        );
      const byGroup = new Map<
        string,
        { unit: Unit; labels: Record<string, string>; values: number[] }
      >();
      for (const row of rows) {
        const unit = { bucket: floorTo[tier](row.at.getTime()), name };
        if (!wanted.has(unitKey(unit))) continue;
        const cleaned = cleanLabels(name, row.labels, context.lists);
        if (row.fresh) suspect += cleaned.suspect;
        const key = `${unitKey(unit)}\n${canonicalKey(cleaned.labels)}`;
        const group = byGroup.get(key) ?? {
          unit,
          labels: cleaned.labels,
          values: [],
        };
        group.values.push(row.value);
        byGroup.set(key, group);
      }
      for (const group of byGroup.values()) {
        const aggregate = aggregateValues(group.values);
        if (!aggregate) continue;
        place(
          grouped,
          group.unit,
          { key: canonicalKey(group.labels), fields: group.labels, aggregate },
          mergeAggregates
        );
      }
    }
    return { grouped, suspect };
  };

  const tables = {
    minute: metricRollupsMinute,
    day: metricRollupsDay,
  } as const;

  const read: Family<
    MetricAggregate,
    Readonly<Record<string, string>>
  >["read"] = async (tier, units, under) => {
    const grouped: Grouped<
      MetricAggregate,
      Readonly<Record<string, string>>
    > = new Map();
    for (const part of chunks(units)) {
      if (part.length === 0) continue;
      if (tier === "hour") {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One bounded statement at a time.
        const rows = await database
          .select()
          .from(telemetryRollups)
          .where(
            or(
              ...part.map((unit) =>
                and(
                  gte(telemetryRollups.hour, new Date(unit.bucket)),
                  lt(
                    telemetryRollups.hour,
                    new Date(unit.bucket + tierMs[under])
                  ),
                  eq(telemetryRollups.name, unit.name)
                )
              )
            )
          );
        for (const row of rows) {
          place(
            grouped,
            { bucket: row.hour.getTime(), name: row.name },
            {
              key: canonicalKey(row.labels),
              fields: row.labels,
              aggregate: {
                count: row.count,
                sum: row.sum,
                min: row.min,
                max: row.max,
                histogram: histogramFrom({
                  scale: row.hScale,
                  zero: row.hZero,
                  offset: row.hOffset,
                  counts: row.hCounts,
                }),
              },
            },
            mergeAggregates
          );
        }
        continue;
      }
      const table = tables[tier];
      // oxlint-disable-next-line eslint/no-await-in-loop -- One bounded statement at a time.
      const rows = await database
        .select()
        .from(table)
        .where(
          or(
            ...part.map((unit) =>
              and(
                gte(table.bucket, new Date(unit.bucket)),
                lt(table.bucket, new Date(unit.bucket + tierMs[under])),
                eq(table.name, unit.name)
              )
            )
          )
        );
      for (const row of rows) {
        place(
          grouped,
          { bucket: row.bucket.getTime(), name: row.name },
          {
            key: canonicalKey(row.labels),
            fields: row.labels,
            aggregate: {
              count: row.count,
              sum: row.sum,
              min: row.min,
              max: row.max,
              histogram: histogramFrom({
                scale: row.hScale,
                zero: row.hZero,
                offset: row.hOffset,
                counts: row.hCounts,
              }),
            },
          },
          mergeAggregates
        );
      }
    }
    return grouped;
  };

  const replace: Family<
    MetricAggregate,
    Readonly<Record<string, string>>
  >["replace"] = async (tier, units, grouped, merged) => {
    let written = 0;
    for (const part of chunks(units)) {
      if (part.length === 0) continue;
      const values = part.flatMap((unit) =>
        [...(grouped.get(unitKey(unit))?.values() ?? [])].map((placed) => ({
          unit,
          placed,
        }))
      );
      written += values.length;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One bounded transaction at a time.
      await database.transaction(async (transaction) => {
        if (tier === "hour") {
          await transaction
            .delete(telemetryRollups)
            .where(
              or(
                ...part.map((unit) =>
                  and(
                    eq(telemetryRollups.hour, new Date(unit.bucket)),
                    eq(telemetryRollups.name, unit.name)
                  )
                )
              )
            );
          if (values.length === 0) return;
          const hours: (typeof telemetryRollups.$inferInsert)[] = [];
          for (const { unit, placed } of values) {
            const { histogram, count, sum, min, max } = placed.aggregate;
            const bounds = { min, max };
            const h = histogramColumns(histogram);
            hours.push({
              hour: new Date(unit.bucket),
              name: unit.name,
              labelsKey: keyHash(placed.key),
              labels: placed.fields,
              count,
              sum,
              min,
              max,
              p50: quantile(histogram, 0.5, bounds) ?? min,
              p95: quantile(histogram, 0.95, bounds) ?? max,
              hScale: h.scale,
              hZero: h.zero,
              hOffset: h.offset,
              hCounts: h.counts,
              updatedAt: new Date(),
            });
          }
          await transaction.insert(telemetryRollups).values(hours);
          return;
        }
        const table = tables[tier];
        await transaction
          .delete(table)
          .where(
            or(
              ...part.map((unit) =>
                and(
                  eq(table.bucket, new Date(unit.bucket)),
                  eq(table.name, unit.name)
                )
              )
            )
          );
        if (values.length === 0) return;
        const rows: (typeof metricRollupsDay.$inferInsert)[] = [];
        for (const { unit, placed } of values) {
          const { histogram, count, sum, min, max } = placed.aggregate;
          const h = histogramColumns(histogram);
          rows.push({
            bucket: new Date(unit.bucket),
            name: unit.name,
            labelsKey: keyHash(placed.key),
            labels: placed.fields,
            count,
            sum,
            min,
            max,
            hScale: h.scale,
            hZero: h.zero,
            hOffset: h.offset,
            hCounts: h.counts,
            updatedAt: new Date(),
            merged,
          });
        }
        if (tier === "day") {
          await transaction.insert(metricRollupsDay).values(rows);
        } else {
          // A minute row has no `merged`: nothing finer than a day is ever merged.
          await transaction
            .insert(metricRollupsMinute)
            .values(rows.map(({ merged: _merged, ...row }) => row));
        }
      });
    }
    return written;
  };

  return {
    source: "points",
    hasMinutes: (name) => !hourlyOnlyMetrics.has(name),
    hasDays: (name) => !legalCounters.has(name),
    hourKeptFrom: (name, ctx) =>
      legalCounters.has(name)
        ? usableFrom(ctx).legalHours
        : usableFrom(ctx).hourCutoff,
    fromRaw,
    read,
    replace,
    merge: mergeAggregates,
    coarsen: (fields, day) => {
      const merged = mergedUpLabels(fields, day, context.lookups);
      return { key: canonicalKey(merged), fields: merged };
    },
  };
}

/** A stored row's codes, dimension by dimension. */
function dimsOfRow(
  row: Readonly<Record<SpanRollupDimension, string | null>>
): SpanDims {
  return {
    market: row.market,
    population: row.population,
    channel: row.channel,
    port: row.port,
    adapter: row.adapter,
    model: row.model,
    route: row.route,
    stage: row.stage,
    work: row.work,
    toolName: row.toolName,
    family: row.family,
    effectClass: row.effectClass,
    outcome: row.outcome,
    errorTag: row.errorTag,
    finishReason: row.finishReason,
    cache: row.cache,
  };
}

function spanAggregateOf(row: {
  readonly count: number;
  readonly durationSum: number;
  readonly durationMin: number;
  readonly durationMax: number;
  readonly dScale: number;
  readonly dZero: number;
  readonly dOffset: number;
  readonly dCounts: readonly number[];
  readonly ttftCount: number;
  readonly tScale: number;
  readonly tZero: number;
  readonly tOffset: number;
  readonly tCounts: readonly number[];
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly costMicros: number;
  readonly costUnknown: number;
}): SpanAggregate {
  return {
    count: row.count,
    duration: {
      count: row.count,
      sum: row.durationSum,
      min: row.durationMin,
      max: row.durationMax,
      histogram: histogramFrom({
        scale: row.dScale,
        zero: row.dZero,
        offset: row.dOffset,
        counts: row.dCounts,
      }),
    },
    ttftCount: row.ttftCount,
    ttft: histogramFrom({
      scale: row.tScale,
      zero: row.tZero,
      offset: row.tOffset,
      counts: row.tCounts,
    }),
    inputTokens: row.inputTokens,
    cachedTokens: row.cachedTokens,
    outputTokens: row.outputTokens,
    reasoningTokens: row.reasoningTokens,
    costMicros: row.costMicros,
    costUnknown: row.costUnknown,
  };
}

function spanRowValues(aggregate: SpanAggregate) {
  const d = histogramColumns(aggregate.duration.histogram);
  const t = histogramColumns(aggregate.ttft);
  return {
    count: aggregate.count,
    durationSum: aggregate.duration.sum,
    durationMin: aggregate.duration.min,
    durationMax: aggregate.duration.max,
    dScale: d.scale,
    dZero: d.zero,
    dOffset: d.offset,
    dCounts: d.counts,
    ttftCount: aggregate.ttftCount,
    tScale: t.scale,
    tZero: t.zero,
    tOffset: t.offset,
    tCounts: t.counts,
    inputTokens: aggregate.inputTokens,
    cachedTokens: aggregate.cachedTokens,
    outputTokens: aggregate.outputTokens,
    reasoningTokens: aggregate.reasoningTokens,
    costMicros: aggregate.costMicros,
    costUnknown: aggregate.costUnknown,
  };
}

function spanFamily<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  context: Context
): Family<SpanAggregate, SpanDims> {
  const tables = {
    minute: spanRollupsMinute,
    hour: spanRollupsHour,
    day: spanRollupsDay,
  } as const;

  const fromRaw: Family<SpanAggregate, SpanDims>["fromRaw"] = async (
    tier,
    units
  ) => {
    const grouped: Grouped<SpanAggregate, SpanDims> = new Map();
    let suspect = 0;
    const wanted = new Set(units.map(unitKey));
    const byName = Map.groupBy(units, (unit) => unit.name);
    for (const [name, named] of byName) {
      const from = Math.min(...named.map((unit) => unit.bucket));
      const to = Math.max(...named.map((unit) => unit.bucket)) + tierMs[tier];
      // oxlint-disable-next-line eslint/no-await-in-loop -- One name at a time keeps each read small.
      const rows = await database
        .select({
          startedAt: telemetrySpans.startedAt,
          durationMs: telemetrySpans.durationMs,
          outcome: telemetrySpans.outcome,
          errorTag: telemetrySpans.errorTag,
          attributes: telemetrySpans.attributes,
          fresh: sql<boolean>`${telemetrySpans.ingestedAt} > ${new Date(context.freshAfter)}`,
        })
        .from(telemetrySpans)
        .where(
          and(
            eq(telemetrySpans.name, name),
            gte(telemetrySpans.startedAt, new Date(from)),
            lt(telemetrySpans.startedAt, new Date(to))
          )
        );
      const byGroup = new Map<
        string,
        { unit: Unit; dims: SpanDims; spans: RawSpan[] }
      >();
      for (const row of rows) {
        const unit = { bucket: floorTo[tier](row.startedAt.getTime()), name };
        if (!wanted.has(unitKey(unit))) continue;
        const span: RawSpan = {
          name,
          startedAt: row.startedAt.getTime(),
          durationMs: row.durationMs,
          outcome: row.outcome,
          errorTag: row.errorTag,
          attributes: row.attributes,
        };
        const { dims, suspect: bad } = spanDimsOf(span, context.lists);
        if (row.fresh) suspect += bad;
        const key = `${unitKey(unit)}\n${canonicalKey(dims)}`;
        const group = byGroup.get(key) ?? { unit, dims, spans: [] };
        group.spans.push(span);
        byGroup.set(key, group);
      }
      for (const group of byGroup.values()) {
        const aggregate = aggregateSpans(group.spans);
        if (!aggregate) continue;
        place(
          grouped,
          group.unit,
          { key: canonicalKey(group.dims), fields: group.dims, aggregate },
          mergeSpanAggregates
        );
      }
    }
    return { grouped, suspect };
  };

  const read: Family<SpanAggregate, SpanDims>["read"] = async (
    tier,
    units,
    under
  ) => {
    const grouped: Grouped<SpanAggregate, SpanDims> = new Map();
    const table = tables[tier];
    for (const part of chunks(units)) {
      if (part.length === 0) continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One bounded statement at a time.
      const rows = await database
        .select()
        .from(table)
        .where(
          or(
            ...part.map((unit) =>
              and(
                gte(table.bucket, new Date(unit.bucket)),
                lt(table.bucket, new Date(unit.bucket + tierMs[under])),
                eq(table.name, unit.name)
              )
            )
          )
        );
      for (const row of rows) {
        const dims = dimsOfRow(row);
        place(
          grouped,
          { bucket: row.bucket.getTime(), name: row.name },
          {
            key: canonicalKey(dims),
            fields: dims,
            aggregate: spanAggregateOf(row),
          },
          mergeSpanAggregates
        );
      }
    }
    return grouped;
  };

  const replace: Family<SpanAggregate, SpanDims>["replace"] = async (
    tier,
    units,
    grouped,
    merged
  ) => {
    let written = 0;
    const table = tables[tier];
    for (const part of chunks(units)) {
      if (part.length === 0) continue;
      const rows: (typeof spanRollupsDay.$inferInsert)[] = [];
      for (const unit of part) {
        for (const placed of grouped.get(unitKey(unit))?.values() ?? []) {
          rows.push({
            bucket: new Date(unit.bucket),
            name: unit.name,
            dimsKey: keyHash(placed.key),
            ...placed.fields,
            ...spanRowValues(placed.aggregate),
            updatedAt: new Date(),
            merged,
          });
        }
      }
      written += rows.length;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One bounded transaction at a time.
      await database.transaction(async (transaction) => {
        await transaction
          .delete(table)
          .where(
            or(
              ...part.map((unit) =>
                and(
                  eq(table.bucket, new Date(unit.bucket)),
                  eq(table.name, unit.name)
                )
              )
            )
          );
        if (rows.length === 0) return;
        if (tier === "day") {
          await transaction.insert(spanRollupsDay).values(rows);
        } else {
          // Nothing finer than a day is ever merged, so its rows have no `merged`.
          await transaction
            .insert(tables[tier])
            .values(rows.map(({ merged: _merged, ...row }) => row));
        }
      });
    }
    return written;
  };

  return {
    source: "spans",
    hasMinutes: () => true,
    hasDays: () => true,
    hourKeptFrom: (_name, ctx) => usableFrom(ctx).hourCutoff,
    fromRaw,
    read,
    replace,
    merge: mergeSpanAggregates,
    coarsen: (fields, day) => {
      const merged = mergedUpDims(fields, day, context.lookups);
      return { key: canonicalKey(merged), fields: merged };
    },
  };
}

/** The minutes rows arrived in since the watermark, and a little before it, per name. */
async function dirtyUnits<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  source: "points" | "spans",
  after: number,
  until: Date
) {
  const since = Number.isFinite(after) ? new Date(after) : new Date(0);
  if (source === "points") {
    const rows = await database
      .select({
        minute: sql<Date>`date_trunc('minute', ${telemetryPoints.at})`.mapWith(
          (value: Date | string) => new Date(value)
        ),
        name: telemetryPoints.name,
        rows: sql<number>`count(*)::int`,
      })
      .from(telemetryPoints)
      .where(
        and(
          sql`${telemetryPoints.ingestedAt} > ${since}`,
          sql`${telemetryPoints.ingestedAt} <= ${until}`
        )
      )
      .groupBy(sql`1`, telemetryPoints.name);
    return rows.map((row) => ({
      bucket: row.minute.getTime(),
      name: row.name,
      rows: row.rows,
    }));
  }
  const rows = await database
    .select({
      minute:
        sql<Date>`date_trunc('minute', ${telemetrySpans.startedAt})`.mapWith(
          (value: Date | string) => new Date(value)
        ),
      name: telemetrySpans.name,
      rows: sql<number>`count(*)::int`,
    })
    .from(telemetrySpans)
    .where(
      and(
        sql`${telemetrySpans.ingestedAt} > ${since}`,
        sql`${telemetrySpans.ingestedAt} <= ${until}`
      )
    )
    .groupBy(sql`1`, telemetrySpans.name);
  return rows.map((row) => ({
    bucket: row.minute.getTime(),
    name: row.name,
    rows: row.rows,
  }));
}

/**
 * Exact good and total per objective (3.5): each changed minute recomputed from the points and
 * spans in it, hours from minutes and days from hours, like the rest.
 */
async function rollSloCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  minutes: readonly number[],
  context: Context
) {
  const usable = usableFrom(context);
  const pointNames = [...new Set(sloTargets.map((target) => target.metric))];
  const spanNames = [
    ...new Set(availabilityTargets.map((target) => target.span)),
  ];
  const kept = [...new Set(minutes)].filter(
    (minute) => minute >= usable.minutes
  );
  let written = 0;
  for (const minute of kept) {
    const from = new Date(minute);
    const to = new Date(minute + tierMs.minute);
    // oxlint-disable-next-line eslint/no-await-in-loop -- One minute at a time, in order.
    const [points, spans] = await Promise.all([
      database
        .select({
          name: telemetryPoints.name,
          value: telemetryPoints.value,
          labels: telemetryPoints.labels,
          at: telemetryPoints.at,
        })
        .from(telemetryPoints)
        .where(
          and(
            inArray(telemetryPoints.name, pointNames),
            gte(telemetryPoints.at, from),
            lt(telemetryPoints.at, to)
          )
        ),
      database
        .select({
          name: telemetrySpans.name,
          startedAt: telemetrySpans.startedAt,
          durationMs: telemetrySpans.durationMs,
          outcome: telemetrySpans.outcome,
          errorTag: telemetrySpans.errorTag,
          attributes: telemetrySpans.attributes,
        })
        .from(telemetrySpans)
        .where(
          and(
            inArray(telemetrySpans.name, spanNames),
            gte(telemetrySpans.startedAt, from),
            lt(telemetrySpans.startedAt, to)
          )
        ),
    ]);
    const counts = sloCountsOf(
      points.map((point): RawPoint => ({
        name: point.name,
        value: point.value,
        labels: point.labels,
        at: point.at.getTime(),
      })),
      spans.map((span): RawSpan => ({
        name: span.name,
        startedAt: span.startedAt.getTime(),
        durationMs: span.durationMs,
        outcome: span.outcome,
        errorTag: span.errorTag,
        attributes: span.attributes,
      }))
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- The minute's rows stand or fall together.
    await database.transaction(async (transaction) => {
      await transaction
        .delete(sloCountsMinute)
        .where(eq(sloCountsMinute.bucket, from));
      if (counts.length > 0) {
        await transaction
          .insert(sloCountsMinute)
          .values(counts.map((count) => ({ bucket: from, ...count })));
      }
    });
    written += counts.length;
  }
  // Hours and days, recomputed from what is under them.
  const hours = [...new Set(kept.map((minute) => floorTo.hour(minute)))];
  for (const hour of hours) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One hour at a time, in order.
    await recomputeSlo(database, "hour", hour);
  }
  const days = [...new Set(hours.map((hour) => floorTo.day(hour)))].filter(
    (day) => day >= usable.hours
  );
  for (const day of days) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One day at a time, in order.
    await recomputeSlo(database, "day", day);
  }
  return written;
}

async function recomputeSlo<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  tier: "hour" | "day",
  bucket: number
) {
  const finer = tier === "hour" ? sloCountsMinute : sloCountsHour;
  const target = tier === "hour" ? sloCountsHour : sloCountsDay;
  const from = new Date(bucket);
  const to = new Date(bucket + tierMs[tier]);
  const rows = await database
    .select({
      objective: finer.objective,
      market: finer.market,
      population: finer.population,
      good: sql<number>`sum(${finer.good})::bigint`.mapWith(Number),
      total: sql<number>`sum(${finer.total})::bigint`.mapWith(Number),
    })
    .from(finer)
    .where(and(gte(finer.bucket, from), lt(finer.bucket, to)))
    .groupBy(finer.objective, finer.market, finer.population);
  await database.transaction(async (transaction) => {
    await transaction.delete(target).where(eq(target.bucket, from));
    if (rows.length > 0) {
      await transaction.insert(target).values(
        rows.map(({ objective, market, population, good, total }) => ({
          bucket: from,
          objective,
          market,
          population,
          good,
          total,
        }))
      );
    }
  });
}

/** The two 15-minute buckets a run always looks at again, for cost rows that came late. */
function recentLoadBuckets(now: number) {
  const current = floorTo.load(now);
  return [current - tierMs.load, current];
}

const loadPointNames = [
  "turn.inbound",
  "task.started",
  "browser.seconds",
  "load.turns_in_flight",
  "load.browsers_open",
] as const;

/** One bucket's figures per market, from points, turn spans and the cost ledger (3.7). */
async function rollLoadBucket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, bucket: number) {
  const from = new Date(bucket);
  const to = new Date(bucket + tierMs.load);
  const market = sql<string>`coalesce(${telemetryPoints.labels} ->> 'market', 'cell')`;
  const [points, turns, calls] = await Promise.all([
    database
      .select({
        name: telemetryPoints.name,
        market,
        total: sql<number>`sum(${telemetryPoints.value})`.mapWith(Number),
        top: sql<number>`max(${telemetryPoints.value})`.mapWith(Number),
        rows: sql<number>`count(*)::int`,
      })
      .from(telemetryPoints)
      .where(
        and(
          inArray(telemetryPoints.name, [...loadPointNames]),
          gte(telemetryPoints.at, from),
          lt(telemetryPoints.at, to)
        )
      )
      .groupBy(telemetryPoints.name, sql`2`),
    database
      .select({
        market: sql<string>`coalesce(${telemetrySpans.attributes} ->> 'market', 'cell')`,
        minute: sql<string>`date_trunc('minute', ${telemetrySpans.startedAt})::text`,
        turns: sql<number>`count(*)::int`,
      })
      .from(telemetrySpans)
      .where(
        and(
          eq(telemetrySpans.name, "turn"),
          gte(telemetrySpans.startedAt, from),
          lt(telemetrySpans.startedAt, to)
        )
      )
      .groupBy(sql`1`, sql`2`),
    database
      .select({
        market: costLedger.market,
        calls: sql<number>`count(*)::int`,
      })
      .from(costLedger)
      .where(
        and(
          eq(costLedger.port, "llm"),
          gte(costLedger.at, from),
          lt(costLedger.at, to)
        )
      )
      .groupBy(costLedger.market),
  ]);
  const markets = new Map<
    string,
    {
      activeEvents: number;
      modelCalls: number;
      tasksStarted: number;
      browsersOpened: number;
      busiestMinuteTurns: number;
      maxTurnsInFlight: number;
      maxBrowsersOpen: number;
    }
  >();
  const of = (name: string) => {
    const known = markets.get(name);
    if (known) return known;
    const fresh = {
      activeEvents: 0,
      modelCalls: 0,
      tasksStarted: 0,
      browsersOpened: 0,
      busiestMinuteTurns: 0,
      maxTurnsInFlight: 0,
      maxBrowsersOpen: 0,
    };
    markets.set(name, fresh);
    return fresh;
  };
  for (const row of points) {
    const figures = of(row.market);
    if (row.name === "turn.inbound")
      figures.activeEvents += Math.round(row.total);
    if (row.name === "task.started")
      figures.tasksStarted += Math.round(row.total);
    if (row.name === "browser.seconds") figures.browsersOpened += row.rows;
    if (row.name === "load.turns_in_flight") {
      figures.maxTurnsInFlight = Math.max(
        figures.maxTurnsInFlight,
        Math.round(row.top)
      );
    }
    if (row.name === "load.browsers_open") {
      figures.maxBrowsersOpen = Math.max(
        figures.maxBrowsersOpen,
        Math.round(row.top)
      );
    }
  }
  for (const row of turns) {
    const figures = of(row.market);
    figures.busiestMinuteTurns = Math.max(
      figures.busiestMinuteTurns,
      row.turns
    );
  }
  for (const row of calls) of(row.market).modelCalls += row.calls;
  const rows: (typeof load15m.$inferInsert)[] = [];
  for (const [name, figures] of markets) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(name)) continue;
    rows.push({
      bucket: from,
      market: name,
      ...figures,
      updatedAt: new Date(),
    });
  }
  await database.transaction(async (transaction) => {
    await transaction.delete(load15m).where(eq(load15m.bucket, from));
    if (rows.length > 0) await transaction.insert(load15m).values(rows);
  });
  return rows.length;
}

export interface RollupReport {
  readonly points: FamilyReport;
  readonly spans: FamilyReport;
  readonly sloRows: number;
  readonly loadRows: number;
  /** Where the next run starts. */
  readonly watermark: Date;
}

export interface RollupOptions {
  /** The job's own clock, for each tier's cutoff. */
  readonly now: number;
  readonly lists?: ClosedLists | undefined;
  /** What `kpi_daily` and `cost_daily` say stands behind a market's or a model's day. */
  readonly lookups?: MergeUpLookups | undefined;
  readonly overlapMs?: number | undefined;
}

/**
 * The minute job (OV3). Run as often as wanted, and as late as wanted: it starts from where
 * the last run got to and recomputes whatever changed, so a missed run loses nothing and a run
 * twice counts nothing twice.
 */
export async function rollUpTelemetry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  options: RollupOptions
): Promise<RollupReport> {
  const started = Date.now();
  const until = await databaseNow(database);
  const marks = await readMarks(database);
  const horizon = (source: HorizonClass) =>
    marks.get(horizonSources[source]) ?? -Infinity;
  const horizons = {
    points: horizon("points"),
    clocked: horizon("clocked"),
    spans: horizon("spans"),
    minutes: horizon("minutes"),
    hours: horizon("hours"),
  };
  const overlap = options.overlapMs ?? defaultOverlapMs;
  const lists = options.lists ?? patternOnly;
  const lookups = options.lookups ?? nothingKnown;

  const reports: Record<"points" | "spans", FamilyReport> = {
    points: { minutes: 0, hours: 0, days: 0, suspect: 0, tooOld: 0 },
    spans: { minutes: 0, hours: 0, days: 0, suspect: 0, tooOld: 0 },
  };
  const contextFor = (source: "points" | "spans"): Context => {
    const previous = marks.get(ingestSources[source]) ?? -Infinity;
    return {
      now: options.now,
      lists,
      lookups,
      freshAfter: Number.isFinite(previous) ? previous : 0,
      horizons,
    };
  };
  const previousOf = (source: "points" | "spans") =>
    marks.get(ingestSources[source]) ?? -Infinity;
  const pointsContext = contextFor("points");
  const dirtyPoints = await dirtyUnits(
    database,
    "points",
    previousOf("points") - overlap,
    until
  );
  reports.points = await rollFamily(
    metricFamily(database, pointsContext),
    dirtyPoints,
    pointsContext
  );
  const spansContext = contextFor("spans");
  const dirtySpans = await dirtyUnits(
    database,
    "spans",
    previousOf("spans") - overlap,
    until
  );
  reports.spans = await rollFamily(
    spanFamily(database, spansContext),
    dirtySpans,
    spansContext
  );
  const touchedMinutes = [...dirtyPoints, ...dirtySpans].map(
    (unit) => unit.bucket
  );
  const context: Context = {
    now: options.now,
    lists,
    lookups,
    freshAfter: 0,
    horizons,
  };
  const sloRows = await rollSloCounts(database, touchedMinutes, context);
  const loadBuckets = [
    ...new Set([
      ...touchedMinutes
        .filter((minute) => minute >= usableFrom(context).minuteCutoff)
        .map((minute) => floorTo.load(minute)),
      ...recentLoadBuckets(options.now),
    ]),
  ];
  let loadRows = 0;
  for (const bucket of loadBuckets) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One bucket at a time, in order.
    loadRows += await rollLoadBucket(database, bucket);
  }
  const elapsed = Date.now() - started;
  await writeMark(database, ingestSources.points, until, elapsed);
  await writeMark(database, ingestSources.spans, until, elapsed);
  return {
    points: reports.points,
    spans: reports.spans,
    sloRows,
    loadRows,
    watermark: until,
  };
}

export interface MergeUpReport {
  readonly metricDays: number;
  readonly spanDays: number;
  readonly sloDays: number;
  readonly loadDays: number;
}

/**
 * Past 35 days nothing is finer than a day per market (OV20). Each day row that has crossed the
 * line is merged upward once: a market with fewer than 5 active accounts that day becomes
 * `rest`, founders and synthetic rows go to cell level, a model with fewer than 5 accounts
 * becomes its adapter, and a tool becomes its family. The busiest 15 minutes of each finished
 * day are kept in `load_daily` the same way.
 */
export async function mergeUpDays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  options: {
    readonly now: number;
    readonly lookups?: MergeUpLookups | undefined;
  }
): Promise<MergeUpReport> {
  const lookups = options.lookups ?? nothingKnown;
  const line = new Date(
    floorTo.day(telemetryCutoff("hourRollups", options.now))
  );
  const context: Context = {
    now: options.now,
    lists: patternOnly,
    lookups,
    freshAfter: 0,
    horizons: {
      points: -Infinity,
      clocked: -Infinity,
      spans: -Infinity,
      minutes: -Infinity,
      hours: -Infinity,
    },
  };

  const metricRows = await database
    .select()
    .from(metricRollupsDay)
    .where(
      and(eq(metricRollupsDay.merged, false), lt(metricRollupsDay.bucket, line))
    );
  const metrics = metricFamily(database, context);
  const metricGrouped: Grouped<
    MetricAggregate,
    Readonly<Record<string, string>>
  > = new Map();
  for (const row of metricRows) {
    const coarse = metrics.coarsen(row.labels, utcDay(row.bucket.getTime()));
    place(
      metricGrouped,
      { bucket: row.bucket.getTime(), name: row.name },
      {
        ...coarse,
        aggregate: {
          count: row.count,
          sum: row.sum,
          min: row.min,
          max: row.max,
          histogram: histogramFrom({
            scale: row.hScale,
            zero: row.hZero,
            offset: row.hOffset,
            counts: row.hCounts,
          }),
        },
      },
      mergeAggregates
    );
  }
  const metricUnits = uniqueUnits(
    metricRows.map((row) => ({ bucket: row.bucket.getTime(), name: row.name }))
  );
  const metricDays = await metrics.replace(
    "day",
    metricUnits,
    metricGrouped,
    true
  );

  const spanRows = await database
    .select()
    .from(spanRollupsDay)
    .where(
      and(eq(spanRollupsDay.merged, false), lt(spanRollupsDay.bucket, line))
    );
  const spans = spanFamily(database, context);
  const spanGrouped: Grouped<SpanAggregate, SpanDims> = new Map();
  for (const row of spanRows) {
    const coarse = spans.coarsen(dimsOfRow(row), utcDay(row.bucket.getTime()));
    place(
      spanGrouped,
      { bucket: row.bucket.getTime(), name: row.name },
      { ...coarse, aggregate: spanAggregateOf(row) },
      mergeSpanAggregates
    );
  }
  const spanUnits = uniqueUnits(
    spanRows.map((row) => ({ bucket: row.bucket.getTime(), name: row.name }))
  );
  const spanDays = await spans.replace("day", spanUnits, spanGrouped, true);

  const sloDays = await mergeUpSlo(database, line, lookups);
  const loadDays = await foldLoadDays(database, options.now, lookups);
  return { metricDays, spanDays, sloDays, loadDays };
}

async function mergeUpSlo<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  line: Date,
  lookups: MergeUpLookups
) {
  const rows = await database
    .select()
    .from(sloCountsDay)
    .where(and(eq(sloCountsDay.merged, false), lt(sloCountsDay.bucket, line)));
  if (rows.length === 0) return 0;
  const merged = new Map<
    string,
    SloCount & { readonly bucket: Date; readonly merged: true }
  >();
  for (const row of rows) {
    const labels = mergedUpLabels(
      { market: row.market, population: row.population },
      utcDay(row.bucket.getTime()),
      lookups
    );
    const market = labels.market ?? row.market;
    const key = `${String(row.bucket.getTime())}\n${row.objective}\n${market}\n${row.population}`;
    const before = merged.get(key);
    merged.set(key, {
      bucket: row.bucket,
      objective: row.objective,
      market,
      population: row.population,
      good: (before?.good ?? 0) + row.good,
      total: (before?.total ?? 0) + row.total,
      merged: true,
    });
  }
  const buckets = [...new Set(rows.map((row) => row.bucket.getTime()))];
  await database.transaction(async (transaction) => {
    await transaction.delete(sloCountsDay).where(
      and(
        eq(sloCountsDay.merged, false),
        inArray(
          sloCountsDay.bucket,
          buckets.map((bucket) => new Date(bucket))
        )
      )
    );
    await transaction.insert(sloCountsDay).values([...merged.values()]);
  });
  return merged.size;
}

/** One bucket's figures without its key. */
type LoadFigures = Omit<
  typeof load15m.$inferSelect,
  "bucket" | "market" | "updatedAt"
>;

/**
 * Two buckets' figures as one: counts add, and a busiest minute is the busier of the two. Turns
 * in flight add across markets, so the cell's figure can read high (a stated limit).
 */
function addLoad(a: LoadFigures, b: LoadFigures): LoadFigures {
  return {
    activeEvents: a.activeEvents + b.activeEvents,
    modelCalls: a.modelCalls + b.modelCalls,
    tasksStarted: a.tasksStarted + b.tasksStarted,
    browsersOpened: a.browsersOpened + b.browsersOpened,
    busiestMinuteTurns: Math.max(a.busiestMinuteTurns, b.busiestMinuteTurns),
    maxTurnsInFlight: a.maxTurnsInFlight + b.maxTurnsInFlight,
    maxBrowsersOpen: Math.max(a.maxBrowsersOpen, b.maxBrowsersOpen),
  };
}

/**
 * Each finished UTC day's busiest 15 minutes (3.7), for the cell and per market, kept 25 months
 * where a market had 5 active accounts that day, and as `rest` where it did not. Busiest is the
 * most messages in, then the most turns in a minute.
 */
async function foldLoadDays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  now: number,
  lookups: MergeUpLookups
) {
  const today = floorTo.day(now);
  const [newest] = await database
    .select({
      day: sql<Date | null>`max(${loadDaily.day})`.mapWith(
        (value: Date | string | null) =>
          value === null ? null : new Date(value)
      ),
    })
    .from(loadDaily);
  const [oldest] = await database
    .select({
      bucket: sql<Date | null>`min(${load15m.bucket})`.mapWith(
        (value: Date | string | null) =>
          value === null ? null : new Date(value)
      ),
    })
    .from(load15m);
  const startFrom = newest?.day
    ? newest.day.getTime() + tierMs.day
    : oldest?.bucket
      ? floorTo.day(oldest.bucket.getTime())
      : today;
  let written = 0;
  for (let day = startFrom; day < today; day += tierMs.day) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One finished day at a time, in order.
    const buckets = await database
      .select()
      .from(load15m)
      .where(
        and(
          gte(load15m.bucket, new Date(day)),
          lt(load15m.bucket, new Date(day + tierMs.day))
        )
      );
    if (buckets.length === 0) continue;
    const dayName = utcDay(day);
    // Per bucket, per row of the day: the cell, and each market as it will be kept.
    const series = new Map<string, Map<number, LoadFigures>>();
    const addTo = (market: string, bucket: number, figures: LoadFigures) => {
      const byBucket = series.get(market) ?? new Map<number, LoadFigures>();
      const before = byBucket.get(bucket);
      byBucket.set(bucket, before ? addLoad(before, figures) : figures);
      series.set(market, byBucket);
    };
    for (const row of buckets) {
      const { bucket, market, updatedAt: _updatedAt, ...figures } = row;
      addTo("cell", bucket.getTime(), figures);
      if (market !== "cell") {
        const kept =
          mergedUpLabels({ market }, dayName, lookups).market ?? "rest";
        addTo(kept, bucket.getTime(), figures);
      }
    }
    const rows = [...series.entries()].flatMap(([market, byBucket]) => {
      const busiest = [...byBucket.entries()].toSorted(
        ([, a], [, b]) =>
          b.activeEvents - a.activeEvents ||
          b.busiestMinuteTurns - a.busiestMinuteTurns
      )[0];
      if (!busiest) return [];
      const [bucket, figures] = busiest;
      return [
        {
          day: new Date(day),
          busiestBucket: new Date(bucket),
          market,
          ...figures,
          merged: true,
          updatedAt: new Date(),
        },
      ];
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- One finished day at a time, in order.
    await database.transaction(async (transaction) => {
      await transaction
        .delete(loadDaily)
        .where(eq(loadDaily.day, new Date(day)));
      if (rows.length > 0) await transaction.insert(loadDaily).values(rows);
    });
    written += rows.length;
  }
  return written;
}

/** How many rows a delete returned. */
async function countOf(rows: Promise<readonly object[]>) {
  return (await rows).length;
}

export interface RollupPurge {
  readonly minuteRows: number;
  readonly hourRows: number;
  readonly dayRows: number;
  readonly loadRows: number;
  readonly clockedPoints: number;
}

/**
 * What the tiers' own times have ended, each recorded as a horizon so a rollup never recomputes
 * from a tier that is no longer whole. The legal counters' hourly rows keep their 5 years.
 */
export async function purgeRollups<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  nowMs: number
): Promise<RollupPurge> {
  const minuteCutoff = new Date(
    floorTo.hour(telemetryCutoff("minuteRollups", nowMs))
  );
  const hourCutoff = new Date(
    floorTo.day(telemetryCutoff("hourRollups", nowMs))
  );
  const dayCutoff = new Date(telemetryCutoff("metricRollups", nowMs));
  const loadCutoff = new Date(telemetryCutoff("loadBuckets", nowMs));
  const clockedCutoff = new Date(
    floorTo.hour(telemetryCutoff("clockedPoints", nowMs))
  );

  const minuteRows =
    (await countOf(
      database
        .delete(metricRollupsMinute)
        .where(lt(metricRollupsMinute.bucket, minuteCutoff))
        .returning({ name: metricRollupsMinute.name })
    )) +
    (await countOf(
      database
        .delete(spanRollupsMinute)
        .where(lt(spanRollupsMinute.bucket, minuteCutoff))
        .returning({ name: spanRollupsMinute.name })
    )) +
    (await countOf(
      database
        .delete(sloCountsMinute)
        .where(lt(sloCountsMinute.bucket, minuteCutoff))
        .returning({ name: sloCountsMinute.objective })
    ));
  await recordPurgeHorizon(database, "minutes", minuteCutoff);

  const legal = [...legalCounters];
  const hourRows =
    (await countOf(
      database
        .delete(telemetryRollups)
        .where(
          and(
            lt(telemetryRollups.hour, hourCutoff),
            sql`${telemetryRollups.name} NOT IN (${sql.join(
              legal.map((name) => sql`${name}`),
              sql`, `
            )})`
          )
        )
        .returning({ name: telemetryRollups.name })
    )) +
    (await countOf(
      database
        .delete(spanRollupsHour)
        .where(lt(spanRollupsHour.bucket, hourCutoff))
        .returning({ name: spanRollupsHour.name })
    )) +
    (await countOf(
      database
        .delete(sloCountsHour)
        .where(lt(sloCountsHour.bucket, hourCutoff))
        .returning({ name: sloCountsHour.objective })
    ));
  await recordPurgeHorizon(database, "hours", hourCutoff);

  const dayRows =
    (await countOf(
      database
        .delete(metricRollupsDay)
        .where(lt(metricRollupsDay.bucket, dayCutoff))
        .returning({ name: metricRollupsDay.name })
    )) +
    (await countOf(
      database
        .delete(spanRollupsDay)
        .where(lt(spanRollupsDay.bucket, dayCutoff))
        .returning({ name: spanRollupsDay.name })
    )) +
    (await countOf(
      database
        .delete(sloCountsDay)
        .where(lt(sloCountsDay.bucket, dayCutoff))
        .returning({ name: sloCountsDay.objective })
    )) +
    (await countOf(
      database
        .delete(loadDaily)
        .where(lt(loadDaily.day, dayCutoff))
        .returning({ name: loadDaily.market })
    ));
  const loadRows = await countOf(
    database
      .delete(load15m)
      .where(lt(load15m.bucket, loadCutoff))
      .returning({ name: load15m.market })
  );
  const clockedPoints = await countOf(
    database
      .delete(telemetryPoints)
      .where(and(lt(telemetryPoints.at, clockedCutoff), clockedNameFilter()))
      .returning({ id: telemetryPoints.id })
  );
  await recordPurgeHorizon(database, "clocked", clockedCutoff);
  return { minuteRows, hourRows, dayRows, loadRows, clockedPoints };
}

/** The clocked series, by the prefixes and names `isClockedMetric` knows. */
function clockedNameFilter(): SQL {
  return sql`(${telemetryPoints.name} LIKE 'resource.%' OR ${telemetryPoints.name} LIKE 'network.%'
    OR ${telemetryPoints.name} LIKE 'db.%' OR ${telemetryPoints.name} LIKE 'queue.%'
    OR ${telemetryPoints.name} LIKE 'host.%' OR ${telemetryPoints.name} LIKE 'load.%'
    OR ${telemetryPoints.name} IN ('browser.open', 'browser.memory_bytes', 'browser.kills'))`;
}

export interface DriftReport {
  /** Points the hour rows should hold against what they do hold, as a share. */
  readonly points: number | undefined;
  readonly spans: number | undefined;
  /** `cost.spend_micros` summed by the hour against the ledger's known micros, as a share. */
  readonly cost: number | undefined;
}

function driftOf(expected: number, found: number) {
  if (expected === 0 && found === 0) return 0;
  return Math.abs(found - expected) / Math.max(expected, 1);
}

/**
 * The nightly check that the rollups still add up (OV3; AL13 fires over 0.5%). It compares the
 * last whole day's raw points and spans with what the hour rows hold, and the hourly
 * `cost.spend_micros` rollup with the cost ledger it was emitted beside.
 */
export async function rollupDrift<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  nowMs: number
): Promise<DriftReport> {
  const to = new Date(floorTo.day(nowMs));
  const from = new Date(to.getTime() - tierMs.day);
  const legal = [...hourlyOnlyMetrics];
  const [rawPoints] = await database
    .select({ n: sql<number>`count(*)::bigint`.mapWith(Number) })
    .from(telemetryPoints)
    .where(
      and(
        gte(telemetryPoints.at, from),
        lt(telemetryPoints.at, to),
        sql`${telemetryPoints.name} NOT IN (${sql.join(
          legal.map((name) => sql`${name}`),
          sql`, `
        )})`
      )
    );
  const [rolledPoints] = await database
    .select({
      n: sql<number>`coalesce(sum(${telemetryRollups.count}), 0)::bigint`.mapWith(
        Number
      ),
    })
    .from(telemetryRollups)
    .where(
      and(
        gte(telemetryRollups.hour, from),
        lt(telemetryRollups.hour, to),
        sql`${telemetryRollups.name} NOT IN (${sql.join(
          legal.map((name) => sql`${name}`),
          sql`, `
        )})`
      )
    );
  const [rawSpans] = await database
    .select({ n: sql<number>`count(*)::bigint`.mapWith(Number) })
    .from(telemetrySpans)
    .where(
      and(gte(telemetrySpans.startedAt, from), lt(telemetrySpans.startedAt, to))
    );
  const [rolledSpans] = await database
    .select({
      n: sql<number>`coalesce(sum(${spanRollupsHour.count}), 0)::bigint`.mapWith(
        Number
      ),
    })
    .from(spanRollupsHour)
    .where(
      and(gte(spanRollupsHour.bucket, from), lt(spanRollupsHour.bucket, to))
    );
  const [spend] = await database
    .select({
      n: sql<number>`coalesce(sum(${telemetryRollups.sum}), 0)`.mapWith(Number),
    })
    .from(telemetryRollups)
    .where(
      and(
        eq(telemetryRollups.name, "cost.spend_micros"),
        gte(telemetryRollups.hour, from),
        lt(telemetryRollups.hour, to)
      )
    );
  const [ledger] = await database
    .select({
      n: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)`.mapWith(
        Number
      ),
    })
    .from(costLedger)
    .where(and(gte(costLedger.at, from), lt(costLedger.at, to)));
  const rawPointCount = rawPoints?.n ?? 0;
  const rawSpanCount = rawSpans?.n ?? 0;
  return {
    points:
      rawPointCount === 0 && (rolledPoints?.n ?? 0) === 0
        ? undefined
        : driftOf(rawPointCount, rolledPoints?.n ?? 0),
    spans:
      rawSpanCount === 0 && (rolledSpans?.n ?? 0) === 0
        ? undefined
        : driftOf(rawSpanCount, rolledSpans?.n ?? 0),
    cost:
      (ledger?.n ?? 0) === 0 && (spend?.n ?? 0) === 0
        ? undefined
        : driftOf(ledger?.n ?? 0, spend?.n ?? 0),
  };
}
