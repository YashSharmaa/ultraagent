/**
 * Spoken replies on the real config (wave 4, D; decision VR2): on in the file, and even so only
 * where the market stands at `internal`, like real-site browsing. A row can turn them off, and the
 * speech call itself is what is held, so a kill reaches the wire.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { decide, buildAdapterCatalog } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { spokenReplyRefusal } from "@core/media/spoken-replies";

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

function refusalIn(plane: ControlPlane, id: string) {
  const market = plane.markets[id];
  if (!market) throw new Error(`No market ${id}.`);
  return spokenReplyRefusal({ plane, now }, id, market)?.code;
}

function speakIn(plane: ControlPlane, market: string) {
  return decide(
    {
      plane,
      policyVersion: policyVersionOf(plane, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now,
      production: false,
    },
    {
      market,
      port: "voice",
      adapter: "openai-transcribe",
      features: ["voiceReplies"],
    }
  );
}

describe("spoken replies", () => {
  it("are on in the file for the markets we open in, and held to internal there", () => {
    for (const id of ["us", "ca", "au", "in"]) {
      expect(controlPlane.markets[id]?.features.voiceReplies).toBe(true);
      expect(refusalIn(at(controlPlane, id, "internal"), id)).toBeUndefined();
      expect(refusalIn(at(controlPlane, id, "beta"), id)).toBe(
        "toggle.voice_replies_internal_only"
      );
      expect(refusalIn(at(controlPlane, id, "live"), id)).toBe(
        "toggle.voice_replies_internal_only"
      );
    }
  });

  it("run on our own development market whatever it stands at", () => {
    expect(refusalIn(controlPlane, "dev")).toBeUndefined();
  });

  it("reach the policy engine: the speech call is denied at beta and goes ahead at internal", () => {
    const beta = speakIn(at(controlPlane, "us", "beta"), "us");
    expect(beta.outcome).toBe("deny");
    expect(beta.reasons.map(({ code }) => code)).toContain(
      "toggle.voice_replies_internal_only"
    );
    const internal = speakIn(at(controlPlane, "us", "internal"), "us");
    expect(internal.reasons.map(({ code }) => code)).not.toContain(
      "toggle.voice_replies_internal_only"
    );
  });

  it("are turned off by a row, and then nothing about standing is asked", () => {
    const off = buildEffectiveControlPlane({
      file: controlPlane,
      declarations,
      layers: [
        {
          source: "db",
          entries: [{ path: "markets.us.features.voiceReplies", value: false }],
        },
      ],
    });
    expect(off.rejected).toEqual([]);
    const plane = at(off.plane, "us", "internal");
    expect(refusalIn(plane, "us")).toBeUndefined();
    const decision = speakIn(plane, "us");
    expect(decision.outcome).toBe("deny");
    expect(decision.reasons.map(({ code }) => code)).toContain(
      "toggle.feature_off"
    );
  });

  it("leave hearing a voice note alone, which needs no spoken reply", () => {
    const plane = at(controlPlane, "us", "beta");
    const decision = decide(
      {
        plane,
        policyVersion: policyVersionOf(plane, declarations),
        catalog: buildAdapterCatalog(adapterRegistry),
        now,
        production: false,
      },
      { market: "us", port: "voice", adapter: "openai-transcribe" }
    );
    expect(decision.reasons.map(({ code }) => code)).not.toContain(
      "toggle.voice_replies_internal_only"
    );
  });
});
