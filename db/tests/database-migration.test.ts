import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const databases: PGlite[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
});

describe("database migrations", () => {
  it("creates a validated schema and keeps adoption migrations idempotent", async () => {
    const database = createDatabase();

    await applyMigration(database, "0000_fluffy_the_spike.sql");
    await applyMigration(database, "0001_better-auth.sql");
    await applyMigration(database, "0002_heavy_celestials.sql");
    await applyMigration(database, "0003_unusual_fabian_cortez.sql");
    await applyMigration(database, "0004_kind_manta.sql");
    await applyMigration(database, "0005_brave_kang.sql");
    await applyMigration(database, "0006_illegal_tattoo.sql");
    await applyMigration(database, "0007_known_fenris.sql");
    await applyMigration(database, "0000_fluffy_the_spike.sql");
    await applyMigration(database, "0001_better-auth.sql");

    await database.exec(`
      INSERT INTO workspaces VALUES ('workspace-1', '2026-01-01');
      INSERT INTO vault_items VALUES (
        'contact-1',
        'workspace-1',
        'contact',
        'Checkout',
        '',
        '2026-01-01',
        '2026-01-01'
      );
    `);
    await applyMigration(database, "0008_black_sandman.sql");
    await applyMigration(database, "0009_cold_power_man.sql");
    await applyMigration(database, "0010_rapid_cerise.sql");
    await applyMigration(database, "0011_faulty_unicorn.sql");
    await applyMigration(database, "0012_harsh_domino.sql");
    await applyMigration(database, "0013_last_christian_walker.sql");
    await applyMigration(database, "0014_chief_tigra.sql");
    await applyMigration(database, "0015_red_stryfe.sql");

    const tables = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN (
           'workspaces',
           'workstreams',
           'workspace_memberships',
           'vault_items',
           'settings',
           'user_profiles',
           'agent_sessions',
           'browser_image_artifacts',
           'browser_sessions',
           'browser_traces',
           'browser_trace_domains',
           'browser_trace_events',
           'chats',
           'scheduled_agent_jobs',
           'scheduled_agent_runs',
           'encrypted_secrets',
           'control_plane_overrides',
           'control_plane_override_audit',
           'control_plane_decisions',
           'user',
           'session',
           'account',
           'verification'
         )`
    );
    const pendingConstraints = await pendingConstraintCount(database);

    expect(tables.rows[0]?.count).toBe(23);
    expect(pendingConstraints).toBe(0);
    await expect(
      database.query("SELECT id FROM vault_items WHERE id = 'contact-1'")
    ).resolves.toMatchObject({
      rows: [{ id: "contact-1" }],
    });
  }, 15_000);

  it("reconciles the pre-merge reply-anchor migration", async () => {
    const database = createDatabase();
    await database.exec(`
      CREATE TABLE chats (session_id text PRIMARY KEY);
      CREATE TABLE scheduled_agent_jobs (
        id text PRIMARY KEY,
        reply_anchor_message_id text
      );
    `);

    await applyMigration(database, "0012_harsh_domino.sql");

    const columns = await database.query<{ columnName: string }>(`
      SELECT column_name AS "columnName"
      FROM information_schema.columns
      WHERE (table_name = 'chats' AND column_name = 'channel')
         OR (table_name = 'scheduled_agent_jobs' AND column_name = 'reply_anchor_message_id')
      ORDER BY column_name
    `);

    expect(columns.rows).toEqual([
      { columnName: "channel" },
      { columnName: "reply_anchor_message_id" },
    ]);
  });

  it("preserves legacy rows while enforcing constraints for new writes", async () => {
    const database = createDatabase();
    await database.exec(legacyRuntimeSchema);
    await database.exec(`
      INSERT INTO vault_items
      VALUES (
        'legacy-item',
        'orphan-workspace',
        'legacy-kind',
        'Legacy',
        '',
        '2026-01-01',
        '2026-01-01'
      );
      INSERT INTO chats (
        session_id,
        workspace_id,
        title,
        created_at,
        updated_at
      ) VALUES (
        'legacy-chat',
        'orphan-workspace',
        'Legacy',
        '2026-01-01',
        '2026-01-01'
      );
      `);

    await applyMigration(database, "0000_fluffy_the_spike.sql");
    await applyMigration(database, "0002_heavy_celestials.sql");

    const vault = await database.query<{ id: string; kind: string }>(
      "SELECT id, kind FROM vault_items WHERE id = 'legacy-item'"
    );
    const chat = await database.query<{
      costUsd: number | null;
      inputTokens: number;
      outputTokens: number;
    }>(`SELECT
      cost_usd AS "costUsd",
      input_tokens AS "inputTokens",
      output_tokens AS "outputTokens"
    FROM chats
    WHERE session_id = 'legacy-chat'`);

    expect(vault.rows).toEqual([{ id: "legacy-item", kind: "legacy-kind" }]);
    expect(chat.rows).toEqual([
      { costUsd: null, inputTokens: 0, outputTokens: 0 },
    ]);
    expect(await pendingConstraintCount(database)).toBe(14);
    await expect(
      database.exec(`
        INSERT INTO vault_items
        VALUES (
          'new-invalid',
          'orphan-workspace',
          'legacy-kind',
          'Invalid',
          '',
          '2026-01-01',
          '2026-01-01'
        )
        `)
    ).rejects.toThrow(/constraint/);
  }, 15_000);

  it("adopts existing Better Auth tables without changing their rows", async () => {
    const database = createDatabase();
    await database.exec(legacyAuthSchema);
    await database.exec(`
      INSERT INTO "user" (
        id,
        name,
        email,
        "emailVerified",
        "createdAt",
        "updatedAt"
      ) VALUES (
        'auth-user',
        'Auth User',
        'auth@example.com',
        false,
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z'
      );
      INSERT INTO "account" (
        id,
        issuer,
        "accountId",
        "providerId",
        "userId",
        "createdAt",
        "updatedAt"
      ) VALUES (
        'auth-account',
        'credential',
        'auth-user',
        'credential',
        'auth-user',
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z'
      );
      INSERT INTO "session" (
        id,
        "expiresAt",
        token,
        "createdAt",
        "updatedAt",
        "userId"
      ) VALUES (
        'auth-session',
        '2027-01-01T00:00:00Z',
        'auth-token',
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z',
        'auth-user'
      );
      INSERT INTO "verification" (
        id,
        identifier,
        value,
        "expiresAt",
        "createdAt",
        "updatedAt"
      ) VALUES (
        'auth-verification',
        '+12125550123',
        'hashed-code',
        '2027-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z'
      );
    `);

    await applyMigration(database, "0001_better-auth.sql");
    await applyMigration(database, "0001_better-auth.sql");
    await database.exec(`
      UPDATE "user"
      SET "phoneNumber" = '+12125550123', "phoneNumberVerified" = true
      WHERE id = 'auth-user'
    `);

    const rows = await database.query<{
      accountId: string;
      sessionId: string;
      userId: string;
      verificationId: string;
    }>(`
      SELECT
        "account".id AS "accountId",
        "session".id AS "sessionId",
        "user".id AS "userId",
        "verification".id AS "verificationId"
      FROM "user"
      JOIN "account" ON "account"."userId" = "user".id
      JOIN "session" ON "session"."userId" = "user".id
      JOIN "verification" ON "verification".identifier = "user"."phoneNumber"
    `);

    expect(rows.rows).toEqual([
      {
        accountId: "auth-account",
        sessionId: "auth-session",
        userId: "auth-user",
        verificationId: "auth-verification",
      },
    ]);
    await expect(
      database.exec(`
        INSERT INTO "session" (
          id,
          "expiresAt",
          token,
          "createdAt",
          "updatedAt",
          "userId"
        ) VALUES (
          'orphan-session',
          now(),
          'orphan-token',
          now(),
          now(),
          'missing-user'
        )
      `)
    ).rejects.toThrow(/foreign key constraint/);
  }, 15_000);
});

/** One root or part of a chain's leg, as the tasks table holds it, with nothing else it needs. */
const chainTask = (id: string, root: string, origin: string, at: string) =>
  `INSERT INTO "background_tasks" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "root_id", "kind", "label", "request", "assignment", "step_limit", "deadline_at", "budget_micros", "trace_id", "origin_turn_key", "created_at") VALUES ('${id}', '00000000-0000-4000-8000-000000000001', 'u', 'in', 'telegram', 's', '${root}', 'research', 'leg', 'r', 'a', 10, '2026-11-13T00:00:00Z', 1000, 't', '${origin}', '${at}');`;

describe("the beta-gate round's second migration (0058, decision B2X1)", () => {
  it("moves a twin chain leg's key aside, so one task per leg can hold on what a database already has", async () => {
    // Every migration before 0058, as a database that already ran them holds them.
    const before = mkdtempSync(join(tmpdir(), "before-0058-"));
    cpSync("db/migrations", before, { recursive: true });
    const journalFile = join(before, "meta", "_journal.json");
    const journal = z
      .looseObject({ entries: z.array(z.looseObject({ tag: z.string() })) })
      .parse(JSON.parse(readFileSync(journalFile, "utf8")));
    // Only what came before it: a later migration left in would mark 0058 as run (B4X).
    const at = journal.entries.findIndex(
      ({ tag }) => tag === "0058_beta_gate_2"
    );
    if (at === -1) throw new Error("0058 is not in the journal.");
    writeFileSync(
      journalFile,
      JSON.stringify({
        ...journal,
        entries: journal.entries.slice(0, at),
      })
    );
    const client = createDatabase();
    const database = drizzle(client);
    await migrate(database, { migrationsFolder: before });
    // Two looks of one chain that both started its leg, before RW10: the same key on two roots.
    // A part carries its root's key, and another chain's leg its own. Nothing else is needed here.
    await client.exec("SET session_replication_role = replica;");
    const first = "00000000-0000-4000-8000-00000000000a";
    const twin = "00000000-0000-4000-8000-00000000000b";
    const part = "00000000-0000-4000-8000-00000000000c";
    const other = "00000000-0000-4000-8000-00000000000d";
    const leg = "chain:c1:0:1:1";
    await client.exec(
      [
        // The chat the jobs are in: a later migration rewrites each job's row (0102's pieces), and
        // a job's row is held to its conversation, as every real one is.
        `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ('00000000-0000-4000-8000-000000000001', 'telegram', 'p-0058', 'u', 'in');`,
        chainTask(first, first, leg, "2026-11-12T10:00:00Z"),
        chainTask(twin, twin, leg, "2026-11-12T10:00:01Z"),
        chainTask(part, first, leg, "2026-11-12T10:00:02Z"),
        chainTask(other, other, "chain:c2:0:1:1", "2026-11-12T10:00:03Z"),
      ].join("\n")
    );
    await client.exec("SET session_replication_role = DEFAULT;");
    await migrate(database, { migrationsFolder: "db/migrations" });
    const keys = await client.query<{ id: string; origin_turn_key: string }>(
      `SELECT "id", "origin_turn_key" FROM "background_tasks" ORDER BY "created_at"`
    );
    expect(keys.rows).toEqual([
      { id: first, origin_turn_key: leg },
      { id: twin, origin_turn_key: `${leg}:twin:${twin}` },
      { id: part, origin_turn_key: leg },
      { id: other, origin_turn_key: "chain:c2:0:1:1" },
    ]);
    // And from here a second root of one leg is refused.
    await client.exec("SET session_replication_role = replica;");
    await expect(
      client.exec(
        chainTask(
          "00000000-0000-4000-8000-00000000000e",
          "00000000-0000-4000-8000-00000000000e",
          leg,
          "2026-11-13T10:00:00Z"
        )
      )
    ).rejects.toThrow(/background_tasks_chain_leg_uidx/);
  }, 120_000);
});

/** A beta invite with the given columns, for the round's checks on it. */
const invite = (columns: string, values: string) =>
  `INSERT INTO "beta_invites" ("market", "code_hash", "issued_by", "issued_at", "expires_at"${columns}) VALUES ('au', '${"a".repeat(64)}', 'founder', '2026-11-13T00:00:00Z', '2026-12-01T00:00:00Z'${values});`;

/** An operator's acknowledgement of AL21 in India, until a time and for a reason. */
const ack = (until: string, reason: string) =>
  `INSERT INTO "ops_alert_acks" ("rule", "scope", "firing_since", "reason", "at", "until") VALUES ('AL21', 'market:in', '2026-11-13T00:00:00Z', '${reason}', '2026-11-13T01:00:00Z', '${until}');`;

/** The migrations folder as it stood up to a migration, before it or with it, for a test of that one. */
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

describe("the beta-gate round's fourth migration (0059, decision B4X)", () => {
  it("adds the round's columns and table to a database that holds rows, and its checks refuse what they should", async () => {
    // Every migration before 0059, with one task already in it, as the founders' database holds.
    const before = migrationsUpTo("0059_beta_gate_4", { with: false });
    const client = createDatabase();
    const database = drizzle(client);
    await migrate(database, { migrationsFolder: before });
    const task = "00000000-0000-4000-8000-0000000000f1";
    await client.exec("SET session_replication_role = replica;");
    await client.exec(chainTask(task, task, "turn:t1", "2026-11-13T10:00:00Z"));
    await client.exec("SET session_replication_role = DEFAULT;");
    // Up to 0059 and no further: a later migration may widen what it refuses (0060, BM4).
    await migrate(database, {
      migrationsFolder: migrationsUpTo("0059_beta_gate_4", { with: true }),
    });
    // A task that was there keeps its row, and no pause is counted against its crash retry (PJ5).
    const pauses = await client.query<{ pauses: number }>(
      `SELECT "pauses" FROM "background_tasks" WHERE "id" = '${task}'`
    );
    expect(pauses.rows).toEqual([{ pauses: 0 }]);
    const refused = async (statement: string, check: RegExp) => {
      await client.exec("SET session_replication_role = replica;");
      await expect(client.exec(statement)).rejects.toThrow(check);
      await client.exec("SET session_replication_role = DEFAULT;");
    };
    // A cohort off the closed list, and a window outside 1 to 90 days (TV3, TV4).
    await refused(
      invite(', "cohort"', ", 'friends'"),
      /beta_invites_cohort_check/
    );
    await refused(
      invite(', "window_days"', ", 0"),
      /beta_invites_window_check/
    );
    await refused(
      invite(', "window_days"', ", 91"),
      /beta_invites_window_check/
    );
    // A rule past AL21, an acknowledgement past a week, and a reason with words in it (SQ7).
    await refused(
      `INSERT INTO "ops_alert_states" ("rule", "scope", "evaluated_at") VALUES ('AL22', 'cell', '2026-11-13T00:00:00Z');`,
      /ops_alert_states_rule_check/
    );
    await refused(
      ack("2026-11-20T01:00:01Z", "known_runaway"),
      /ops_alert_acks_until_check/
    );
    await refused(
      ack("2026-11-14T01:00:00Z", "a sentence"),
      /ops_alert_acks_reason_check/
    );
    await client.exec(ack("2026-11-20T01:00:00Z", "known_runaway"));
  }, 120_000);
});

/** An alert's state row with this rule and scope, for 0060's checks. */
const state = (rule: string, scope: string) =>
  `INSERT INTO "ops_alert_states" ("rule", "scope", "evaluated_at") VALUES ('${rule}', '${scope}', '2026-11-14T00:01:00Z');`;

describe("the founders' best-model migration (0060, decision BM4)", () => {
  it("lets AL22 and a moved route's scope in, on a database that holds alerts, and still refuses the rest", async () => {
    // Every migration before 0060, with an alert already firing, as the founders' database holds.
    const client = createDatabase();
    const database = drizzle(client);
    await migrate(database, {
      migrationsFolder: migrationsUpTo("0060_founders_best_model", {
        with: false,
      }),
    });
    await client.exec(
      `INSERT INTO "ops_alert_states" ("rule", "scope", "firing", "evaluated_at") VALUES ('AL21', 'market:in', 'page', '2026-11-14T00:00:00Z');`
    );
    const moved = "route:reply.openrouter.openai.out_of_credit";
    // Before it, neither the rule nor the scope fits.
    await expect(client.exec(state("AL22", "cell"))).rejects.toThrow(
      /ops_alert_states_rule_check/
    );
    await expect(client.exec(state("AL5", moved))).rejects.toThrow(
      /ops_alert_states_scope_check/
    );
    await migrate(database, { migrationsFolder: "db/migrations" });
    const kept = await client.query<{ rule: string; firing: string }>(
      `SELECT "rule", "firing" FROM "ops_alert_states"`
    );
    expect(kept.rows).toEqual([{ rule: "AL21", firing: "page" }]);
    await client.exec(state("AL22", moved));
    await client.exec(
      `INSERT INTO "ops_alert_events" ("rule", "scope", "kind", "severity", "at", "value") VALUES ('AL22', '${moved}', 'fired', 'page', '2026-11-14T00:01:00Z', 1);`
    );
    await client.exec(
      `INSERT INTO "ops_alert_acks" ("rule", "scope", "firing_since", "reason", "at", "until") VALUES ('AL22', '${moved}', '2026-11-14T00:01:00Z', 'topping_up', '2026-11-14T00:02:00Z', '2026-11-15T00:02:00Z');`
    );
    // Past AL22, a person, and a word are refused as before.
    await expect(client.exec(state("AL23", "cell"))).rejects.toThrow(
      /ops_alert_states_rule_check/
    );
    await expect(
      client.exec(state("AL22", "person:61400000042"))
    ).rejects.toThrow(/ops_alert_states_scope_check/);
    await expect(
      client.exec(state("AL22", "route:somebody wrote this"))
    ).rejects.toThrow(/ops_alert_states_scope_check/);
  }, 120_000);
});

function createDatabase() {
  const database = new PGlite();
  databases.push(database);
  return database;
}

async function applyMigration(database: PGlite, name: string) {
  const migration = await readFile(
    new URL(`../migrations/${name}`, import.meta.url),
    "utf8"
  );
  /* oxlint-disable eslint/no-await-in-loop -- SQL migration statements must execute in file order. */
  for (const statement of migration.split("--> statement-breakpoint")) {
    if (statement.trim()) await database.exec(statement);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

async function pendingConstraintCount(database: PGlite) {
  const result = await database.query<{ count: number }>(
    `SELECT count(*)::int AS count
     FROM pg_constraint
     WHERE NOT convalidated
       AND connamespace = 'public'::regnamespace`
  );
  return result.rows[0]?.count;
}

const legacyRuntimeSchema = `
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );
  CREATE TABLE workspace_memberships (
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, user_id)
  );
  CREATE TABLE vault_items (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    account TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE settings (
    workspace_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (workspace_id, key)
  );
  CREATE TABLE agent_sessions (
    session_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    created_by_user_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE browser_sessions (
    session_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    created_by_user_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE chats (
    session_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE encrypted_secrets (
    workspace_id TEXT NOT NULL,
    namespace TEXT NOT NULL,
    id TEXT NOT NULL,
    encrypted_value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, namespace, id)
  );
`;

const legacyAuthSchema = `
  CREATE TABLE "user" (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    "emailVerified" BOOLEAN DEFAULT false NOT NULL,
    image TEXT,
    "createdAt" TIMESTAMPTZ DEFAULT now() NOT NULL,
    "updatedAt" TIMESTAMPTZ DEFAULT now() NOT NULL
  );
  CREATE TABLE "account" (
    id TEXT PRIMARY KEY,
    issuer TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMPTZ,
    "refreshTokenExpiresAt" TIMESTAMPTZ,
    scope TEXT,
    password TEXT,
    "createdAt" TIMESTAMPTZ DEFAULT now() NOT NULL,
    "updatedAt" TIMESTAMPTZ NOT NULL
  );
  CREATE UNIQUE INDEX "account_issuer_accountId_uidx"
    ON "account" (issuer, "accountId");
  CREATE INDEX "account_userId_idx" ON "account" ("userId");
  CREATE TABLE "session" (
    id TEXT PRIMARY KEY,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    token TEXT NOT NULL UNIQUE,
    "createdAt" TIMESTAMPTZ DEFAULT now() NOT NULL,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
  );
  CREATE INDEX "session_userId_idx" ON "session" ("userId");
  CREATE TABLE "verification" (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "createdAt" TIMESTAMPTZ DEFAULT now() NOT NULL,
    "updatedAt" TIMESTAMPTZ DEFAULT now() NOT NULL
  );
  CREATE INDEX "verification_identifier_idx"
    ON "verification" (identifier);
`;
