/**
 * Narration behind its own switch (B5; decision MNS1), on the real config and declarations. Only
 * ElevenLabs declares `narration`, so no other voice adapter can be handed one, and a market that
 * does not list the switch, or has it off, denies it. The gated port asking for `narration` and not
 * `voiceReplies` is proven on the real composition by the lane (`scripts/lib/scenarios/b5`).
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";

const now = Date.parse("2026-11-16T12:00:00Z");

function narrationIn(plane: ControlPlane, adapter: string) {
  const declarations = adapterRegistry.map((definition) => definition.handling);
  return decide(
    {
      plane,
      policyVersion: policyVersionOf(plane, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now,
      production: false,
    },
    { market: "au", port: "voice", adapter, features: ["narration"] }
  );
}

/** The real file with Australia at `internal`, and `narration` listed as given or not at all. */
function withNarration(value: boolean | undefined): ControlPlane {
  const market = controlPlane.markets.au;
  if (!market) throw new Error("No market au.");
  const { narration: _listed, ...others } = market.features;
  const features =
    value === undefined ? others : { ...others, narration: value };
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      au: { ...market, status: "internal", features },
    },
  };
}

const codes = (decision: ReturnType<typeof decide>) =>
  decision.reasons.map(({ code }) => code);

describe("narration's switch", () => {
  it("ElevenLabs declares narration, and the other voice adapter cannot be handed one", () => {
    const plane = withNarration(true);
    expect(codes(narrationIn(plane, "elevenlabs-voice"))).not.toContain(
      "policy.feature_undeclared"
    );
    expect(codes(narrationIn(plane, "openai-transcribe"))).toContain(
      "policy.feature_undeclared"
    );
  });

  it("a market that does not list narration, or has it off, denies it", () => {
    expect(
      codes(narrationIn(withNarration(undefined), "elevenlabs-voice"))
    ).toContain("toggle.feature_unlisted");
    expect(
      codes(narrationIn(withNarration(false), "elevenlabs-voice"))
    ).toContain("toggle.feature_off");
  });
});
