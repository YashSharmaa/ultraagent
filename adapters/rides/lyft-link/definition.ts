import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLyftLinkPort } from "./port";

/**
 * Lyft by link (round 2b, builder RD). Nothing is sent from here: the person's own phone opens it.
 */
export const lyftLinkDefinition: AdapterFor<"rides"> = defineAdapter({
  create: createLyftLinkPort,
  handling: {
    adapterId: "lyft-link",
    port: "rides",
    vendor: {
      kind: "third-party",
      name: "Lyft",
      legalEntity: "Lyft, Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing is sent from here. The person's own phone opens the link.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing is sent from here. The person's own phone opens the link.",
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
      lastReviewed: "2026-11-14",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "Nothing leaves from here. A link carries what it names to the vendor when the person taps it.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Lyft's own SDK opens a ride with pickup[latitude], pickup[longitude], destination[latitude] and destination[longitude] on https://ride.lyft.com/u (Apache-2.0 SDK source, read 2026-11-14; ride.lyft.com redirects it keeping both ends)",
        url: "https://github.com/lyft/lyft-iOS-sdk/blob/master/Sources/LyftUI/LyftDeepLink.swift",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-14",
  },
});
