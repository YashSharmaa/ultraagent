import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * Mastercard Agent Pay: network tokens for agents, reached through an issuing partner. Planned.
 */
export const mastercardAgentPayDefinition: AdapterFor<"payments"> =
  plannedAdapter({
    paymentMode: "network_token",
    handling: {
      adapterId: "mastercard-agent-pay",
      port: "payments",
      vendor: {
        kind: "third-party",
        name: "Mastercard",
        legalEntity: "Mastercard Incorporated",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Region is not stated.",
      },
      atRest: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Region is not stated.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: {
        usesContentByDefault: "unknown",
        disabledBy: "not-applicable",
      },
      retention: {
        defaultContentDays: "unknown",
        zdr: { available: false, activeForUs: false, carveOuts: [] },
        metadataDays: "unknown",
      },
      dpa: { url: null, signed: false, transferMechanisms: [] },
      subProcessors: {
        listUrl: null,
        noticeDays: null,
        lastReviewed: "2026-11-06",
      },
      namedExceptions: [
        {
          id: "chosen-seller",
          covers: ["processing", "atRest", "metadata", "training"],
          note: "What goes is a query with nothing of the person in it, or what they approved for this seller.",
        },
      ],
      features: {},
      evidence: [
        {
          claim:
            "All Mastercard issuers in Europe are enabled at a network level",
          url: "https://www.mastercard.com/news/europe/en/perspectives/en/2026/europe-is-building-the-foundations-for-trusted-agentic-commerce/",
          sourceType: "FP",
          retrieved: "2026-11-06",
        },
      ],
      reviewBy: "2027-02-04",
    },
  });
