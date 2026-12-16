import { withProbe } from "@core/ports/common";
import { defineTelephonyAdapter } from "@core/ports/telephony";
import { createSipTrunkTelephony } from "./port";

/**
 * A SIP trunk from whichever carrier the operator picks. Nothing is known about a carrier nobody
 * has chosen, so every claim is UNKNOWN and it can serve no market with a data policy until the
 * operator's carrier has a declaration of its own (decision VOX6).
 */
export const sipTrunkTelephonyDefinition = withProbe(
  defineTelephonyAdapter({
    provider: "sip-trunk",
    requiredEnv: [
      "SIP_TRUNK_ADDRESS",
      "SIP_TRUNK_USERNAME",
      "SIP_TRUNK_PASSWORD",
      "SIP_TRUNK_PHONE_NUMBER",
    ],
    optionalEnv: ["SIP_TRUNK_TRANSPORT"],
    create: createSipTrunkTelephony,
    handling: {
      adapterId: "sip-trunk-telephony",
      port: "telephony",
      vendor: {
        kind: "third-party",
        hostedIn: "operator-account",
        name: "A SIP carrier",
        legalEntity: "Not chosen",
        parentJurisdiction: "UNKNOWN",
      },
      processing: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      atRest: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: { usesContentByDefault: "unknown", disabledBy: "contract" },
      retention: {
        defaultContentDays: "unknown",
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
            "The call agent places calls over any SIP trunk at POST /v1/convai/sip-trunk/outbound-call, and takes inbound calls at sip:sip.rtc.elevenlabs.io:5060;transport=tcp, or 5061 over TLS",
          url: "https://elevenlabs.io/docs/eleven-agents/api-reference/sip-trunk/outbound-call.md",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }),
  {
    kind: "none",
    why: "A SIP trunk's login is proved by a SIP registration, not by an HTTP read.",
  }
);
