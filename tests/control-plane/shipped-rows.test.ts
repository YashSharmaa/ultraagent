/**
 * A database row against the shipped control plane. The file's own defaults must read back as
 * themselves once a row is applied, or every row reads as a change of wording (`wordingChanges`)
 * and is refused, kill switches included, so `pnpm ctl set ... false` would stop nothing (OLK19).
 * Found in the OLK fix round (2026-11-27): the connected line's new words sat in another order in
 * their default than in their schema, and the founders' own status row was refused as
 * "copy.connect loosens what the file promises".
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";

describe("a database row on the shipped control plane", () => {
  it("applies a market's status and a kill, and reads none of the file's wording as changed", () => {
    const effective = buildEffectiveControlPlane({
      file: controlPlane,
      declarations: [],
      layers: [
        {
          source: "db",
          entries: [
            { path: "markets.us.status", value: "internal" },
            { path: "markets.us.features.outlookThroughApps", value: false },
          ],
        },
      ],
    });
    expect(effective.rejected).toEqual([]);
    expect(effective.plane.markets.us?.status).toBe("internal");
    expect(effective.plane.markets.us?.features.outlookThroughApps).toBe(false);
  });
});
