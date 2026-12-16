import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineTelephonyAdapter } from "@core/ports/telephony";
import { createExotelTelephony } from "./port";

/**
 * Exotel, Indian cloud telephony with an India cluster, which the call agent reaches through its
 * own Exotel integration. We never ask it to record. Off until the keys and an Exotel number exist
 * (decision VOX6); an Indian number for outbound business calls is the founders' to buy, with the
 * KYC Exotel asks for. Read on 2026-11-14.
 */
export const exotelTelephonyDefinition = withProbe(
  defineTelephonyAdapter({
    provider: "exotel",
    requiredEnv: [
      "EXOTEL_ACCOUNT_SID",
      "EXOTEL_API_KEY",
      "EXOTEL_API_TOKEN",
      "EXOTEL_PHONE_NUMBER",
    ],
    optionalEnv: ["EXOTEL_SUBDOMAIN", "EXOTEL_WEBHOOK_TOKEN"],
    create: createExotelTelephony,
    handling: {
      adapterId: "exotel-telephony",
      port: "telephony",
      vendor: {
        kind: "third-party",
        name: "Exotel",
        legalEntity: "Exotel Techcom Private Limited",
        parentJurisdiction: "IN",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "The default API cluster is Singapore; an India cluster exists on request. Neither is checked here.",
      },
      atRest: {
        geo: "NONE",
        scope: "global",
        enforcement: "config-flag",
        note: "Record=false on every call, so no audio is kept. The call record is metadata.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: { usesContentByDefault: "unknown", disabledBy: "contract" },
      retention: {
        defaultContentDays: 0,
        zdr: { available: false, activeForUs: false, carveOuts: [] },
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
            "POST /v1/Accounts/{sid}/Calls/connect, form-encoded with basic auth, takes From, To and CallerId with TimeLimit, TimeOut, Record and StatusCallback; it rings From first and answers a Call object with Sid and Status",
          url: "https://developer.exotel.com/api/make-a-call-api",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "The call agent places calls through Exotel at POST /v1/convai/exotel/outbound-call, and reports Exotel among its phone-call types",
          url: "https://elevenlabs.io/docs/eleven-agents/api-reference/integrations/exotel/outbound-call.md",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }),
  noFreeProbe.unconfirmed
);
