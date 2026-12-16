import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineMarketTelephonyAdapter } from "@core/ports/telephony-markets";
import { createEnfonicaTelephony } from "./port";

/**
 * Enfonica's Cloud Voice: a call whose VoiceML says the disclosure and calls the call agent over SIP; service-account tokens; signed webhooks. Off until a project, a service-account key, a number and the signing key exist.
 * Every call is placed by the call desk after the person's yes, and opens by saying it is an AI
 * assistant calling for them.
 */
export function enfonicaTelephonyDefinition() {
  return withProbe(
    defineMarketTelephonyAdapter({
      provider: "enfonica",
      requiredEnv: [
        "ENFONICA_PROJECT",
        "ENFONICA_SERVICE_ACCOUNT_KEY",
        "ENFONICA_PHONE_NUMBER",
        "ENFONICA_VOICEML_URL",
        "ENFONICA_SIGNING_KEY",
      ],
      optionalEnv: [],
      create: createEnfonicaTelephony,
      handling: {
        adapterId: "enfonica-telephony",
        port: "telephony",
        vendor: {
          kind: "third-party",
          name: "Enfonica",
          legalEntity: "Enfonica Pty Ltd",
          parentJurisdiction: "AU",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Enfonica says it is built in Australia on Google Cloud, and does not state where call data is kept.",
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
          note: "Enfonica says it is built in Australia on Google Cloud, and does not state where call data is kept.",
        },
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "Enfonica says it is built in Australia on Google Cloud, and does not state where call data is kept.",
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
            claim: "Calls API: create, get and list; handlerUris; states",
            url: "https://github.com/enfonica/enfonicaapis/blob/master/enfonica/voice/v1beta1/calls.proto",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Webhooks and VoiceML requests are signed with HMAC-SHA256 over URL, event and body",
            url: "https://enfonica.com/docs/platform/request-signing/",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Service-account JWT traded for a bearer token",
            url: "https://enfonica.com/docs/authentication/",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Built in Australia on Google Cloud",
            url: "https://enfonica.com/products/cloud-voice",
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
