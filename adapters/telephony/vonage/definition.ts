import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineMarketTelephonyAdapter } from "@core/ports/telephony-markets";
import { createVonageTelephony } from "./port";

/**
 * Vonage's Voice API: inline NCCO, SIP, number or WebSocket media, signed webhooks. Off until an application, its key, a number and the signature secret exist.
 * Every call is placed by the call desk after the person's yes, and opens by saying it is an AI
 * assistant calling for them.
 */
export function vonageTelephonyDefinition() {
  return withProbe(
    defineMarketTelephonyAdapter({
      provider: "vonage",
      requiredEnv: [
        "VONAGE_APPLICATION_ID",
        "VONAGE_PRIVATE_KEY",
        "VONAGE_PHONE_NUMBER",
        "VONAGE_SIGNATURE_SECRET",
      ],
      optionalEnv: ["VONAGE_API_HOST"],
      create: createVonageTelephony,
      handling: {
        adapterId: "vonage-telephony",
        port: "telephony",
        vendor: {
          kind: "third-party",
          name: "Vonage",
          legalEntity: "Vonage Holdings Corp.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "VONAGE_API_HOST picks Vonage's US, EU or Asia-Pacific API region; the default host routes globally, and call audio follows the carrier route.",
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
          note: "VONAGE_API_HOST picks Vonage's US, EU or Asia-Pacific API region; the default host routes globally, and call audio follows the carrier route.",
        },
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "VONAGE_API_HOST picks Vonage's US, EU or Asia-Pacific API region; the default host routes globally, and call audio follows the carrier route.",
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
              "Create call takes an inline NCCO; connect reaches SIP, a phone or a WebSocket",
            url: "https://developer.vonage.com/en/voice/voice-api/concepts/websockets",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "Signed webhooks carry an HS256 JWT with payload_hash, iat and jti",
            url: "https://developer.vonage.com/en/getting-started/concepts/webhooks",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    }),
    noFreeProbe.signed
  );
}
