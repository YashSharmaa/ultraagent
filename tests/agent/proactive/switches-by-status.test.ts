/**
 * The nudge before a call and the line before an event are on for the founders, at `internal`
 * (FON1), and off at every other status until the founders decide again before a market opens to
 * testers (cold audit control-plane-2). They were plain `true`, so a market moved to `beta` would
 * have had both at once. Here the settings are the shape `config/settings.ts` ships them in,
 * `{ internal: true, otherwise: false }`, and the market's own status decides.
 */
import { describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { helpCopySchema } from "@core/proactive/help";
import type * as Settings from "@config/settings";

vi.mock("@config/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof Settings>();
  const byStatus = { internal: true, otherwise: false };
  return {
    ...actual,
    precallNudge: { ...actual.precallNudge, enabled: byStatus },
    beforeMoments: { ...actual.beforeMoments, enabled: byStatus },
  };
});

// Nothing here may read the database or a vendor: a switch that is off returns before any read.
const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock("@db", () => ({
  db: new Proxy(
    {},
    {
      get() {
        reads.count += 1;
        throw new Error("A switched-off line read the database.");
      },
    }
  ),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => {
        reads.count += 1;
        throw new Error("A switched-off line read the plane again.");
      },
    },
    stackFor: () => {
      reads.count += 1;
      throw new Error("A switched-off line reached a vendor.");
    },
    telemetry: { metric: () => undefined },
  },
}));

const { precallReadsThroughHold } =
  await import("@agent/lib/proactive/precall");
const { beforeMomentOne } = await import("@agent/lib/proactive/before-moments");

function planeAt(status: "internal" | "beta"): ControlPlane {
  const india = controlPlane.markets.in;
  if (!india) throw new Error("No market in.");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      in: {
        ...india,
        status,
        features: {
          ...india.features,
          proactiveHelp: true,
          momentFollowUps: true,
        },
      },
    },
  };
}

const capped = { until: Date.now() + 60_000, reason: "daily_cap" };

describe("the founders' proactive switches, by market status (control-plane-2)", () => {
  it("the nudge before a call is on at internal and off at beta", () => {
    expect(
      precallReadsThroughHold(capped, Date.now(), planeAt("internal"), "in")
    ).toBe(true);
    expect(
      precallReadsThroughHold(capped, Date.now(), planeAt("beta"), "in")
    ).toBe(false);
  });

  it("the line before an event says nothing at beta, before reading anything", async () => {
    const plane = planeAt("beta");
    expect(
      await beforeMomentOne({
        userId: "made-up-user",
        market: "in",
        conversationId: "00000000-0000-4000-8000-000000000000",
        plane,
        copy: helpCopySchema.parse(plane.copy.help),
        connected: true,
        logisticsPending: false,
      })
    ).toBe("none");
    expect(reads.count).toBe(0);
  });
});
