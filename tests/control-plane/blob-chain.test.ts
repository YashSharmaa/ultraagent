/**
 * The file store's chain names only a store that can serve (OPH20, OPH47). The compute reaper
 * calls the blob port every hour in every market, and each call asks every candidate on the chain:
 * a store that is declared and never built, whose unknown processing region no market's policy
 * allows, was denied on every one of those calls, about 4,350 denials a day across the markets.
 * The policy stays as it is; the chain names only what a market can actually use. Erasure still
 * reaches the images older versions left in that store directly, with no chain.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { chainCandidates } from "@core/control-plane/decide";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";

const blobAdapters = new Map(
  adapterRegistry
    .filter((definition) => definition.port === "blob")
    .map((definition) => [definition.id, definition])
);

/** What a chain names that no deployment can build. */
function unbuilt(plane: typeof controlPlane, market: string) {
  return chainCandidates(plane, market, "blob")
    .map((entry) => entry.adapter)
    .filter((id) => blobAdapters.get(id)?.status !== "built");
}

describe("the file store's chain (OPH47)", () => {
  it("names on every stack only a store that is built", () => {
    for (const [id, stack] of Object.entries(controlPlane.stacks)) {
      const listed = stack.blob.filter(
        (adapter) => blobAdapters.get(adapter)?.status !== "built"
      );
      expect({ stack: id, listed }).toEqual({ stack: id, listed: [] });
    }
  });

  it("asks no store in any market that is never built, on the file and on the single host's own overrides", () => {
    const line = execFileSync(
      "node_modules/.bin/tsx",
      ["deploy/au-host/derive.ts"],
      { encoding: "utf8" }
    );
    const hosted = buildEffectiveControlPlane({
      file: controlPlane,
      layers: [parseEnvOverrides(line)],
      declarations: [],
    });
    expect(hosted.rejected).toEqual([]);
    for (const plane of [controlPlane, hosted.plane]) {
      for (const market of Object.keys(plane.markets)) {
        expect({ market, unbuilt: unbuilt(plane, market) }).toEqual({
          market,
          unbuilt: [],
        });
      }
    }
    // The stack's own store still serves every founders' market on the host.
    for (const market of ["in", "au", "us"]) {
      expect(
        chainCandidates(hosted.plane, market, "blob").map(
          (entry) => entry.adapter
        )
      ).toContain("s3-compatible");
    }
  });

  it("keeps the store declared, so its policy is still read and explained, and never allowed", () => {
    const declared = blobAdapters.get("vercel-blob");
    expect(declared?.status).toBe("planned");
    expect(declared?.handling.processing.geo).toBe("UNKNOWN");
  });
});
