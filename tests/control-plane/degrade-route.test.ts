/**
 * DEGRADE-ROUTE (routing-latency R2 part B; decision SS4, amending AB2 and H12): past a person's
 * degrade line, chat stays on `reply`, tools off, capped and hedged, in every market at every
 * status, the founders' overlay and a failed spend read included. Only the routes with tools step
 * down to `memory`, which has none of those guards.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { openaiRoutes } from "@config/models";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { degradedRoute } from "@core/telemetry/spend";

const declarations = adapterRegistry.map((definition) => definition.handling);

function planeWith(entries: Readonly<Record<string, JsonValue>>) {
  const effective = buildEffectiveControlPlane({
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
  expect(effective.rejected).toEqual([]);
  return effective.plane;
}

describe("chat past the degrade line", () => {
  it("leaves reply alone in every market the file prices, and steps the tool routes down", () => {
    const priced = Object.entries(controlPlane.markets).filter(
      ([, market]) => market.spend !== undefined
    );
    expect(priced.length).toBeGreaterThan(5);
    for (const [, market] of priced) {
      const spend = market.spend;
      if (!spend) continue;
      expect(Object.hasOwn(spend.degradeRoutes, "reply")).toBe(false);
      expect(degradedRoute("reply", spend)).toBe("reply");
      expect(degradedRoute("coordinator", spend)).toBe("memory");
    }
  });

  it("stays on reply for the founders at internal, on TC1's $3 day", () => {
    const plane = planeWith({
      "markets.in.status": "internal",
      "markets.us.status": "internal",
      "markets.au.status": "internal",
      "markets.in.spend.internalCeilingMicros": 3_000_000,
      "markets.us.spend.internalCeilingMicros": 3_000_000,
      "markets.au.spend.internalCeilingMicros": 3_000_000,
    });
    for (const id of ["in", "us", "au"]) {
      const spend = plane.markets[id]?.spend;
      expect(spend).toBeDefined();
      expect(degradedRoute("reply", spend)).toBe("reply");
    }
    expect(plane.markets.in?.spend?.ceilingMicros).toBe(3_000_000);
  });

  it("lands on the route with the guards the step-down was missing", () => {
    const { reply, memory } = openaiRoutes;
    // What chat keeps: tools off, a held whole answer, an output cap, a fallback and a hedge.
    expect(reply.toolChoice).toBe("none");
    expect(reply.maxOutputTokens).toBe(2500);
    expect(reply.fallbacks).toEqual(["gpt-6-luna"]);
    expect(reply.hedgeAfterMs).toBe(2500);
    // What it used to land on: none of them.
    expect(memory.toolChoice).toBeUndefined();
    expect(memory.maxOutputTokens).toBeUndefined();
    expect(memory.fallbacks).toBeUndefined();
    expect(memory.hedgeAfterMs).toBeUndefined();
  });
});
