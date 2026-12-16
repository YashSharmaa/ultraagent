/**
 * Sound made from words, and a recording cleaned up (the files-and-media round, B5; decisions MNS1
 * to MNS6): a sound effect, a short piece of instrumental music, and a person's recording with the
 * background taken out. The words are a person's, and so is a recording to clean, so a vendor here
 * is gated per market like any other. Making goes behind the `soundMaking` feature and cleaning
 * behind its own, `audioCleanup`, since a recording of a person's voice leaves with it.
 *
 * Nothing here takes a voice, an artist or a song: music is always instrumental, and a request
 * that names someone's music is turned away before it reaches a port (`core/media/made-sound.ts`).
 */
import type { Ctl } from "./common";
import type { AudioInput } from "./voice";

/**
 * A description of a sound that passed the check (the sound round, SNB; plan 3b, condition 1): no
 * pre-filter fired, the kind's own question answered a plain no, and `only_describes_a_sound` a
 * sure yes. A sound effect or a song stays at the vendor until someone clears it by hand, so only
 * this reaches it, never a raw string. `describedSound` in `core/media/made-sound.ts` is the one
 * place in production that makes one.
 */
export type SoundDescription = string & {
  readonly __checked: "sound-description";
};

export interface SoundEffectRequest {
  /** What it sounds like ("a door creaking open"), never anything about who asked. */
  readonly prompt: SoundDescription;
  /** Within the vendor's own range; the caller holds it to the setting's cap first. */
  readonly seconds: number;
  /** Made to loop without a seam, for a background. */
  readonly loop?: boolean | undefined;
}

export interface MusicRequest {
  /** A mood, a genre, instruments and a tempo. Always made instrumental: no words are sung. */
  readonly prompt: SoundDescription;
  readonly seconds: number;
}

export interface CleanRequest {
  readonly audio: AudioInput;
}

/** What came back, as the vendor sent it: MP3 is asked for, and the caller checks it is one. */
export interface MadeSound {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
}

export interface SoundPort {
  soundEffect(request: SoundEffectRequest, ctl: Ctl): Promise<MadeSound>;
  music(request: MusicRequest, ctl: Ctl): Promise<MadeSound>;
  /** The voices kept and the rest taken out. */
  isolateVoice(request: CleanRequest, ctl: Ctl): Promise<MadeSound>;
}

/** A closed set, so a code can go on a metric. */
export const soundFailureCodes = {
  missingKey: "sound.missing_key",
  keyRefused: "sound.key_refused",
  /** The vendor turned the words or the file down, such as a prompt naming someone's song. */
  refused: "sound.refused",
  tooLong: "sound.too_long",
  tooLarge: "sound.too_large",
  empty: "sound.empty",
  unreadable: "sound.unreadable",
  unreachable: "sound.unreachable",
  status: "sound.status",
  residencyUnknown: "sound.residency_unknown",
} as const;
