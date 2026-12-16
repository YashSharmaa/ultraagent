/**
 * The reservation coverage matrix (decisions RSV1 to RSV9): every row complete, every route it
 * says is built has its adapter or recipe in the tree, and the doctor's reader names what is
 * missing by variable name only.
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  providersFor,
  reservationCoverageGaps,
  reservationProviders,
} from "@core/bookings/coverage";
import { marketSiteProfiles } from "@core/bookings/sites/market-profiles";

const root = new URL("../../", import.meta.url);
const ours = reservationProviders.filter((row) => row.owner === "RS");
const open = ours.filter(
  (row) => row.status === "built_off" || row.status === "live_link"
);
const routes = ours.flatMap((row) =>
  row.routes.map((route) => ({ row: row.id, ...route }))
);
const offBuilt = routes.filter((route) => route.state === "built_off");
const builtSites = routes.filter(
  (route) =>
    route.kind === "site" &&
    (route.state === "built_off" || route.state === "built_on")
);
const builtAdapters = routes.filter(
  (route) =>
    route.kind !== "site" &&
    (route.state === "built_off" || route.state === "built_on")
);

describe("the reservation coverage matrix", () => {
  it.each(ours.map((row) => [row.id, row] as const))(
    "has a complete row for %s",
    (_id, row) => {
      expect(row.name.length).toBeGreaterThan(0);
      expect(row.countries.length).toBeGreaterThan(0);
      expect(row.terms.length).toBeGreaterThan(10);
      expect(row.realSite).toMatch(/^2026-11-14: /u);
      expect(new Set(row.routes.map((route) => route.kind)).size).toBe(
        row.routes.length
      );
      expect(row.routes.every((route) => (route.auth?.length ?? 0) > 0)).toBe(
        true
      );
    }
  );

  it.each(open.map((row) => [row.id, row] as const))(
    "gives %s at least its link",
    (_id, row) => {
      expect(
        row.routes.some(
          (route) => route.kind === "link" && route.state === "built_on"
        )
      ).toBe(true);
    }
  );

  it.each(
    offBuilt.map((route) => [`${route.row} ${route.kind}`, route] as const)
  )("says where %s is tried and what switches it on", (_name, route) => {
    expect(route.sandbox?.length ?? 0).toBeGreaterThan(0);
    expect(route.needs?.length ?? 0).toBeGreaterThan(0);
  });

  it.each(builtSites.map((route) => [route.id ?? "", route] as const))(
    "has the %s recipe it names",
    (id) => {
      expect(marketSiteProfiles().some((profile) => profile.id === id)).toBe(
        true
      );
    }
  );

  it.each(builtAdapters.map((route) => [route.id ?? "", route] as const))(
    "has the %s adapter it names",
    (id) => {
      expect(
        existsSync(new URL(`adapters/reservations/${id}/definition.ts`, root))
      ).toBe(true);
    }
  );

  it("covers the US, Australia and India with at least three open providers each", () => {
    for (const country of ["US", "AU", "IN"] as const) {
      expect(providersFor(country).length).toBeGreaterThanOrEqual(3);
    }
    expect(providersFor("AU").some((row) => row.id === "quandoo")).toBe(false);
  });

  it("names each missing key by name, and drops it and its agreement once the key is set", () => {
    const none = reservationCoverageGaps(new Set());
    const yelp = none.find(
      (gap) => gap.provider === "yelp" && gap.route === "partner_api"
    );
    expect(yelp?.missing).toContain("YELP_API_KEY is not set");
    expect(yelp?.missing.some((line) => line.includes("agreement"))).toBe(true);
    const keyed = reservationCoverageGaps(
      new Set(["YELP_API_KEY", "NOWBOOKIT_API_KEY"])
    );
    expect(
      keyed.find(
        (gap) => gap.provider === "yelp" && gap.route === "partner_api"
      )
    ).toBeUndefined();
    expect(
      keyed.find(
        (gap) => gap.provider === "nowbookit" && gap.route === "partner_api"
      )
    ).toBeUndefined();
    // The MCP route needs the person's own sign-in wiring, which no key stands for.
    expect(
      keyed.some(
        (gap) => gap.provider === "swiggy-dineout" && gap.route === "mcp"
      )
    ).toBe(true);
  });
});
