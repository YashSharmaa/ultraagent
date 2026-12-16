/**
 * What only a real Postgres server can prove about the workflow queue's holds (OPH38, OPH39): a
 * session's advisory locks end with its connection, `pg_locks` is what another process reads, and
 * the release goes into graphile-worker's own tables exactly where the world's sweep does. It
 * starts a throwaway cluster of its own, with the world's schema from its own `bootstrap`, and
 * removes it afterwards. With no Postgres on this machine it says so and skips, and
 * `REQUIRE_REAL_POSTGRES=1` turns that into a failure.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  deadAfterSeconds,
  deliveryHolds,
  hasWorldQueue,
  holdSpace,
  releaseJobsOfGoneHolders,
} from "@db/services/workflow-holds";
import { findPostgresBin } from "../../scripts/local-postgres";

// oxlint-disable-next-line eslint/no-restricted-properties -- A test decides by what is on this machine.
const environment = process.env;
const bin = findPostgresBin(environment);
const required = environment.REQUIRE_REAL_POSTGRES === "1";

function tool(name: string, args: readonly string[]) {
  if (!bin) throw new Error("No Postgres on this machine.");
  const result = spawnSync(join(bin, name), args, {
    encoding: "utf8",
    env: { ...environment, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) throw new Error(`${name} failed: ${result.stderr}`);
  return result.stdout;
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  await new Promise((resolve) => server.close(resolve));
  return port;
}

it.runIf(required && !bin)("needs a real Postgres when asked for one", () => {
  expect(bin).toBeDefined();
});

describe.skipIf(!bin)("the workflow queue's holds, on a real Postgres", () => {
  let dataDirectory: string;
  let url: string;
  let pool: Pool;
  const database = () => drizzle({ client: pool });

  beforeAll(async () => {
    dataDirectory = mkdtempSync(join(tmpdir(), "holds-pg-"));
    const port = await freePort();
    tool("initdb", [
      "-D",
      dataDirectory,
      "-U",
      "postgres",
      "--auth=trust",
      "--encoding=UTF8",
      "--locale=C",
    ]);
    tool("pg_ctl", [
      "start",
      "-D",
      dataDirectory,
      "-w",
      "-l",
      join(dataDirectory, "server.log"),
      "-o",
      `-p ${String(port)} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c max_connections=30`,
    ]);
    tool("createdb", [
      "-h",
      "127.0.0.1",
      "-p",
      String(port),
      "-U",
      "postgres",
      "world",
    ]);
    url = `postgresql://postgres@127.0.0.1:${String(port)}/world`;
    // The world's own tables and graphile-worker's, as `pnpm exec bootstrap` makes them on a host.
    const bootstrap = spawnSync("node_modules/.bin/bootstrap", [], {
      encoding: "utf8",
      env: { ...environment, WORKFLOW_POSTGRES_URL: url },
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (bootstrap.status !== 0) {
      throw new Error(`bootstrap failed: ${bootstrap.stderr}`);
    }
    pool = new Pool({ connectionString: url, max: 4 });
  }, 120_000);

  afterAll(async () => {
    await pool.end();
    tool("pg_ctl", ["stop", "-D", dataDirectory, "-m", "fast"]);
    rmSync(dataDirectory, { recursive: true, force: true });
  }, 60_000);

  /** A job for `messageId`, taken by a worker whose last renewal was `secondsAgo` ago. */
  const takenJob = async (
    messageId: string,
    secondsAgo: number,
    task = "workflow_flows"
  ) => {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT (graphile_worker.add_job($1, json_build_object('messageId', $2::text))).id::text AS id`,
      [task, messageId]
    );
    const id = rows[0]?.id ?? "";
    await pool.query(
      `UPDATE graphile_worker._private_jobs
       SET locked_by = 'worker-of-another-process', locked_at = now() - make_interval(secs => $2)
       WHERE id = $1`,
      [id, secondsAgo]
    );
    return id;
  };

  const takenBy = async (id: string) => {
    const { rows } = await pool.query<{ by: string | null }>(
      `SELECT locked_by AS by FROM graphile_worker._private_jobs WHERE id = $1`,
      [id]
    );
    return rows[0]?.by ?? null;
  };

  const heldAnywhere = async (messageId: string) => {
    const { rows } = await pool.query<{ held: string }>(
      `SELECT count(*)::text AS held FROM pg_locks
       WHERE locktype = 'advisory' AND granted AND classid = $1::bigint::oid AND objsubid = 2
         AND objid = ((hashtext($2)::bigint + 4294967296) % 4294967296)::oid`,
      [holdSpace, messageId]
    );
    return Number(rows[0]?.held ?? 0);
  };

  it("finds the queue", async () => {
    expect(await hasWorldQueue(database())).toBe(true);
  });

  it("releases a job whose holder is gone: taken, unrenewed past the floor, its message held nowhere", async () => {
    const id = await takenJob("msg_gone", deadAfterSeconds + 8);
    expect(await releaseJobsOfGoneHolders(database())).toContain(id);
    expect(await takenBy(id)).toBeNull();
    const { rows } = await pool.query<{ due: boolean }>(
      `SELECT run_at <= now() AS due FROM graphile_worker._private_jobs WHERE id = $1`,
      [id]
    );
    expect(rows[0]?.due).toBe(true);
  });

  it("keeps a job whose message a live process holds, however old its time, and lets it go once that connection ends", async () => {
    const holds = deliveryHolds(url);
    await holds.hold("msg_live");
    expect(await heldAnywhere("msg_live")).toBe(1);
    const id = await takenJob("msg_live", 600);
    expect(await releaseJobsOfGoneHolders(database())).not.toContain(id);
    expect(await takenBy(id)).toBe("worker-of-another-process");
    await holds.close();
    expect(await heldAnywhere("msg_live")).toBe(0);
    expect(await releaseJobsOfGoneHolders(database())).toContain(id);
  });

  it("keeps a job renewed within the floor though nothing holds it, as a holder on earlier code is", async () => {
    const id = await takenJob("msg_renewing", deadAfterSeconds - 6);
    expect(await releaseJobsOfGoneHolders(database())).not.toContain(id);
    expect(await takenBy(id)).toBe("worker-of-another-process");
  });

  it("leaves another task's job to its own sweep", async () => {
    const id = await takenJob("msg_other", 600, "someone_elses_flows");
    expect(await releaseJobsOfGoneHolders(database())).not.toContain(id);
  });

  it("holds each message once however many deliveries run it, and drops it when the last returns", async () => {
    const holds = deliveryHolds(url);
    await holds.hold("msg_twice");
    await holds.hold("msg_twice");
    expect(await heldAnywhere("msg_twice")).toBe(1);
    await holds.letGo("msg_twice");
    expect(await heldAnywhere("msg_twice")).toBe(1);
    await holds.letGo("msg_twice");
    expect(await heldAnywhere("msg_twice")).toBe(0);
    await holds.close();
  });

  it("takes everything still running again on a new connection when its own is lost", async () => {
    const holds = deliveryHolds(url);
    await holds.hold("msg_before");
    await pool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'workflow-holds'`
    );
    // The server lets a terminated session's locks go once that backend has exited.
    await expect
      .poll(() => heldAnywhere("msg_before"), { timeout: 5000 })
      .toBe(0);
    await holds.hold("msg_after");
    expect(await heldAnywhere("msg_before")).toBe(1);
    expect(await heldAnywhere("msg_after")).toBe(1);
    await holds.close();
  });
});
