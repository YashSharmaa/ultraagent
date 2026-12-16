/**
 * Money and real sites turned on through the environment (AF15). Only `pnpm ctl payment-rails`
 * is meant to turn a rail on (BK13), and its rows are the database's, so the database's layer
 * still applies them; an environment entry that does the same is named in `loosenedByEnv`, which
 * the doctor warns about.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { OverrideEntry } from "@core/control-plane/overrides";

const declarations = adapterRegistry.map((definition) => definition.handling);

function effective(source: "env" | "db", entries: readonly OverrideEntry[]) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [{ source, entries }],
  });
}

describe("money turned on past the file (AF15)", () => {
  const rails = { path: "markets.us.features.paymentRails", value: true };

  it("is named when the environment does it", () => {
    expect(controlPlane.markets.us?.features.paymentRails).toBe(false);
    const result = effective("env", [rails]);
    expect(result.loosenedByEnv).toContain("markets.us.features.paymentRails");
  });

  it("names a real site's browsing and a rail at a new status the same way", () => {
    // The US has the browser on real sites already (RV1); New Zealand does not.
    expect(controlPlane.markets.nz?.features.realSiteBrowsing).toBe(false);
    const result = effective("env", [
      { path: "markets.nz.features.realSiteBrowsing", value: true },
      { path: "markets.us.payments.railsAt", value: ["internal"] },
    ]);
    expect(result.loosenedByEnv).toEqual(
      expect.arrayContaining([
        "markets.nz.features.realSiteBrowsing",
        "markets.us.payments.railsAt",
      ])
    );
  });

  it("is still applied from the database, where the ctl command writes it", () => {
    const result = effective("db", [rails]);
    expect(result.rejected).toEqual([]);
    expect(result.plane.markets.us?.features.paymentRails).toBe(true);
    expect(result.loosenedByEnv).toEqual([]);
  });
});
