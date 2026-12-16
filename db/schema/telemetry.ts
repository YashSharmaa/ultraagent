/**
 * What the telemetry is folded into, so that numbers outlive the raw spans and points
 * (observability plan 3.2 to 3.7). Every row is an aggregate with nobody on it: names, codes
 * from closed lists, counts, sums and histograms. No identifier of a person or a trace reaches
 * any of these tables, and every text column holds a code, which the database checks itself.
 *
 * The tiers (OV3, OV20):
 * - minute rows, kept 3 days, made exactly once from raw rows by the `ingested_at` watermark;
 * - hour rows, kept 35 days, recomputed from minutes;
 * - day rows, kept 25 months, recomputed from hours, and merged upward past 35 days so that no
 *   row has fewer than 5 accounts behind its market and day.
 * The hourly metric rows are the existing `telemetry_rollups` in `audit.ts`.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { spanRollupDimensions } from "@core/telemetry/rollup";
import type { SpanRollupDimension } from "@core/telemetry/rollup";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** No space fits, so no sentence does. The same pattern as `audit.ts` and the sanitizer. */
function codeCheck(column: AnyPgColumn): SQL {
  return sql`(${column} IS NULL OR ${column} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')`;
}

/**
 * A base-2 exponential histogram (`core/telemetry/histogram.ts`), as four columns so it can be
 * merged in SQL or in code. The counts are a JSON array of whole numbers from `offset` up.
 */
function histogramColumns(prefix: string) {
  return {
    scale: integer(`${prefix}_scale`).default(3).notNull(),
    zero: bigint(`${prefix}_zero`, { mode: "number" }).default(0).notNull(),
    offset: integer(`${prefix}_offset`).default(0).notNull(),
    counts: jsonb(`${prefix}_counts`).$type<number[]>().default([]).notNull(),
  };
}

function metricRollupColumns(bucket: "minute" | "day") {
  const histogram = histogramColumns("h");
  return {
    bucket: instant(bucket).notNull(),
    name: text("name").notNull(),
    labelsKey: text("labels_key").notNull(),
    labels: jsonb("labels")
      .$type<Record<string, string>>()
      .default({})
      .notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
    sum: doublePrecision("sum").notNull(),
    min: doublePrecision("min").notNull(),
    max: doublePrecision("max").notNull(),
    hScale: histogram.scale,
    hZero: histogram.zero,
    hOffset: histogram.offset,
    hCounts: histogram.counts,
    updatedAt: instant("updated_at").defaultNow().notNull(),
  };
}

/** One minute of one metric on one set of labels. Kept 3 days. No legal or safety name. */
export const metricRollupsMinute = pgTable(
  "telemetry_rollups_minute",
  metricRollupColumns("minute"),
  (table) => [
    primaryKey({ columns: [table.bucket, table.name, table.labelsKey] }),
    index("telemetry_rollups_minute_name_idx").on(table.name, table.bucket),
    check("telemetry_rollups_minute_name_check", codeCheck(table.name)),
  ]
);

/**
 * One UTC day of one metric. Kept 25 months. Past 35 days `merged` is true: its labels have
 * been coarsened to a market with at least 5 active accounts that day, or `rest`.
 */
export const metricRollupsDay = pgTable(
  "telemetry_rollups_day",
  {
    ...metricRollupColumns("day"),
    merged: boolean("merged").default(false).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.bucket, table.name, table.labelsKey] }),
    index("telemetry_rollups_day_name_idx").on(table.name, table.bucket),
    check("telemetry_rollups_day_name_check", codeCheck(table.name)),
  ]
);

function spanRollupColumns(bucket: "minute" | "hour" | "day") {
  const duration = histogramColumns("d");
  const ttft = histogramColumns("t");
  return {
    bucket: instant(bucket).notNull(),
    name: text("name").notNull(),
    dimsKey: text("dims_key").notNull(),
    market: text("market"),
    population: text("population"),
    channel: text("channel"),
    port: text("port"),
    adapter: text("adapter"),
    model: text("model"),
    route: text("route"),
    stage: text("stage"),
    work: text("work"),
    toolName: text("tool_name"),
    family: text("family"),
    effectClass: text("effect_class"),
    outcome: text("outcome"),
    errorTag: text("error_tag"),
    finishReason: text("finish_reason"),
    cache: text("cache"),
    count: bigint("count", { mode: "number" }).notNull(),
    durationSum: doublePrecision("duration_sum").notNull(),
    durationMin: doublePrecision("duration_min").notNull(),
    durationMax: doublePrecision("duration_max").notNull(),
    dScale: duration.scale,
    dZero: duration.zero,
    dOffset: duration.offset,
    dCounts: duration.counts,
    /** How many of them said when the first token came. Its histogram is beside it. */
    ttftCount: bigint("ttft_count", { mode: "number" }).default(0).notNull(),
    tScale: ttft.scale,
    tZero: ttft.zero,
    tOffset: ttft.offset,
    tCounts: ttft.counts,
    inputTokens: bigint("input_tokens", { mode: "number" })
      .default(0)
      .notNull(),
    cachedTokens: bigint("cached_tokens", { mode: "number" })
      .default(0)
      .notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" })
      .default(0)
      .notNull(),
    reasoningTokens: bigint("reasoning_tokens", { mode: "number" })
      .default(0)
      .notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).default(0).notNull(),
    /** Calls nobody could price. Never folded into the micros as zero. */
    costUnknown: bigint("cost_unknown", { mode: "number" })
      .default(0)
      .notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  };
}

function spanRollupChecks(
  name: string,
  table: Record<
    SpanRollupDimension | "name" | "bucket" | "dimsKey",
    AnyPgColumn
  >
) {
  return [
    primaryKey({ columns: [table.bucket, table.name, table.dimsKey] }),
    index(`${name}_name_idx`).on(table.name, table.bucket),
    check(`${name}_name_check`, codeCheck(table.name)),
    ...spanRollupDimensions.map((dimension) =>
      check(`${name}_${dimension}_check`, codeCheck(table[dimension]))
    ),
  ];
}

/** One minute of spans of one name and one set of codes. Kept 3 days. */
export const spanRollupsMinute = pgTable(
  "span_rollups_minute",
  spanRollupColumns("minute"),
  (table) => spanRollupChecks("span_rollups_minute", table)
);

/** One hour, recomputed from minutes. Kept 35 days. */
export const spanRollupsHour = pgTable(
  "span_rollups_hour",
  spanRollupColumns("hour"),
  (table) => spanRollupChecks("span_rollups_hour", table)
);

/** One UTC day, recomputed from hours, merged upward past 35 days. Kept 25 months. */
export const spanRollupsDay = pgTable(
  "span_rollups_day",
  {
    ...spanRollupColumns("day"),
    merged: boolean("merged").default(false).notNull(),
  },
  (table) => spanRollupChecks("span_rollups_day", table)
);

function sloCountColumns(bucket: "minute" | "hour" | "day") {
  return {
    bucket: instant(bucket).notNull(),
    /** A target's id from `core/telemetry/slo.ts`. */
    objective: text("objective").notNull(),
    market: text("market").notNull(),
    population: text("population").notNull(),
    good: bigint("good", { mode: "number" }).notNull(),
    total: bigint("total", { mode: "number" }).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  };
}

function sloCountChecks(
  name: string,
  table: Record<
    "bucket" | "objective" | "market" | "population" | "good" | "total",
    AnyPgColumn
  >
) {
  return [
    primaryKey({
      columns: [table.bucket, table.objective, table.market, table.population],
    }),
    index(`${name}_objective_idx`).on(table.objective, table.bucket),
    check(`${name}_objective_check`, codeCheck(table.objective)),
    check(`${name}_market_check`, codeCheck(table.market)),
    check(`${name}_population_check`, codeCheck(table.population)),
    check(`${name}_good_check`, sql`${table.good} <= ${table.total}`),
  ];
}

/** Exact good and total per objective each minute, so a burn rate is a count and not a guess. */
export const sloCountsMinute = pgTable(
  "slo_counts_minute",
  sloCountColumns("minute"),
  (table) => sloCountChecks("slo_counts_minute", table)
);

export const sloCountsHour = pgTable(
  "slo_counts_hour",
  sloCountColumns("hour"),
  (table) => sloCountChecks("slo_counts_hour", table)
);

export const sloCountsDay = pgTable(
  "slo_counts_day",
  {
    ...sloCountColumns("day"),
    merged: boolean("merged").default(false).notNull(),
  },
  (table) => sloCountChecks("slo_counts_day", table)
);

/** The peak figures a load bucket keeps (3.7). Everyone counts here: founders' load is load. */
function loadColumns() {
  return {
    market: text("market").notNull(),
    /** Messages in, from `turn.inbound`. */
    activeEvents: integer("active_events").default(0).notNull(),
    /** Every model call on the cost ledger, traced or not. */
    modelCalls: integer("model_calls").default(0).notNull(),
    tasksStarted: integer("tasks_started").default(0).notNull(),
    browsersOpened: integer("browsers_opened").default(0).notNull(),
    /** The most turns that started in any one minute of the bucket. */
    busiestMinuteTurns: integer("busiest_minute_turns").default(0).notNull(),
    /** The highest the 15-second gauges reached. */
    maxTurnsInFlight: integer("max_turns_in_flight").default(0).notNull(),
    maxBrowsersOpen: integer("max_browsers_open").default(0).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  };
}

/** One market's 15 minutes, in UTC buckets, because zones sit at :30 and :45. Kept 35 days. */
export const load15m = pgTable(
  "load_15m",
  { bucket: instant("bucket").notNull(), ...loadColumns() },
  (table) => [
    primaryKey({ columns: [table.bucket, table.market] }),
    index("load_15m_bucket_idx").on(table.bucket),
    check("load_15m_market_check", codeCheck(table.market)),
  ]
);

/**
 * Each day's busiest 15 minutes, for the whole cell (`market` is `cell`) and per market where
 * that market had at least 5 active accounts that day (otherwise `rest`). Kept 25 months.
 */
export const loadDaily = pgTable(
  "load_daily",
  {
    day: instant("day").notNull(),
    busiestBucket: instant("busiest_bucket").notNull(),
    ...loadColumns(),
    merged: boolean("merged").default(false).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.day, table.market] }),
    check("load_daily_market_check", codeCheck(table.market)),
  ]
);

/**
 * How far each source has been rolled up: rows that arrived up to `watermark` are in the
 * minute rollups. A run starts a little before the last one ended, and recomputes whole
 * minutes, so a row whose insert committed late is still counted and nothing counts twice.
 */
export const rollupWatermarks = pgTable(
  "rollup_watermarks",
  {
    source: text("source").primaryKey(),
    watermark: instant("watermark").notNull(),
    /** How long the last run took, for the minute job's own speed. */
    lastRunMs: doublePrecision("last_run_ms"),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [check("rollup_watermarks_source_check", codeCheck(table.source))]
);

/**
 * One row per start of a service's replica (OV28). A process can't count its own death, so
 * the next start reads the last one: no clean stop means it crashed, and a last sample near
 * the heap's or the container's limit means it ran out of memory. Kept 35 days.
 */
export const serviceInstances = pgTable(
  "service_instances",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** agent, scheduler, web or browser. */
    serviceClass: text("service_class").notNull(),
    /** The replica's code, from its container's host name. Never a person. */
    instance: text("instance").notNull(),
    startedAt: instant("started_at").notNull(),
    lastSeenAt: instant("last_seen_at").notNull(),
    /** Set as the process hears it is to stop. Empty on a crash. */
    stoppedAt: instant("stopped_at"),
    /** The last sample's heap against its limit, and memory against the container's. */
    lastHeapRatio: doublePrecision("last_heap_ratio"),
    lastMemoryRatio: doublePrecision("last_memory_ratio"),
    /** What this start found the one before it to have been: crash, memory, clean or first. */
    previousEnd: text("previous_end").notNull(),
  },
  (table) => [
    index("service_instances_replica_idx").on(
      table.serviceClass,
      table.instance,
      table.startedAt
    ),
    index("service_instances_started_idx").on(table.startedAt),
    check("service_instances_class_check", codeCheck(table.serviceClass)),
    check("service_instances_instance_check", codeCheck(table.instance)),
    check(
      "service_instances_previous_end_check",
      sql`${table.previousEnd} IN ('crash', 'memory', 'clean', 'first')`
    ),
  ]
);
