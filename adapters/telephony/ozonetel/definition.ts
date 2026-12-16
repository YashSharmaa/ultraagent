import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineMarketTelephonyAdapter } from "@core/ports/telephony-markets";
import { createOzonetelTelephony } from "./port";

/**
 * Ozonetel's KooKoo: outbound with inline KooKoo XML (disclosure, then its bidirectional WebSocket or a dial), Disconnect by UCID, token-checked callbacks. Off until a paid account with outbound enabled, a number and our secret exist.
 * Every call is placed by the call desk after the person's yes, and opens by saying it is an AI
 * assistant calling for them.
 */
export function ozonetelTelephonyDefinition() {
  return withProbe(
    defineMarketTelephonyAdapter({
      provider: "ozonetel",
      requiredEnv: [
        "OZONETEL_API_KEY",
        "OZONETEL_PHONE_NUMBER",
        "OZONETEL_WEBHOOK_SECRET",
      ],
      optionalEnv: ["OZONETEL_SIP_NUMBER"],
      create: createOzonetelTelephony,
      handling: {
        adapterId: "ozonetel-telephony",
        port: "telephony",
        vendor: {
          kind: "third-party",
          name: "Ozonetel (KooKoo)",
          legalEntity: "Ozonetel Communications Pvt. Ltd.",
          parentJurisdiction: "IN",
        },
        processing: {
          geo: "country:IN",
          scope: "country",
          enforcement: "none",
          note: "KooKoo runs on Ozonetel's Indian carrier network (its docs name Mumbai and Hyderabad); no contract says so yet.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "We never ask it to record. Call records stay with the provider for a period its terms set.",
        },
        metadata: {
          geo: "country:IN",
          scope: "country",
          enforcement: "none",
          note: "KooKoo runs on Ozonetel's Indian carrier network (its docs name Mumbai and Hyderabad); no contract says so yet.",
        },
        tlsTermination: {
          geo: "country:IN",
          scope: "country",
          enforcement: "none",
          note: "KooKoo runs on Ozonetel's Indian carrier network (its docs name Mumbai and Hyderabad); no contract says so yet.",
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
              "Outbound API, KooKoo XML, the WebSocket wire format, CallControl Disconnect, TRAI limits",
            url: "https://cpaas.ozonetel.com/index.php/kookoo-docs",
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
