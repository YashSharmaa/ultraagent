import { defineAdapter } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOpenaiVoicePort, openaiVoicePrice, speechModel } from "./port";

/**
 * Voice notes through direct OpenAI. Global processing, no abuse retention on
 * transcription. Speech is its own data path, on the Realtime API since the speech endpoint's
 * models shut down (decision FI8), with the 30 days the base claim does not have, so it states
 * that under `voiceReplies`, the feature that gates it. Speech is told the registry's words, so
 * the adapter is built with the reader (PRG203).
 */
export const openaiTranscribeDefinition: AdapterFor<
  "voice",
  AdapterDepsWithPrompts
> = defineAdapter({
  probe: { kind: "same-as", adapter: "openai" },
  requiredEnv: ["OPENAI_API_KEY"],
  routesFrom: "openai",
  create: (deps: AdapterDepsWithPrompts) => createOpenaiVoicePort(deps),
  pricing: openaiVoicePrice,
  // Speech's model is the adapter's own; transcription's is the plane's `transcribe` route.
  usageModels: [speechModel],
  handling: {
    adapterId: "openai-transcribe",
    port: "voice",
    vendor: {
      kind: "third-party",
      name: "OpenAI",
      legalEntity: "OpenAI OpCo, LLC",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Regional audio processing exists in the US and EU only, and this adapter does not use it.",
    },
    atRest: {
      geo: "NONE",
      scope: "global",
      enforcement: "none",
      note: "The transcription endpoint has no abuse-monitoring retention and no application state.",
    },
    metadata: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
    },
    tlsTermination: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
    },
    humanAccess: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
    },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    requiredAttestations: [
      {
        id: "openai-org-data-sharing",
        check:
          'OpenAI dashboard, organization data controls: "Share inputs and outputs with OpenAI", for all projects',
        expected: "Disabled",
      },
    ],
    retention: {
      defaultContentDays: 0,
      zdr: {
        available: true,
        activeForUs: false,
        carveOuts: ["legal-hold"],
      },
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
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [],
    features: {
      voiceReplies: {
        atRest: {
          geo: "GLOBAL",
          scope: "global",
          enforcement: "none",
          note: "What a spoken reply says can sit in abuse logs for up to 30 days. No location is stated.",
        },
        namedExceptions: [
          {
            id: "abuse-carveout",
            covers: ["atRest"],
            note: "/v1/realtime keeps abuse logs for up to 30 days, unlike transcription, and holds no application state.",
          },
        ],
        note: "Speech is gpt-realtime-2.1-mini on the Realtime API, over a socket the composition opens, and each note is checked against its words before it goes (decisions VR7, FI8). The vendor's policy asks that listeners are told the voice is AI, which the caller does (decision VR3).",
      },
    },
    evidence: [
      {
        claim:
          "No abuse-monitoring retention on /v1/audio/transcriptions, no training by default",
        url: "https://developers.openai.com/api/docs/guides/your-data",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "/v1/realtime has 30 days of abuse-monitoring retention, no application state, and is eligible for zero data retention",
        url: "https://developers.openai.com/api/docs/guides/your-data",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
      {
        claim:
          "tts-1, tts-1-hd and gpt-4o-mini-tts shut down on 2027-01-06; the replacement is gpt-realtime-2.1-mini on the Realtime API, which /v1/audio/speech does not offer",
        url: "https://developers.openai.com/api/docs/deprecations",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
      {
        claim:
          "Usage policies require a clear disclosure to end users that the voice they hear is AI-generated and not a human voice",
        url: "https://developers.openai.com/api/docs/guides/text-to-speech",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
      {
        claim:
          "gpt-realtime-2.1-mini costs $0.60 a million text tokens in, $2.40 out, $10 a million audio tokens in and $20 out",
        url: "https://developers.openai.com/api/docs/pricing",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
