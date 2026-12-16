/**
 * The migrated database's file: every migration run once into a PGlite and dumped, kept under the
 * machine's temporary folder by a hash of the migrations themselves, so a run made with the same
 * migrations loads it and a changed migration makes a new one. Written whole and then renamed, so
 * a run beside this one never reads half of it.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

const migrationsFolder = "db/migrations";

function migratedFile() {
  const hash = createHash("sha256");
  for (const name of readdirSync(migrationsFolder).toSorted()) {
    if (!name.endsWith(".sql")) continue;
    hash.update(name);
    hash.update(readFileSync(join(migrationsFolder, name)));
  }
  hash.update(readFileSync(join(migrationsFolder, "meta", "_journal.json")));
  return join(
    tmpdir(),
    "ultra-journeys",
    `migrated-${hash.digest("hex").slice(0, 16)}.tar`
  );
}

/** The migrated database's file, made now if this machine has none for these migrations. */
export async function migratedDatabase() {
  const file = migratedFile();
  if (existsSync(file)) return file;
  const pglite = new PGlite();
  await migrate(drizzle(pglite), { migrationsFolder });
  const dump = await pglite.dumpDataDir("none");
  await pglite.close();
  mkdirSync(join(tmpdir(), "ultra-journeys"), { recursive: true });
  const partial = `${file}.${String(process.pid)}.partial`;
  writeFileSync(partial, new Uint8Array(await dump.arrayBuffer()));
  renameSync(partial, file);
  return file;
}
