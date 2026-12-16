import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineTelephonyAdapter } from "@core/ports/telephony";
import { createPlivoTelephony } from "./port";

/**
 * Plivo, for India and elsewhere, reached by the call agent over a SIP trunk. It carries the
 * call and keeps the call's record; we never ask it to record. Off until the keys and a number
 * exist (decision VOX6). Read on 2026-11-14.
 */
export const plivoTelephonyDefinition = withProbe(
  defineTelephonyAdapter({
    provider: "plivo",
    requiredEnv: ["PLIVO_AUTH_ID", "PLIVO_AUTH_TOKEN", "PLIVO_PHONE_NUMBER"],
    optionalEnv: ["PLIVO_ANSWER_URL"],
    create: createPlivoTelephony,
    handling: {
      adapterId: "plivo-telephony",
      port: "telephony",
      vendor: {
        kind: "third-party",
        name: "Plivo",
        legalEntity: "Plivo Inc.",
        parentJurisdiction: "US",
      },
      processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      atRest: {
        geo: "NONE",
        scope: "global",
        enforcement: "config-flag",
        note: "No Record element and no recording asked for, so no audio is kept. The call record is metadata.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: { usesContentByDefault: "unknown", disabledBy: "contract" },
      retention: {
        defaultContentDays: 0,
        zdr: { available: false, activeForUs: false, carveOuts: [] },
        metadataDays: "unknown",
      },
      dpa: {
        url: "https://www.plivo.com/legal/dpa/",
        signed: false,
        transferMechanisms: ["SCC"],
      },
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
            "POST /v1/Account/{auth_id}/Call/ takes from, to and answer_url, with ring_timeout, time_limit and hangup_url; DELETE /v1/Account/{auth_id}/Call/{call_uuid}/ hangs up",
          url: "https://www.plivo.com/docs/voice/api/call/make-a-call",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Webhooks carry X-Plivo-Signature-V3 and X-Plivo-Signature-V3-Nonce, HMAC-SHA256 with the auth token, base64, comma-separated for several tokens",
          url: "https://www.plivo.com/docs/voice/concepts/signature-validation",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Plivo connects to the call agent over a SIP trunk at sip.rtc.elevenlabs.io, with TLS on port 5061",
          url: "https://docs.plivo.com/docs/voice-agents/sip-trunking/integration-guides/elevenlabs",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }),
  noFreeProbe.unconfirmed
);
