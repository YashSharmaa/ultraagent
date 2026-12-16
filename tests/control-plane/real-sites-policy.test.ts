/**
 * Real sites against test sites (the founders' decision of 2026-11-08, decision RV1), on the real
 * config: off by default, on in the markets the browser books in, and even there only while the
 * market stands at `internal`. Everywhere else the browser opens test sites only, the domain table
 * holds on top, and a real site never gets a press that commits them.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  browserAddressRefusal,
  realSiteCommitRefusal,
  realSitesOpen,
} from "@core/browser/real-sites";
import { commitsByName } from "@core/browser/commit";
import { decide, buildAdapterCatalog } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { isTestHost } from "@core/ports/browser";

const now = Date.parse("2026-11-10T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);

function at(
  plane: ControlPlane,
  id: string,
  status: ControlPlane["markets"][string]["status"]
): ControlPlane {
  const market = plane.markets[id];
  if (!market) throw new Error(`No market ${id}.`);
  return {
    ...plane,
    markets: { ...plane.markets, [id]: { ...market, status } },
  };
}

function refusal(plane: ControlPlane, id: string, address: string) {
  const market = plane.markets[id];
  if (!market) throw new Error(`No market ${id}.`);
  return browserAddressRefusal({ plane, now }, id, market, address)?.code;
}

function rowsSay(entries: Readonly<Record<string, JsonValue>>) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "db",
        entries: Object.entries(entries).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
}

describe("test sites", () => {
  it("are the names set aside for testing and the file's list, and nothing else", () => {
    for (const host of [
      "book.example",
      "www.shop.example",
      "api.test",
      "x.invalid",
      "localhost",
      "example.com",
      "docs.example.org",
    ]) {
      expect(isTestHost(host, [])).toBe(true);
    }
    for (const host of [
      "google.com",
      "www.makemytrip.com",
      "examples.com",
      "example.com.au",
      "shop.example.co",
      "myexample.com",
    ]) {
      expect(isTestHost(host, [])).toBe(false);
    }
    expect(isTestHost("cdn.ours-store.com", ["ours-store.com"])).toBe(true);
    expect(isTestHost("notours-store.com", ["ours-store.com"])).toBe(false);
  });

  it("are listed in the file only: a row can take one away and never add one", () => {
    expect(controlPlane.browser.testSites).toEqual([]);
    expect(
      rowsSay({ "browser.testSites": ["some-shop.com"] }).rejected.length
    ).toBeGreaterThan(0);
  });
});

describe("where a flight search starts (WY1)", () => {
  it("is the file's, an https page a row cannot move", () => {
    expect(controlPlane.browser.flightSearch?.address).toMatch(/^https:\/\//u);
    expect(
      rowsSay({
        "browser.flightSearch": {
          name: "Cheap Fares",
          address: "https://fares.example/",
        },
      }).rejected.length
    ).toBeGreaterThan(0);
  });
});

describe("real sites, by market and status", () => {
  it("are off in the defaults, so a market that says nothing opens test sites only", () => {
    for (const id of ["uk", "jp", "br"]) {
      const plane = at(controlPlane, id, "internal");
      expect(plane.markets[id]?.features.realSiteBrowsing).not.toBe(true);
      expect(refusal(plane, id, "https://www.google.com/travel/flights")).toBe(
        "toggle.real_sites_off"
      );
      expect(refusal(plane, id, "https://book.example/")).toBeUndefined();
    }
  });

  it("open in India, Australia, the US and Canada at internal, and nowhere above it", () => {
    for (const id of ["in", "au", "us", "ca"]) {
      expect(
        refusal(at(controlPlane, id, "internal"), id, "https://www.qantas.com/")
      ).toBeUndefined();
      for (const status of ["beta", "live"] as const) {
        expect(
          refusal(at(controlPlane, id, status), id, "https://www.qantas.com/")
        ).toBe("toggle.real_sites_internal_only");
        expect(
          refusal(at(controlPlane, id, status), id, "https://book.example/")
        ).toBeUndefined();
      }
    }
  });

  it("say whether a browser opened on a test site may follow a sign-in to a real host (IX6)", () => {
    const open = (
      id: string,
      status: ControlPlane["markets"][string]["status"]
    ) => {
      const plane = at(controlPlane, id, status);
      const market = plane.markets[id];
      if (!market) throw new Error(`No market ${id}.`);
      return realSitesOpen({ plane, now }, id, market);
    };
    expect(open("us", "internal")).toBe(true);
    expect(open("us", "beta")).toBe(false);
    expect(open("us", "live")).toBe(false);
    expect(open("uk", "internal")).toBe(false);
  });

  it("keep the domain table on top: a link-only or blocked site is never opened", () => {
    const plane = at(controlPlane, "us", "internal");
    expect(refusal(plane, "us", "https://www.ticketmaster.com/e/1")).toBe(
      "toggle.site_held_back"
    );
    expect(refusal(plane, "us", "https://www.chase.com/")).toBe(
      "toggle.site_held_back"
    );
    expect(refusal(plane, "us", "nonsense")).toBe(
      "toggle.browser_address_unreadable"
    );
  });

  it("are turned off by a row, and the switch for on is real-sites, not a plain set", () => {
    const off = rowsSay({ "markets.us.features.realSiteBrowsing": false });
    expect(off.rejected).toEqual([]);
    expect(
      refusal(at(off.plane, "us", "internal"), "us", "https://www.qantas.com/")
    ).toBe("toggle.real_sites_off");
  });

  it("reach the policy engine: a browser call to a real site is denied at beta", () => {
    const plane = at(controlPlane, "us", "live");
    const world = {
      plane,
      policyVersion: policyVersionOf(plane, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now,
      production: false,
    };
    const decision = decide(world, {
      market: "us",
      port: "browser",
      adapter: "local-chromium",
      browserAddress: "https://www.qantas.com/",
    });
    expect(decision.outcome).toBe("deny");
    expect(decision.reasons.map(({ code }) => code)).toContain(
      "toggle.real_sites_internal_only"
    );
  });
});

describe("a press that commits them", () => {
  it("is never made on a real site, and stays as it was on a test site", () => {
    expect(realSiteCommitRefusal("www.qantas.com", [])).toContain(
      "last step before payment"
    );
    expect(realSiteCommitRefusal(undefined, [])).toBeDefined();
    expect(realSiteCommitRefusal("book.example", [])).toBeUndefined();
  });
});

describe("what a real site never gets pressed", () => {
  it("is a press that commits by what it is, and not a product link on a page with a cart", () => {
    expect(commitsByName({ role: "button", name: "Place order" })).toBe(true);
    expect(
      commitsByName({
        role: "button",
        name: "Continue",
        nearText: "Book with Cathay Pacific ₹43,279",
      })
    ).toBe(true);
    expect(
      commitsByName({ role: "link", name: "Go", goesTo: "/checkout" })
    ).toBe(true);
    expect(commitsByName({ role: "link", name: "→" })).toBe(true);
    expect(
      commitsByName({
        role: "link",
        name: "Cabin Pro",
        goesTo: "/products/cabin-pro",
      })
    ).toBe(false);
  });
});
