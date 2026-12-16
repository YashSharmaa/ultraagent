/**
 * What only a real Postgres server can prove about Gmail's shared minute (GQS1 to GQS9): looks from
 * connections that truly run at once never let two processes both take the last units; the store's
 * clock is read after the account's lock, never before it; a look is the round trips GQS1 counts;
 * a process whose connections die mid-line strands nothing; and a store that is slow on one account
 * fails safe on that account alone. It starts a throwaway cluster of its own with the repository's
 * migrations and removes it afterwards. With no Postgres on this machine it says so and skips, and
 * `REQUIRE_REAL_POSTGRES=1` turns that into a failure.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { QuotaTurn } from "@core/ports/pacing";
import {
  QuotaStoreDownError,
  SharedQuotaWindow,
} from "@core/ports/quota-shared";
import type { QuotaLedger, QuotaLookAnswer } from "@core/ports/quota-shared";
import { createQuotaLedger } from "@db/services/quota-ledger";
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

const minute = { units: 3000, windowMs: 60_000, reserve: 0 };

describe.skipIf(!bin)("Gmail's shared minute, on a real Postgres", () => {
  let dataDirectory: string;
  let url: string;
  const pools: Pool[] = [];
  /** A process of its own: its own pool and its own ledger. */
  const processOf = (
    max = 2,
    options: Parameters<typeof createQuotaLedger>[1] = {},
    name = "quota-process"
  ) => {
    const pool = new Pool({
      connectionString: url,
      max,
      application_name: name,
    });
    // A backend this test cuts is the point of it, never a failure of the run.
    pool.on("error", () => undefined);
    pools.push(pool);
    return {
      pool,
      ledger: createQuotaLedger(drizzle({ client: pool }), options),
    };
  };
  let admin: Pool;

  beforeAll(async () => {
    dataDirectory = mkdtempSync(join(tmpdir(), "quota-pg-"));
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
      `-p ${String(port)} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c max_connections=80 -c log_min_duration_statement=-1`,
    ]);
    tool("createdb", [
      "-h",
      "127.0.0.1",
      "-p",
      String(port),
      "-U",
      "postgres",
      "quota",
    ]);
    url = `postgresql://postgres@127.0.0.1:${String(port)}/quota`;
    admin = new Pool({ connectionString: url, max: 2 });
    await migrate(drizzle({ client: admin }), {
      migrationsFolder: "db/migrations",
    });
  }, 120_000);

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
    await admin.end();
    tool("pg_ctl", ["stop", "-D", dataDirectory, "-m", "fast"]);
    rmSync(dataDirectory, { recursive: true, force: true });
  }, 60_000);

  beforeEach(async () => {
    await admin.query(`DELETE FROM request_windows WHERE door LIKE 'quota%'`);
  });

  const spentIn = async () => {
    const { rows } = await admin.query<{ used: string | null }>(
      `SELECT sum(used)::text AS used FROM request_windows WHERE door LIKE 'quota:%'`
    );
    return Number(rows[0]?.used ?? 0);
  };

  const lookOf = (
    ledger: QuotaLedger,
    key: string,
    units: number,
    turn: QuotaTurn = "background"
  ) =>
    ledger.look({
      name: "gmail",
      key,
      limits: minute,
      line: [{ seq: 1, units, turn, askedAgoMs: 0 }],
      carried: 0,
    });

  it("never lets two processes both take the last units, with 24 connections looking at once", async () => {
    const processes = Array.from({ length: 24 }, () => processOf(1));
    let taken = 0;
    for (let round = 0; round < 5; round += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each round starts on what the last left.
      const answers = await Promise.all(
        processes.map(({ ledger }) => lookOf(ledger, "account-race", 220))
      );
      taken += answers.filter((answer) => answer.outcome === "taken").length;
    }
    // 3,000 holds 13 takes of 220 and no 14th, however the 120 looks interleave.
    expect(taken).toBe(13);
    expect(await spentIn()).toBe(13 * 220);
  }, 60_000);

  it("reads the store's clock after the account's lock, never before it", async () => {
    const { ledger } = processOf(1);
    const holder = await admin.connect();
    try {
      await holder.query("BEGIN");
      const door = "quota-line:gmail:";
      // The ledger's own lock: its line door, by the digest of the key.
      const { createHash } = await import("node:crypto");
      const digest = createHash("sha256")
        .update("account-clock")
        .digest("hex")
        .slice(0, 32);
      await holder.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`${door}${digest}`]
      );
      const looked = lookOf(ledger, "account-clock", 5);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const { rows } = await holder.query<{ at: number }>(
        `SELECT (extract(epoch from clock_timestamp()) * 1000)::float8 AS at`
      );
      await holder.query("COMMIT");
      const answer: QuotaLookAnswer = await looked;
      expect(answer.now).toBeGreaterThanOrEqual(Math.floor(rows[0]?.at ?? 0));
    } finally {
      holder.release();
    }
  }, 30_000);

  it("a look is GQS1's round trips: counted from the server's own statement log", async () => {
    const { pool, ledger } = processOf(1);
    const { rows } = await pool.query<{ pid: number }>(
      "SELECT pg_backend_pid() AS pid"
    );
    const pid = rows[0]?.pid ?? 0;
    await admin.query(`ALTER SYSTEM SET log_statement = 'all'`);
    await admin.query(`ALTER SYSTEM SET log_line_prefix = '[%p] '`);
    await admin.query(`SELECT pg_reload_conf()`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const before = readFileSync(
      join(dataDirectory, "server.log"),
      "utf8"
    ).length;
    const first = await lookOf(ledger, "account-trips", 5);
    await lookOf(ledger, "account-trips", 5);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await admin.query(`ALTER SYSTEM RESET log_statement`);
    await admin.query(`SELECT pg_reload_conf()`);
    const logged = readFileSync(join(dataDirectory, "server.log"), "utf8")
      .slice(before)
      .split("\n")
      .filter((line) => line.startsWith(`[${String(pid)}]`))
      .filter((line) => /(?:statement|execute [^:]*):/u.test(line));
    expect(first.outcome).toBe("taken");
    // Two looks that take: each BEGIN, the lock and clock, the delete of what aged out, one read,
    // one write, COMMIT (GQS1): 6 round trips a look.
    expect(logged.length).toBe(2 * 6);
  }, 30_000);

  it("leaves no place behind when a process's connections die in the line, and the line goes on", async () => {
    const live = processOf(2);
    const dying = processOf(2, {}, "quota-dying");
    // The minute is full, so both have to wait.
    await lookOf(live.ledger, "account-dies", 3000);
    const dyingWait = await lookOf(dying.ledger, "account-dies", 100, "person");
    expect(dyingWait.outcome).toBe("wait");
    // The dying process's backends are cut, as a container killed mid-wait leaves them.
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'quota' AND application_name = 'quota-dying'`
    );
    await dying.pool.end().catch(() => undefined);
    // Its place lapses within quotaHoldMs, and a background look is then behind nothing of it.
    const fresh = processOf(1);
    await new Promise((resolve) => setTimeout(resolve, 3200));
    const after = await lookOf(fresh.ledger, "account-dies", 5);
    expect(after.others).toEqual([]);
  }, 30_000);

  it("gives up a look whose account's lock is held past lock_timeout, freeing its connection", async () => {
    const { pool, ledger } = processOf(1);
    const holder = await admin.connect();
    try {
      const { createHash } = await import("node:crypto");
      const digest = createHash("sha256")
        .update("account-held")
        .digest("hex")
        .slice(0, 32);
      await holder.query("BEGIN");
      await holder.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`quota-line:gmail:${digest}`]
      );
      const started = Date.now();
      const ended = await lookOf(ledger, "account-held", 5).then(
        () => "answered",
        () => "failed"
      );
      const took = Date.now() - started;
      expect(ended).toBe("failed");
      // The look's own lock_timeout (2 s), well before the holder lets go.
      expect(took).toBeGreaterThanOrEqual(1900);
      expect(took).toBeLessThan(4000);
      // Its connection is back in the pool, out of the transaction.
      const { rows } = await pool.query<{ one: number }>("SELECT 1 AS one");
      expect(rows[0]?.one).toBe(1);
      await holder.query("COMMIT");
    } finally {
      holder.release();
    }
  }, 30_000);

  it("a store slow on one account holds only that account: another account's count keeps reading", async () => {
    const { ledger } = processOf(4);
    const window = new SharedQuotaWindow(
      "gmail",
      { units: 5400, windowMs: 60_000, reserve: 735 },
      () => Date.now(),
      ledger
    );
    const holder = await admin.connect();
    try {
      const { createHash } = await import("node:crypto");
      const digest = createHash("sha256")
        .update("account-hot")
        .digest("hex")
        .slice(0, 32);
      await holder.query("BEGIN");
      await holder.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`quota-line:gmail:${digest}`]
      );
      // A look on the held account outlasts the look timeout, and the four reads waiting in its line
      // behind it go without the store with it, not one more timed-out look each.
      const started = Date.now();
      const hot = await Promise.all(
        Array.from({ length: 5 }, () =>
          window.take("account-hot", 5, new AbortController().signal).then(
            () => "went",
            (cause: unknown) =>
              cause instanceof QuotaStoreDownError ? "store" : "other"
          )
        )
      );
      expect(hot).toEqual(["store", "store", "store", "store", "store"]);
      expect(Date.now() - started).toBeLessThan(1800);
      // Another account's background read, on the same process, still goes through the store.
      const other = await window
        .take("account-cold", 5, new AbortController().signal)
        .then(
          () => "went",
          (cause: unknown) =>
            cause instanceof QuotaStoreDownError ? "store" : "other"
        );
      expect(other).toBe("went");
      await holder.query("COMMIT");
    } finally {
      holder.release();
    }
  }, 30_000);
});
