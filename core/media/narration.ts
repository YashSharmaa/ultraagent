/**
 * Narration as an MP3 (the files-and-media round, B5; decisions MNS1 and MNS2): their words read
 * by the deployment's voice or a listed stock voice, in one request to the speech port, with the AI
 * label in the file's title, tags and caption. Never a cloned voice, and never one named by anyone
 * but the settings: a voice is asked for by a label from that list, so "sound like" a real person
 * cannot be said to the port at all. Text past one request's limit is not cut quietly: it is
 * refused with how many parts it would take, and each part can then be asked for by number.
 *
 * Also what every made audio file shares: the check that the vendor's bytes are an MP3 no longer
 * than asked, and the label on it. Pure, apart from the ports it is handed.
 */
import type { Ctl } from "../ports/common";
import { PortError } from "../ports/common";
import type {
  SpeechLanguage,
  SpeechModelKind,
  VoicePort,
} from "../ports/voice";
import type { AiAudioKind } from "./ai-audio-label";
import {
  aiAudioCaptions,
  aiAudioPerformers,
  aiAudioTitle,
  labelMp3,
  mp3DurationMs,
} from "./ai-audio-label";

/**
 * A stock voice as the settings name it, in the order of the deployment's own list of stock voices,
 * whose ids only the adapter holds (decision DVC5): a person asks for it by its name ("use Alice")
 * or its accent ("a British voice"), and the port is told its place in that list, never an id.
 */
interface NarrationVoice {
  readonly label: string;
  readonly about: string;
  /**
   * An id the settings give for it themselves, sent as that id, which the adapter still refuses
   * unless the deployment lists it. Left out, as the founders' six are, the voice goes by its place.
   */
  readonly id?: string | undefined;
  readonly accent?: string | undefined;
  /** The voice a narration is read in when none is asked for. */
  readonly default?: boolean | undefined;
}

export interface NarrationLimits {
  readonly maxChars: Readonly<Record<SpeechModelKind, number>>;
  readonly titleMaxChars: number;
  readonly voices: readonly NarrationVoice[];
}

/** A made audio file, labelled, with what the channel shows beside it. */
export interface MadeAudio {
  readonly file: {
    readonly name: string;
    readonly mediaType: "audio/mpeg";
    readonly bytes: Uint8Array;
    readonly format: "mp3";
  };
  readonly kind: AiAudioKind;
  readonly title: string;
  readonly caption: string;
  readonly durationSeconds?: number | undefined;
}

/** Why nothing was made, as a closed set the tool turns into a note. */
type AudioRefusal =
  | { readonly why: "empty" }
  | {
      readonly why: "too_long";
      readonly parts: number;
      readonly maxChars: number;
    }
  | { readonly why: "no_such_part"; readonly parts: number }
  | { readonly why: "voice_not_listed"; readonly labels: readonly string[] }
  | { readonly why: "not_mp3" }
  | { readonly why: "ran_long"; readonly seconds: number };

export type AudioOutcome =
  | { readonly ok: true; readonly made: MadeAudio }
  | ({ readonly ok: false } & AudioRefusal);

/** How a made audio file goes to a phone: as a track with its labelled title (MCH1). */
export function audioDelivery(made: MadeAudio) {
  return {
    as: "audio" as const,
    title: made.title,
    performer: aiAudioPerformers[made.kind],
    durationSeconds:
      made.durationSeconds === undefined
        ? undefined
        : Math.max(1, Math.round(made.durationSeconds)),
  };
}

/** The words of what was asked, in lower case, digits kept with the letters beside them. */
function askedWords(asked: string) {
  return asked
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/** Of several voices that fit, the default one if it is among them, else the first listed. */
function preferred(fits: readonly number[], voices: readonly NarrationVoice[]) {
  return fits.find((at) => voices[at]?.default === true) ?? fits[0];
}

/**
 * The voice a person asked for, as its place in the list (DVC5): nothing asked is the default
 * voice if the list marks one, else the deployment's own (undefined). Asked, a voice is found by its
 * name as a whole word ("Alice", "use Alice's voice"), else by its accent ("a British voice"), and
 * of several with that accent the default one or the first. A word that names none of them names
 * nothing, so "Morgan Freeman", "my voice" or an id never reach the port.
 */
export function narrationVoiceFor(
  label: string | undefined,
  voices: readonly NarrationVoice[]
):
  | {
      readonly ok: true;
      readonly stockVoice: number | undefined;
      readonly id: string | undefined;
    }
  | { readonly ok: false; readonly labels: readonly string[] } {
  const words = askedWords(label ?? "");
  const fallback = voices.findIndex((voice) => voice.default === true);
  const chosen = (at: number | undefined) => {
    const id = at === undefined ? undefined : voices[at]?.id;
    return id === undefined
      ? { ok: true as const, stockVoice: at, id: undefined }
      : { ok: true as const, stockVoice: undefined, id };
  };
  if (words.length === 0 || (words.length === 1 && words[0] === "default")) {
    return chosen(fallback === -1 ? undefined : fallback);
  }
  const places = voices.map((_, at) => at);
  const named = places.filter((at) =>
    words.includes(voices[at]?.label.toLowerCase() ?? "")
  );
  const byName = named.length === 1 ? named[0] : undefined;
  const accented = places.filter((at) => {
    const accent = voices[at]?.accent?.toLowerCase();
    return accent !== undefined && words.includes(accent);
  });
  const found =
    byName ??
    (named.length === 0 && accented.length > 0
      ? preferred(accented, voices)
      : undefined);
  return found === undefined
    ? { ok: false, labels: voices.map((voice) => voice.label) }
    : chosen(found);
}

/** Where a part may end: after a sentence, else at a line, else at a space, else anywhere. */
const breaks = [/[.!?…।]["')\]]*\s+/gu, /\n+/gu, /\s+/gu] as const;

/**
 * Text cut into parts of at most `maxChars`, each ending where a sentence does where one does, so
 * no word is cut unless one word is longer than a part. Every character is in exactly one part, in
 * order, and the parts' own blanks at either end are trimmed.
 */
export function narrationParts(
  text: string,
  maxChars: number
): readonly string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars + 1);
    let cut = -1;
    for (const pattern of breaks) {
      let last = -1;
      for (const match of window.matchAll(pattern)) {
        const end = match.index + match[0].length;
        if (end <= maxChars + 1 && match.index > 0)
          last = Math.min(end, maxChars);
      }
      if (last > maxChars / 4) {
        cut = last;
        break;
      }
    }
    if (cut <= 0) cut = maxChars;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest !== "") parts.push(rest);
  return parts;
}

/**
 * The MP3 a vendor sent, checked and labelled: an MP3, no longer than asked by more than `slack`
 * where a length was asked, with our tag in front and nobody else's. Anything else is refused.
 */
export function labelledAudio(input: {
  readonly bytes: Uint8Array;
  readonly kind: AiAudioKind;
  readonly words: string;
  readonly fallbackTitle: string;
  readonly fileName: string;
  readonly titleMaxChars: number;
  readonly mostSeconds?: number | undefined;
}): AudioOutcome {
  const durationMs = mp3DurationMs(input.bytes);
  if (durationMs === undefined) return { ok: false, why: "not_mp3" };
  const seconds = durationMs / 1000;
  if (input.mostSeconds !== undefined && seconds > input.mostSeconds) {
    return { ok: false, why: "ran_long", seconds };
  }
  const title = aiAudioTitle(
    input.words,
    input.kind,
    input.fallbackTitle,
    input.titleMaxChars
  );
  const bytes = labelMp3(input.bytes, { title, kind: input.kind });
  if (bytes === undefined) return { ok: false, why: "not_mp3" };
  return {
    ok: true,
    made: {
      file: {
        name: input.fileName,
        mediaType: "audio/mpeg",
        bytes,
        format: "mp3",
      },
      kind: input.kind,
      title,
      caption: `${title}\n${aiAudioCaptions[input.kind]}`,
      durationSeconds: seconds,
    },
  };
}

export interface NarrationRequest {
  readonly text: string;
  /** What it is called; the label is added after it. Left out, "Narration". */
  readonly title?: string | undefined;
  readonly voice?: string | undefined;
  readonly style: SpeechModelKind;
  /** 1-based, for text too long for one request, after the refusal said how many parts. */
  readonly part?: number | undefined;
  readonly language?: SpeechLanguage | undefined;
}

/**
 * One narration: checked, read in one request, and labelled. The port is called once at most, and
 * only with text inside the style's limit and a voice from the list (or the deployment's own).
 */
export async function makeNarration(
  request: NarrationRequest,
  voice: Pick<VoicePort, "speak">,
  limits: NarrationLimits,
  ctl: Ctl
): Promise<AudioOutcome> {
  const text = request.text.trim();
  if (text === "") return { ok: false, why: "empty" };
  const chosen = narrationVoiceFor(request.voice, limits.voices);
  if (!chosen.ok)
    return { ok: false, why: "voice_not_listed", labels: chosen.labels };
  const maxChars = limits.maxChars[request.style];
  const parts =
    text.length > maxChars ? narrationParts(text, maxChars) : [text];
  if (parts.length > 1 && request.part === undefined) {
    return { ok: false, why: "too_long", parts: parts.length, maxChars };
  }
  const index = (request.part ?? 1) - 1;
  const said = parts[index];
  if (said === undefined || !Number.isInteger(index)) {
    return { ok: false, why: "no_such_part", parts: parts.length };
  }
  const spoken = await voice.speak(
    {
      text: said,
      voice: chosen.id,
      stockVoice: chosen.stockVoice,
      model: request.style,
      length: "narration",
      format: "mp3",
      language: request.language,
    },
    ctl
  );
  const own = request.title?.trim() ?? "";
  const base = own === "" ? "Narration" : own;
  const named =
    parts.length > 1
      ? `${base}, part ${String(index + 1)} of ${String(parts.length)}`
      : base;
  return labelledAudio({
    bytes: spoken.bytes,
    kind: "voice",
    words: named,
    fallbackTitle: "Narration",
    fileName:
      parts.length > 1
        ? `narration-part-${String(index + 1)}.mp3`
        : "narration.mp3",
    titleMaxChars: limits.titleMaxChars,
  });
}

/** Whether a port's failure means the thing is not on here, as against failing just now. */
export function unavailableHere(cause: unknown) {
  return (
    cause instanceof PortError &&
    (cause.code.startsWith("toggle.") ||
      cause.code.startsWith("policy.") ||
      cause.code === "adapter.unsupported" ||
      cause.code === "voice.not_allowed")
  );
}
