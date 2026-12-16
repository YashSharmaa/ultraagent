import { withProbe } from "@core/ports/common";
import { defineTelephonyAdapter } from "@core/ports/telephony";
import { createTwilioTelephony } from "./port";

/**
 * Twilio carries the call and its audio passes through it; with `Record=false` nothing of what
 * is said is kept by Twilio, and the call's log (numbers, times, length) is. Off until the keys
 * and a number exist (decision VOX6). Stated no stronger than the pages read on 2026-11-14.
 */
export const twilioTelephonyDefinition = withProbe(
  defineTelephonyAdapter({
    provider: "twilio",
    requiredEnv: [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_PHONE_NUMBER",
    ],
    create: createTwilioTelephony,
    handling: {
      adapterId: "twilio-telephony",
      port: "telephony",
      vendor: {
        kind: "third-party",
        name: "Twilio",
        legalEntity: "Twilio Inc.",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "none",
        note: "Media is carried through Twilio's edge nearest the call; the default region for the API and its records is US1.",
      },
      atRest: {
        geo: "NONE",
        scope: "global",
        enforcement: "config-flag",
        note: "Record=false on every call we place, so no recording is kept. The call log is metadata, below.",
      },
      metadata: {
        geo: "US",
        scope: "country",
        enforcement: "none",
        note: "Call records (numbers, times, length, price) in the US1 region.",
      },
      tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: { usesContentByDefault: "unknown", disabledBy: "contract" },
      retention: {
        defaultContentDays: 0,
        zdr: { available: false, activeForUs: false, carveOuts: [] },
        metadataDays: "unknown",
      },
      dpa: {
        url: "https://www.twilio.com/en-us/legal/data-protection-addendum",
        signed: false,
        transferMechanisms: ["SCC", "DPF"],
      },
      subProcessors: {
        listUrl: "https://www.twilio.com/en-us/legal/sub-processors",
        noticeDays: null,
        lastReviewed: "2026-11-14",
      },
      namedExceptions: [],
      features: {},
      evidence: [
        {
          claim:
            "Calls are created by POST /2010-04-01/Accounts/{AccountSid}/Calls.json with To, From and Twiml or Url; Record defaults to false; StatusCallbackEvent takes initiated, ringing, answered, completed",
          url: "https://www.twilio.com/docs/voice/api/call-resource",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Webhooks are signed in X-Twilio-Signature with HMAC-SHA1 of the URL and the sorted POST parameters, keyed by the auth token",
          url: "https://www.twilio.com/docs/usage/webhooks/webhooks-security",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  }),
  {
    kind: "status-call",
    proves: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"],
    // Our own account's record: free, and about nobody else.
    request: (env) => ({
      url: `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID ?? "")}.json`,
      headers: {
        authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID ?? ""}:${env.TWILIO_AUTH_TOKEN ?? ""}`)}`,
      },
    }),
  }
);
