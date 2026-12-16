/**
 * The flight search is an ordered list (W26, ruling R9): the file's first site, then the ones to
 * try when it shows its own error page after one reload. The acceptance run's flight job had one site
 * to go to, which showed its error page on every load, and so no card. A row can neither add a site
 * to the list nor move one: the whole of `browser.flightSearch` is the file's. The file names no
 * second site in this release (decision JF2), so the list's rules are held on lists planted here.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";

const declarations = adapterRegistry.map((definition) => definition.handling);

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

/** The file's plane with the flight search set to a made-up first site and these next ones. */
function planeWith(fallbacks: readonly { name: string; address: string }[]) {
  const plane = {
    ...controlPlane,
    browser: {
      ...controlPlane.browser,
      flightSearch: {
        name: "First",
        address: "https://first.example/",
        fallbacks,
      },
    },
  };
  // SAFETY: a plane as the file would be written with this list, for its schema to judge.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The schema is what is under test.
  return validateControlPlane(plane as never);
}

describe("the flight search's order (W26)", () => {
  it("names no second site in this release, a session's ruling (JF2)", () => {
    // Which site follows is chosen in phase B, after a measured run and a reading of its terms.
    const search = controlPlane.browser.flightSearch;
    expect(search?.address).toMatch(/^https:\/\//u);
    expect(search?.fallbacks ?? []).toEqual([]);
  });

  it("takes up to three https sites after the first, and refuses more or one not on https", () => {
    const second = { name: "Second", address: "https://second.example/" };
    expect(planeWith([second]).ok).toBe(true);
    const tooMany = planeWith(
      ["a", "b", "c", "d"].map((name) => ({
        name,
        address: `https://${name}.example/`,
      }))
    );
    expect(tooMany.ok).toBe(false);
    expect(tooMany.ok ? [] : tooMany.issues.join("\n")).toContain(
      "browser.flightSearch.fallbacks"
    );
    const plain = planeWith([
      { name: "Second", address: "http://second.example/" },
    ]);
    expect(plain.ok).toBe(false);
    expect(plain.ok ? [] : plain.issues.join("\n")).toContain(
      "browser.flightSearch.fallbacks"
    );
  });

  it("is the file's: a row cannot add a site to it or move one", () => {
    const search = controlPlane.browser.flightSearch;
    expect(
      rowsSay({
        "browser.flightSearch.fallbacks": [
          { name: "Cheap Fares", address: "https://fares.example/" },
        ],
      }).rejected.length
    ).toBeGreaterThan(0);
    expect(
      rowsSay({
        "browser.flightSearch": {
          name: search?.name ?? "",
          address: search?.address ?? "",
          fallbacks: [
            { name: "Cheap Fares", address: "https://fares.example/" },
          ],
        },
      }).rejected.length
    ).toBeGreaterThan(0);
    expect(rowsSay({}).plane.browser.flightSearch).toEqual(search);
  });
});
