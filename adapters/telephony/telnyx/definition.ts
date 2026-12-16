import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineTelephonyAdapter } from "@core/ports/telephony";
import { createTelnyxTelephony } from "./port";

/**
 * Telnyx, a carrier with its own network, reached by the call agent over a SIP trunk. We never ask
 * it to record. Off until the keys, a Call Control application and a number exist (VOX6).
 */
export const telnyxTelephonyDefinition = withProbe(
  defineTelephonyAdapter({
    provider: "telnyx",
    requiredEnv: [
      "TELNYX_API_KEY",
      "TELNYX_CONNECTION_ID",
      "TELNYX_PHONE_NUMBER",
      "TELNYX_PUBLIC_KEY",
    ],
    create: createTelnyxTelephony,
    handling: {
      adapterId: "telnyx-telephony",
      port: "telephony",
      vendor: {
        kind: "third-party",
        name: "Telnyx",
        legalEntity: "Telnyx LLC",
        parentJurisdiction: "US",
      },
      processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      atRest: {
        geo: "NONE",
        scope: "global",
        enforcement: "config-flag",
        note: "No recording is started on any call, so no audio is kept. The call record is metadata.",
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
        url: "https://telnyx.com/data-processing-agreement",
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
            "Webhooks are signed with Ed25519 in telnyx-signature-ed25519 over the telnyx-timestamp, a pipe and the payload, with a 300-second window in the SDKs",
          url: "https://developers.telnyx.com/docs/development/sdk/node/webhooks",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Telnyx connects to the call agent over a SIP trunk with origination at sip.rtc.elevenlabs.io",
          url: "https://elevenlabs.io/docs/agents-platform/phone-numbers/telephony/telnyx",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }),
  noFreeProbe.unconfirmed
);
