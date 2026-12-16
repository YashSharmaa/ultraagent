/**
 * The schema files and the migrations say the same thing (AF20, the fresh-eyes audit's
 * scripts-db-tests-3). Every PGlite world in the tests applies the migrations and then whatever
 * the schema holds beyond them (`tests/helpers/living-world.ts`), so a schema change merged
 * without its migration passed every unit test and would fail on a real database's first migrate.
 * Two checks close that: against the last snapshot drizzle-kit wrote, nothing is left to generate;
 * and a database the migrations built from nothing has the same tables, columns, indexes and
 * constraints as one built from the schema alone, which also catches a migration's SQL edited by
 * hand away from its snapshot. (drizzle-kit's own `pushSchema` cannot do the second here: its
 * introspection drops the parameters of the queries it sends, so on 0.31.10 it fails on its first
 * table with a `$1` in it.)
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import * as schema from "@db/schema";

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number(), tag: z.string() })),
});

/** The snapshot drizzle-kit wrote with the last migration, as `living-world.ts` reads it. */
function lastSnapshot() {
  const journal = journalSchema.parse(
    JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"))
  );
  const last = journal.entries.at(-1);
  if (!last) throw new Error("There are no migrations.");
  return jsonObjectSchema.parse(
    JSON.parse(
      readFileSync(
        `db/migrations/meta/${String(last.idx).padStart(4, "0")}_snapshot.json`,
        "utf8"
      )
    )
  );
}

/** What a database holds in `public`, one line per column, index and constraint. */
async function catalogLinesOf(client: PGlite) {
  const lines = z.array(z.object({ line: z.string() }));
  const read = async (query: string) =>
    lines.parse((await client.query(query)).rows).map((row) => row.line);
  return [
    ...(await read(
      `SELECT format('column %s.%s %s %s default %s', table_name, column_name, data_type,
          is_nullable, coalesce(column_default, '-')) AS line
        FROM information_schema.columns WHERE table_schema = 'public'`
    )),
    ...(await read(
      `SELECT 'index ' || indexdef AS line FROM pg_indexes WHERE schemaname = 'public'`
    )),
    ...(await read(
      `SELECT format('constraint %s.%s %s', rel.relname, con.conname,
          pg_get_constraintdef(con.oid)) AS line
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace ns ON ns.oid = rel.relnamespace
        WHERE ns.nspname = 'public'`
    )),
  ].toSorted();
}

/**
 * Where the two differ in how Postgres prints a thing, not in what it allows, each with why. Each
 * must still differ, so one fixed comes off this list.
 */
const knownDifferences: Record<
  "onlyInTheMigrations" | "onlyInTheSchema",
  readonly string[]
> = {
  onlyInTheMigrations: [],
  onlyInTheSchema: [],
};

const fromMigrations = new PGlite();
const fromSchema = new PGlite();

afterAll(async () => {
  await fromMigrations.close();
  await fromSchema.close();
});

describe("the schema and the migrations (AF20)", () => {
  it("leaves nothing to generate after the last migration's snapshot", async () => {
    const before = lastSnapshot();
    const statements: readonly string[] = await generateMigration(
      // SAFETY: drizzle-kit wrote this snapshot itself, and reads it back in the shape it wrote.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Its own file, unchanged.
      before as Parameters<typeof generateMigration>[0],
      generateDrizzleJson(schema, z.string().parse(before.id))
    );
    expect(statements).toEqual([]);
  });

  it("builds the same database from the migrations as from the schema alone", async () => {
    await migrate(drizzle(fromMigrations), {
      migrationsFolder: "db/migrations",
    });
    const statements = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson(schema)
    );
    /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
    for (const statement of statements) {
      await fromSchema.exec(statement);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const migrated = new Set(await catalogLinesOf(fromMigrations));
    const declared = new Set(await catalogLinesOf(fromSchema));
    expect({
      onlyInTheMigrations: [...migrated].filter((line) => !declared.has(line)),
      onlyInTheSchema: [...declared].filter((line) => !migrated.has(line)),
    }).toEqual(knownDifferences);
  }, 120_000);
});
