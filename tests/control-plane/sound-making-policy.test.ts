/**
 * What the sound adapter declares (decisions MNS1 to MNS4), and what the policy engine makes of it
 * on the real config: each of its two switches is its own, so a market can allow making sound and
 * not cleaning a person's recording; it needs the same two sign-offs as ElevenLabs' voice and the
 * founders' acceptance that sound effects and songs stay until cleared by hand (SNA5); and it claims
 * no zero retention for us.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { elevenlabsSoundDefinition } from "@adapters/sound/elevenlabs/definition";

const now = Date.parse("2026-11-16T12:00:00Z");

/** Australia at `beta`, as testers have it, with making sound on and cleaning off. */
function plane(): ControlPlane {
  const market = controlPlane.markets.au;
  if (!market) throw new Error("No market au.");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      au: {
        ...market,
        status: "beta",
        features: {
          ...market.features,
          soundMaking: true,
          audioCleanup: false,
        },
      },
    },
  };
}

function soundIn(feature: string) {
  const file = plane();
  const declarations = adapterRegistry.map((definition) => definition.handling);
  return decide(
    {
      plane: file,
      policyVersion: policyVersionOf(file, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now,
      production: false,
    },
    {
      market: "au",
      port: "sound",
      adapter: "elevenlabs-sound",
      features: [feature],
    }
  ).reasons.map(({ code }) => code);
}

describe("the sound adapter's declaration", () => {
  it("declares both of its switches, and each is decided on its own", () => {
    const { handling } = elevenlabsSoundDefinition;
    expect(Object.keys(handling.features).toSorted()).toEqual([
      "audioCleanup",
      "soundMaking",
    ]);
    expect(soundIn("soundMaking")).not.toContain("toggle.feature_off");
    expect(soundIn("audioCleanup")).toContain("toggle.feature_off");
    expect(soundIn("narration")).toContain("policy.feature_undeclared");
  });

  it("needs the same two sign-offs as ElevenLabs' voice and one of its own, and claims no zero retention", () => {
    const { handling } = elevenlabsSoundDefinition;
    // The third, since the clearing job cannot delete a sound effect or a song (DVC2): the
    // founders' acceptance that they stay until cleared by hand (SNA5).
    expect(handling.requiredAttestations.map(({ id }) => id)).toEqual([
      "elevenlabs-data-use-opt-out",
      "elevenlabs-history-cleared",
      "elevenlabs-sound-kept-accepted",
    ]);
    expect(handling.training.usesContentByDefault).toBe(true);
    expect(handling.retention.zdr.activeForUs).toBe(false);
  });
});
