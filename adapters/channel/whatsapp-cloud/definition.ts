import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { permittedCountries } from "./lanes";
import { createWhatsappCloudPort } from "./port";

/**
 * WhatsApp Business Platform, off by default. Meta's policy gate is declared here as well
 * as in the control plane's rule, so deleting the rule cannot open it.
 *
 * This declares a number registered with local storage in Germany, the seed registry's
 * `whatsapp-de` row. `data_localization_region` has to be set before the number is
 * registered, and no code can see whether it was, so a person attests to it. Until they
 * do, this is denied wherever a market requires no training, which is every market. A
 * number stored anywhere else needs this claim and that attestation changed, in a
 * reviewed deploy. See docs/deployment.md, "WhatsApp, when it is turned on".
 */
export const whatsappCloudDefinition: AdapterFor<"channel"> = defineAdapter({
  probe: {
    kind: "status-call",
    proves: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID"],
    // Our own business number's record: free, and about nobody else.
    request: (env) => ({
      url: `https://graph.facebook.com/v26.0/${encodeURIComponent(env.WHATSAPP_PHONE_NUMBER_ID ?? "")}`,
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN ?? ""}` },
    }),
  },
  requiredEnv: [
    "WHATSAPP_ACCESS_TOKEN",
    "WHATSAPP_APP_SECRET",
    "WHATSAPP_PHONE_NUMBER_ID",
    "WHATSAPP_VERIFY_TOKEN",
  ],
  create: createWhatsappCloudPort,
  handling: {
    adapterId: "whatsapp-cloud",
    port: "channel",
    vendor: {
      kind: "third-party",
      name: "Meta",
      legalEntity: "Meta Platforms",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "contract",
      note: "Meta decrypts every message. Even with local storage, data in use can be in Meta data centers internationally for up to 60 minutes.",
    },
    atRest: {
      geo: "country:DE",
      scope: "country",
      enforcement: "config-flag",
      verifiedBy: "response-field",
      note: "Germany after the 60 minutes in use, up to 30 days, only on a number registered with data_localization_region DE. It must be set before registration. The contact book stays in Meta data centers regardless.",
    },
    metadata: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Local storage keeps a limited, tokenized set with the message. Everything else, and the contact book, is at Meta with no stated region.",
    },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Meta's pages do not say who can read a message or from where.",
    },
    training: {
      // Its terms bar us from training on platform data. On Meta's own use its pages are silent.
      usesContentByDefault: "unknown",
      disabledBy: "impossible",
    },
    retention: {
      defaultContentDays: 30,
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: 30,
    },
    dpa: {
      url: "https://www.whatsapp.com/legal/business-data-processing-terms",
      signed: false,
      transferMechanisms: [],
    },
    subProcessors: {
      listUrl: "https://www.whatsapp.com/legal/business-data-processing-terms",
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [
      {
        id: "channel-platform",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "Meta decrypts inbound and holds the keys, and data in use can leave the region for up to 60 minutes. It must be disclosed.",
      },
    ],
    requiredAttestations: [
      {
        id: "whatsapp-local-storage",
        check:
          "the WhatsApp number's storage_configuration, from GET /<PHONE_NUMBER_ID>/settings. It has to be set before the number is registered",
        expected: "IN_COUNTRY_STORAGE_ENABLED, DE",
      },
    ],
    policyGated: {
      allowedCountries: [...permittedCountries],
      source: "Meta AI Providers page, updated 2026-10-15",
    },
    features: { voiceReplies: {} },
    evidence: [
      {
        claim:
          "General-purpose assistants are permitted only in the EEA, Brazil and Türkiye, listed by calling code, with no charge in the EEA since 2026-05-13 and in Türkiye since 2026-10-15",
        url: "https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "Local storage is set per number before registration, allows up to 60 minutes of use internationally, and leaves the contact book in Meta data centers",
        url: "https://developers.facebook.com/documentation/business-messaging/whatsapp/local-storage",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "data_localization_region is set at registration. Germany is the EU value",
        url: "https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/registration",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "Messages are kept up to 30 days, identifiers within 30 days of the last status, Meta manages the keys, and sub-processors are listed in the data processing terms",
        url: "https://developers.facebook.com/documentation/business-messaging/whatsapp/data-privacy-and-security",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "A person may have no phone number in a webhook, and a BSUID carries an ISO country prefix. Meta does not say how the country is chosen",
        url: "https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "Brazil is charged $0.0625 per non-template message in the AI lane. Meta's own rate card could not be read",
        url: "https://techcrunch.com/2026/03/06/after-europe-whatsapp-will-let-rival-ai-companies-offer-chatbots-in-brazil/",
        sourceType: "P",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
