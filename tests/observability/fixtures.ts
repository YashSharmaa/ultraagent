/**
 * A throwaway database for the money and usage tests: the tree's migrations, then whatever the
 * schema files hold beyond the last one, the new cost and usage tables included, as a builder's
 * run needs before the round's one migration is generated (WX1). Made-up people only.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import * as schema from "@db/schema";
import * as costSchema from "@db/schema/costs";
import * as usageSchema from "@db/schema/usage";

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number(), tag: z.string() })),
});

export function moneyDatabase() {
  const client = new PGlite();
  const database = drizzle(client);
  const ready = (async () => {
    await migrate(database, { migrationsFolder: "db/migrations" });
    const journal = journalSchema.parse(
      JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"))
    );
    const last = journal.entries.at(-1);
    if (!last) throw new Error("There are no migrations.");
    const before = jsonObjectSchema.parse(
      JSON.parse(
        readFileSync(
          `db/migrations/meta/${String(last.idx).padStart(4, "0")}_snapshot.json`,
          "utf8"
        )
      )
    );
    const statements: readonly string[] = await generateMigration(
      // SAFETY: drizzle-kit wrote this snapshot itself, and reads it back in the shape it wrote.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Its own file, unchanged.
      before as Parameters<typeof generateMigration>[0],
      generateDrizzleJson(
        { ...schema, ...costSchema, ...usageSchema },
        z.string().parse(before.id)
      )
    );
    /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
    for (const statement of statements) await client.exec(statement);
    /* oxlint-enable eslint/no-await-in-loop */
  })();
  return { client, database, ready };
}

/** 32 hex characters, as a subject hash or a ref is. */
export function ref(seed: string) {
  return seed.repeat(32).slice(0, 32);
}

/** What the database said when it refused a write, read from drizzle's wrapped error. */
export async function refusal(write: Promise<unknown>) {
  const error = await write.then(
    () => undefined,
    (cause: unknown) => cause
  );
  if (!(error instanceof Error)) return "";
  return error.cause instanceof Error ? error.cause.message : error.message;
}
