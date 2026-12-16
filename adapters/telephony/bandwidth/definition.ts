import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineMarketTelephonyAdapter } from "@core/ports/telephony-markets";
import { createBandwidthTelephony } from "./port";

/**
 * Bandwidth's Voice API v2: BXML at our answer URL (disclosure, then a bidirectional stream or a transfer), OAuth client credentials, basic-auth callbacks. Off until an account, OAuth client, application and number exist.
 * Every call is placed by the call desk after the person's yes, and opens by saying it is an AI
 * assistant calling for them.
 */
export function bandwidthTelephonyDefinition() {
  return withProbe(
    defineMarketTelephonyAdapter({
      provider: "bandwidth",
      requiredEnv: [
        "BANDWIDTH_ACCOUNT_ID",
        "BANDWIDTH_CLIENT_ID",
        "BANDWIDTH_CLIENT_SECRET",
        "BANDWIDTH_APPLICATION_ID",
        "BANDWIDTH_PHONE_NUMBER",
        "BANDWIDTH_ANSWER_URL",
        "BANDWIDTH_CALLBACK_PASSWORD",
      ],
      optionalEnv: ["BANDWIDTH_CALLBACK_USERNAME"],
      create: createBandwidthTelephony,
      handling: {
        adapterId: "bandwidth-telephony",
        port: "telephony",
        vendor: {
          kind: "third-party",
          name: "Bandwidth",
          legalEntity: "Bandwidth Inc.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "US",
          scope: "country",
          enforcement: "none",
          note: "Bandwidth runs its own US network; its documentation names no other processing region for Voice.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "We never ask it to record. Call records stay with the provider for a period its terms set.",
        },
        metadata: {
          geo: "US",
          scope: "country",
          enforcement: "none",
          note: "Bandwidth runs its own US network; its documentation names no other processing region for Voice.",
        },
        tlsTermination: {
          geo: "US",
          scope: "country",
          enforcement: "none",
          note: "Bandwidth runs its own US network; its documentation names no other processing region for Voice.",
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
              "StartStream: bidirectional mode, base64 PCMU at 8 kHz, playAudio back",
            url: "https://dev.bandwidth.com/docs/voice/programmable-voice/bxml/startStream",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "OAuth 2.0 client credentials replace the API-user login, removed 2026-12-02",
            url: "https://dev.bandwidth.com/docs/account/credentials/management",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    }),
    noFreeProbe.tokenExchange
  );
}
