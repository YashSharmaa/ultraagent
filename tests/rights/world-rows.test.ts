/**
 * The framework's own store, found in the database as it stands and not from a list, and its
 * queue. A job left behind fails with "run not found" and retries up to 73 times, holding what
 * the run was started with, so these go by what a job's own body says it is about.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  deleteOrphanJobs,
  deleteRunTrees,
  listFinishedRunTrees,
  listOpenSessions,
  listRunTreesOlderThan,
  runTreesOf,
  runTreesStillOpen,
} from "@db/services/erasure";
import { countRows, freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

const ids = {
  root: "wrun_00000000000000000000000001",
  child: "wrun_00000000000000000000000002",
  grandchild: "wrun_00000000000000000000000003",
  other: "wrun_00000000000000000000000004",
  ghost: "wrun_00000000000000000000000009",
};

function anHourAgo() {
  return new Date(Date.now() - 60 * 60 * 1000);
}

function bodyNaming(runId: string) {
  return JSON.stringify({
    data: Buffer.from(JSON.stringify({ runId })).toString("base64"),
  });
}

async function addRun(
  id: string,
  attributes: Record<string, string>,
  status = "completed",
  age = "0 hours"
) {
  await client.query(
    `INSERT INTO workflow.workflow_runs (id, attributes, status, created_at, updated_at)
     VALUES ($1, $2, $3, now() - $4::interval, now() - $4::interval)`,
    [id, JSON.stringify(attributes), status, age]
  );
  await client.query(
    `INSERT INTO workflow.workflow_events (run_id, payload) VALUES ($1, 'x')`,
    [id]
  );
  await client.query(
    `INSERT INTO workflow.workflow_later_table (run_id) VALUES ($1)`,
    [id]
  );
}

async function addJob(payload: string, age = "0 hours") {
  await client.query(
    `INSERT INTO graphile_worker._private_jobs (payload, created_at) VALUES ($1::json, now() - $2::interval)`,
    [payload, age]
  );
}

async function everyId() {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM workflow.workflow_runs ORDER BY id"
  );
  return rows.map(({ id }) => id);
}

beforeAll(async () => {
  await context.migrated();
  await client.exec(`
    CREATE SCHEMA workflow;
    CREATE TABLE workflow.workflow_runs (
      id text PRIMARY KEY, attributes jsonb, status text,
      created_at timestamptz, updated_at timestamptz
    );
    CREATE TABLE workflow.workflow_events (run_id text, payload text);
    -- What a later release of the world might add. Nothing in the code names this.
    CREATE TABLE workflow.workflow_later_table (run_id text);
    CREATE TABLE workflow.workflow_hooks (run_id text, token text);
    CREATE VIEW workflow.a_view AS SELECT run_id FROM workflow.workflow_events;
    CREATE SCHEMA graphile_worker;
    CREATE TABLE graphile_worker._private_jobs (
      id bigserial PRIMARY KEY, payload json, created_at timestamptz DEFAULT now()
    );
  `);
});

beforeEach(async () => {
  await client.exec(`
    TRUNCATE workflow.workflow_runs, workflow.workflow_events, workflow.workflow_later_table,
      workflow.workflow_hooks, graphile_worker._private_jobs;
  `);
});

afterAll(async () => {
  await client.close();
});

describe("deleting a run tree", () => {
  it("takes every run under it, however a child says whose it is, and no other tree", async () => {
    await addRun(ids.root, {});
    await addRun(ids.child, { $rootRunId: ids.root });
    await addRun(ids.grandchild, { "$eve.parent": ids.child });
    await addRun(ids.other, {});

    const { runs } = await deleteRunTrees(database, [ids.root]);

    expect(runs).toBe(3);
    expect(await everyId()).toEqual([ids.other]);
  });

  it("takes its rows from every table of the world with a run in it, one added later too", async () => {
    await addRun(ids.root, {});
    await addRun(ids.other, {});
    await deleteRunTrees(database, [ids.root]);
    const left = (table: string, id: string) =>
      countRows(
        client,
        `SELECT count(*) AS n FROM workflow.${table} WHERE run_id = '${id}'`
      );
    expect(await left("workflow_events", ids.root)).toBe(0);
    expect(await left("workflow_later_table", ids.root)).toBe(0);
    expect(await left("workflow_events", ids.other)).toBe(1);
    expect(await left("workflow_later_table", ids.other)).toBe(1);
  });

  it("takes the jobs that name it, in the clear or inside their encoded body, and nothing else", async () => {
    await addRun(ids.root, {});
    await addRun(ids.other, {});
    await addJob(bodyNaming(ids.root));
    await addJob(JSON.stringify({ runId: ids.root }));
    await addJob(bodyNaming(ids.other));

    const { jobs } = await deleteRunTrees(database, [ids.root]);

    expect(jobs).toBe(2);
    expect(
      await countRows(
        client,
        "SELECT count(*) AS n FROM graphile_worker._private_jobs"
      )
    ).toBe(1);
  });

  it("does nothing on a database with no world in it, as an operator's may be", async () => {
    const bare = freshDatabase();
    await bare.migrated();
    await expect(deleteRunTrees(bare.database, ["x"])).resolves.toEqual({
      runs: 0,
      jobs: 0,
    });
    await expect(listOpenSessions(bare.database)).resolves.toEqual([]);
    await expect(deleteOrphanJobs(bare.database, new Date())).resolves.toBe(0);
    await bare.client.close();
  });
});

describe("which trees have had their time", () => {
  it("is one whose every run has finished, and has been quiet for a while", async () => {
    await addRun(ids.root, {}, "completed", "2 hours");
    await addRun(ids.child, { $rootRunId: ids.root }, "failed", "2 hours");
    // Finished a moment ago, so something could still be reading it.
    await addRun(ids.other, {}, "completed", "1 minute");
    const quietSince = new Date(Date.now() - 60 * 60 * 1000);
    expect(
      await listFinishedRunTrees(database, { quietSince, limit: 10 })
    ).toEqual([ids.root]);
  });

  it("is not one with anything still running, however old the rest", async () => {
    await addRun(ids.root, {}, "completed", "2 hours");
    await addRun(ids.child, { $rootRunId: ids.root }, "running", "2 hours");
    expect(
      await listFinishedRunTrees(database, {
        quietSince: new Date(),
        limit: 10,
      })
    ).toEqual([]);
    expect(await runTreesStillOpen(database, [ids.root])).toBe(1);
  });

  it("is any tree older than anything the schedule allows, even one that says it is running", async () => {
    await addRun(ids.root, {}, "running", "200 days");
    await addRun(ids.other, {}, "running", "1 day");
    expect(
      await listRunTreesOlderThan(database, {
        before: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000),
        limit: 10,
      })
    ).toEqual([ids.root]);
  });
});

describe("whose run this is", () => {
  it("comes from the session's address when nobody wrote down who started it", async () => {
    await addRun(ids.root, {});
    await addRun(ids.other, {});
    await client.query(
      `INSERT INTO workflow.workflow_hooks (run_id, token) VALUES ($1, $2)`,
      [ids.root, "eve:inbox:v1:telegram:conv-1"]
    );
    await expect(
      runTreesOf(database, {
        workspaceId: "nobody",
        conversations: [{ id: "conv-1", channel: "telegram" }],
      })
    ).resolves.toEqual([ids.root]);
  });
});

describe("an orphan job", () => {
  it("goes once it is old and the run it names has gone", async () => {
    await addJob(bodyNaming(ids.ghost), "2 hours");
    expect(await deleteOrphanJobs(database, anHourAgo())).toBe(1);
  });

  it("stays while it is new, because it can be what creates that run", async () => {
    await addJob(bodyNaming(ids.ghost), "1 minute");
    expect(await deleteOrphanJobs(database, anHourAgo())).toBe(0);
  });

  it("stays if the run it names is still here", async () => {
    await addRun(ids.root, {});
    await addJob(bodyNaming(ids.root), "2 hours");
    expect(await deleteOrphanJobs(database, anHourAgo())).toBe(0);
  });

  it("stays if it names no run at all, because it is not ours to judge", async () => {
    await addJob(JSON.stringify({ task: "something else" }), "2 hours");
    expect(await deleteOrphanJobs(database, anHourAgo())).toBe(0);
  });
});
