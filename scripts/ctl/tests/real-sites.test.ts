/**
 * `pnpm ctl real-sites`: the browser on real sites, per market, applying only at `internal`,
 * on real SQL, with every row audited. A plain `set` cannot turn it on (decision RV1).
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  controlPlaneDecisions,
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { listControlPlaneAudit } from "@db/services/control-plane";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");
const keys = new Map([
  ["AUDIT_MASTER_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["AUDIT_SIGNING_KEY", Buffer.alloc(32, 2).toString("base64")],
]);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(controlPlaneOverrides);
  await database.delete(controlPlaneOverrideAudit);
  await database.delete(controlPlaneDecisions);
});

afterAll(async () => {
  await client.close();
});

async function run(args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => keys.get(name),
    production: false,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const reason = ["--reason", "Founders testing real sites"];

describe("pnpm ctl real-sites", () => {
  it("turns it off and on again for one market, on the ledger, saying the status it applies at", async () => {
    const off = await run(["real-sites", "off", "--market", "us", ...reason]);
    expect(off.code).toBe(0);
    expect(off.out).toContain("us: real sites off");
    const on = await run(["real-sites", "on", "--market", "us", ...reason]);
    expect(on.code).toBe(0);
    // The US block stands at waitlist in the file, so on changes nothing until it is internal.
    expect(on.out).toMatch(/us: real sites on/u);
    expect(on.out).toContain("test sites only until it is back at internal");
    const audit = await listControlPlaneAudit(database);
    expect(
      audit.filter((row) => row.path === "markets.us.features.realSiteBrowsing")
    ).toHaveLength(2);
  });

  it("cannot be turned on by a plain set, only off", async () => {
    const refused = await run([
      "set",
      "markets.us.features.realSiteBrowsing",
      "true",
      ...reason,
    ]);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("pnpm ctl real-sites on");
    const off = await run([
      "set",
      "markets.us.features.realSiteBrowsing",
      "false",
      ...reason,
    ]);
    expect(off.code).toBe(0);
  });

  it("needs a market, a reason and on or off", async () => {
    expect(
      (await run(["real-sites", "maybe", "--market", "us", ...reason])).code
    ).not.toBe(0);
    expect((await run(["real-sites", "on", ...reason])).code).not.toBe(0);
    expect((await run(["real-sites", "on", "--market", "us"])).code).not.toBe(
      0
    );
  });
});
