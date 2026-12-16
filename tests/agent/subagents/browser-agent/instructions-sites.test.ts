/**
 * What the browser worker's instructions say of sites (C3): the seller's own site a comparison
 * site's press hands it on to is the same job (QB1), as code already holds it, and no site the
 * domain table keeps the browser off is ever named in them: the instructions told a table search to
 * start on Zomato's listing, which the table holds to links (18). A table search is told its sites
 * in its assignment, from the file's list less the held ones (`tableListingsFor`).
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { browsingAllowed, tableListingsFor } from "@core/browser/domains";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";

// The worker's instructions are the registry's seed, byte for byte, since PRG110:
// its words, as the worker reads them.
const instructions =
  promptSeeds.find((seed) => seed.id === "agent/browser.instructions")?.body ??
  "";

describe("the browser worker's instructions on sites (C3)", () => {
  it("keeps the seller's site a comparison site hands it on to in the same job (QB1)", () => {
    expect(instructions).toContain(
      "the seller's own site that a press of a comparison site hands it on to, such as an airline's from Google's booking options, is part of the same job"
    );
    expect(instructions).not.toMatch(/so the next job opens it there/u);
    expect(instructions).toContain(
      "go on through Google's own booking options to the seller's own site, in this same job"
    );
  });

  it("names no site the domain table keeps the browser off", () => {
    const held = Object.entries(controlPlane.browser.domains)
      .filter(([, policy]) => !browsingAllowed(policy))
      .map(([site]) => site);
    expect(held).toContain("zomato.com");
    const lower = instructions.toLowerCase();
    expect(held.filter((site) => lower.includes(site))).toEqual([]);
    expect(lower).not.toMatch(/\bzomato\b/u);
  });

  it("tells a table search only the sites the table lets the browser open, from the file", () => {
    expect(tableListingsFor(controlPlane.browser, "in")).toEqual([
      "eazydiner.com",
    ]);
    expect(tableListingsFor(controlPlane.browser, "us")).toEqual([]);
    // A site the table holds, or one a stop holds since, is never named, whatever the list says.
    const listed = {
      ...controlPlane.browser,
      tableListings: { in: ["zomato.com", "eazydiner.com"] },
    };
    expect(tableListingsFor(listed, "in")).toEqual(["eazydiner.com"]);
    const stops = [
      {
        domain: "eazydiner.com",
        policy: "human_only" as const,
        reason: "blocked" as const,
        at: "2026-11-27T00:00:00.000Z",
      },
    ];
    expect(tableListingsFor({ ...listed, stops }, "in")).toEqual([]);
  });

  it("is the file's: a row cannot add a table site or change the list", () => {
    const rows = buildEffectiveControlPlane({
      file: controlPlane,
      declarations: adapterRegistry.map((definition) => definition.handling),
      layers: [
        {
          source: "db",
          entries: [
            {
              path: "browser.tableListings",
              value: { in: ["eazydiner.com", "tables.example"] },
            },
          ],
        },
      ],
    });
    expect(rows.rejected.length).toBeGreaterThan(0);
    expect(rows.plane.browser.tableListings).toEqual(
      controlPlane.browser.tableListings
    );
  });
});
