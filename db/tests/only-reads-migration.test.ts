/**
 * Migration 0074 (RV-2, ruling R6) on a database planted as v0.24.1 left it: schedules of every
 * state and age, a plain reminder beside routines, NULLs where an older release wrote none, and
 * runs under way. The column comes in false on every one of them and nothing else moves, so a
 * routine kept before this runs exactly as today. Then the service on that same database: only a
 * routine made as one that only looks things up is marked, and a run reads its mark with its step.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { seedPrompts } from "@tests/helpers/prompts";
import * as Database from "@db";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import * as schema from "../schema";

const client = new PGlite();

afterAll(async () => {
  await client.close();
});

/** The migrations folder as it stood up to a migration, before it or with it. */
function migrationsUpTo(tag: string, options: { readonly with: boolean }) {
  const folder = mkdtempSync(join(tmpdir(), `${tag}-`));
  cpSync("db/migrations", folder, { recursive: true });
  const journalFile = join(folder, "meta", "_journal.json");
  const journal = z
    .looseObject({ entries: z.array(z.looseObject({ tag: z.string() })) })
    .parse(JSON.parse(readFileSync(journalFile, "utf8")));
  const at = journal.entries.findIndex((entry) => entry.tag === tag);
  if (at === -1) throw new Error(`${tag} is not in the journal.`);
  writeFileSync(
    journalFile,
    JSON.stringify({
      ...journal,
      entries: journal.entries.slice(0, options.with ? at + 1 : at),
    })
  );
  return folder;
}

const ids = {
  activeRoutine: "00000000-0000-4000-8000-0000000000a1",
  pausedRoutine: "00000000-0000-4000-8000-0000000000a2",
  doneReminder: "00000000-0000-4000-8000-0000000000a3",
  deletedRoutine: "00000000-0000-4000-8000-0000000000a4",
  plainReminder: "00000000-0000-4000-8000-0000000000a5",
  runningRun: "00000000-0000-4000-8000-0000000000b1",
  doneRun: "00000000-0000-4000-8000-0000000000b2",
  lease: "00000000-0000-4000-8000-0000000000c1",
};

/** A schedule as v0.24.1 wrote one: the columns it had, some of them NULL. */
const job = (values: {
  readonly id: string;
  readonly status: string;
  readonly say: string | null;
  readonly market: string | null;
  readonly createdAt: string;
  readonly nextRunAt: string | null;
  readonly state: string | null;
  readonly stateTainted: boolean;
  readonly lastError: string | null;
}) =>
  `INSERT INTO "scheduled_agent_jobs" ("id", "workspace_id", "created_by_user_id", "prompt", "market", "conversation_channel", "conversation_id", "say", "timing", "time_named", "missed_run_policy", "status", "next_run_at", "state", "state_tainted", "last_error", "created_at", "updated_at") VALUES ('${values.id}', 'workspace:planted', 'planted-person', 'Check the USD to INR rate', ${values.market === null ? "NULL" : `'${values.market}'`}, 'telegram', 'conversation-planted', ${values.say === null ? "NULL" : `'${values.say}'`}, '{"kind":"interval","everyMinutes":60,"anchoredAt":"2026-01-01T09:00:00.000Z"}', false, 'run_latest', '${values.status}', ${values.nextRunAt === null ? "NULL" : `'${values.nextRunAt}'`}, ${values.state === null ? "NULL" : `'${values.state}'`}, ${String(values.stateTainted)}, ${values.lastError === null ? "NULL" : `'${values.lastError}'`}, '${values.createdAt}', '${values.createdAt}');`;

const run = (
  id: string,
  status: string,
  lease: string | null,
  scheduledFor: string
) =>
  `INSERT INTO "scheduled_agent_runs" ("id", "job_id", "scheduled_for", "status", "lease_token", "lease_expires_at", "started_at", "created_at", "updated_at") VALUES ('${id}', '${ids.activeRoutine}', '${scheduledFor}', '${status}', ${lease === null ? "NULL" : `'${lease}'`}, ${lease === null ? "NULL" : "'2099-01-01T00:00:00Z'"}, '2026-11-19T09:00:01Z', '2026-11-19T09:00:00Z', '2026-11-19T09:00:00Z');`;

/**
 * Every row of a table as Postgres's own JSON of it, without the column 0074 adds, ordered by id:
 * the same text before and after means no other column of any row moved.
 */
async function rowsOf(table: string) {
  const { rows } = await client.query<{ readonly rest: string }>(
    `SELECT (to_jsonb(t) - 'only_reads')::text AS "rest" FROM "${table}" t ORDER BY "id"`
  );
  return rows.map(({ rest }) => rest);
}

/** What 0074 left in the new column, by row, ordered by id. */
async function marksOf() {
  const { rows } = await client.query<{ readonly only_reads: boolean }>(
    `SELECT "only_reads" FROM "scheduled_agent_jobs" ORDER BY "id"`
  );
  return rows.map(({ only_reads: marked }) => marked);
}

describe("migration 0074 on a database v0.24.1 left (RV-2)", () => {
  it("adds only_reads false to every schedule kept, and changes nothing else", async () => {
    const database = drizzle(client);
    await migrate(database, {
      migrationsFolder: migrationsUpTo("0074_only_reads_routines", {
        with: false,
      }),
    });
    await client.exec("SET session_replication_role = replica;");
    await client.exec(
      [
        job({
          id: ids.activeRoutine,
          status: "active",
          say: null,
          market: "in",
          createdAt: "2026-01-01T00:00:00Z",
          nextRunAt: "2026-11-21T09:00:00Z",
          state: "last rate 83.2",
          stateTainted: true,
          lastError: null,
        }),
        job({
          id: ids.pausedRoutine,
          status: "paused",
          say: null,
          market: null,
          createdAt: "2025-03-01T00:00:00Z",
          nextRunAt: null,
          state: null,
          stateTainted: false,
          lastError: "timeout",
        }),
        job({
          id: ids.doneReminder,
          status: "completed",
          say: "Call mom",
          market: "us",
          createdAt: "2025-06-01T00:00:00Z",
          nextRunAt: null,
          state: null,
          stateTainted: false,
          lastError: null,
        }),
        job({
          id: ids.deletedRoutine,
          status: "deleted",
          say: null,
          market: "in",
          createdAt: "2026-11-19T00:00:00Z",
          nextRunAt: null,
          state: null,
          stateTainted: false,
          lastError: null,
        }),
        job({
          id: ids.plainReminder,
          status: "active",
          say: "Stretch",
          market: "in",
          createdAt: "2026-11-20T00:00:00Z",
          nextRunAt: "2026-11-20T12:00:00Z",
          state: null,
          stateTainted: false,
          lastError: null,
        }),
        run(ids.runningRun, "running", ids.lease, "2026-11-20T09:00:00Z"),
        run(ids.doneRun, "completed", null, "2026-11-19T09:00:00Z"),
      ].join("\n")
    );
    await client.exec("SET session_replication_role = DEFAULT;");
    const jobsBefore = await rowsOf("scheduled_agent_jobs");
    const runsBefore = await rowsOf("scheduled_agent_runs");
    expect(jobsBefore).toHaveLength(5);

    await migrate(database, {
      migrationsFolder: migrationsUpTo("0074_only_reads_routines", {
        with: true,
      }),
    });

    const jobsAfter = await rowsOf("scheduled_agent_jobs");
    // What the first run does to the rows already kept: 5 schedules, each read false, none true,
    // and every other column of every row as it was; the runs untouched.
    expect(await marksOf()).toEqual([false, false, false, false, false]);
    expect(jobsAfter).toEqual(jobsBefore);
    expect(await rowsOf("scheduled_agent_runs")).toEqual(runsBefore);
    const { rows } = await client.query<{ marked: number }>(
      `SELECT count(*)::int AS marked FROM "scheduled_agent_jobs" WHERE "only_reads"`
    );
    expect(rows).toEqual([{ marked: 0 }]);
  }, 120_000);

  it("then marks only a routine made as one that only looks things up, and a run reads its mark with its step", async () => {
    // The rest of the tree's migrations first, so the service meets the schema it is written for.
    // Each routine kept before 0087 stays the person's own: no app handed any of them over.
    await migrate(drizzle(client), { migrationsFolder: "db/migrations" });
    const { rows: fromApp } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "scheduled_agent_jobs" WHERE "from_app" IS NOT NULL`
    );
    expect(fromApp).toEqual([{ n: 0 }]);
    const pglite = drizzle(client, { schema });
    // SAFETY: PGlite implements the query-builder surface this service uses; only the driver changes.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real service on real SQL.
    vi.spyOn(Database, "db", "get").mockReturnValue(pglite as never);
    const jobs = await import("@db/services/scheduled-agent-jobs");
    // The planted person's membership is not planted, so its key is not checked here.
    await client.exec("SET session_replication_role = replica;");
    const scope = {
      userId: "planted-person",
      workspaceId: "workspace:planted",
    };
    const base = {
      conversationChannel: "telegram" as const,
      conversationId: "conversation-planted",
      missedRunPolicy: "run_latest" as const,
      // Their words, worded from the deployed seeds (registry batch 7b, PRG238).
      prompt: {
        framed: framedFromPerson(
          "Check the USD to INR rate and tell them if it moved"
        ),
      },
      prompts: seedPrompts,
      timing: {
        kind: "interval" as const,
        everyMinutes: 60,
        anchoredAt: "2026-11-20T09:00:00.000Z",
      },
    };
    const looksUp = await jobs.createScheduledAgentJob(scope, {
      ...base,
      onlyReads: true,
    });
    const works = await jobs.createScheduledAgentJob(scope, base);
    // A plain reminder has no run to hold, so it is never marked, whatever it is handed.
    const plain = await jobs.createScheduledAgentJob(scope, {
      ...base,
      say: "Stretch",
      onlyReads: true,
    });
    expect([looksUp.onlyReads, works.onlyReads, plain.onlyReads]).toEqual([
      true,
      false,
      false,
    ]);
    // A change never sets or clears it.
    const changed = await jobs.updateScheduledAgentJob(
      scope,
      {
        conversationChannel: "telegram",
        conversationId: "conversation-planted",
      },
      looksUp.id,
      {
        prompt: {
          task: { framed: framedFromPerson("Check the EUR to INR rate too") },
          prompts: seedPrompts,
        },
      }
    );
    expect(changed?.onlyReads).toBe(true);
    // The kept routine's run reads false with its step, and the schedule a run belongs to says so.
    const step = await jobs.beginScheduledRunStep(ids.runningRun, ids.lease);
    expect(step?.onlyReads).toBe(false);
    expect((await jobs.jobOfRun(ids.runningRun))?.onlyReads).toBe(false);
    await client.exec(
      `UPDATE "scheduled_agent_runs" SET "job_id" = '${looksUp.id}' WHERE "id" = '${ids.runningRun}';`
    );
    expect(
      (await jobs.beginScheduledRunStep(ids.runningRun, ids.lease))?.onlyReads
    ).toBe(true);
    expect((await jobs.jobOfRun(ids.runningRun))?.onlyReads).toBe(true);
    await client.exec("SET session_replication_role = DEFAULT;");
  }, 120_000);
});
