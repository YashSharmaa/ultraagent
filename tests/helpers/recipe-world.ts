/**
 * The tree's schema with the recipe tables on top (workspace round, HX-F), on a throwaway PGlite:
 * the migrations, then whatever the schema files and `db/schema/code-recipes.ts` hold beyond the
 * last one, as the round's one migration will once the integrator lists the recipe tables in
 * `db/schema/index.ts`. Made-up people only.
 */
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import type { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import * as treeSchema from "@db/schema";
import * as recipeSchema from "@db/schema/code-recipes";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";

type Database = ReturnType<typeof drizzle>;

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number() })),
});

export async function applySchemaWithRecipes(
  client: PGlite,
  database: Database
) {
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
      { ...treeSchema, ...recipeSchema },
      z.string().parse(before.id)
    )
  );
  /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
  for (const statement of statements) {
    await client.exec(statement);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** Someone on Telegram in India, with their conversation. */
export async function seedRecipePerson(database: Database, chat: number) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "in",
    method: "channel_sender",
    syntheticEmail: `person-${String(chat)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "in",
  });
  return { userId: identity.userId, conversationId };
}
