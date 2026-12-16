/**
 * A person's memory is filed under a digest the framework works out, and the migration that moved
 * it there works out the same digest in SQL. If either moves, memory is left behind with nothing
 * said, so this runs the real migration on rows and compares against the framework's own function.
 */
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import profileMemory from "@agent/memory/profile";
import workstreamsMemory from "@agent/memory/workstreams";
// The framework exports no function for this, so this goes to the file its provider uses.
import { createMemoryScope } from "../node_modules/eve/dist/src/shared/memory-state.js";

const migration = readFileSync(
  "db/migrations/0032_stable_stored_keys.sql",
  "utf8"
);

const tables = `
  CREATE TABLE memory_documents (
    key text PRIMARY KEY, workspace_id text, content text NOT NULL, updated_at timestamptz NOT NULL
  );
  CREATE TABLE verification (id text PRIMARY KEY, identifier text NOT NULL);
  CREATE TABLE "session" (id text PRIMARY KEY);
`;

async function afterMigration(seed: string) {
  const database = new PGlite();
  await database.exec(tables);
  await database.exec(seed);
  await database.exec(migration.replaceAll("--> statement-breakpoint", ""));
  return database;
}

describe("the migration of stored keys", () => {
  it("names the namespace the migration moved memory to", () => {
    expect(profileMemory.namespace).toBe("profile-memory-v1");
  });

  it("files a document exactly where the framework will look for it", async () => {
    const workspace = "personal:0123456789abcdef";
    const database = await afterMigration(
      `INSERT INTO memory_documents VALUES ('memscope1_old', '${workspace}', 'facts', now())`
    );
    const { rows } = await database.query<{ key: string }>(
      "SELECT key FROM memory_documents WHERE content = 'facts'"
    );
    expect(rows).toEqual([
      {
        key: createMemoryScope({
          namespace: "profile-memory-v1",
          scope: workspace,
          slot: "profile",
        }).key,
      },
    ]);
    await database.close();
  });

  it("keeps one document per workspace, the newest, and leaves what it cannot place", async () => {
    const database = await afterMigration(`
      INSERT INTO memory_documents VALUES
        ('old-a', 'personal:a', 'older', '2026-01-01'),
        ('old-b', 'personal:a', 'newer', '2026-02-01'),
        ('old-c', NULL, 'nobody''s', '2026-01-01');
    `);
    const { rows } = await database.query<{ key: string; content: string }>(
      "SELECT key, content FROM memory_documents ORDER BY content"
    );
    expect(rows.find(({ content }) => content === "older")?.key).toBe("old-a");
    expect(rows.find(({ content }) => content === "nobody's")?.key).toBe(
      "old-c"
    );
    expect(rows.find(({ content }) => content === "newer")?.key).toBe(
      createMemoryScope({
        namespace: "profile-memory-v1",
        scope: "personal:a",
        slot: "profile",
      }).key
    );
    await database.close();
  });

  it("takes a texted code's leftovers and the sessions from that sign-in, and nothing else", async () => {
    const database = await afterMigration(`
      INSERT INTO verification VALUES ('a', '+12025550123'), ('b', 'link-eve:["u","x"]');
      INSERT INTO "session" VALUES ('s');
    `);
    const left = await database.query<{ id: string }>(
      "SELECT id FROM verification"
    );
    expect(left.rows).toEqual([{ id: "b" }]);
    const sessions = await database.query<{ id: string }>(
      'SELECT id FROM "session"'
    );
    expect(sessions.rows).toEqual([]);
    await database.close();
  });
});

/**
 * Saved work (workstreams) was filed the same way until round 2 (cold audit 71): with no namespace,
 * under a digest of the folder the agent ran from, so a move from a checkout to the image, or a
 * second worktree on the same database, left everyone's open work out of recall and the find,
 * read and forget tools. 0072 moves each row to the key `workstreams-v1` gives its workspace.
 */
/** Where the framework looks for a workspace's saved work under the named namespace. */
function keyOf(workspace: string) {
  return createMemoryScope({
    namespace: "workstreams-v1",
    scope: workspace,
    slot: "workstreams",
  }).key;
}

describe("the migration of saved work's keys (cold audit 71)", () => {
  const moved = readdirSync("db/migrations").find((name) =>
    name.startsWith("0072_")
  );

  async function afterWorkstreamsMigration(seed: string) {
    const database = new PGlite();
    await database.exec(`
      CREATE TABLE workstreams (
        workspace_id text NOT NULL, scope_key text NOT NULL, id text NOT NULL,
        content text, updated_at timestamptz NOT NULL,
        PRIMARY KEY (workspace_id, scope_key, id)
      );
      CREATE TABLE app_deletions (id text PRIMARY KEY);
      CREATE TABLE incognito_holds (id text PRIMARY KEY);
      CREATE TABLE connector_accounts (id text PRIMARY KEY);
    `);
    await database.exec(seed);
    if (moved === undefined) throw new Error("There is no migration 0072.");
    await database.exec(
      readFileSync(`db/migrations/${moved}`, "utf8").replaceAll(
        "--> statement-breakpoint",
        ""
      )
    );
    return database;
  }

  it("names the namespace the migration moved saved work to", () => {
    expect(
      workstreamsMemory.namespace,
      "saved work is still keyed to the folder the agent runs from"
    ).toBe("workstreams-v1");
  });

  it("files each workstream exactly where the framework will look for it", async () => {
    const workspace = "personal:0123456789abcdef";
    const database = await afterWorkstreamsMigration(`
      INSERT INTO workstreams VALUES
        ('${workspace}', 'memscope1_mac', 'w1', 'plan', now()),
        ('${workspace}', 'memscope1_mac', 'w2', 'trip', now());
    `);
    const { rows } = await database.query<{ scope_key: string }>(
      "SELECT DISTINCT scope_key FROM workstreams"
    );
    expect(rows).toEqual([{ scope_key: keyOf(workspace) }]);
    await database.close();
  });

  it("moves the newest of one workstream kept under two folders, and leaves the other where it was", async () => {
    const database = await afterWorkstreamsMigration(`
      INSERT INTO workstreams VALUES
        ('personal:a', 'memscope1_mac', 'w1', 'older', '2026-01-01'),
        ('personal:a', 'memscope1_app', 'w1', 'newer', '2026-02-01');
    `);
    const { rows } = await database.query<{
      scope_key: string;
      content: string;
    }>("SELECT scope_key, content FROM workstreams ORDER BY content");
    expect(rows).toEqual([
      { scope_key: keyOf("personal:a"), content: "newer" },
      { scope_key: "memscope1_mac", content: "older" },
    ]);
    await database.close();
  });
});
