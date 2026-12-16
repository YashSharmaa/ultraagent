/**
 * What the journeys' database mock hands out (`setup.ts`): the file's own database, set by
 * `journeyApp()`. A setup file and its test file share one module graph, so this one value is the
 * file's own.
 */
import type { TestDatabase } from "./database";

interface Wiring {
  database?: TestDatabase["db"];
}

const wiring: Wiring = {};

export function journeyWiring(): Wiring {
  return wiring;
}
