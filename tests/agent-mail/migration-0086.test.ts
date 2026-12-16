/**
 * Migration 0086 on rows of the old shape (AMH13): a database taken to 0085, given an address the
 * address tool made (and so told in its own reply), then taken on. That address reads as told when
 * it was made, so nobody hears it a second time; one made after reads as untold until its line
 * goes. Also from nothing, as a fresh install runs it.
 */
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

// The first case runs every migration twice over (to 0085, then on), 5 s alone on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

const journalSchema = z.looseObject({
  entries: z.array(z.looseObject({ idx: z.number(), tag: z.string() })),
});

const folders: string[] = [];

/** The migrations folder as it stood before 0086: every file, and a journal that stops at 0085. */
function foldersUpTo0085() {
  const folder = mkdtempSync(join(tmpdir(), "migrations-0085-"));
  folders.push(folder);
  cpSync("db/migrations", folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = journalSchema.parse(
    JSON.parse(readFileSync(journalPath, "utf8"))
  );
  const kept = journal.entries.filter((entry) => entry.idx <= 85);
  expect(kept.at(-1)?.tag).toBe("0085_agent_address_retired");
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: kept }));
  return folder;
}

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

const toldRows = z.array(
  z.object({ local_part: z.string(), told: z.boolean() })
);

async function told(database: ReturnType<typeof drizzle>) {
  const result = await database.execute(
    sql.raw(
      `SELECT local_part, told_at IS NOT NULL AND told_at = created_at AS told FROM agent_mail_addresses ORDER BY local_part`
    )
  );
  return toldRows.parse(result.rows);
}

describe("migration 0086 on addresses made before it", () => {
  it("marks each address the tool made as told when it was made, and leaves a new one untold", async () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    await migrate(database, { migrationsFolder: foldersUpTo0085() });
    await database.execute(
      sql`INSERT INTO "user" (id, name, email) VALUES ('u1', 'Ana', 'u1@example.test'), ('u2', 'Ben', 'u2@example.test')`
    );
    await database.execute(
      sql`INSERT INTO agent_mail_addresses (user_id, market, local_part, created_at) VALUES ('u1', 'au', 'ana.k7m2p9qa3b', now() - interval '3 days')`
    );
    await migrate(database, { migrationsFolder: "db/migrations" });
    expect(await told(database)).toEqual([
      { local_part: "ana.k7m2p9qa3b", told: true },
    ]);
    await database.execute(
      sql`INSERT INTO agent_mail_addresses (user_id, market, local_part) VALUES ('u2', 'au', 'ben.ua')`
    );
    const after = await database.execute(
      sql.raw(
        `SELECT told_at IS NULL AS untold FROM agent_mail_addresses WHERE user_id = 'u2'`
      )
    );
    expect(after.rows).toEqual([{ untold: true }]);
    await pglite.close();
  });

  it("runs from nothing", async () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    await migrate(database, { migrationsFolder: "db/migrations" });
    expect(await told(database)).toEqual([]);
    await pglite.close();
  });
});
