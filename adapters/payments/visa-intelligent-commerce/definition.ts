import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * Visa Intelligent Commerce: network tokens for agents. Production needs enrolment, certification
 * and Visa's approval, so it is planned.
 */
export const visaIntelligentCommerceDefinition: AdapterFor<"payments"> =
  plannedAdapter({
    paymentMode: "network_token",
    handling: {
      adapterId: "visa-intelligent-commerce",
      port: "payments",
      vendor: {
        kind: "third-party",
        name: "Visa",
        legalEntity: "Visa Inc.",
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
            "Production needs TAP, VTS, Payment Passkeys, certification and the Agent Registry",
          url: "https://developer.visa.com/capabilities/visa-intelligent-commerce",
          sourceType: "FP",
          retrieved: "2026-11-06",
        },
      ],
      reviewBy: "2027-02-04",
    },
  });
