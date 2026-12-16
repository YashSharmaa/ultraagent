import { defineAdapter } from "@core/ports/common";
import type { CredentialProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import {
  createElevenlabsSoundPort,
  elevenlabsSoundPrice,
  hostOfPlace,
  isolationModel,
  musicModel,
  soundEffectModel,
} from "./port";

/**
 * The account's own record (`GET /v1/user`), on the environment `ELEVENLABS_RESIDENCY` names: free,
 * and it carries nobody's words (decision GDB3). The voice and call adapters hold the same key and
 * name this one. A key scoped without the user read is refused here, and says so.
 */
const elevenlabsProbe = {
  kind: "status-call",
  proves: ["ELEVENLABS_API_KEY"],
  request: (env) => {
    const named = env.ELEVENLABS_RESIDENCY?.trim().toLowerCase();
    const host = hostOfPlace(
      named === undefined || named === "" ? "default" : named
    );
    if (host === undefined) {
      throw new Error("ELEVENLABS_RESIDENCY names no ElevenLabs environment.");
    }
    return {
      url: `https://${host}/v1/user`,
      headers: { "xi-api-key": env.ELEVENLABS_API_KEY ?? "" },
    };
  },
} as const satisfies CredentialProbe;

/**
 * Sound effects, instrumental music and voice isolation through ElevenLabs (decisions MNS1 to
 * MNS6), on the same account and terms as the voice adapter, read on 2026-11-14 and 2026-11-16.
 * Stated no stronger than the evidence: stored in the US by default, processed wherever its
 * affiliates and sub-processors are, kept until deleted with no zero retention for us, and used to
 * research and develop its models unless the account's "Data use" opt-out is set. So it needs the
 * same two attestations, and stays at `internal` (plan section 5, item 9). It needs a third of its
 * own as well, since the job that clears the history can delete an isolation by its id but nothing
 * can delete a sound effect or a song through the API (decision DVC2). The third is the operator's
 * own acceptance that those stay until cleared by hand, on conditions the code holds (SNA5).
 */
export const elevenlabsSoundDefinition: AdapterFor<"sound"> = defineAdapter({
  // Its own mapper (`port.ts`, `keyRefused`) reads a 401 or 403 as our key refused (RAP11).
  forbiddenIsTheKey: true,
  family: "elevenlabs",
  probe: elevenlabsProbe,
  requiredEnv: ["ELEVENLABS_API_KEY"],
  optionalEnv: ["ELEVENLABS_RESIDENCY", "ELEVENLABS_ZERO_RETENTION"],
  create: createElevenlabsSoundPort,
  pricing: elevenlabsSoundPrice,
  usageModels: [soundEffectModel, musicModel, isolationModel],
  handling: {
    adapterId: "elevenlabs-sound",
    port: "sound",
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
      // The job deletes isolations by their ids, but ElevenLabs' API can neither list nor delete a
      // sound effect or a song (DVC2). The operator accepts those stay until cleared by hand, on the
      // conditions below, each held in code; it lapses after 90 days like any, so the doctor asks
      // again and the clearing by hand is looked at again (SNA5).
      {
        id: "elevenlabs-sound-kept-accepted",
        check:
          "The operator accepts that sound effects and music made through the ElevenLabs API stay in the account until someone clears them by hand on its website (its API can neither list nor delete them), on these conditions in code: only a checked description of a sound is sent, never a person's words, name or detail; the Data use opt-out is set; the trust page, the 'what do you keep' answer and a forget receipt say they are kept; pnpm ctl vendor-items and the operators' digest report their count and age",
        expected: "Accepted, cleared by hand",
      },
    ],
    retention: {
      defaultContentDays: "until-deleted",
      // Zero Retention Mode's page names the text to speech and speech to text endpoints only; it
      // says nothing of sound effects, music or isolation, so none is claimed for them.
      zdr: {
        available: false,
        activeForUs: false,
        carveOuts: ["enterprise-only"],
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
      lastReviewed: "2026-11-16",
    },
    namedExceptions: [],
    features: {
      soundMaking: {
        note: "A sound effect or instrumental music from a few words of description, which leave for ElevenLabs in the US with no zero retention for us, and stay there until cleared by hand, since its API can neither list nor delete them (SNA5). Music is always made with force_instrumental, so no words are sung (decision MNS3), and signed with C2PA.",
      },
      audioCleanup: {
        note: "A person's own recording goes to ElevenLabs whole to have its background taken out: their voice and anyone else's in it, stored in the US with no zero retention for us. Its own feature, so a market can allow making sound without allowing this (decision MNS4).",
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
          'The history API "Music and SFX generations are not included and cannot currently be retrieved via the API"; no call deletes a sound effect or a song, and on the account on 2026-11-17 a sound effect came back with no id and a song only with song-id',
        url: "https://elevenlabs.io/docs/api-reference/history/list",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "DELETE /v1/audio-isolation/history/{history_item_id} deletes a specific audio isolation history item and the associated media files",
        url: "https://cdn.jsdelivr.net/npm/@elevenlabs/elevenlabs-js@2.79.0/reference.md",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "On the account on 2026-11-17 (the sound round's probe c), an isolation's id came back in the response header audio-isolation-id, not history-item-id; DELETE /v1/audio-isolation/history/{id} answered 204, and the same DELETE again 404 audio_isolation_history_item_not_found, so a second delete reads it back as gone",
        url: "https://elevenlabs.io/docs/api-reference/audio-isolation/convert",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "POST /v1/sound-generation takes text, loop, duration_seconds (0.5 to 30), prompt_influence and model_id (eleven_text_to_sound_v2 or eleven_text_to_sound_v3), with output_format and enable_logging in the query",
        url: "https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          'Changelog of 2 November 2026: SFX v3 (eleven_text_to_sound_v3) is the default in the vendor\'s apps, "Set loop to true in the API for a sound effect that loops smoothly", and eleven_text_to_sound_v2 is removed on 1 March 2027. On the account on 2026-11-17, v3 returned the duration asked exactly, and 3 of 3 pairs joined cleanly with loop on and broke without it',
        url: "https://elevenlabs.io/docs/changelog/2026/11/2",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "POST /v1/music takes prompt, music_length_ms (3,000 to 600,000), model_id (music_v1, music_v2 or music_v2_5), force_instrumental, which guarantees an instrumental song, and sign_with_c2pa (MP3 only); no call deletes a song",
        url: "https://elevenlabs.io/docs/api-reference/music/compose",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "Models page: music_v1 is deprecated and removed on 31 January 2027, replaced by music_v2_5, which took this adapter's request with force_instrumental and sign_with_c2pa on the account on 2026-11-17",
        url: "https://elevenlabs.io/docs/overview/models",
        sourceType: "FP",
        retrieved: "2026-11-17",
      },
      {
        claim:
          "POST /v1/audio-isolation takes the recording as the multipart field audio, with file_format pcm_s16le_16 or other",
        url: "https://elevenlabs.io/docs/api-reference/audio-isolation/convert",
        sourceType: "FP",
        retrieved: "2026-11-16",
      },
      {
        claim:
          "Zero Retention Mode is available to select enterprise customers and covers /v1/text-to-speech/ and /v1/speech-to-text/ API traffic only",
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
    ],
    reviewBy: "2027-02-14",
  },
});
