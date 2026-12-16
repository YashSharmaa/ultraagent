/**
 * A journey's own database: PGlite, loaded from the copy every migration was run into once for the
 * whole run (`global-setup.ts`; plan C3, `withTestDatabase`). Migrating takes about a second;
 * loading the copy takes milliseconds, so a file never pays for the migrations and never sees
 * another file's rows. Within a file the scenarios share it, in order, as a lane's scenarios share its one
 * Postgres.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import * as schema from "@db/schema";
import { migratedDatabase } from "./migrated";

/** A value as Postgres writes it, untouched, as `psql -At` shows it. */
const asWritten = (value: string) => value;

/** One cell, as text, or nothing for a null. */
const cellSchema = z.string().nullable();

/** A fresh database for this file, migrated, with no rows of any other file. */
export async function withTestDatabase() {
  const migrated = new Blob([readFileSync(await migratedDatabase())]);
  const pglite = new PGlite({ loadDataDir: migrated });
  const db = drizzle({ client: pglite, schema });
  return {
    pglite,
    db,
    /** The value of the first column of the first row, as text, as the lanes' `psql -At` gives it. */
    async sql(query: string): Promise<string> {
      const types = await pglite.query<{ readonly oid: number }>(
        "select oid::int as oid from pg_type"
      );
      const parsers = Object.fromEntries(
        types.rows.map(({ oid }) => [oid, asWritten])
      );
      const result = await pglite.query(query, [], {
        rowMode: "array",
        parsers,
      });
      const [first] = z.array(z.array(cellSchema)).parse(result.rows);
      return first?.[0] ?? "";
    },
    close: () => pglite.close(),
  };
}

export type TestDatabase = Awaited<ReturnType<typeof withTestDatabase>>;
