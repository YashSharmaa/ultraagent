/**
 * What only a real Postgres server can prove: writers on many connections at once, and what a
 * role that does not own the table can do. It starts a throwaway cluster of its own, in a
 * temporary folder, on a port nothing else uses, and removes it afterwards. It never touches
 * a server that was already running. With no Postgres on this machine it says so and skips,
 * and `REQUIRE_REAL_POSTGRES=1`, which `pnpm test:audit-postgres` sets, turns that into a
 * failure, so a run that proved nothing cannot read as a pass.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { jobWords } from "@tests/helpers/job-words";
import * as Database from "@db";
import { z } from "zod";
import { agentMailMessages } from "@db/schema/agent-mail";
import { auditChainHeads, auditEvents, costLedger } from "@db/schema/audit";
import { complianceSignoffs } from "@db/schema/compliance";
import { controlPlaneOverrides } from "@db/schema/control-plane";
import { readAuditKeyring } from "@db/services/audit/keys";
import type { AuditKeyring } from "@db/services/audit/keys";
import {
  appendAuditEvent,
  listAuditEventsForSubject,
} from "@db/services/audit/ledger";
import { purgeExpiredRecords } from "@db/services/audit/retention";
import { verifyLedger } from "@db/services/audit/verify";
import { writeCheckpoint } from "@db/services/audit/checkpoint";
import {
  listSignoffs,
  recordSignoff,
  signedSignoffRow,
} from "@db/services/compliance";
import { claimMailAnswer } from "@db/services/agent-mail";
import { recordCost, readSpendWindow } from "@db/services/cost";
import { spentOnTrace } from "@db/services/routine-spend";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  countProactiveSent,
  proactiveKeyPrefix,
  reserveProactivePlace,
} from "@db/services/proactive";
import { backgroundTasks } from "@db/schema/tasks";
import { createTask } from "@db/services/tasks";
import { createScheduledAgentJob } from "@db/services/scheduled-agent-jobs";
import { ensureScope } from "@db/services/scope";
import { findPostgresBin } from "../../scripts/local-postgres";

// oxlint-disable-next-line eslint/no-restricted-properties -- A test decides by what is on this machine.
const environment = process.env;
const bin = findPostgresBin(environment);
const required = environment.REQUIRE_REAL_POSTGRES === "1";

function tool(name: string, args: readonly string[]) {
  if (!bin) throw new Error("No Postgres on this machine.");
  const result = spawnSync(join(bin, name), args, {
    encoding: "utf8",
    // Postgres will not start on macOS without a locale it can read.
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

const { keyring: readKeyring } = readAuditKeyring(() => undefined, false);
if (!readKeyring) throw new Error("No development keyring.");
const keyring: AuditKeyring = readKeyring;
const now = () => Date.now();
const ctl = { market: "deployment", signal: new AbortController().signal };
const monthMs = 30 * 24 * 60 * 60 * 1000;

it.runIf(required && !bin)("needs a real Postgres when asked for one", () => {
  expect(bin).toBeDefined();
});

interface TamperRoom {
  readonly pool: Pool;
  readonly database: ReturnType<typeof drizzle>;
}

const errorsOf = (result: Awaited<ReturnType<typeof verifyLedger>>) =>
  result.findings
    .filter((finding) => finding.severity === "error")
    .map((finding) => finding.code);

const chainOf = async ({ database }: TamperRoom) => {
  const [row] = await database
    .select({ chainId: auditChainHeads.chainId })
    .from(auditChainHeads)
    .where(sql`${auditChainHeads.chainId} LIKE '%:R24'`)
    .limit(1);
  return row?.chainId ?? "";
};

/** As the owner: triggers off, rows out, a plain update of the floor the trigger allows. */
const cutTheFront = async (
  { pool }: TamperRoom,
  chainId: string,
  through: number
) => {
  await pool.query(`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  const { rows } = await pool.query<{ row_hash: string }>(
    `SELECT row_hash FROM audit_events WHERE chain_id = $1 AND seq = $2`,
    [chainId, through]
  );
  await pool.query(
    `DELETE FROM audit_events WHERE chain_id = $1 AND seq <= $2`,
    [chainId, through]
  );
  await pool.query(`ALTER TABLE audit_events ENABLE TRIGGER USER`);
  await pool.query(
    `UPDATE audit_chain_heads SET floor_seq = $1, floor_hash = $2 WHERE chain_id = $3`,
    [through, rows[0]?.row_hash, chainId]
  );
};

describe.skipIf(!bin)("a real Postgres", () => {
  let dataDirectory: string;
  let port: number;
  let owner: Pool;
  let writerPool: Pool;
  /**
   * `pool.end()` resolves once a pool has let its connections go, before each has closed. A
   * server stopped then tells the ones still open "terminating connection due to administrator
   * command" (57P01), and that error reaches a client nothing listens on any more. So the server
   * stops only once every connection a pool here opened has ended. An error before that, from a
   * server that went away while a test ran, still fails the run.
   */
  const connectionsEnded: Promise<unknown>[] = [];
  const openPool = (database: string, user: string, max: number) => {
    const opened = new Pool({
      connectionString: `postgresql://${user}@127.0.0.1:${String(port)}/${database}`,
      max,
    });
    opened.on("connect", (client) => {
      connectionsEnded.push(
        new Promise((resolve) => {
          client.once("end", resolve);
        })
      );
    });
    return opened;
  };

  const connect = (user: string, max = 24) => openPool("ledger", user, max);

  beforeAll(async () => {
    dataDirectory = mkdtempSync(join(tmpdir(), "audit-pg-"));
    port = await freePort();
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
      `-p ${String(port)} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c max_connections=60`,
    ]);
    tool("createdb", [
      "-h",
      "127.0.0.1",
      "-p",
      String(port),
      "-U",
      "postgres",
      "ledger",
    ]);
    owner = connect("postgres", 4);
    await migrate(drizzle({ client: owner }), {
      migrationsFolder: "db/migrations",
    });
    // The role an application should run as: it can write, and it owns nothing.
    await owner.query(`
      CREATE ROLE app_writer LOGIN;
      GRANT USAGE ON SCHEMA public TO app_writer;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_writer;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_writer;
    `);
    writerPool = connect("app_writer");
  }, 120_000);

  afterAll(async () => {
    await writerPool.end();
    await owner.end();
    await Promise.all(connectionsEnded);
    tool("pg_ctl", ["stop", "-D", dataDirectory, "-m", "fast"]);
    rmSync(dataDirectory, { recursive: true, force: true });
  }, 60_000);

  const writer = () => drizzle({ client: writerPool });

  describe("the trigger, against a role that owns nothing", () => {
    it.each([
      ["update", "UPDATE audit_events SET reason_code = 'changed'"],
      ["delete", "DELETE FROM audit_events"],
      ["delete a head", "DELETE FROM audit_chain_heads"],
      ["move a head back", "UPDATE audit_chain_heads SET head_seq = 0"],
    ])("refuses to %s", async (_what, statement) => {
      await appendAuditEvent(
        writer(),
        { type: "config.version_loaded", actor: { kind: "system" } },
        { keyring, now }
      );
      await expect(writerPool.query(statement)).rejects.toThrow(
        /append-only|only moves forward/u
      );
    });

    it("cannot truncate, and cannot turn the trigger off", async () => {
      await expect(
        writerPool.query("TRUNCATE audit_events CASCADE")
      ).rejects.toThrow(/permission denied/u);
      await expect(
        writerPool.query(
          "ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only"
        )
      ).rejects.toThrow(/must be owner/u);
      await expect(
        writerPool.query(
          "DROP TRIGGER audit_events_append_only ON audit_events"
        )
      ).rejects.toThrow(/must be owner/u);
    });

    it("stops the owner too, unless the owner turns it off first", async () => {
      await expect(
        owner.query("UPDATE audit_events SET reason_code = 'changed'")
      ).rejects.toThrow(/append-only/u);
      await expect(
        owner.query("TRUNCATE audit_events CASCADE")
      ).rejects.toThrow(/cannot be truncated/u);
    });

    it("says so when the role running verify owns the table", async () => {
      const asOwner = await verifyLedger(drizzle({ client: owner }), {
        keyring,
        anchor: undefined,
        cell: "real",
        now: now(),
        ctl,
        production: false,
      });
      expect(
        asOwner.findings.some((finding) => finding.code === "writer_owns_table")
      ).toBe(true);
      const asWriter = await verifyLedger(writer(), {
        keyring,
        anchor: undefined,
        cell: "real",
        now: now(),
        ctl,
        production: false,
      });
      expect(
        asWriter.findings.some(
          (finding) => finding.code === "writer_owns_table"
        )
      ).toBe(false);
    });
  });

  describe("writers at the same time", () => {
    const subject = "e".repeat(32);

    it("cannot fork a chain, on many connections at once", async () => {
      const database = writer();
      const writes = 400;
      const results = await Promise.all(
        Array.from({ length: writes }, (_, index) =>
          appendAuditEvent(
            database,
            {
              type: "connector.read",
              actor: { kind: "agent" },
              subject,
              reasonCode: `write-${String(index)}`,
            },
            { keyring, now }
          )
        )
      );
      expect(new Set(results.map((row) => row.id)).size).toBe(writes);
      const chainId = results[0]?.chainId ?? "";
      const rows = await database
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.chainId, chainId))
        .orderBy(asc(auditEvents.seq));
      expect(rows).toHaveLength(writes);
      expect(rows.map((row) => row.seq)).toEqual(
        Array.from({ length: writes }, (_, index) => index + 1)
      );
      for (let index = 1; index < rows.length; index += 1) {
        expect(rows[index]?.prevHash).toBe(rows[index - 1]?.rowHash);
      }
      const [head] = await database
        .select()
        .from(auditChainHeads)
        .where(eq(auditChainHeads.chainId, chainId));
      expect(head?.headSeq).toBe(writes);
      expect(head?.headHash).toBe(rows.at(-1)?.rowHash);
      const verified = await verifyLedger(database, {
        keyring,
        anchor: undefined,
        cell: "real",
        now: now(),
        ctl,
        production: false,
      });
      expect(
        verified.findings.filter((finding) => finding.severity === "error")
      ).toEqual([]);
    }, 120_000);

    it("reads a ledger that is being written as one moment, so a row added while it reads is no mismatch", async () => {
      // The founders' nightly verify met `chain_head_mismatch` at 02:23 on 2026-11-17 and
      // 2026-11-18 while the bot wrote, on chains whose heads matched by morning (HKB4).
      const database = writer();
      const busy = "7".repeat(32);
      const still = { writing: true };
      const writes = (async () => {
        let index = 0;
        while (still.writing) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One writer, a row at a time.
          await appendAuditEvent(
            database,
            {
              type: "connector.read",
              actor: { kind: "agent" },
              subject: busy,
              reasonCode: `busy-${String(index)}`,
            },
            { keyring, now }
          );
          index += 1;
        }
        return index;
      })();
      const seen: string[] = [];
      try {
        for (let run = 0; run < 15; run += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Runs one after another, as writes go on.
          const result = await verifyLedger(database, {
            keyring,
            anchor: undefined,
            cell: "real",
            now: now(),
            ctl,
            production: false,
          });
          seen.push(...errorsOf(result));
        }
      } finally {
        still.writing = false;
      }
      expect(await writes).toBeGreaterThan(15);
      expect(seen).toEqual([]);
    }, 120_000);

    it("across many chains, and with a checkpoint running in the middle", async () => {
      const database = writer();
      const writes = Array.from({ length: 200 }, (_, index) =>
        appendAuditEvent(
          database,
          {
            type: "connector.read",
            actor: { kind: "agent" },
            subject: String(index % 7)
              .repeat(32)
              .slice(0, 32),
          },
          { keyring, now }
        )
      );
      const checkpoints = Array.from({ length: 3 }, () =>
        writeCheckpoint(database, {
          keyring,
          anchor: undefined,
          cell: "real",
          now,
          ctl,
        })
      );
      const written = await Promise.all(checkpoints);
      await Promise.all(writes);
      expect(new Set(written.map((row) => row.seq)).size).toBe(3);
      const verified = await verifyLedger(database, {
        keyring,
        anchor: undefined,
        cell: "real",
        now: now(),
        ctl,
        production: false,
      });
      expect(
        verified.findings.filter((finding) => finding.severity === "error")
      ).toEqual([]);
    }, 120_000);

    it("the same event, written twice at once, is one row", async () => {
      const database = writer();
      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          appendAuditEvent(
            database,
            {
              type: "approval.granted",
              actor: { kind: "user" },
              subject,
              dedupeKey: "approval:one:settled",
            },
            { keyring, now }
          )
        )
      );
      expect(results.filter((row) => !row.duplicate)).toHaveLength(1);
      expect(new Set(results.map((row) => row.id)).size).toBe(1);
    }, 60_000);

    it("spend adds up, whoever writes it", async () => {
      const database = writer();
      const windowStart = Date.UTC(2026, 10, 5);
      await Promise.all(
        Array.from({ length: 50 }, (_, index) =>
          recordCost(database, {
            at: Date.now(),
            subjectRef: subject,
            market: "in",
            port: "llm",
            adapter: "openai",
            kind: "model",
            costMicros: index % 5 === 0 ? undefined : 10,
            windowStarts: [windowStart],
          })
        )
      );
      expect(
        await readSpendWindow(database, {
          subjectRef: subject,
          market: "in",
          windowStart,
        })
      ).toEqual({ knownMicros: 400, unknownCalls: 10 });
    }, 60_000);

    // Finding 139 (cold audit, 2026-11-18): node-postgres hands an int8 back as a string, so a
    // routine's spend read as '1300013000' and every founder routine stopped after one step.
    it("a routine's spend on its trace is a number, summed", async () => {
      const database = writer();
      const traceId = "f".repeat(32);
      const cost = {
        at: new Date(),
        traceId,
        market: "in",
        port: "llm",
        adapter: "openai",
        kind: "model",
        costMicros: 13_000,
      };
      await database.insert(costLedger).values([cost, cost]);
      // As text the two join as "1300013000"; as numbers they add up.
      expect(
        await spentOnTrace(database, { traceId, unknownCallMicros: 500 })
      ).toBe(26_000);
    }, 60_000);

    // The verifier's mutant (wave 3, 2026-11-07): with the reservation's lock made shared, twenty
    // jobs starting at once reserved 700,000 micros against 400,000 usable. Only a real server
    // runs these at once, which PGlite cannot.
    it("twenty jobs starting at once never put aside more than the ceiling leaves", async () => {
      const database = writer();
      const { identity } = await provisionChannelIdentity(database, {
        channel: "telegram",
        externalId: "424242",
        market: "us",
        method: "channel_sender",
        syntheticEmail: "race@channel.invalid",
      });
      const threads = await Promise.all(
        ["race-a", "race-b"].map((name) =>
          ensureConversation(database, {
            channel: "telegram",
            providerConversationId: name,
            userId: identity.userId,
            market: "us",
          })
        )
      );
      const raceSubject = "r".repeat(32);
      const ceiling = {
        ceilingMicros: 500_000,
        window: "day" as const,
        degradeAt: 0.9,
        degradeRoutes: {},
        unknownCallMicros: 0,
      };
      const limits = {
        workersPerPerson: 99,
        workersPerMarket: 99,
        openPerPerson: 99,
        chatHeadroom: 0.2,
        minBudgetMicros: 20_000,
        stepMarginMicros: 10_000,
      };
      const outcomes = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          createTask(database, {
            conversationId: threads[index % 2] ?? "",
            userId: identity.userId,
            market: "us",
            channel: "telegram",
            subjectHash: raceSubject,
            kind: "research",
            label: `job ${String(index)}`,
            ...jobWords({ request: "made up", assignment: "made up" }),
            vouchedHosts: [],
            grantedTools: ["web_search", "finish_task"],
            readOnly: true,
            tainted: false,
            stepLimit: 12,
            deadlineAt: new Date(Date.now() + 300_000),
            askedMicros: 150_000,
            ceiling,
            limits,
            traceIdFor: () => "0".repeat(32),
            now: Date.now(),
          })
        )
      );
      const rows = await database
        .select({ budget: backgroundTasks.budgetMicros })
        .from(backgroundTasks)
        .where(eq(backgroundTasks.subjectHash, raceSubject));
      const reserved = rows.reduce((sum, row) => sum + row.budget, 0);
      // 500,000 less a fifth kept for chat: 150,000, 150,000, and the 100,000 left.
      expect(reserved).toBe(400_000);
      expect(
        outcomes.filter((outcome) => outcome.outcome !== "refused")
      ).toHaveLength(3);
    }, 60_000);
  });

  /**
   * What someone with the database's owner role and no signing key can do, one at a time, each on
   * a clean database. Everything below was first run for real against the code before this: each
   * passed `pnpm ctl audit verify` with exit 0, and that is why it is here.
   */
  describe("someone with the owner role and no signing key", () => {
    let room = 0;
    const openRoom = async () => {
      room += 1;
      const name = `tamper_${String(room)}`;
      tool("createdb", [
        "-h",
        "127.0.0.1",
        "-p",
        String(port),
        "-U",
        "postgres",
        name,
      ]);
      const roomPool = openPool(name, "postgres", 4);
      const database = drizzle({ client: roomPool });
      await migrate(database, { migrationsFolder: "db/migrations" });
      return { pool: roomPool, database };
    };
    type Room = Awaited<ReturnType<typeof openRoom>>;
    const rooms: Room[] = [];
    const roomOfItsOwn = async () => {
      const opened = await openRoom();
      rooms.push(opened);
      return opened;
    };
    afterAll(async () => {
      await Promise.all(rooms.map(({ pool }) => pool.end()));
    });

    const appendRows = async (
      { database }: Room,
      options: {
        readonly person: string;
        readonly count: number;
        readonly at?: number;
        readonly endsAt?: Parameters<typeof appendAuditEvent>[2]["endsAt"];
      }
    ) => {
      /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
      for (let index = 0; index < options.count; index += 1) {
        await appendAuditEvent(
          database,
          {
            type: "identity.linked",
            actor: { kind: "system" },
            subject: options.person,
            market: "us",
            at: options.at,
          },
          { keyring, now, endsAt: options.endsAt }
        );
      }
      /* oxlint-enable eslint/no-await-in-loop */
    };
    const checkpointIn = ({ database }: Room, at = now()) =>
      writeCheckpoint(database, {
        keyring,
        anchor: undefined,
        cell: "real",
        now: () => at,
        ctl,
      });
    const verifyIn = ({ database }: Room, at = now()) =>
      verifyLedger(database, {
        keyring,
        anchor: undefined,
        cell: "real",
        now: at,
        ctl,
        production: false,
      });

    it("cannot cut the front off a signed chain, seconds old", async () => {
      const here = await roomOfItsOwn();
      await appendRows(here, { person: "f".repeat(32), count: 20 });
      await checkpointIn(here);
      expect(errorsOf(await verifyIn(here))).toEqual([]);
      await cutTheFront(here, await chainOf(here), 15);
      const result = await verifyIn(here);
      expect(result.ok).toBe(false);
      expect(errorsOf(result)).toContain("floor_premature");
      expect(errorsOf(result)).toContain("floor_unrecorded");
    }, 60_000);

    it("cannot get away with it by waiting for the next checkpoint to sign the floor", async () => {
      const here = await roomOfItsOwn();
      await appendRows(here, { person: "f".repeat(32), count: 20 });
      await checkpointIn(here);
      await cutTheFront(here, await chainOf(here), 15);
      await appendRows(here, { person: "f".repeat(32), count: 1 });
      await checkpointIn(here);
      const result = await verifyIn(here);
      expect(errorsOf(result)).toContain("floor_premature");
      expect(errorsOf(result)).toContain("floor_unrecorded");
    }, 60_000);

    it("cannot rub the floor out of what was signed, and then cut the front", async () => {
      const here = await roomOfItsOwn();
      await appendRows(here, { person: "f".repeat(32), count: 20 });
      await checkpointIn(here);
      const chain = await chainOf(here);
      await here.pool.query(
        `ALTER TABLE audit_checkpoint_heads DISABLE TRIGGER USER`
      );
      await here.pool.query(
        `UPDATE audit_checkpoint_heads SET floor_seq = NULL WHERE chain_id = $1`,
        [chain]
      );
      await here.pool.query(
        `ALTER TABLE audit_checkpoint_heads ENABLE TRIGGER USER`
      );
      await cutTheFront(here, chain, 11);
      const result = await verifyIn(here);
      expect(result.ok).toBe(false);
      expect(errorsOf(result)).toContain("checkpoint_leaf_mismatch");
      expect(errorsOf(result)).toContain("floor_premature");
      // And the next signing does not wash it, because the old one stays what it was.
      await appendRows(here, { person: "f".repeat(32), count: 1 });
      await checkpointIn(here);
      expect(errorsOf(await verifyIn(here))).toContain(
        "checkpoint_leaf_mismatch"
      );
    }, 60_000);

    it("cannot blank someone's record with a plain DELETE, and if it goes it is found", async () => {
      const here = await roomOfItsOwn();
      const person = "a".repeat(32);
      await appendRows(here, { person, count: 3 });
      await checkpointIn(here);
      await expect(
        here.pool.query(`DELETE FROM audit_subjects WHERE subject_hash = $1`, [
          person,
        ])
      ).rejects.toThrow(/keeps a person's link/u);
      await here.pool.query(`ALTER TABLE audit_subjects DISABLE TRIGGER USER`);
      await here.pool.query(
        `DELETE FROM audit_subjects WHERE subject_hash = $1`,
        [person]
      );
      await here.pool.query(`ALTER TABLE audit_subjects ENABLE TRIGGER USER`);
      expect(errorsOf(await verifyIn(here))).toContain("subject_link_missing");
    }, 60_000);

    it("cannot cut past a pin that has not reached its end, along with rows that have", async () => {
      const here = await roomOfItsOwn();
      const person = "f".repeat(32);
      // Old enough to go, and pinned. Then young, and pinned.
      await appendRows(here, {
        person,
        count: 3,
        at: now() - 30 * monthMs,
      });
      await checkpointIn(here);
      await appendRows(here, { person, count: 5 });
      await checkpointIn(here);
      // Retention takes only what has ended, and that is fine.
      await purgeExpiredRecords(here.database, now());
      expect(errorsOf(await verifyIn(here))).toEqual([]);
      await cutTheFront(here, await chainOf(here), 8);
      expect(errorsOf(await verifyIn(here))).toContain("floor_premature");
    }, 60_000);

    it("a forged retention row does not excuse a cut", async () => {
      const here = await roomOfItsOwn();
      await appendRows(here, { person: "f".repeat(32), count: 20 });
      await checkpointIn(here);
      await cutTheFront(here, await chainOf(here), 15);
      await appendAuditEvent(
        here.database,
        {
          type: "retention.purge_ran",
          actor: { kind: "system" },
          reasonCode: "audit",
          itemCount: 15,
        },
        { keyring: undefined, now }
      );
      const result = await verifyIn(here);
      expect(errorsOf(result)).not.toContain("floor_unrecorded");
      expect(errorsOf(result)).toContain("floor_premature");
    }, 60_000);

    it("the real job ending rows at their own stamp is not tampering", async () => {
      // India's rule: a row stamped 12 months on a tier that says 24. On this ledger, from
      // 2028-05-14, the job's own work read as `floor_premature`, and opened an incident.
      const here = await roomOfItsOwn();
      const thirteenMonthsAgo = now() - 13 * monthMs;
      await appendRows(here, {
        person: "f".repeat(32),
        count: 4,
        at: thirteenMonthsAgo,
        endsAt: (_market, at) => {
          const end = new Date(at);
          end.setUTCMonth(end.getUTCMonth() + 12);
          return end.getTime();
        },
      });
      await checkpointIn(here);
      expect(errorsOf(await verifyIn(here))).toEqual([]);
      const { purged } = await purgeExpiredRecords(here.database, now());
      expect(purged.audit).toBe(4);
      expect(errorsOf(await verifyIn(here))).toEqual([]);
      await checkpointIn(here);
      expect(errorsOf(await verifyIn(here))).toEqual([]);
    }, 60_000);

    it("the job's row and its floors go together, and verify adds them up", async () => {
      const here = await roomOfItsOwn();
      await appendRows(here, {
        person: "f".repeat(32),
        count: 6,
        at: now() - 30 * monthMs,
      });
      await checkpointIn(here);
      await purgeExpiredRecords(here.database, now());
      const rows = await here.database
        .select({ count: auditEvents.itemCount })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.type, "retention.purge_ran"),
            eq(auditEvents.reasonCode, "audit")
          )
        );
      expect(rows).toEqual([{ count: 6 }]);
      await checkpointIn(here);
      expect(errorsOf(await verifyIn(here))).toEqual([]);
    }, 60_000);

    it("a count that does not follow from the leaves is found", async () => {
      const here = await roomOfItsOwn();
      await appendRows(here, { person: "f".repeat(32), count: 3 });
      await checkpointIn(here);
      // Rows taken off another chain's end while nobody signed it, and the head put back.
      await appendRows(here, { person: "e".repeat(32), count: 2 });
      await here.pool.query(
        `ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`
      );
      await here.pool.query(
        `UPDATE audit_chain_heads SET head_seq = head_seq - 1 WHERE chain_id = $1`,
        [await chainOf(here)]
      );
      await here.pool.query(
        `ALTER TABLE audit_chain_heads ENABLE TRIGGER USER`
      );
      await checkpointIn(here);
      expect(errorsOf(await verifyIn(here))).toContain(
        "checkpoint_count_mismatch"
      );
    }, 60_000);

    it("cannot swap two people's links", async () => {
      const here = await roomOfItsOwn();
      const first = "1".repeat(32);
      const second = "2".repeat(32);
      await appendRows(here, { person: first, count: 2 });
      await appendRows(here, { person: second, count: 1 });
      await checkpointIn(here);
      expect(errorsOf(await verifyIn(here))).toEqual([]);
      const idOf = async (hash: string) =>
        (
          await here.pool.query<{ subject_id: string }>(
            `SELECT subject_id FROM audit_subjects WHERE subject_hash = $1`,
            [hash]
          )
        ).rows[0]?.subject_id;
      const firstId = await idOf(first);
      const secondId = await idOf(second);
      await here.pool.query(
        `UPDATE audit_subjects SET subject_id = gen_random_uuid() WHERE subject_hash = $1`,
        [first]
      );
      await here.pool.query(
        `UPDATE audit_subjects SET subject_id = $1 WHERE subject_hash = $2`,
        [firstId, second]
      );
      await here.pool.query(
        `UPDATE audit_subjects SET subject_id = $1 WHERE subject_hash = $2`,
        [secondId, first]
      );
      // It does read the wrong person's rows, which is the harm.
      const read = await listAuditEventsForSubject(here.database, {
        subjectHash: first,
      });
      expect(read).toHaveLength(1);
      expect(errorsOf(await verifyIn(here))).toContain("subject_link_broken");
    }, 60_000);

    it("cannot delete a sealed detail and leave its row", async () => {
      const here = await roomOfItsOwn();
      await appendAuditEvent(
        here.database,
        {
          type: "approval.granted",
          actor: { kind: "user" },
          subject: "3".repeat(32),
          detail: { amountMinor: 1200, currency: "USD", payee: "A Place" },
        },
        { keyring, now }
      );
      expect(errorsOf(await verifyIn(here))).toEqual([]);
      await here.pool.query(`DELETE FROM audit_event_details`);
      expect(errorsOf(await verifyIn(here))).toContain("detail_missing");
    }, 60_000);

    it("cannot edit a dedupe key, which is how a later row gets swallowed as a repeat", async () => {
      const here = await roomOfItsOwn();
      await appendAuditEvent(
        here.database,
        {
          type: "approval.granted",
          actor: { kind: "user" },
          subject: "4".repeat(32),
          dedupeKey: "approval:one:settled",
        },
        { keyring, now }
      );
      expect(errorsOf(await verifyIn(here))).toEqual([]);
      await here.pool.query(`ALTER TABLE audit_events DISABLE TRIGGER USER`);
      await here.pool.query(`UPDATE audit_events SET dedupe_key = md5('x')`);
      await here.pool.query(`ALTER TABLE audit_events ENABLE TRIGGER USER`);
      expect(errorsOf(await verifyIn(here))).toContain("row_tampered");
    }, 60_000);

    it("a sign-off nobody signed opens nothing, and verify says so", async () => {
      const here = await roomOfItsOwn();
      const obligation = "us-tcpa/quiet-hours";
      await here.database.insert(complianceSignoffs).values({
        obligation,
        signedBy: "Counsel",
        evidence: "https://example.com/memo",
        expiresOn: "2099-01-01",
        recordedBy: "someone",
      });
      expect(await listSignoffs(here.database, keyring)).toEqual([]);
      const errors = errorsOf(await verifyIn(here));
      expect(errors).toContain("signoff_unsigned");
      expect(errors).toContain("signoff_unrecorded");
    }, 60_000);

    it("a signed row with no ledger row beside it is still found", async () => {
      const here = await roomOfItsOwn();
      await here.database.insert(complianceSignoffs).values(
        signedSignoffRow(keyring, {
          obligation: "us-tcpa/quiet-hours",
          signedBy: "Counsel",
          evidence: "https://example.com/memo",
          expiresOn: "2099-01-01",
          recordedBy: "someone",
        })
      );
      expect(await listSignoffs(here.database, keyring)).toHaveLength(1);
      expect(errorsOf(await verifyIn(here))).toContain("signoff_unrecorded");
    }, 60_000);

    it("a real sign-off passes, and an edited one stops counting", async () => {
      const here = await roomOfItsOwn();
      const obligation = "us-tcpa/quiet-hours";
      await recordSignoff(
        here.database,
        {
          obligation,
          by: "Counsel",
          evidence: "https://example.com/memo",
          expiresOn: "2099-01-01",
          actor: "someone",
          reason: "Signed.",
          keyring,
        },
        async (transaction) => {
          await appendAuditEvent(
            transaction,
            {
              type: "signoff.recorded",
              actor: { kind: "operator" },
              rule: obligation.replaceAll("/", ":"),
            },
            { keyring: undefined, now }
          );
        }
      );
      expect(await listSignoffs(here.database, keyring)).toHaveLength(1);
      expect(errorsOf(await verifyIn(here))).toEqual([]);
      await here.pool.query(
        `UPDATE compliance_signoffs SET expires_on = '2199-01-01'`
      );
      expect(await listSignoffs(here.database, keyring)).toEqual([]);
      expect(errorsOf(await verifyIn(here))).toContain("signoff_unsigned");
    }, 60_000);

    it("an override with no ledger row is found", async () => {
      const here = await roomOfItsOwn();
      await here.database.insert(controlPlaneOverrides).values({
        path: "markets.us.status",
        value: "beta",
        updatedBy: "someone",
        reason: "Nobody ran pnpm ctl for this.",
      });
      expect(errorsOf(await verifyIn(here))).toContain("override_unrecorded");
    }, 60_000);

    it("production fails with no checkpoint, and development says so", async () => {
      const here = await roomOfItsOwn();
      await appendRows(here, { person: "5".repeat(32), count: 1 });
      const inProduction = await verifyLedger(here.database, {
        keyring,
        anchor: undefined,
        cell: "real",
        now: now(),
        ctl,
        production: true,
      });
      expect(errorsOf(inProduction)).toContain("checkpoint_stale");
      const inDevelopment = await verifyIn(here);
      expect(errorsOf(inDevelopment)).not.toContain("checkpoint_stale");
      expect(inDevelopment.findings.map((finding) => finding.code)).toContain(
        "checkpoint_stale"
      );
    }, 60_000);

    it("production fails on a checkpoint left to go stale", async () => {
      const here = await roomOfItsOwn();
      await appendRows(here, { person: "6".repeat(32), count: 1 });
      await checkpointIn(here, now() - 3 * 60 * 60 * 1000);
      const result = await verifyLedger(here.database, {
        keyring,
        anchor: undefined,
        cell: "real",
        now: now(),
        ctl,
        production: true,
      });
      expect(errorsOf(result)).toContain("checkpoint_stale");
    }, 60_000);

    it("a ledger with nothing on it has nothing to be late with", async () => {
      const here = await roomOfItsOwn();
      const result = await verifyLedger(here.database, {
        keyring,
        anchor: undefined,
        cell: "real",
        now: now(),
        ctl,
        production: true,
      });
      expect(errorsOf(result)).toEqual(["anchor_unavailable"]);
    }, 60_000);
  });

  describe("the daily cap, on many connections at once", () => {
    it("lets through what it allows and no more, for one person across threads", async () => {
      const database = writer();
      const { identity } = await provisionChannelIdentity(database, {
        channel: "imessage",
        externalId: "+12025550123",
        market: "us",
        method: "verified_phone",
        syntheticEmail: "cap@channel.invalid",
      });
      const threads = await Promise.all(
        ["a", "b"].map((name) =>
          ensureConversation(database, {
            channel: "imessage",
            providerConversationId: `thread-${name}`,
            userId: identity.userId,
            market: "us",
          })
        )
      );
      const since = new Date(Date.now() - 60_000);
      const places = await Promise.all(
        Array.from({ length: 24 }, (_, index) =>
          reserveProactivePlace(database, {
            userIds: [identity.userId],
            since,
            cap: 8,
            conversationId: threads[index % 2] ?? "",
            channel: "imessage",
            idempotencyKey: `${proactiveKeyPrefix}due-${String(index)}`,
            body: "a reminder",
          })
        )
      );
      expect(
        places.filter((place) => place.outcome === "reserved")
      ).toHaveLength(8);
      expect(places.filter((place) => place.outcome === "full")).toHaveLength(
        16
      );
      expect(
        await countProactiveSent(database, {
          userIds: [identity.userId],
          since,
        })
      ).toBe(8);
      // The same one again is no new place, and it does not read as a failure either.
      const again = await reserveProactivePlace(database, {
        userIds: [identity.userId],
        since,
        cap: 8,
        conversationId: threads[0] ?? "",
        channel: "imessage",
        idempotencyKey: `${proactiveKeyPrefix}due-${String(
          places.findIndex((place) => place.outcome === "reserved")
        )}`,
        body: "a reminder",
      });
      expect(again.outcome).toBe("already");
    }, 60_000);
  });

  describe("the routine cap, on many connections at once (cold audit 140)", () => {
    it("lets ten routines with a worker through for one person, and no more, however many are made at once", async () => {
      const database = writer();
      // The service reads the process's own handle: here, this server's writer.
      // SAFETY: node-postgres implements the same query-builder contract, and only the driver changes.
      const spy = vi
        .spyOn(Database, "db", "get")
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real service on a real server.
        .mockReturnValue(database as never);
      try {
        const scope = { userId: "capped", workspaceId: "workspace:capped" };
        await ensureScope(scope);
        // Every connection open before the creates start, so they run at once and not each on a
        // connection the last one has just let go.
        await Promise.all(
          Array.from({ length: 16 }, () =>
            writerPool.query("select pg_sleep(0.2)")
          )
        );
        const at = new Date("2026-09-01T12:00:00.000Z");
        const made = await Promise.allSettled(
          Array.from({ length: 16 }, (_, index) =>
            createScheduledAgentJob(
              scope,
              {
                conversationChannel: "imessage",
                conversationId: "imessage:capped",
                missedRunPolicy: "run_latest",
                // Their words, worded from the deployed seeds (registry batch 7b, PRG238).
                prompt: jobWords({
                  request: `Check the thing, ${String(index)}.`,
                  assignment: "",
                }).asked[0],
                prompts: jobWords({ request: "", assignment: "" }).prompts,
                timing: {
                  kind: "interval",
                  anchoredAt: "2026-09-01T12:00:00.000Z",
                  everyMinutes: 60,
                },
              },
              at
            )
          )
        );
        expect(
          made.filter((each) => each.status === "fulfilled"),
          "routines made at once went past the cap of ten"
        ).toHaveLength(10);
        expect(made.filter((each) => each.status === "rejected")).toHaveLength(
          6
        );
      } finally {
        spy.mockRestore();
      }
    }, 60_000);
  });

  describe("a row past its time", () => {
    it("can go, once it has, and only then", async () => {
      const database = writer();
      const { id } = await appendAuditEvent(
        database,
        {
          type: "connector.read",
          actor: { kind: "agent" },
          at: Date.parse("2020-01-01T00:00:00Z"),
        },
        { keyring, now }
      );
      await writerPool
        .query("UPDATE audit_events SET reason_code = 'x' WHERE id = $1", [id])
        .then(
          () => {
            throw new Error("That update should have been refused.");
          },
          (cause: unknown) => {
            expect(String(cause)).toContain("append-only");
          }
        );
      await writerPool.query("DELETE FROM audit_events WHERE id = $1", [id]);
      const [row] = await database
        .select({ n: sql<string>`count(*)` })
        .from(auditEvents)
        .where(eq(auditEvents.id, id));
      expect(row?.n).toBe("0");
    });
  });

  describe("an answer by email and a forget of its mail at the same moment (SXR11)", () => {
    it("the claim waits for a forget holding the mail's row, and reads what the forget left", async () => {
      const database = writer();
      const { identity } = await provisionChannelIdentity(database, {
        channel: "telegram",
        externalId: "515151",
        market: "us",
        method: "channel_sender",
        syntheticEmail: "claim-race@channel.invalid",
      });
      const conversationId = await ensureConversation(database, {
        channel: "telegram",
        providerConversationId: "claim-race",
        userId: identity.userId,
        market: "us",
      });
      const turnKey = "turn-claim-race";
      const providerEventId = "telegram:agent-mail:em_claim_race";
      await database.insert(agentMailMessages).values({
        userId: identity.userId,
        sourceId: "em_claim_race",
        conversationId,
        providerEventId,
        replyTo: "yash@example.com",
        messageId: "<em_claim_race@mail.example.com>",
        subject: "Re: The Goa trip",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      // Its line, taken up by the turn that answers it, kept in the clear as a row from before
      // sealing is, which reads as it is.
      await writerPool.query(
        `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, provider_event_id, claim_key)
         VALUES ($1, 'telegram', 'in', 'What time do we leave?', 'received', $2, $3)`,
        [conversationId, providerEventId, turnKey]
      );
      // A forget of "Goa" holds the row as `forgetInMailMessages` does, takes the subject out and
      // has not committed yet.
      const held = Promise.withResolvers<undefined>();
      const taken = Promise.withResolvers<undefined>();
      const forgetting = database.transaction(async (transaction) => {
        await transaction
          .select({ id: agentMailMessages.id })
          .from(agentMailMessages)
          .where(eq(agentMailMessages.sourceId, "em_claim_race"))
          .for("update", { of: agentMailMessages });
        await transaction
          .update(agentMailMessages)
          .set({ subject: "" })
          .where(eq(agentMailMessages.sourceId, "em_claim_race"));
        taken.resolve(undefined);
        await held.promise;
      });
      await taken.promise;
      // The turn's reply lands now, on another connection, and claims the mail's answer.
      const claiming = claimMailAnswer(database, {
        conversationId,
        turnKey,
        answerableSince: new Date(Date.now() - 24 * 60 * 60 * 1000),
      });
      // Only once the claim is waiting on the row does the forget commit.
      const waiting = async () => {
        const { rows } = await owner.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = 'ledger' AND wait_event_type = 'Lock'"
        );
        return rows[0]?.n ?? 0;
      };
      const deadline = Date.now() + 10_000;
      /* oxlint-disable eslint/no-await-in-loop -- Watching a backend start to wait, so this has to look again. */
      while ((await waiting()) === 0) {
        if (Date.now() > deadline) throw new Error("The claim never waited.");
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      held.resolve(undefined);
      await forgetting;
      const claimed = await claiming;
      // It answers, to the same address, and under no subject the forget had taken out.
      expect(claimed?.replyTo).toBe("yash@example.com");
      expect(claimed?.subject).toBe("");
    });
  });
});
