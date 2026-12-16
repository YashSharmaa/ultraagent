import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOpenaiImagePort, imageModel, openaiImagePrice } from "./port";

/**
 * Pictures through direct OpenAI. Its image endpoint keeps abuse logs for 30 days, and its data
 * page lists zero retention for the 2.5 models and older, not yet for this one, so this states the
 * 30 days and claims no zero retention. Every market has `imageGeneration` off until someone reads
 * that against the market's policy and turns it on.
 */
export const openaiImageDefinition: AdapterFor<"image"> = defineAdapter({
  probe: { kind: "same-as", adapter: "openai" },
  requiredEnv: ["OPENAI_API_KEY"],
  create: createOpenaiImagePort,
  pricing: openaiImagePrice,
  usageModels: [imageModel],
  handling: {
    adapterId: "openai-image",
    port: "image",
    vendor: {
      kind: "third-party",
      name: "OpenAI",
      legalEntity: "OpenAI OpCo, LLC",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The prompt and the picture can sit in abuse logs for up to 30 days. No location is stated.",
    },
    metadata: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: false, disabledBy: "not-applicable" },
    requiredAttestations: [
      {
        id: "openai-org-data-sharing",
        check:
          'OpenAI dashboard, organization data controls: "Share inputs and outputs with OpenAI", for all projects',
        expected: "Disabled",
      },
    ],
    retention: {
      defaultContentDays: 30,
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://openai.com/policies/data-processing-addendum/",
      signed: false,
      transferMechanisms: ["SCC", "UK-Addendum"],
    },
    subProcessors: {
      listUrl: "https://openai.com/policies/sub-processor-list/",
      noticeDays: null,
      lastReviewed: "2026-11-06",
    },
    namedExceptions: [
      {
        id: "abuse-carveout",
        covers: ["atRest"],
        note: "/v1/images/generations keeps abuse logs for up to 30 days.",
      },
    ],
    // Every call this adapter makes is a picture, so the feature that gates it says what the base
    // claim says, and adds that the picture leaves for a vendor who keeps abuse logs.
    features: {
      imageGeneration: {
        atRest: {
          geo: "GLOBAL",
          scope: "global",
          enforcement: "none",
          note: "The prompt and the picture can sit in abuse logs for up to 30 days.",
        },
        namedExceptions: [
          {
            id: "abuse-carveout",
            covers: ["atRest"],
            note: "/v1/images/generations keeps abuse logs for up to 30 days.",
          },
        ],
        note: "India's synthetic media rule and Viet Nam's AI law read as off until marking is in place. Every picture is marked; whether that is enough is not settled.",
      },
      // Their own photo goes too, for an edit (decision FI9), on the same 30 days.
      imageEdits: {
        atRest: {
          geo: "GLOBAL",
          scope: "global",
          enforcement: "none",
          note: "The photo, the words and the edited picture can sit in abuse logs for up to 30 days.",
        },
        namedExceptions: [
          {
            id: "abuse-carveout",
            covers: ["atRest"],
            note: "/v1/images/edits keeps abuse logs for up to 30 days.",
          },
        ],
        note: "A photo they sent leaves for the vendor with the words of the edit. Every edited picture is marked as made with AI.",
      },
    },
    evidence: [
      {
        claim:
          "/v1/images/generations has 30 days of abuse-monitoring retention",
        url: "https://developers.openai.com/api/docs/guides/your-data",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim:
          "Zero data retention on image generation is listed for gpt-image-2.5 and older, and not for gpt-image-2.6-flare",
        url: "https://developers.openai.com/api/docs/guides/your-data",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
      {
        claim:
          "/v1/images/edits takes the photo and the words, and keeps abuse logs for up to 30 days, as generations do",
        url: "https://developers.openai.com/api/docs/guides/your-data",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
      {
        claim:
          "gpt-image-2.6-flare: text input $5, image output $30 per million tokens",
        url: "https://developers.openai.com/api/docs/pricing",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
