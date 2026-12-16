/**
 * Every adapter says how it is billed and on whose key it calls, and every metered one prices
 * its calls (decision OV7). One adapter is never both priced into the ledger and spread from a
 * fixed bill (OV5). See `config/costs.ts`.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { costs } from "@config/costs";

describe("the billing basis", () => {
  it("names every adapter in the registry, and nothing that is not in it", () => {
    const registered = adapterRegistry.map((definition) => definition.id);
    expect(
      registered.filter((id) => !Object.hasOwn(costs.adapters, id))
    ).toEqual([]);
    expect(
      Object.keys(costs.adapters).filter((id) => !registered.includes(id))
    ).toEqual([]);
  });

  it("gives every metered adapter a price", () => {
    const unpriced = adapterRegistry
      .filter(
        (definition) => costs.adapters[definition.id]?.basis === "metered"
      )
      .filter((definition) => definition.pricing === undefined)
      .map((definition) => definition.id);
    expect(unpriced).toEqual([]);
  });

  it("never prices an adapter it also spreads from a fixed bill", () => {
    const both = adapterRegistry
      .filter((definition) => costs.adapters[definition.id]?.basis === "fixed")
      .filter((definition) => definition.pricing !== undefined)
      .map((definition) => definition.id);
    expect(both).toEqual([]);
  });

  it("says whose key each adapter that bills per call uses, so a refusal pages only for ours", () => {
    const billedOnSomeoneElse = Object.entries(costs.adapters)
      .filter(([, cost]) => cost.basis === "metered")
      .filter(([, cost]) => cost.credential !== "deployment")
      .map(([id]) => id);
    expect(billedOnSomeoneElse).toEqual([]);
  });

  it("maps what the cell's own project bills to a vendor reconciliation can match", () => {
    const projects = Object.entries(costs.adapters).filter(
      ([, cost]) => cost.project !== undefined
    );
    expect(projects.length).toBeGreaterThan(0);
    for (const [, cost] of projects) expect(cost.basis).toBe("metered");
  });
});
