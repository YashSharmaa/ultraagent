/** The real config, on the day WhatsApp is turned on for markets Meta allows. */
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

export const localStorageAttested: JsonObject = {
  checked: "the number's storage_configuration",
  value: "IN_COUNTRY_STORAGE_ENABLED, DE",
  by: "A test",
  at: "2026-11-04",
};

/** A policy for a market that has accepted this deployment's cell and Meta's terms. */
export const acceptingPolicy: JsonObject = {
  allowProcessingIn: ["US", "GLOBAL"],
  allowAtRestIn: ["US"],
  allowMetadataIn: ["US", "GLOBAL"],
  requireNoTraining: true,
  requireZdrFor: [],
  minEnforcement: "none",
  namedExceptions: [
    "channel-platform",
    "public-web",
    "user-connector",
    "abuse-carveout",
  ],
};

export function planeWith(changes: Readonly<Record<string, JsonValue>>) {
  const tree = Object.entries(changes).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

/** Two markets whose every country is on Meta's list, and that accept what this does. */
export function whatsappTurnedOn(
  extra: Readonly<Record<string, JsonValue>> = {}
) {
  return planeWith({
    "attestations.whatsapp-local-storage": localStorageAttested,
    "markets.tr.status": "live",
    "markets.tr.dataPolicy": acceptingPolicy,
    "markets.br.status": "live",
    "markets.br.dataPolicy": acceptingPolicy,
    // Its age method is for another test. This one is about the channel.
    "markets.br.age": {
      legal: 18,
      assurance: "neutral_self_declare",
      unverifiedMode: "full",
    },
    ...extra,
  });
}
