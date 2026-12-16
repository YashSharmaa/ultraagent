/**
 * The workflow queue's deliveries a process is running, held where the database can see whether
 * that process is still alive, and the jobs of a process that is not (decisions OPH38, OPH39).
 *
 * graphile-worker marks a job taken with its worker's name and a time, and world-postgres renews
 * that time while the delivery runs (every 7.5 s at the 30 s window compose sets). A job whose
 * time stops moving is released by the world's own sweep only once the stale window has passed,
 * so a process killed with SIGKILL, or one that exits before its queue let go, leaves a parked
 * session's run locked for 30 to 45 s, and the person's next message waits on it (C4).
 *
 * So each process holds a shared advisory lock, on a connection of its own, for every message
 * it is delivering, keyed by the message's id. Postgres drops a session's locks the moment its
 * connection ends, which is the one proof that a holder is gone that does not wait on a clock.
 * A job is released early only with that proof and a time that has also stopped moving for longer
 * than any renewal takes (`deadAfterSeconds`), so a holder on code from before this change, which
 * holds no lock but still renews, is never released under, and one whose loop is blocked keeps its
 * lock. Anything else waits for the world's own sweep, as before.
 *
 * Reads ids and times only. A job's payload is read for its `messageId` alone, inside the query,
 * and nothing it carries leaves the database (D7).
 */
import { sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Client } from "pg";
import { z } from "zod";
import type { AuditDatabase } from "./audit/ledger";

/** The advisory lock space of a delivery's hold: "WKFD", as one 32-bit key. */
export const holdSpace = 0x57_4b_46_44;

/**
 * world-postgres 5.3.0 renews a running delivery's lock every `min(10 s, stale window / 4)`, so a
 * time that has stood still for longer than this belongs to no renewing holder.
 */
export const deadAfterSeconds = 12;

/**
 * The world's own tasks: world-postgres 5.3.0's names with no job prefix and no deployment id,
 * which is what compose runs. A world named otherwise is left to its own sweep.
 */
const worldTasks = ["workflow_flows", "workflow_flows_executor"];

const takeHold = "SELECT pg_advisory_lock_shared($1::int4, hashtext($2::text))";
const dropHold =
  "SELECT pg_advisory_unlock_shared($1::int4, hashtext($2::text))";

/**
 * This process's holds, on one connection that only ever takes and drops them. Each call settles
 * one message in order, so the connection holds exactly what is being delivered here, each once.
 * A lost connection is opened again on the next call, and takes again every hold still running,
 * since its locks went with the old one. It never throws: a hold it could not take leaves that
 * delivery to the time check, then the world's own sweep, as before.
 */
export function deliveryHolds(connectionString: string) {
  /** What is being delivered here, and how many deliveries of each message are running. */
  const running = new Map<string, number>();
  /** The connection, and the messages it holds (a shared lock taken twice needs two drops). */
  type Session = Promise<
    { readonly client: Client; readonly holding: Set<string> } | undefined
  >;
  let session: Session | undefined;
  let queued: Promise<void> = Promise.resolve();
  let closed = false;

  const open = () => {
    if (session) return session;
    const opening: Session = (async () => {
      const client = new Client({
        connectionString,
        application_name: "workflow-holds",
      });
      client.on("error", () => {
        if (session === opening) session = undefined;
      });
      const holding = new Set<string>();
      try {
        await client.connect();
        // A new connection holds nothing: everything still running is taken again first.
        /* oxlint-disable eslint/no-await-in-loop -- One connection, in order. */
        for (const messageId of running.keys()) {
          await client.query(takeHold, [holdSpace, messageId]);
          holding.add(messageId);
        }
        /* oxlint-enable eslint/no-await-in-loop */
      } catch (cause) {
        await client.end().catch(() => undefined);
        throw cause;
      }
      return { client, holding };
    })().catch(() => {
      if (session === opening) session = undefined;
      return undefined;
    });
    session = opening;
    return opening;
  };

  /** Takes or drops one message's hold, so that the connection's holds match what runs here. */
  const settle = async (messageId: string) => {
    if (closed) return;
    const opened = await open();
    if (!opened) return;
    const { client, holding } = opened;
    const wanted = running.has(messageId);
    if (wanted === holding.has(messageId)) return;
    try {
      await client.query(wanted ? takeHold : dropHold, [holdSpace, messageId]);
      if (wanted) holding.add(messageId);
      else holding.delete(messageId);
    } catch {
      // Its locks are gone with it, or soon will be. A new connection takes again everything
      // still running, this message among them if it is wanted.
      if ((await session) === opened) session = undefined;
      await client.end().catch(() => undefined);
      if (wanted) await open();
    }
  };
  const inOrder = (messageId: string) => {
    queued = queued.then(() => settle(messageId));
    return queued;
  };

  return {
    /** Holds `messageId` while its delivery runs. Resolves once the database has it. */
    hold(messageId: string) {
      running.set(messageId, (running.get(messageId) ?? 0) + 1);
      return inOrder(messageId);
    },
    /** That delivery has returned. */
    letGo(messageId: string) {
      const count = (running.get(messageId) ?? 0) - 1;
      if (count > 0) running.set(messageId, count);
      else running.delete(messageId);
      return inOrder(messageId);
    },
    /** The process is stopping: its connection closes, and every hold with it. */
    async close() {
      await queued;
      closed = true;
      const opened = await session;
      session = undefined;
      await opened?.client.end().catch(() => undefined);
    },
  };
}

export type DeliveryHolds = ReturnType<typeof deliveryHolds>;

const releasedRows = z.object({ rows: z.array(z.object({ id: z.string() })) });

/**
 * Releases the world's jobs whose holder is gone, for redelivery, exactly as the world's own sweep
 * does (`run_at` no earlier than now, the job's queue unlocked with it), and returns their ids.
 * Gone means taken, its time not renewed for `deadAfterSeconds`, and no session anywhere holding
 * its message. `SKIP LOCKED` lets this race the world's renewal and sweep on a row safely in
 * either order. A database with no queue in it has nothing to release.
 */
export async function releaseJobsOfGoneHolders<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const result = await database.execute(sql`
    WITH gone AS (
      SELECT jobs.id, jobs.job_queue_id, jobs.locked_by
      FROM graphile_worker._private_jobs AS jobs
      JOIN graphile_worker._private_tasks AS tasks ON tasks.id = jobs.task_id
      WHERE jobs.locked_at IS NOT NULL
        AND jobs.locked_at < now() - make_interval(secs => ${deadAfterSeconds})
        AND tasks.identifier IN (${sql.join(
          worldTasks.map((task) => sql`${task}`),
          sql`, `
        )})
        AND jobs.payload->>'messageId' IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM pg_locks AS held
          WHERE held.locktype = 'advisory'
            AND held.granted
            AND held.classid = ${holdSpace}::bigint::oid
            AND held.objsubid = 2
            AND held.objid =
              ((hashtext(jobs.payload->>'messageId')::bigint + 4294967296) % 4294967296)::oid
        )
      FOR UPDATE OF jobs SKIP LOCKED
    ), released AS (
      UPDATE graphile_worker._private_jobs AS jobs
      SET locked_at = NULL, locked_by = NULL, run_at = greatest(jobs.run_at, now())
      FROM gone
      WHERE jobs.id = gone.id
      RETURNING jobs.id
    ), released_queues AS (
      UPDATE graphile_worker._private_job_queues AS job_queues
      SET locked_at = NULL, locked_by = NULL
      FROM gone
      WHERE job_queues.id = gone.job_queue_id
        AND job_queues.locked_by = gone.locked_by
    )
    SELECT id::text AS id FROM released
  `);
  return releasedRows.parse(result).rows.map((row) => row.id);
}

/** Whether this database has the world's queue in it. */
export async function hasWorldQueue<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const result = z
    .object({ rows: z.array(z.object({ name: z.string().nullable() })) })
    .parse(
      await database.execute(
        sql`SELECT to_regclass('graphile_worker._private_jobs')::text AS name`
      )
    );
  return Boolean(result.rows[0]?.name);
}
