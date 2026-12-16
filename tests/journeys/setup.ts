/**
 * The journeys' two module boundaries (plan C3, `mockComposition`), for every journey file: the
 * database is the file's own PGlite, and a channel's definition is handed back as written, so the
 * harness calls its routes and events itself. Nothing else is mocked: the composition root is the
 * production one (`compose/production.ts`), with its vendors answered by the lanes' fakes through
 * the trace proxy, as a lane's built server has them.
 */
import type * as EveChannels from "eve/channels";
import { vi } from "vitest";
import { journeyWiring } from "./wiring";

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    const { database } = journeyWiring();
    if (!database) throw new Error("No journey database: call journeyApp().");
    return database;
  },
}));
