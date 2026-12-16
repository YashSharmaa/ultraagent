/**
 * The food delivery matrix (decision FDL1): every main provider of the US, Australia and India has
 * every route it can have, each route's adapter or site profile exists, each adapter ships off or
 * sends nothing, and what is missing is named. Menulog is closed and answered with Uber Eats.
 */
import { describe, expect, it } from "vitest";
import {
  foodProviderFor,
  foodProviders,
  foodProvidersIn,
  foodRouteGaps,
} from "@core/bookings/food-sites/providers";
import { foodSiteProfiles } from "@core/bookings/food-sites/profiles";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import { doordashFoodLinkDefinition } from "@adapters/food/doordash-link/definition";
import { grubhubFoodLinkDefinition } from "@adapters/food/grubhub-link/definition";
import { magicpinFoodLinkDefinition } from "@adapters/food/magicpin-link/definition";
import { swiggyFoodDefinition } from "@adapters/food/swiggy-food/definition";
import { ubereatsFoodLinkDefinition } from "@adapters/food/ubereats-link/definition";
import { zomatoFoodLinkDefinition } from "@adapters/food/zomato-link/definition";
import { origin as doordashOrigin } from "@adapters/food/doordash-link/port";
import { origin as grubhubOrigin } from "@adapters/food/grubhub-link/port";
import { origin as magicpinOrigin } from "@adapters/food/magicpin-link/port";
import { site as swiggyOrigin } from "@adapters/food/swiggy-food/port";
import { origin as ubereatsOrigin } from "@adapters/food/ubereats-link/port";
import { origin as zomatoOrigin } from "@adapters/food/zomato-link/port";

const adapters: readonly OnDemandAdapterDefinition[] = [
  doordashFoodLinkDefinition(),
  ubereatsFoodLinkDefinition(),
  grubhubFoodLinkDefinition(),
  zomatoFoodLinkDefinition(),
  swiggyFoodDefinition(),
  magicpinFoodLinkDefinition(),
];

describe("food delivery matrix", () => {
  it("lists the main providers of each market, most used first", () => {
    expect(foodProvidersIn("US").map((one) => one.id)).toEqual([
      "doordash",
      "ubereats",
      "grubhub",
    ]);
    expect(foodProvidersIn("AU").map((one) => one.id)).toEqual([
      "ubereats",
      "doordash",
    ]);
    expect(foodProvidersIn("IN").map((one) => one.id)).toEqual([
      "zomato",
      "swiggy",
      "magicpin",
    ]);
  });

  it("answers Menulog, closed, with Uber Eats", () => {
    expect(foodProviderFor("menulog")).toMatchObject({
      provider: { id: "ubereats" },
      closed: "Menulog",
    });
  });

  it("gives every live provider a site route and a link, and each route something that runs it", () => {
    const ids = new Set(adapters.map((one) => one.id));
    const sites = new Set(foodSiteProfiles().map((one) => one.id));
    for (const provider of foodProviders.filter(
      (one) => one.status === "live"
    )) {
      const routes = provider.routes.map((one) => one.route);
      expect(routes).toContain("site");
      expect(routes).toContain("link");
      for (const route of provider.routes) {
        expect(
          route.route === "site" ? sites.has(route.by) : ids.has(route.by)
        ).toBe(true);
      }
      for (const country of Object.keys(provider.rank)) {
        expect(
          adapters.find((one) => provider.routes.some((r) => r.by === one.id))
            ?.handling.policyGated?.allowedCountries
        ).toContain(country);
      }
    }
  });

  it("ships the partner route off and names what it needs; links need nothing and send nothing", () => {
    const swiggy = swiggyFoodDefinition();
    expect(swiggy.availability({})).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: ["SWIGGY_MCP_CLIENT_ID"],
    });
    for (const link of adapters.filter((one) => one.route === "link")) {
      expect(link.requiredEnv).toEqual([]);
    }
    const gaps = foodRouteGaps({});
    expect(gaps.find((one) => one.provider === "swiggy")).toMatchObject({
      route: "partner",
      missing: [
        "SWIGGY_MCP_CLIENT_ID",
        "Swiggy Builders Club production approval",
        "the person's own Swiggy sign-in",
      ],
    });
    expect(
      foodRouteGaps({ SWIGGY_MCP_CLIENT_ID: "set" }).find(
        (one) => one.provider === "swiggy"
      )?.missing
    ).not.toContain("SWIGGY_MCP_CLIENT_ID");
    expect(gaps.find((one) => one.provider === "doordash")?.route).toBe("site");
  });

  it("gives each site route its adapter's own https origin, on the profile's site", () => {
    const origins = new Map([
      ["doordash", doordashOrigin],
      ["ubereats", ubereatsOrigin],
      ["grubhub", grubhubOrigin],
      ["zomato", zomatoOrigin],
      ["swiggy", swiggyOrigin],
      ["magicpin", magicpinOrigin],
    ]);
    for (const profile of foodSiteProfiles()) {
      const url = new URL(origins.get(profile.id) ?? "");
      expect(url.protocol).toBe("https:");
      expect(url.hostname.replace(/^www\./u, "")).toBe(profile.sites[0]);
    }
  });
});
