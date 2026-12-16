/**
 * A live run's own record of what it made at a vendor that keeps it (DVC1), on a PGlite of its own
 * under the run's state folder, so the clearing lane (`scenarios/vendor-items/run.ts`) deletes
 * exactly those items afterwards, by their ids, and nothing else in the account. Real SQL, the real
 * table and the real queries the deployment uses; only the database is the run's own.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { vendorItemQueries, vendorItemSink } from "@compose/vendor-items";
import { applyVendorItemsTable } from "@tests/vendor-items/table";

/** Where a run under `stateDir` keeps its record. */
function vendorItemsRecordDir(stateDir: string) {
  return join(stateDir, "vendor-items");
}

export async function openVendorItemsRecord(stateDir: string) {
  const dir = vendorItemsRecordDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const client = new PGlite(dir);
  await applyVendorItemsTable(client);
  const database = drizzle(client);
  const queries = vendorItemQueries(database);
  const failed: string[] = [];
  const sink = vendorItemSink({
    record: queries.record,
    onError: ({ kind }) => {
      failed.push(kind);
    },
  });
  return {
    database,
    queries,
    sink,
    /** Kinds whose row could not be written: a run with any has lost track of an item. */
    failed: () => [...failed],
    async close() {
      await sink.settled();
      await client.close();
    },
  };
}
