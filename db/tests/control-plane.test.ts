import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  controlPlaneDecisions,
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "../schema/control-plane";
import {
  insertControlPlaneDecisions,
  listControlPlaneAudit,
  listControlPlaneOverrides,
  setControlPlaneOverride,
  unsetControlPlaneOverride,
} from "../services/control-plane";

const client = new PGlite();
const database = drizzle(client);
const accept = () => undefined;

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

const change = {
  actor: "founder",
  reason: "Linq incident",
  path: "markets.au.channels.imessage.enabled",
};

function refuse() {
  throw new Error("whole config would be invalid");
}

describe("control plane overrides", () => {
  it("stores an override and audits actor, path, values, reason and time", async () => {
    const started = Date.now();
    await setControlPlaneOverride(
      database,
      { ...change, value: false },
      accept
    );

    expect(await listControlPlaneOverrides(database)).toEqual([
      { path: change.path, value: false },
    ]);
    const [audit] = await listControlPlaneAudit(database);
    expect(audit).toMatchObject({
      actor: "founder",
      action: "set",
      path: change.path,
      oldValue: null,
      newValue: false,
      reason: "Linq incident",
    });
    expect(audit?.createdAt.getTime()).toBeGreaterThanOrEqual(started - 5000);
  });

  it("records the old value when one is replaced", async () => {
    await setControlPlaneOverride(
      database,
      { ...change, value: false },
      accept
    );
    const { previous } = await setControlPlaneOverride(
      database,
      { ...change, actor: "operator", value: true },
      accept
    );
    expect(previous).toBe(false);

    const audit = await listControlPlaneAudit(database);
    expect(audit).toHaveLength(2);
    expect(audit.find((row) => row.actor === "operator")).toMatchObject({
      oldValue: false,
      newValue: true,
    });
    expect(await listControlPlaneOverrides(database)).toEqual([
      { path: change.path, value: true },
    ]);
  });

  it("removes an override and audits that too", async () => {
    await setControlPlaneOverride(
      database,
      { ...change, value: false },
      accept
    );
    const { removed } = await unsetControlPlaneOverride(
      database,
      { ...change, actor: "operator", reason: "Recovered" },
      accept
    );
    expect(removed).toBe(true);
    expect(await listControlPlaneOverrides(database)).toEqual([]);
    expect(
      (await listControlPlaneAudit(database)).find(
        (row) => row.action === "unset"
      )
    ).toMatchObject({
      actor: "operator",
      oldValue: false,
      newValue: null,
      reason: "Recovered",
    });
  });

  it("does nothing, and audits nothing, when unsetting what is not there", async () => {
    const { removed } = await unsetControlPlaneOverride(
      database,
      change,
      accept
    );
    expect(removed).toBe(false);
    expect(await listControlPlaneAudit(database)).toEqual([]);
  });

  // An invalid override must leave no trace: not the row, and not the audit.
  it("writes nothing when validation refuses the result", async () => {
    await expect(
      setControlPlaneOverride(database, { ...change, value: "nope" }, refuse)
    ).rejects.toThrow("whole config would be invalid");
    expect(await listControlPlaneOverrides(database)).toEqual([]);
    expect(await listControlPlaneAudit(database)).toEqual([]);
  });

  it("validates what the rows would be after the change, not before", async () => {
    await setControlPlaneOverride(
      database,
      { ...change, path: "a.b", value: 1 },
      accept
    );
    const seen: unknown[] = [];
    await setControlPlaneOverride(
      database,
      { ...change, value: false },
      (entries) => {
        seen.push(entries);
      }
    );
    expect(seen).toEqual([
      [
        { path: "a.b", value: 1 },
        { path: change.path, value: false },
      ],
    ]);
    await unsetControlPlaneOverride(
      database,
      { ...change, path: "a.b" },
      (entries) => {
        seen.push(entries);
      }
    );
    expect(seen.at(-1)).toEqual([{ path: change.path, value: false }]);
  });

  it("keeps a falsy value distinct from no value", async () => {
    await setControlPlaneOverride(
      database,
      { ...change, path: "n", value: 0 },
      accept
    );
    await setControlPlaneOverride(
      database,
      { ...change, path: "n", value: 1 },
      accept
    );
    const audit = await listControlPlaneAudit(database);
    expect(audit.find((row) => row.newValue === 1)?.oldValue).toBe(0);
  });

  it("refuses a change with no reason, at the database too", async () => {
    await expect(
      setControlPlaneOverride(
        database,
        { ...change, reason: "", value: false },
        accept
      )
    ).rejects.toThrow(/Failed query/u);
    expect(await listControlPlaneOverrides(database)).toEqual([]);
  });
});

describe("control plane decisions", () => {
  it("has no column that could hold content", async () => {
    const columns = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'control_plane_decisions'
       ORDER BY column_name`
    );
    // A new column here is a decision to review, since rows must never hold content.
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "adapter",
      "created_at",
      "id",
      "market",
      "outcome",
      "policy_version",
      "port",
      "reason",
      "rule",
      "trace_id",
    ]);
  });

  it("stores a batch of rows", async () => {
    const at = new Date("2026-11-04T12:00:00Z");
    await insertControlPlaneDecisions(database, [
      {
        market: "au",
        port: "llm",
        adapter: "openai",
        rule: null,
        policyVersion: "cp-1",
        outcome: "deny",
        reason: "policy.processing_geo_not_allowed",
        at,
      },
      {
        market: "us",
        port: "search",
        adapter: "brave",
        rule: null,
        policyVersion: "cp-1",
        outcome: "exception",
        reason: "public-web",
        at,
      },
    ]);
    const rows = await database.select().from(controlPlaneDecisions);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.market === "au")).toMatchObject({
      port: "llm",
      adapter: "openai",
      rule: null,
      policyVersion: "cp-1",
      outcome: "deny",
      reason: "policy.processing_geo_not_allowed",
      createdAt: at,
    });
  });

  it("ignores an empty batch", async () => {
    await insertControlPlaneDecisions(database, []);
    expect(await database.select().from(controlPlaneDecisions)).toEqual([]);
  });

  it("refuses an outcome outside the known set", async () => {
    await expect(
      client.query(
        `INSERT INTO control_plane_decisions (market, policy_version, outcome, reason)
         VALUES ('us', 'cp-1', 'allowed', 'x')`
      )
    ).rejects.toThrow(/check constraint/u);
  });
});
