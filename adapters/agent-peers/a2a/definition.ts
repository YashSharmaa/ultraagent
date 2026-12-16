import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createA2aPeersPort } from "./port";

/**
 * Other agents over A2A, at the domain a person names (agent protocols, P4 and P5; AGP5, AGP6). No
 * key and no account: each agent is its own operator. Reading its card and key set sends our
 * deployment's address and nothing of the person. A message sends the words the person saw and
 * said yes to, to the agent at the domain they named, as a message to a seller they deal with
 * would; what that agent does with them is its own operator's, which we cannot know.
 */
export const a2aPeersDefinition: AdapterFor<"agent-peers"> = defineAdapter({
  create: createA2aPeersPort,
  handling: {
    adapterId: "a2a",
    port: "agent-peers",
    vendor: {
      kind: "third-party",
      name: "The agent at the domain the person names",
      legalEntity: "That agent's operator",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Each agent runs wherever its operator runs it; a card does not say.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "What a message carries is the person's approved words; the agent's operator decides what it keeps.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: "unknown",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-25",
    },
    namedExceptions: [
      {
        id: "public-web",
        covers: ["processing", "atRest", "metadata"],
        note: "An agent's card and key set are public documents at its own address, read with nothing of the person.",
      },
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "A message goes only to the agent at the domain the person named, with the words they saw and said yes to, as a message to a seller they deal with would.",
      },
    ],
    features: {
      a2aOutbound: {
        note: "A card read, and a message with the person's yes to its exact words, to the domain they named.",
      },
      a2aInbound: {
        note: "Only the calling agent's own key set is read, to prove its origin; nothing of the person goes.",
      },
    },
    evidence: [
      {
        claim:
          "An agent card is served at /.well-known/agent-card.json and may be signed with a JWS over its RFC 8785 form; the HTTP+JSON binding takes POST /message:send",
        url: "https://a2a-protocol.org/latest/specification/",
        sourceType: "FP",
        retrieved: "2026-11-25",
      },
    ],
    reviewBy: "2027-02-23",
  },
});
