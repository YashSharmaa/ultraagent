/**
 * The switches on the setup page, read from the page and run through the real `ctl` on the
 * real config. Someone reaches for these on a bad day, so a wrong one has to fail here.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  controlPlaneDecisions,
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");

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

async function runCommand(...args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: () => undefined,
    production: true,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const explainTurkey = () =>
  runCommand(
    "explain",
    "--market",
    "tr",
    "--port",
    "channel",
    "--channel",
    "whatsapp"
  );

const setupSection = () => {
  const page = readFileSync("docs/deployment.md", "utf8");
  const start = page.indexOf("### WhatsApp, when it is turned on");
  const next = page.indexOf("\n### ", start + 1);
  return page.slice(start, next === -1 ? undefined : next);
};

const switches = Array.from(
  setupSection().matchAll(/pnpm ctl set (\S+) (\S+) --reason/gu),
  ([, path, value]) => ({ path: path ?? "", value: value ?? "" })
);

it("finds the three switches the page gives", () => {
  expect(switches.map(({ path }) => path)).toEqual([
    "rules.wa-lane-kill.enabled",
    "markets.tr.channels.whatsapp.enabled",
    "adapters.whatsapp-cloud.enabled",
  ]);
});

it.each(switches)("takes $path, and undoes it", async ({ path, value }) => {
  const before = await explainTurkey();

  const thrown = await runCommand(
    "set",
    path,
    value,
    "--reason",
    "From the page"
  );
  expect(thrown.err).toBe("");
  expect(thrown.code).toBe(0);
  expect(await database.select().from(controlPlaneOverrides)).toMatchObject([
    { path },
  ]);
  expect((await explainTurkey()).out).not.toBe(before.out);

  const undone = await runCommand("unset", path, "--reason", "Recovered");
  expect(undone.err).toBe("");
  expect(undone.code).toBe(0);
  expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
});

it("closes the lane by the rule the page names", async () => {
  await runCommand(
    "set",
    "rules.wa-lane-kill.enabled",
    "true",
    "--reason",
    "Order"
  );
  expect((await explainTurkey()).out).toContain("closed by kill switch");
});

it("refuses to open the lane everywhere, which would take a reviewed deploy", async () => {
  const refused = await runCommand(
    "set",
    "rules.wa-general-purpose.enabled",
    "false",
    "--reason",
    "Hoping"
  );
  expect(refused.code).not.toBe(0);
  expect(await database.select().from(controlPlaneOverrides)).toEqual([]);
});
