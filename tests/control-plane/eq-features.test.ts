/**
 * The EQ round's five switches (EQ60; plan 8.2 E): off where a market opens; the founders get the
 * mode read, the trims and the follow-ups at `internal` through FD1; and the notice as its own
 * bubble (DN2) and the evening trial (PH3) stay off for them too: turned on by the founders'
 * decision of 2026-12-08 (EON1), and back off until a lane shows each working end to end (EON10).
 * Against the real config.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";

const declarations = adapterRegistry.map((definition) => definition.handling);
const markets = ["us", "in", "au"] as const;

function at(status: string) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "db",
        entries: markets.map((market) => ({
          path: `markets.${market}.status`,
          value: status,
        })),
      },
    ],
  }).plane;
}

const founders = ["eqModes", "voiceTrims", "momentFollowUps"] as const;
const waiting = ["noticeOwnBubble", "momentEveningTrial"] as const;

describe("the EQ round's switches (EQ60)", () => {
  it.each(markets)("are all off in %s's file", (market) => {
    const features = controlPlane.markets[market]?.features ?? {};
    for (const name of [...founders, ...waiting]) {
      expect(features[name]).toBe(false);
    }
  });

  it.each(markets)(
    "turn the founders' three on at internal in %s",
    (market) => {
      const features = at("internal").markets[market]?.features ?? {};
      for (const name of founders) expect(features[name]).toBe(true);
      for (const name of waiting) expect(features[name]).toBe(false);
    }
  );

  it.each(markets)("leave all five off at beta in %s", (market) => {
    const features = at("beta").markets[market]?.features ?? {};
    for (const name of [...founders, ...waiting]) {
      expect(features[name]).toBe(false);
    }
  });

  it("lets a row turn one off for the founders, and the overlay keeps it off", () => {
    const effective = buildEffectiveControlPlane({
      file: controlPlane,
      declarations,
      layers: [
        {
          source: "db",
          entries: [
            { path: "markets.in.status", value: "internal" },
            { path: "markets.in.features.momentFollowUps", value: false },
          ],
        },
      ],
    }).plane;
    expect(effective.markets.in?.features.momentFollowUps).toBe(false);
    expect(effective.markets.in?.features.eqModes).toBe(true);
  });
});
