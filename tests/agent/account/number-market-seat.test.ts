/**
 * The web sign-in for a number seated in the closed beta's market of places alone (decision CBA12):
 * its own country's market takes nobody, so the sign-in opens in the market it is seated in, while
 * that number holds a spent place there and its country is still seatable; any other number from
 * that country reads as before. The real control plane; the place is looked up by keyed hash alone.
 */
import { describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { subjectHash } from "@shared/identity/subject-hash";

const seated = "+233241234567";
const asked = vi.hoisted(() => ({ hashes: new Array<string>() }));
const plane = vi.hoisted(() => ({ stopped: false }));

function planeNow(): ControlPlane {
  const home = controlPlane.markets["closed-beta"];
  const gh = controlPlane.markets.gh;
  if (!home || !gh) throw new Error("No closed-beta or gh market.");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      "closed-beta": { ...home, status: "internal" },
      gh: { ...gh, beta: { ...gh.beta, placesStopped: plane.stopped } },
    },
  };
}

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/beta", () => ({
  spentPlaceHolds: (
    ...[, input]: readonly [
      unknown,
      { readonly numberHash: string; readonly market: string },
    ]
  ) => {
    asked.hashes.push(input.numberHash);
    return Promise.resolve(
      input.market === "closed-beta" &&
        input.numberHash === subjectHash("waitlist", seated)
    );
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => Promise.resolve({ plane: planeNow(), signoffs: [] }),
    },
  },
}));

const { numberMarketOf } = await import("@agent/lib/account/web");

describe("a seated number at the web sign-in (CBA12)", () => {
  it("opens in closed-beta for the seated number, and as Ghana's own for any other", async () => {
    plane.stopped = false;
    expect(await numberMarketOf(seated)).toEqual({
      open: true,
      market: "closed-beta",
    });
    expect(asked.hashes).toContain(subjectHash("waitlist", seated));
    expect((await numberMarketOf("+233241234568")).open).toBe(false);
  });

  it("stays shut once Ghana's places are stopped", async () => {
    plane.stopped = true;
    expect((await numberMarketOf(seated)).open).toBe(false);
  });
});
