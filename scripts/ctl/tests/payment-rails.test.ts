/**
 * `pnpm ctl payment-rails`: the one way a rail that moves money comes on, per market and status,
 * on real SQL, with every row audited. A plain `set` cannot turn one on (decision BK13).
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

const reason = ["--reason", "Founder testing with Stripe test mode"];

// Each case runs `pnpm ctl` writes that validate the whole control plane in a transaction: up to
// 1.2 s alone and 3.4 s under a load of 17, against the 5 s default it lost in full checks
// (known-issues, the load rows; decision DTS6).
describe("pnpm ctl payment-rails", { timeout: 15_000 }, () => {
  it("turns rails on in one market at one status, as two audited rows, statuses first", async () => {
    const on = await run([
      "payment-rails",
      "on",
      "--market",
      "us",
      "--status",
      "internal",
      ...reason,
    ]);
    expect(on.err).toBe("");
    expect(on.code).toBe(0);
    expect(on.out).toContain("us: payment rails on at internal");
    // Both rows in one transaction under the market's lock over its places (OBR4), so a stop
    // halfway leaves neither, and their order on the audit is one instant's.
    const audit = (await listControlPlaneAudit(database))
      .map((row) => [row.path, row.newValue])
      .toSorted((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right))
      );
    expect(audit).toEqual([
      ["markets.us.features.paymentRails", true],
      ["markets.us.payments.railsAt", ["internal"]],
    ]);
    const explained = await run([
      "explain",
      "--market",
      "ca",
      "--port",
      "payments",
    ]);
    expect(explained.out).toContain("toggle.payment_rails_off");
  });

  it("turns them off again, the flag with the last status", async () => {
    await run([
      "payment-rails",
      "on",
      "--market",
      "us",
      "--status",
      "internal",
      ...reason,
    ]);
    const off = await run([
      "payment-rails",
      "off",
      "--market",
      "us",
      "--status",
      "internal",
      ...reason,
    ]);
    expect(off.code).toBe(0);
    expect(off.out).toContain("us: payment rails off.");
    const flag = await run(["get", "markets.us.features.paymentRails"]);
    expect(flag.out).toContain("false");
  });

  it("refuses a plain set that would turn a rail on, at any depth, and takes one that turns it off", async () => {
    for (const [path, value] of [
      ["markets.us.features.paymentRails", "true"],
      ["markets.us.payments.railsAt", '["internal"]'],
      [
        "markets.us.payments",
        '{"modes":["link_token"],"railsAt":["internal"]}',
      ],
      ["markets.us.features", '{"paymentRails":true}'],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One stored row at a time, each refused.
      const refused = await run(["set", path, value, ...reason]);
      expect([path, refused.code]).toEqual([path, 1]);
      expect(refused.err).toContain("pnpm ctl payment-rails on");
    }
    expect(
      (
        await run([
          "set",
          "markets.us.features.paymentRails",
          "false",
          ...reason,
        ])
      ).code
    ).toBe(0);
  });

  it("refuses a rail where closed-beta testers stand, at internal with the founders (CBT2)", async () => {
    await database.insert(controlPlaneOverrides).values({
      path: "markets.us.beta.allowlist",
      value: ["a".repeat(32)],
      updatedBy: "beta-invite",
      reason: "A tester let in",
    });
    const refused = await run([
      "payment-rails",
      "on",
      "--market",
      "us",
      "--status",
      "internal",
      ...reason,
    ]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("never reaches them");
    expect(
      (await listControlPlaneAudit(database)).map((row) => row.path)
    ).not.toContain("markets.us.payments.railsAt");
  });

  it("needs a market, a status it knows, and a reason", async () => {
    expect(
      (await run(["payment-rails", "on", "--status", "internal", ...reason]))
        .code
    ).toBe(2);
    expect(
      (
        await run([
          "payment-rails",
          "on",
          "--market",
          "us",
          "--status",
          "waitlist",
          ...reason,
        ])
      ).code
    ).toBe(2);
    expect(
      (
        await run([
          "payment-rails",
          "on",
          "--market",
          "us",
          "--status",
          "internal",
        ])
      ).code
    ).toBe(2);
  });
});
