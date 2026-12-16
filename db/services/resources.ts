/**
 * What the scheduler reads about the database, the queue and the load, and the boot row each
 * replica writes (observability plan 3.6, 3.7; OV28). Every read names its columns. It never
 * reads `pg_stat_activity`'s `query`, and never a job's `payload`, `last_error` or anything a
 * workflow carries, because those hold what people said (D7); `tests/telemetry/resources.test.ts`
 * reads this file's source to hold it to that.
 */
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  notInArray,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { TaskStatus } from "@core/orchestration/task";
import { conversationTurns } from "../schema/messaging";
import { backgroundTasks } from "../schema/tasks";
import { serviceInstances } from "../schema/telemetry";
import type { AuditDatabase } from "./audit/ledger";

function rowsOf<TRow>(row: z.ZodType<TRow>) {
  return z.object({ rows: z.array(row) });
}

/**
 * Which class a table's bytes count under (3.6). Prefixes, so a new table lands in a class
 * without a change here, and anything unmatched is `other`.
 */
const tableClasses: readonly (readonly [string, string])[] = [
  ["audit_", "ledger"],
  ["telemetry_", "telemetry"],
  ["span_rollups_", "telemetry"],
  ["slo_counts_", "telemetry"],
  ["load_", "telemetry"],
  ["rollup_watermarks", "telemetry"],
  ["service_instances", "telemetry"],
  ["delivered_messages", "telemetry"],
  ["message_sources", "telemetry"],
  ["cost_", "cost"],
  ["fixed_costs", "cost"],
  ["vendor_invoices", "cost"],
  ["usage_", "usage"],
  ["kpi_", "usage"],
  ["cohort_", "usage"],
  ["turn_cost_", "usage"],
  ["conversation", "messages"],
  ["memory_", "messages"],
];

export function tableClassOf(schema: string, table: string) {
  if (schema === "workflow" || schema === "graphile_worker") return "workflow";
  return (
    tableClasses.find(([prefix]) => table.startsWith(prefix))?.[1] ?? "other"
  );
}

export interface DatabaseReading {
  /** Bytes by table class, indexes and toast included. */
  readonly bytes: Readonly<Record<string, number>>;
  readonly totalBytes: number;
  /** Connections to this database by state: active, idle and so on. */
  readonly connections: Readonly<Record<string, number>>;
  /** Blocks found in shared buffers over all blocks read, since the counters began. */
  readonly cacheHitRatio: number | undefined;
  /** Deadlocks since the counters began. A counter: the sampler writes its change. */
  readonly deadlocks: number;
}

/** Sizes, connections, cache hits and deadlocks, from the statistics views' counting columns. */
export async function readDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>): Promise<DatabaseReading> {
  const sizes = rowsOf(
    z.object({
      schema: z.string(),
      table: z.string(),
      bytes: z.coerce.number(),
    })
  ).parse(
    await database.execute(sql`
      SELECT n.nspname AS "schema", c.relname AS "table",
             pg_total_relation_size(c.oid) AS bytes
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
    `)
  ).rows;
  const bytes: Record<string, number> = {};
  for (const row of sizes) {
    const kind = tableClassOf(row.schema, row.table);
    bytes[kind] = (bytes[kind] ?? 0) + row.bytes;
  }
  const [total] = rowsOf(z.object({ bytes: z.coerce.number() })).parse(
    await database.execute(
      sql`SELECT pg_database_size(current_database()) AS bytes`
    )
  ).rows;
  const states = rowsOf(
    z.object({ state: z.string().nullable(), n: z.coerce.number() })
  ).parse(
    await database.execute(sql`
      SELECT state, count(*) AS n FROM pg_stat_activity
      WHERE datname = current_database() GROUP BY state
    `)
  ).rows;
  const connections: Record<string, number> = {};
  for (const row of states) {
    const state = (row.state ?? "unknown").replaceAll(/[^a-z]+/gu, "_");
    connections[state] = (connections[state] ?? 0) + row.n;
  }
  const [stats] = rowsOf(
    z.object({
      hit: z.coerce.number().nullable(),
      read: z.coerce.number().nullable(),
      deadlocks: z.coerce.number().nullable(),
    })
  ).parse(
    await database.execute(sql`
      SELECT blks_hit AS hit, blks_read AS "read", deadlocks
      FROM pg_stat_database WHERE datname = current_database()
    `)
  ).rows;
  const hit = stats?.hit ?? 0;
  const read = stats?.read ?? 0;
  return {
    bytes,
    totalBytes: total?.bytes ?? 0,
    connections,
    cacheHitRatio: hit + read === 0 ? undefined : hit / (hit + read),
    deadlocks: stats?.deadlocks ?? 0,
  };
}

export interface QueueReading {
  /** Jobs that may run now and are not running. */
  readonly due: number;
  /** How long the oldest of those has waited, in seconds. 0 with none. */
  readonly oldestSeconds: number;
}

/**
 * The workflow world's queue (`@workflow/world-postgres` 5.1.1 on graphile-worker 0.16, HX13): a
 * count and the oldest due time, from `run_at` and `is_available` only. A database with no
 * world in it, as a test's may be, has no queue to read.
 */
export async function readQueue<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>): Promise<QueueReading | undefined> {
  const [table] = rowsOf(z.object({ name: z.string().nullable() })).parse(
    await database.execute(
      sql`SELECT to_regclass('graphile_worker._private_jobs')::text AS name`
    )
  ).rows;
  if (!table?.name) return undefined;
  const [row] = rowsOf(
    z.object({
      due: z.coerce.number(),
      oldest: z.coerce.number().nullable(),
    })
  ).parse(
    await database.execute(sql`
      SELECT count(*) AS due,
             extract(epoch FROM now() - min(run_at)) AS oldest
      FROM graphile_worker._private_jobs
      WHERE is_available AND run_at <= now()
    `)
  ).rows;
  return {
    due: row?.due ?? 0,
    oldestSeconds: Math.max(0, row?.oldest ?? 0),
  };
}

/** A turn not settled after this long is stuck, not in flight, and the sweep's to recover. */
const inFlightWindowMs = 15 * 60_000;

export interface LoadReading {
  /** Turns claimed and not yet settled, by market. */
  readonly turnsInFlight: Readonly<Record<string, number>>;
  /** Jobs running, by market and kind. */
  readonly tasksRunning: readonly {
    readonly market: string;
    readonly kind: string;
    readonly running: number;
  }[];
}

/** A job doing work now: running, or with the judge. Queued and waiting jobs hold no CPU. */
const runningStatuses: TaskStatus[] = ["running", "judging"];

/** How much is happening at once (3.7): counts by market and kind, and nothing about whose. */
export async function readLoad<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number): Promise<LoadReading> {
  const [turns, tasks] = await Promise.all([
    database
      .select({
        market: conversationTurns.market,
        n: sql<number>`count(*)::int`,
      })
      .from(conversationTurns)
      .where(
        and(
          isNull(conversationTurns.outcome),
          gte(conversationTurns.createdAt, new Date(now - inFlightWindowMs))
        )
      )
      .groupBy(conversationTurns.market),
    database
      .select({
        market: backgroundTasks.market,
        kind: backgroundTasks.kind,
        running: sql<number>`count(*)::int`,
      })
      .from(backgroundTasks)
      .where(inArray(backgroundTasks.status, runningStatuses))
      .groupBy(backgroundTasks.market, backgroundTasks.kind),
  ]);
  return {
    turnsInFlight: Object.fromEntries(turns.map((row) => [row.market, row.n])),
    tasksRunning: tasks,
  };
}

/** How the replica's previous run ended, read when the next one starts. */
export type PreviousEnd = "crash" | "memory" | "clean" | "first";

/** A last sample this close to the heap's limit or the container's means memory ended it. */
const memoryEndRatio = 0.9;

/**
 * A replica starting: the row for this run, and what the run before it on the same replica
 * came to. No clean stop means it crashed; a last sample near a limit means it ran out of
 * memory, which is V8 ending its own heap rather than the kernel's kill (OV28).
 */
export async function recordBoot<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly serviceClass: string;
    readonly instance: string;
    readonly at: Date;
  }
): Promise<{ readonly id: string; readonly previousEnd: PreviousEnd }> {
  return database.transaction(async (transaction) => {
    const [previous] = await transaction
      .select({
        stoppedAt: serviceInstances.stoppedAt,
        lastHeapRatio: serviceInstances.lastHeapRatio,
        lastMemoryRatio: serviceInstances.lastMemoryRatio,
      })
      .from(serviceInstances)
      .where(
        and(
          eq(serviceInstances.serviceClass, input.serviceClass),
          eq(serviceInstances.instance, input.instance)
        )
      )
      .orderBy(desc(serviceInstances.startedAt))
      .limit(1);
    const previousEnd: PreviousEnd = !previous
      ? "first"
      : previous.stoppedAt
        ? "clean"
        : Math.max(
              previous.lastHeapRatio ?? 0,
              previous.lastMemoryRatio ?? 0
            ) >= memoryEndRatio
          ? "memory"
          : "crash";
    const [row] = await transaction
      .insert(serviceInstances)
      .values({
        serviceClass: input.serviceClass,
        instance: input.instance,
        startedAt: input.at,
        lastSeenAt: input.at,
        previousEnd,
      })
      .returning({ id: serviceInstances.id });
    if (!row) throw new Error("The boot row was not written.");
    return { id: row.id, previousEnd };
  });
}

/** Once a minute: still here, and how near its limits the last sample was. */
export async function noteAlive<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  id: string,
  input: {
    readonly at: Date;
    readonly heapRatio: number | undefined;
    readonly memoryRatio: number | undefined;
  }
) {
  await database
    .update(serviceInstances)
    .set({
      lastSeenAt: input.at,
      lastHeapRatio: input.heapRatio,
      lastMemoryRatio: input.memoryRatio,
    })
    .where(eq(serviceInstances.id, id));
}

/**
 * Starts that followed a kill the kernel made for memory, seen on the service's slice (RLY42):
 * the container's own counter died with it and its last look may have been low, so the start read
 * it as a crash. The earliest `count` starts of this class since `since` that read a crash or a
 * memory end, and that no earlier kill has claimed (`claimed`), are matched to the kills, and a
 * crash among them becomes a memory end. The ids matched; none while the restarted replica has yet
 * to write its row.
 */
export async function markMemoryEnds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly serviceClass: string;
    readonly since: Date;
    readonly count: number;
    /** Starts an earlier kill was matched to: two kills never take one start. */
    readonly claimed?: readonly string[] | undefined;
  }
): Promise<readonly string[]> {
  if (input.count <= 0) return [];
  const starts = await database
    .select({
      id: serviceInstances.id,
      previousEnd: serviceInstances.previousEnd,
    })
    .from(serviceInstances)
    .where(
      and(
        eq(serviceInstances.serviceClass, input.serviceClass),
        gte(serviceInstances.startedAt, input.since),
        inArray(serviceInstances.previousEnd, ["crash", "memory"]),
        input.claimed && input.claimed.length > 0
          ? notInArray(serviceInstances.id, [...input.claimed])
          : undefined
      )
    )
    .orderBy(asc(serviceInstances.startedAt))
    .limit(input.count);
  const crashes = starts
    .filter((start) => start.previousEnd === "crash")
    .map((start) => start.id);
  if (crashes.length > 0) {
    await database
      .update(serviceInstances)
      .set({ previousEnd: "memory" })
      .where(inArray(serviceInstances.id, crashes));
  }
  return starts.map((start) => start.id);
}

/** The process heard it is to stop. Its next start reads this as a clean stop. */
export async function noteStopped<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, at: Date) {
  await database
    .update(serviceInstances)
    .set({ stoppedAt: at })
    .where(
      and(eq(serviceInstances.id, id), isNull(serviceInstances.stoppedAt))
    );
}

/** Starts after a crash or a memory end, by class, since a moment: what AL10 counts. */
export async function crashesSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, since: Date) {
  return database
    .select({
      serviceClass: serviceInstances.serviceClass,
      previousEnd: serviceInstances.previousEnd,
      n: sql<number>`count(*)::int`,
    })
    .from(serviceInstances)
    .where(
      and(
        gte(serviceInstances.startedAt, since),
        inArray(serviceInstances.previousEnd, ["crash", "memory"])
      )
    )
    .groupBy(serviceInstances.serviceClass, serviceInstances.previousEnd);
}

/** Boot rows past their 35 days. */
export async function purgeServiceInstances<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, before: Date) {
  const gone = await database
    .delete(serviceInstances)
    .where(lt(serviceInstances.startedAt, before))
    .returning({ id: serviceInstances.id });
  return gone.length;
}
