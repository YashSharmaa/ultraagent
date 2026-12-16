/**
 * The deployment's own timers saying they ran, which `pnpm ctl doctor --production` reads. It
 * takes its database handle, as the other operator services do.
 */
import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { scheduleRuns } from "../schema/schedules";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema>;

/** Every deletion's second pass, noted each time it finishes, by the schedule or the route. */
export const lateRowsHeartbeat = "erasure-late-rows";

export async function noteScheduleRun<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, name: string, now: Date) {
  await database
    .insert(scheduleRuns)
    .values({ name, lastRunAt: now })
    .onConflictDoUpdate({
      target: scheduleRuns.name,
      set: { lastRunAt: sql`greatest(${scheduleRuns.lastRunAt}, ${now})` },
    });
}
