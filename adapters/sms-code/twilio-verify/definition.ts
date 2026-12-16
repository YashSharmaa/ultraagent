import { defineAdapter, withProbe } from "@core/ports/common";
import type { SmsCodePort } from "@core/ports/sms-code";
import { createTwilioVerify } from "./port";

/**
 * Twilio Verify sends the sign-up page's six digits by text, in its own one-time-code template,
 * which carries the registrations India's DLT rules and Australia's sender rules ask of a one-time
 * code (SMS3). What Verify keeps is the verification: the number, the code we handed it, its status
 * and its times, under Twilio's own retention, which its pages give no figure for. Off until the
 * founders set its three keys and turn the service's custom code switch on. Stated no stronger than
 * the pages read on 2026-11-26.
 */
export const twilioVerifyDefinition = withProbe(
  defineAdapter<"sms-code", SmsCodePort>({
    requiredEnv: [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_VERIFY_SERVICE_SID",
    ],
    create: createTwilioVerify,
    handling: {
      adapterId: "twilio-verify",
      port: "sms-code",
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
        note: "The text goes through Twilio and the carriers on the way to the number's own network.",
      },
      atRest: {
        geo: "US",
        scope: "country",
        enforcement: "none",
        note: "The verification: the number, the code we handed it, its status and times, in Twilio's US1 region.",
      },
      metadata: {
        geo: "US",
        scope: "country",
        enforcement: "none",
        note: "Message records (number, country, time, price) in the US1 region.",
      },
      tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: { usesContentByDefault: "unknown", disabledBy: "contract" },
      retention: {
        defaultContentDays: "unknown",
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
        lastReviewed: "2026-11-26",
      },
      // The text reaches the person over their own mobile network's SMS, the messaging channel the
      // code has to travel, as a chat app's platform carries our messages (SMS3). Training alone is
      // waived: where it is processed and kept still meets the market's policy, so a market that
      // keeps data in its own country refuses this adapter.
      namedExceptions: [
        {
          id: "channel-platform",
          covers: ["training"],
          note: "Only the typed number and six digits of ours go, over the carriers' SMS network. Twilio's DPA lets it use what it processes, as its own controller, against fraud and abuse (with model training for that) and to improve its services, so no-training is not claimed.",
        },
      ],
      features: {
        smsSignUp: {
          note: "Only the typed number and six digits of ours; nothing else about the person goes.",
        },
      },
      evidence: [
        {
          claim:
            "Twilio processes Customer Personal Data in accordance with the customer's instructions (s4.1), and as an independent controller may process it to prevent service abuse, including related model training, and to develop and improve products and services (s3.2(d), s3.2(f)); stored Customer Content is deleted 30 days after termination, backups after 60 (Schedule 1, s6.1)",
          url: "https://www.twilio.com/en-us/legal/data-protection-addendum",
          sourceType: "FP",
          retrieved: "2026-11-26",
        },
        {
          claim:
            "A verification is created by POST /v2/Services/{ServiceSid}/Verifications with To (E.164), Channel (sms among others), an optional CustomCode of 4 to 10 characters, and an optional Locale, which otherwise follows the number's country",
          url: "https://www.twilio.com/docs/verify/api/verification",
          sourceType: "FP",
          retrieved: "2026-11-26",
        },
        {
          claim:
            "Custom verification codes need the Enable Custom Verification Code option on the Verify service, and Twilio asks for feedback by a POST of Status=approved to /v2/Services/{ServiceSid}/Verifications/{VerificationSid}",
          url: "https://www.twilio.com/docs/verify/api/customization-options",
          sourceType: "FP",
          retrieved: "2026-11-26",
        },
        {
          claim:
            "A verification is updated by POST /v2/Services/{ServiceSid}/Verifications/{Sid} with Status canceled or approved; the page says to mark the verification as canceled to start a new verification session with a different code before the previous code expires (10 minutes), recommended if you're using custom verification codes; with no Locale, the language resolves from the number's country code",
          url: "https://www.twilio.com/docs/verify/api/verification",
          sourceType: "FP",
          retrieved: "2026-11-26",
        },
        {
          claim:
            "Error 60204 is returned when a custom code is sent to a service without custom verification codes enabled",
          url: "https://www.twilio.com/docs/api/errors/60204",
          sourceType: "FP",
          retrieved: "2026-11-26",
        },
      ],
      reviewBy: "2027-02-24",
    },
  }),
  {
    kind: "status-call",
    proves: [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_VERIFY_SERVICE_SID",
    ],
    // Our own Verify service's record: free, and about nobody else.
    request: (env) => ({
      url: `https://verify.twilio.com/v2/Services/${encodeURIComponent(env.TWILIO_VERIFY_SERVICE_SID ?? "")}`,
      headers: {
        authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID ?? ""}:${env.TWILIO_AUTH_TOKEN ?? ""}`)}`,
      },
    }),
  }
);
