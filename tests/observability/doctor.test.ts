/**
 * What `pnpm ctl doctor --production` says about telemetry, cost and counts (observability plan
 * 3.3.3, 3.8, 3.12 and 3.14; R4 and R14's doctor lines).
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import {
  exportItems,
  exportVariables,
  operatorApiItems,
  priceItems,
  regionItems,
  usageCountItems,
} from "../../scripts/ctl/observability-checks";

const env = (values: Readonly<Record<string, string>>) => (name: string) =>
  values[name];

describe("nothing exports", () => {
  it("stops on any exporter variable, and on either vendor's own telemetry left on", () => {
    expect(
      exportItems(
        env({ EVE_TELEMETRY_DISABLED: "1", NEXT_TELEMETRY_DISABLED: "1" })
      )
    ).toEqual([]);
    for (const name of exportVariables) {
      const items = exportItems(
        env({
          EVE_TELEMETRY_DISABLED: "1",
          NEXT_TELEMETRY_DISABLED: "1",
          [name]: "https://collector.example",
        })
      );
      expect(items).toHaveLength(1);
      expect(items[0]?.stops).toBe(true);
      expect(items[0]?.detail).toContain(name);
      // The value is never repeated back.
      expect(items[0]?.detail).not.toContain("collector.example");
    }
    expect(exportItems(env({ EVE_TELEMETRY_DISABLED: "1" }))).toHaveLength(1);
  });
});

describe("the operator API's roles", () => {
  it("are named when the console is on and either role's address is missing, and never repeated back", () => {
    expect(operatorApiItems(env({}))).toEqual([]);
    const token = { OPS_ACCESS_TOKEN: "x".repeat(32) };
    const missing = operatorApiItems(env(token));
    expect(missing.map((item) => item.detail)).toEqual([
      expect.stringContaining("OPS_DATABASE_URL"),
      expect.stringContaining("OPS_PERSON_DATABASE_URL"),
    ]);
    expect(missing.every((item) => !item.stops)).toBe(true);
    const both = operatorApiItems(
      env({
        ...token,
        OPS_DATABASE_URL: "postgresql://ops_reader:secret@db/agent",
        OPS_PERSON_DATABASE_URL:
          "postgresql://ops_person_reader:secret@db/agent",
      })
    );
    expect(both).toEqual([]);
  });
});

describe("prices", () => {
  it("say nothing while every table is fresh, and name each stale one after", () => {
    expect(priceItems(Date.parse("2026-11-10T12:00:00Z"))).toEqual([]);
    const late = priceItems(Date.parse("2026-12-15T12:00:00Z"));
    expect(late.map((item) => item.detail)).toContainEqual(
      expect.stringContaining("openai's price table")
    );
    expect(late.every((item) => !item.stops)).toBe(true);
  });
});

describe("a beta market", () => {
  it("is named when its usage counts are off, so its first cohort is not lost", () => {
    const au = controlPlane.markets.au;
    if (!au) throw new Error("no au");
    const plane = {
      ...controlPlane,
      markets: {
        au: {
          ...au,
          status: "beta",
          features: { ...au.features, usageCounts: false },
        },
        in: {
          ...au,
          status: "beta",
          features: { ...au.features, usageCounts: true },
        },
      },
    } as const satisfies Pick<ControlPlane, "markets">;
    const items = usageCountItems({ ...controlPlane, ...plane });
    expect(items.map((item) => item.market)).toEqual(["au"]);
  });
});

/** A metadata service that answers with this body, or fails. */
function answering(body: string, ok = true): typeof fetch {
  return () => Promise.resolve(new Response(body, { status: ok ? 200 : 500 }));
}

describe("the cell's country", () => {
  it("passes where the droplet is where the cell says, and stops where it is not", async () => {
    const plane: ControlPlane = {
      ...controlPlane,
      cell: { ...controlPlane.cell, atRest: "country:IN" },
    };
    expect(await regionItems({ plane, fetch: answering("blr1") })).toEqual([]);
    const wrong = await regionItems({ plane, fetch: answering("nyc3") });
    expect(wrong[0]?.stops).toBe(true);
    const away = await regionItems({ plane, fetch: answering("", false) });
    expect(away[0]?.stops).toBe(false);
  });
});
