/**
 * The vendor items table on a throwaway PGlite, from its schema file, before the round's migration
 * makes it (DVC1). Once a migration holds it, the same statements find it there and do nothing.
 */
import type { PGlite } from "@electric-sql/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { vendorItems } from "@db/schema/vendor-items";

export async function applyVendorItemsTable(client: PGlite) {
  const found = await client.query<{ name: string | null }>(
    "select to_regclass('public.vendor_items')::text as name"
  );
  if (found.rows[0]?.name) return;
  const statements = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson({ vendorItems })
  );
  /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
  for (const statement of statements) await client.exec(statement);
  /* oxlint-enable eslint/no-await-in-loop */
}
