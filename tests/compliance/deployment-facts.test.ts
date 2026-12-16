/**
 * Every country is a market, and nearly all of them serve nobody. What a deployment records
 * about the models it runs has to stay about the ones it really runs, on the real config.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, describe, expect, it } from "vitest";
import { createLedgerJobs } from "@compose/ledger-jobs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { AuditEventInput } from "@core/audit/events";
import { ledgerQueries } from "@db/services/audit/jobs";

const client = new PGlite();

afterAll(async () => {
  await client.close();
});

async function routesRecorded(overrides: Readonly<Record<string, string>>) {
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: true,
    decisionSink: () => Promise.resolve(),
    readEnv: (name) => {
      switch (name) {
        case "CONTROL_PLANE_OVERRIDES":
          return JSON.stringify(overrides);
        case "OPENAI_API_KEY":
          return "test-key";
        default:
          return undefined;
      }
    },
  });
  const recorded: AuditEventInput[] = [];
  const jobs = createLedgerJobs({
    queries: ledgerQueries(drizzle(client)),
    composition: {
      ...composition,
      ledger: {
        ...composition.ledger,
        record: (event) => {
          recorded.push(event);
          return Promise.resolve(true);
        },
      },
    },
    keyring: undefined,
    production: true,
    now: () => Date.parse("2026-11-10T12:00:00Z"),
    declarations: [],
  });
  await jobs.recordDeploymentFacts(undefined);
  return recorded.filter((event) => event.type === "ai.model_route_changed");
}

describe("what a deployment records about the models it runs", () => {
  it("is nothing for markets that serve nobody", async () => {
    expect(await routesRecorded({})).toEqual([]);
  });

  it("is the market that does serve someone, at each status that can", async () => {
    const rows = await routesRecorded({ "markets.jp.status": "internal" });
    expect(rows.length).toBeGreaterThan(0);
    expect([...new Set(rows.map((row) => row.market))]).toEqual(["jp"]);
  });
});
