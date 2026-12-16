import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineMarketTelephonyAdapter } from "@core/ports/telephony-markets";
import { createSinchTelephony } from "./port";

/**
 * Sinch's Voice API: two conference callouts (the call agent's leg, then the called party with the disclosure as greeting), signed requests and callbacks. Off until an application key, secret and number exist.
 * Every call is placed by the call desk after the person's yes, and opens by saying it is an AI
 * assistant calling for them.
 */
export function sinchTelephonyDefinition() {
  return withProbe(
    defineMarketTelephonyAdapter({
      provider: "sinch",
      requiredEnv: [
        "SINCH_APPLICATION_KEY",
        "SINCH_APPLICATION_SECRET",
        "SINCH_PHONE_NUMBER",
      ],
      optionalEnv: ["SINCH_VOICE_HOST"],
      create: createSinchTelephony,
      handling: {
        adapterId: "sinch-telephony",
        port: "telephony",
        vendor: {
          kind: "third-party",
          name: "Sinch",
          legalEntity: "Sinch AB",
          parentJurisdiction: "SE",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "SINCH_VOICE_HOST picks a region (US, EU, South America, South East Asia); the default host is redirected to the closest one.",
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
          note: "SINCH_VOICE_HOST picks a region (US, EU, South America, South East Asia); the default host is redirected to the closest one.",
        },
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "SINCH_VOICE_HOST picks a region (US, EU, South America, South East Asia); the default host is redirected to the closest one.",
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
              "Conference callouts take SIP, number or user destinations, a greeting and custom data",
            url: "https://developers.sinch.com/docs/voice/api-reference/voice/callouts/callouts.md",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Requests are signed with HMAC-SHA256 over method, Content-MD5, type, x-timestamp and path",
            url: "https://developers.sinch.com/docs/voice/api-reference/authentication/signed-request",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Calling API regional hosts",
            url: "https://developers.sinch.com/docs/voice/api-reference/voice.md",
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
