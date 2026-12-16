import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import {
  createElevenlabsVoicePort,
  elevenlabsVoicePrice,
  expressiveSpeechModel,
  scribeModel,
  speechModel,
  stockListUsable,
  stockVoices,
  v4SpeechModels,
} from "./port";

/**
 * Voice notes and transcription through ElevenLabs (decisions VOX1 to VOX4), read on 2026-11-14.
 * Stated no stronger than the evidence: stored in the US by default, processed wherever its
 * affiliates and sub-processors are, kept in history until deleted unless Zero Retention Mode is
 * on, which is Enterprise only and which we do not have. Inputs and outputs may be used to
 * research and develop its models unless the account's "Data use" opt-out is set, so that is an
 * attestation. India, EU and Singapore isolated environments exist for Enterprise customers and
 * keep storage, not processing, in region.
 */
export const elevenlabsVoiceDefinition: AdapterFor<"voice"> = defineAdapter({
  // Its own mapper (`port.ts`, `voice.key_refused`) reads a 401 or 403 as our key refused (RAP11).
  forbiddenIsTheKey: true,
  family: "elevenlabs",
  probe: { kind: "same-as", adapter: "elevenlabs-sound" },
  requiredEnv: [
    "ELEVENLABS_API_KEY",
    "ELEVENLABS_VOICE_ID",
    "ELEVENLABS_STOCK_VOICES",
  ],
  optionalEnv: [
    "ELEVENLABS_RESIDENCY",
    "ELEVENLABS_ZERO_RETENTION",
    "ELEVENLABS_TRANSCRIBE",
    "ELEVENLABS_STT_MODEL",
    "ELEVENLABS_TTS_MODEL",
  ],
  // The default voice fails closed (SNC1): it must be on the stock list, every entry of which is
  // shaped like a voice id, or the adapter serves nothing. Set and refused, either is an error for
  // the doctor, since OpenAI would otherwise speak in its place with every check green.
  usableEnv: {
    ELEVENLABS_VOICE_ID: (value, env) => stockVoices(env).includes(value),
    ELEVENLABS_STOCK_VOICES: stockListUsable,
  },
  refusedEnvIsError: ["ELEVENLABS_VOICE_ID", "ELEVENLABS_STOCK_VOICES"],
  create: createElevenlabsVoicePort,
  pricing: elevenlabsVoicePrice,
  usageModels: [
    scribeModel,
    speechModel,
    expressiveSpeechModel,
    ...v4SpeechModels,
  ],
  handling: {
    adapterId: "elevenlabs-voice",
    port: "voice",
    vendor: {
      kind: "third-party",
      name: "ElevenLabs",
      legalEntity: "Eleven Labs Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "Processing may occur outside any chosen storage location, by affiliates, sub-processors, support and moderation.",
    },
    atRest: {
      geo: "US",
      scope: "country",
      enforcement: "none",
      note: "Stored in the US by default. The India, EU and Singapore isolated environments are Enterprise only and keep storage, not processing, in region.",
    },
    metadata: { geo: "US", scope: "country", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      conditions: ["support", "content moderation"],
    },
    training: {
      usesContentByDefault: true,
      disabledBy: "account-setting",
      // The opt-out is a term of the contract, not only a page of settings (decision DVC4).
      contractRef:
        'ElevenLabs Terms of Service (last updated 9 October 2026), section 4(i) "Data Deletion and Opt Out": with the "Data use" opt-out set, Content is no longer used to improve the Services, including the Models; uses before that date are not undone',
    },
    requiredAttestations: [
      {
        id: "elevenlabs-data-use-opt-out",
        check:
          'ElevenLabs account, Terms and Privacy, "Data use": opted out of using inputs and outputs to research and develop models',
        expected: "Opted out",
      },
      {
        id: "elevenlabs-history-cleared",
        check:
          "ElevenLabs account: history of generated speech and transcripts is deleted on a schedule while Zero Retention Mode is unavailable",
        expected: "Deleted daily",
      },
    ],
    retention: {
      defaultContentDays: "until-deleted",
      zdr: {
        available: true,
        activeForUs: false,
        carveOuts: ["enterprise-only", "backups-30-days"],
      },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://elevenlabs.io/dpa",
      signed: false,
      transferMechanisms: ["SCC"],
    },
    subProcessors: {
      listUrl: "https://compliance.elevenlabs.io",
      noticeDays: null,
      lastReviewed: "2026-11-14",
    },
    namedExceptions: [],
    features: {
      timedTranscripts: {
        note: "Scribe returns each word's start and end and, with diarize on, a made-up label per voice (speaker_0), never a name. The whole recording goes to ElevenLabs, stored in the US with no zero retention for us, so this stays at internal (decision MTH1).",
      },
      voiceReplies: {
        note: "Flash v2.5 reads the reply's own words as Opus in Ogg; it cannot answer them instead. The caller says the voice is AI (decision VR3).",
      },
      narration: {
        note: "A narration they asked for, read as an MP3 from their own words in one request (Flash v2.5 up to 40,000 characters), in a listed stock voice only, the deployment's default among them, and only once ElevenLabs answers that voice's category as premade, never a cloned one. The file's title, tags and caption say the voice is AI (decisions MNS1, MNS2, SNC1).",
      },
    },
    evidence: [
      {
        claim:
          'Terms of Service section 4(i): you may opt out of our use of your Content for training at any time in the "Data use" menu of "Terms and Privacy"; your Content will no longer be used to improve our Services (including the Models), which does not affect uses before that date',
        url: "https://elevenlabs.io/terms-of-use",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "DELETE /v1/history/{history_item_id} deletes one history item by its id; text to speech answers with that id in the history-item-id header (read on the account on 2026-11-17, where the item could be deleted about 3 s after the speech returned)",
        url: "https://elevenlabs.io/docs/api-reference/history/delete",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "DELETE /v1/speech-to-text/transcripts/{transcription_id} deletes one transcript by its id, which speech to text returns as transcription_id",
        url: "https://elevenlabs.io/docs/api-reference/speech-to-text/delete",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "enable_logging=false uses zero retention mode for the request, and zero retention mode may only be used by enterprise customers (text to speech and speech to text)",
        url: "https://elevenlabs.io/docs/api-reference/text-to-speech/convert",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Zero Retention Mode is available to select enterprise customers, covers /v1/text-to-speech/ and /v1/speech-to-text/ API traffic only, and deleted items stay in backups for up to 30 days",
        url: "https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Customer data is stored in the US by default; EU, India and Singapore isolated environments are Enterprise only, and processing may occur outside the selected location",
        url: "https://elevenlabs.io/docs/overview/administration/data-residency",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          'Inputs and outputs are used to "research and develop our AI models", with an opt-out under "Data use" that applies from then on',
        url: "https://elevenlabs.io/privacy-policy",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Flash v2.5 costs $0.04 a thousand characters, Multilingual v2 and v3 $0.08, Scribe v2 $0.20 an hour",
        url: "https://elevenlabs.io/pricing/api",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim:
          "Eleven v4 costs $0.08 a thousand characters and v4 Turbo $0.04; v4 takes 10,000 characters a request, and the models page gives v4 Turbo no figure (read on the account on 2026-11-17, where both answered our request)",
        url: "https://elevenlabs.io/docs/overview/models",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "GET /v1/voices/{voice_id} returns one voice's record with its category; on the account on 2026-11-17 the six listed stock voices answered premade and a Professional Voice Clone answered professional",
        url: "https://elevenlabs.io/docs/api-reference/voices/get",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "Speech to text takes a file under 5.0GB, returns words with start, end, type (word, spacing, audio_event) and speaker_id, takes diarize, tag_audio_events and timestamps_granularity, and returns audio_duration_secs",
        url: "https://elevenlabs.io/docs/api-reference/speech-to-text/convert",
        sourceType: "FP",
        retrieved: "2026-11-16",
      },
      {
        claim:
          "The DPA is at elevenlabs.io/dpa and names compliance.elevenlabs.io for the sub-processor list",
        url: "https://elevenlabs.io/dpa",
        sourceType: "W",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
