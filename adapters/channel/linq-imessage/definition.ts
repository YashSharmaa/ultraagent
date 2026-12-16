import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLinqPort } from "./port";

/**
 * iMessage through Linq. Its hosting region is not stated, so it runs only as a
 * named exception. Zero retention exists on a paid plan and is not active for us.
 * Built against a fake server: no Linq key exists yet, so none of it has met the service.
 *
 * Whether it trains on content is not known. A published line says its intelligent features
 * are "not to train models for any other purpose", its privacy policy lists marketing among
 * the uses of "Information", and nobody has confirmed customer content is excluded. Its DPA
 * is published and not signed. A signed one is what would change this claim.
 */
export const linqImessageDefinition: AdapterFor<"channel"> = defineAdapter({
  probe: noFreeProbe.unconfirmed,
  requiredEnv: ["LINQ_API_KEY", "LINQ_WEBHOOK_SECRET"],
  optionalEnv: ["LINQ_PHONE_NUMBER"],
  create: createLinqPort,
  handling: {
    adapterId: "linq-imessage",
    port: "channel",
    vendor: {
      kind: "third-party",
      name: "Linq",
      legalEntity: "Linq",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "AWS, region not stated. End-to-end encryption ends at the relay's device.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "What the relay's Apple hardware keeps is undocumented.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: "unknown",
      disabledBy: "impossible",
    },
    retention: {
      defaultContentDays: "unknown",
      zdr: {
        available: true,
        activeForUs: false,
        carveOuts: ["queue-up-to-4-hours", "failed-delivery-up-to-7-days"],
      },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://linqapp.com/policies/data-processing-addendum",
      signed: false,
      transferMechanisms: ["SCC", "UK-Addendum"],
    },
    subProcessors: {
      listUrl: "https://linqapp.com/s/security",
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [
      {
        id: "channel-platform",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "A managed relay with no documented region, and no statement on training that covers a message. It must be disclosed.",
      },
    ],
    features: { voiceReplies: {} },
    evidence: [
      {
        claim: "DPA with SCCs and UK Addendum",
        url: "https://linqapp.com/policies/data-processing-addendum",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "Zero-retention lines on Pro, with queue and failed-delivery carve-outs",
        url: "https://docs.linqapp.com/channel/imessage/guides/platform/zero-day-retention/",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
