/**
 * The sign-up page's funnel over a window longer than what is kept (cold audit 326): points and
 * hourly rollups both last 35 days, so a window reaching further back is counted from the last 35
 * days alone, and says it is an estimate rather than reading as a whole count.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { telemetryPoints } from "../schema/audit";
import { portalFunnel } from "../services/portal-funnel";

const client = new PGlite();
const database = drizzle(client);
const day = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-11-19T12:00:00Z");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  await database.insert(telemetryPoints).values([
    { name: "portal.view", value: 1, at: new Date(now - 5 * day) },
    { name: "portal.view", value: 1, at: new Date(now - 6 * day) },
  ]);
});

afterAll(async () => {
  await client.close();
});

describe("the sign-up funnel's window", () => {
  it("is whole, and no estimate, inside the 35 days kept", async () => {
    const counts = await portalFunnel(database, {
      since: new Date(now - 7 * day),
      now: new Date(now),
    });
    expect(counts.views).toBe(2);
    expect(counts.estimated).toBe(false);
  });

  it("says it is an estimate when the window reaches past what is kept", async () => {
    const counts = await portalFunnel(database, {
      since: new Date(now - 60 * day),
      now: new Date(now),
    });
    expect(counts.views).toBe(2);
    expect(counts.estimated).toBe(true);
  });
});
