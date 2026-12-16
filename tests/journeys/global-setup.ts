/**
 * Every migration run once for the whole journey run, before any worker starts
 * (`migrated.ts`), so each journey file only loads the copy (`withTestDatabase`).
 */
import { migratedDatabase } from "./migrated";

export default async function setup() {
  await migratedDatabase();
}
