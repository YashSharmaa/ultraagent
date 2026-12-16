import { figuresAgree } from "../actions/values";
import type { Ctl } from "./common";

export interface AudioInput {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly durationMs?: number;
}

export interface TranscribeRequest {
  readonly audio: AudioInput;
  /** ISO 639-1, most likely first. A hint a vendor can ignore, and never used for gating. */
  readonly languageHints?: readonly string[] | undefined;
  /**
   * Word times wanted (the files-and-media round, B2; decision MTH1). An adapter that cannot give
   * them throws `PortUnsupportedError`, so the chain's next adapter is asked, and never answers
   * without them as though it had.
   */
  readonly timed?: boolean | undefined;
  /** Who spoke when wanted, as labels the vendor makes up ("speaker_0"). Only with `timed`. */
  readonly speakers?: boolean | undefined;
}

/** One word heard, with when it was said, in ms from the start of the audio sent. */
export interface TimedWord {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  /** The vendor's own label for a voice, never a person's name. */
  readonly speaker?: string | undefined;
}

/** A run of words by one voice, as a caption or a [mm:ss] line reads it. */
export interface TimedSegment {
  readonly speaker?: string | undefined;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

/** A sound that is not a word, such as "(laughter)", with its time. */
export interface HeardEvent {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface Transcript {
  readonly text: string;
  /** What the vendor reports, which under a hint can be the hint. Not to be relied on. */
  readonly language?: string;
  readonly durationMs?: number | undefined;
  /** The transcriber itself was not sure of this, so it may well be wrong. */
  readonly unsure?: boolean;
  /** Present only when `timed` was asked and the adapter gave them, in the order said. */
  readonly words?: readonly TimedWord[] | undefined;
  /** Runs of words, made from `words` by `core/media/recording.ts`. */
  readonly segments?: readonly TimedSegment[] | undefined;
  readonly events?: readonly HeardEvent[] | undefined;
}

/** Asked of a speech model. The result may still need a container around it. */
export type SpeechFormat = "aac" | "opus" | "mp3";

/**
 * Which kind of speech model, named for what it does and never by a vendor's model name, which
 * only an adapter may hold: `fast` is the cheap one a voice note uses, `expressive` the one that
 * acts a narration out. Left out, `fast`.
 */
export type SpeechModelKind = "fast" | "expressive";

/**
 * A voice note is short; a narration (a file to listen to, B5) may run to the vendor's own limit
 * for one request. Left out, `note`.
 */
export type SpeechLength = "note" | "narration";

/**
 * What the words are in, so a voice says them as a speaker of that language would. Read by code
 * from the words themselves (`speechLanguageOf` in `core/turn/voice-reply.ts`), never by a model.
 */
export interface SpeechLanguage {
  /** ISO 639-1 of what is spoken. */
  readonly code: string;
  /** Written in Latin letters though the language has a script of its own, as Hinglish is. */
  readonly romanised?: boolean | undefined;
  /** Mixed with English the way its speakers mix it, as Hinglish is. */
  readonly mixedWithEnglish?: boolean | undefined;
}

/**
 * How the words are said, from the reply's shape (`deliveryFor` in `core/turn/eq/voice.ts`): softly
 * on a hard day, brightly on good news, and warmly otherwise. It sets how we speak. Nothing is read
 * from anyone's voice, which is transcribed and nothing more (the EQ round, sections 2.5 and 5.3).
 */
export const speechDeliveries = ["warm", "soft", "bright"] as const;
export type SpeechDelivery = (typeof speechDeliveries)[number];

export interface SpeakRequest {
  readonly text: string;
  /**
   * A stock voice by the vendor's ID. Left out, the deployment's own voice. An adapter refuses any
   * voice not on its allow-list with `voice.not_allowed`, so no caller, and no model, can name a
   * cloned voice or anyone's own (decision MTH4).
   */
  readonly voice?: string | undefined;
  /**
   * A stock voice by its place, from 0, in the deployment's own list of them, which is how a voice
   * a person names by its name or accent reaches an adapter, so no id passes through a turn
   * (decision DVC5). Never with `voice`. A place past the list's end is `voice.not_allowed`.
   */
  readonly stockVoice?: number | undefined;
  readonly model?: SpeechModelKind | undefined;
  readonly length?: SpeechLength | undefined;
  /** Left out, the adapter reads it as English. */
  readonly language?: SpeechLanguage | undefined;
  /** Left out, the adapter picks. */
  readonly format?: SpeechFormat;
  /** Left out, `warm`. */
  readonly delivery?: SpeechDelivery | undefined;
}

export interface SpokenAudio {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  /** Read from the audio itself where its container says, and left out where it does not. */
  readonly durationMs?: number;
  /**
   * What a conversational speech model says it said, in the words' own script (decision FI8).
   * Present, the note is heard back against the words before it goes.
   */
  readonly saidAs?: string | undefined;
}

/**
 * The words, as a transcriber writes them back: in lower case, "a.m." as "am", digits apart from
 * the letters beside them, and apostrophes kept, since "it's" is one word to both sides.
 */
const wordsOf = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’`]/gu, "'")
    .replaceAll(/\b([ap])\.\s?m\.?/gu, "$1m")
    .replaceAll(/(\p{N})(\p{L})/gu, "$1 $2")
    .replaceAll(/(\p{L})(\p{N})/gu, "$1 $2")
    .replaceAll(/[^\p{L}\p{M}\p{N}']+/gu, " ")
    .trim()
    .split(" ")
    .filter((word) => word !== "");

/** A word that carries the meaning: no figure, which a speaker says as words, and no small word. */
const counts = (word: string) => !/^\p{N}+$/u.test(word) && word.length >= 3;

/**
 * Whether what was heard is the words, and nothing else (decisions VR7, FI8): nine in ten of the
 * words said, in any order a transcriber writes them, and not much more than them, so a model
 * that answered the words, or added to them, is caught. Numbers a speaker says as words ("nine
 * thirty") count as said when the rest is there, and its figures must be the same figures: every
 * amount, day and time, however it is written (`figuresAgree`, MM-NUMBERS-DAYS), since a word
 * count cannot see "5000" heard as "50000". Pure.
 */
export function readsAsSaid(intended: string, heard: string) {
  if (!figuresAgree(intended, heard)) return false;
  const wanted = wordsOf(intended).filter(counts);
  const got = wordsOf(heard);
  if (wanted.length === 0) return got.length > 0;
  const pool = new Map<string, number>();
  for (const word of got) pool.set(word, (pool.get(word) ?? 0) + 1);
  let found = 0;
  for (const word of wanted) {
    const left = pool.get(word) ?? 0;
    if (left > 0) {
      found += 1;
      pool.set(word, left - 1);
    }
  }
  const recall = found / wanted.length;
  const allowed = wordsOf(intended).length * 1.5 + 4;
  return recall >= 0.9 && got.length <= allowed;
}

/**
 * An adapter without speech synthesis throws `PortUnsupportedError` from `speak`,
 * and the gate moves on to the next adapter in the chain. A transcriber that turns down
 * a codec throws a `PortError` coded `voice.rejected_format`, so the caller can convert
 * it and try again.
 */
export interface VoicePort {
  transcribe(request: TranscribeRequest, ctl: Ctl): Promise<Transcript>;
  speak(request: SpeakRequest, ctl: Ctl): Promise<SpokenAudio>;
}
