import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineMarketTelephonyAdapter } from "@core/ports/telephony-markets";
import { createKnowlarityTelephony } from "./port";

/**
 * Knowlarity's click-to-call: rings the call agent's own number, then bridges the called party; token-checked webhook. Off until an account, both keys, a number and the webhook token exist.
 * Every call is placed by the call desk after the person's yes, and opens by saying it is an AI
 * assistant calling for them.
 */
export function knowlarityTelephonyDefinition() {
  return withProbe(
    defineMarketTelephonyAdapter({
      provider: "knowlarity",
      requiredEnv: [
        "KNOWLARITY_API_KEY",
        "KNOWLARITY_SR_API_KEY",
        "KNOWLARITY_PHONE_NUMBER",
        "KNOWLARITY_WEBHOOK_TOKEN",
      ],
      optionalEnv: [],
      create: createKnowlarityTelephony,
      handling: {
        adapterId: "knowlarity-telephony",
        port: "telephony",
        vendor: {
          kind: "third-party",
          name: "Knowlarity",
          legalEntity: "Knowlarity Communications Pvt. Ltd.",
          parentJurisdiction: "IN",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Knowlarity's public pages state no processing region; its API host is kpi.knowlarity.com.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "We never ask it to record. Call records stay with the provider for a period its terms set.",
        },
        metadata: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Knowlarity's public pages state no processing region; its API host is kpi.knowlarity.com.",
        },
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Knowlarity's public pages state no processing region; its API host is kpi.knowlarity.com.",
        },
        humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
        training: { usesContentByDefault: "unknown", disabledBy: "contract" },
        retention: {
          defaultContentDays: "unknown",
          zdr: {
            available: false,
            activeForUs: false,
            carveOuts: [
              "call detail records",
              "carrier records the law requires",
            ],
          },
          metadataDays: "unknown",
        },
        dpa: { url: null, signed: false, transferMechanisms: [] },
        subProcessors: {
          listUrl: null,
          noticeDays: null,
          lastReviewed: "2026-11-14",
        },
        namedExceptions: [],
        features: {},
        evidence: [
          {
            claim:
              "makecall: POST kpi.knowlarity.com/Basic/v1/account/call/makecall with x-api-key and authorization",
            url: "https://docs.gupshup.io/docs/make-a-call",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Knowlarity's own API reference",
            url: "https://developer.knowlarity.com/api-reference",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    }),
    noFreeProbe.unconfirmed
  );
}
