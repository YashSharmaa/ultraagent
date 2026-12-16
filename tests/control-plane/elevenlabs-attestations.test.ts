/**
 * What ElevenLabs' sign-offs open (decisions DVC2 and DVC4), on the real config and the real
 * declarations, in a test plane with India at `internal` and the features on: with the opt-out and
 * the history attestation both recorded, the voice adapter resolves for timed transcripts, voice
 * replies and narration, and with either missing it is denied. The sound adapter needs a third of
 * its own, since nothing can delete a sound effect or a song through the API: since the sound round
 * it is the founders' acceptance that those stay until cleared by hand,
 * `elevenlabs-sound-kept-accepted` (SNA5). The two alone never open it, the three open `make_sound`
 * at `internal`, and the old `elevenlabs-sound-history-cleared` opens nothing.
 */
import { describe, expect, it } from "vitest";
import { elevenlabsSoundDefinition } from "@adapters/sound/elevenlabs/definition";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { policyVersionOf } from "@core/control-plane/version";

const now = Date.parse("2026-11-17T12:00:00Z");

const signed = {
  "elevenlabs-data-use-opt-out": "Opted out",
  "elevenlabs-history-cleared": "Deleted daily",
  "elevenlabs-sound-kept-accepted": "Accepted, cleared by hand",
  // The third as it was before the sound round: no longer what the adapter asks for.
  "elevenlabs-sound-history-cleared": "Deleted daily",
} as const;

type Signed = keyof typeof signed;

function planeWith(ids: readonly Signed[]) {
  let tree = setAtPath(
    controlPlaneTree(controlPlane),
    "markets.in.status",
    "internal"
  );
  for (const feature of [
    "timedTranscripts",
    "narration",
    "soundMaking",
    "audioCleanup",
  ]) {
    tree = setAtPath(tree, `markets.in.features.${feature}`, true);
  }
  // The file as it stands may already hold some; the plane holds exactly these.
  tree = setAtPath(tree, "attestations", {
    ...Object.fromEntries(
      Object.entries(controlPlane.attestations).filter(
        ([id]) => !Object.hasOwn(signed, id)
      )
    ),
    ...Object.fromEntries(
      ids.map((id) => [
        id,
        {
          checked: "The test plane's own",
          value: signed[id],
          by: "Test",
          at: "2026-11-17",
        },
      ])
    ),
  });
  const validated = validateControlPlane(tree);
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  return validated.plane;
}

function decided(
  ids: readonly Signed[],
  port: "voice" | "sound",
  features: readonly string[]
) {
  const plane = planeWith(ids);
  const declarations = adapterRegistry.map((definition) => definition.handling);
  return decide(
    {
      plane,
      policyVersion: policyVersionOf(plane, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now,
      production: false,
    },
    {
      market: "in",
      port,
      adapter: port === "voice" ? "elevenlabs-voice" : "elevenlabs-sound",
      features: [...features],
      // One of the founders, whom a market at `internal` serves.
      internalSubject: true,
    }
  );
}

/** `make_sound` as its row in `config/tools.ts` asks for it, by one of the founders. */
function authorizedAt(ids: readonly Signed[]) {
  const plane = planeWith(ids);
  const declarations = adapterRegistry.map((definition) => definition.handling);
  const row = plane.tools.make_sound;
  if (row === undefined) throw new Error("make_sound has no row.");
  return decide(
    {
      plane,
      policyVersion: policyVersionOf(plane, declarations),
      catalog: buildAdapterCatalog(adapterRegistry),
      now,
      production: false,
    },
    {
      market: "in",
      tool: "make_sound",
      effectClass: row.effectClass,
      port: row.port,
      adapter: "elevenlabs-sound",
      features: row.feature === undefined ? [] : [row.feature],
      internalSubject: true,
    }
  );
}

const codes = (decision: ReturnType<typeof decided>) =>
  decision.reasons.map(({ code }) => code);

describe("ElevenLabs at internal, by its sign-offs (e)", () => {
  it("resolves the voice adapter with both attestations, for every voice feature", () => {
    for (const features of [[], ["timedTranscripts"], ["narration"]]) {
      const decision = decided(
        ["elevenlabs-data-use-opt-out", "elevenlabs-history-cleared"],
        "voice",
        features
      );
      // The codes ride along, so a denial says why.
      expect({
        outcome: decision.outcome,
        codes: codes(decision),
      }).toMatchObject({
        outcome: "allow",
      });
    }
  });

  it("denies the voice adapter with either missing, naming the one", () => {
    const noHistory = decided(["elevenlabs-data-use-opt-out"], "voice", [
      "timedTranscripts",
    ]);
    expect(noHistory.outcome).toBe("deny");
    expect(codes(noHistory)).toContain("policy.attestation_missing");
    const noOptOut = decided(["elevenlabs-history-cleared"], "voice", [
      "narration",
    ]);
    expect(noOptOut.outcome).toBe("deny");
    expect(codes(noOptOut)).toContain("policy.attestation_missing");
  });

  it("keeps the sound adapter denied on the two, and resolves it on its third", () => {
    const two = decided(
      ["elevenlabs-data-use-opt-out", "elevenlabs-history-cleared"],
      "sound",
      ["soundMaking"]
    );
    expect(two.outcome).toBe("deny");
    expect(
      two.reasons.some(
        ({ code, detail }) =>
          code === "policy.attestation_missing" &&
          detail.includes("elevenlabs-sound-kept-accepted")
      )
    ).toBe(true);
    const three = decided(
      [
        "elevenlabs-data-use-opt-out",
        "elevenlabs-history-cleared",
        "elevenlabs-sound-kept-accepted",
      ],
      "sound",
      ["soundMaking"]
    );
    // The codes ride along, so a denial says why.
    expect({ outcome: three.outcome, codes: codes(three) }).toMatchObject({
      outcome: "allow",
    });
    const oneMissing = decided(
      ["elevenlabs-history-cleared", "elevenlabs-sound-kept-accepted"],
      "sound",
      ["audioCleanup"]
    );
    expect(oneMissing.outcome).toBe("deny");
  });

  it("asks for the founders' acceptance and no longer for a daily clearing it cannot do (SNA5)", () => {
    const required = elevenlabsSoundDefinition.handling.requiredAttestations;
    expect(
      required.find(({ id }) => id === "elevenlabs-sound-kept-accepted")
        ?.expected
    ).toBe("Accepted, cleared by hand");
    expect(required.map(({ id }) => id)).not.toContain(
      "elevenlabs-sound-history-cleared"
    );
    // The old third, recorded in place of the new one, opens nothing.
    const old = decided(
      [
        "elevenlabs-data-use-opt-out",
        "elevenlabs-history-cleared",
        "elevenlabs-sound-history-cleared",
      ],
      "sound",
      ["soundMaking"]
    );
    expect(old.outcome).toBe("deny");
    expect(
      old.reasons.some(
        ({ code, detail }) =>
          code === "policy.attestation_missing" &&
          detail.includes("elevenlabs-sound-kept-accepted")
      )
    ).toBe(true);
  });

  it("with the three rows recorded, make_sound is allowed at internal; without the new row it is denied, naming it", () => {
    const allowed = authorizedAt([
      "elevenlabs-data-use-opt-out",
      "elevenlabs-history-cleared",
      "elevenlabs-sound-kept-accepted",
    ]);
    expect(allowed.outcome).toBe("allow");
    const without = authorizedAt([
      "elevenlabs-data-use-opt-out",
      "elevenlabs-history-cleared",
    ]);
    expect(without.outcome).toBe("deny");
    expect(JSON.stringify(without)).toContain("elevenlabs-sound-kept-accepted");
  });
});
