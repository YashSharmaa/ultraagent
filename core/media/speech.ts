/**
 * A spoken reply, in a format the person's app plays as a voice bubble, as its channel's
 * capabilities list them. It only runs where a market has `voiceReplies` on, and the gate
 * enforces that on every call.
 */
import { PortError } from "../ports/common";
import type { Ctl } from "../ports/common";
import type { ConversationCapabilities, OutFile } from "../ports/channel";
import type { AudioTarget, MediaPort } from "../ports/media";
import type {
  SpeechDelivery,
  SpeechFormat,
  SpeechLanguage,
  VoicePort,
} from "../ports/voice";
import { readsAsSaid } from "../ports/voice";
import { sniffMedia } from "./sniff";

/** The first format a channel lists that this can make. Its order is its preference. */
function bubbleTarget(
  formats: readonly string[] | undefined
): AudioTarget | undefined {
  for (const format of formats ?? []) {
    if (format.startsWith("audio/ogg")) return "ogg-opus";
    if (format === "audio/mp4" || format === "audio/x-m4a") return "m4a";
  }
  return undefined;
}

const speechFormats: Readonly<Record<AudioTarget, SpeechFormat>> = {
  m4a: "aac",
  "ogg-opus": "opus",
};

const outFiles: Readonly<
  Record<AudioTarget, { readonly name: string; readonly mediaType: string }>
> = {
  m4a: { name: "voice.m4a", mediaType: "audio/mp4" },
  "ogg-opus": { name: "voice.ogg", mediaType: "audio/ogg" },
};

function alreadyInTarget(bytes: Uint8Array, target: AudioTarget) {
  const sniffed = sniffMedia(bytes);
  if (target === "m4a") {
    return (
      sniffed.family === "mp4" ||
      (sniffed.family === "audio" && sniffed.container === "m4a")
    );
  }
  return sniffed.family === "audio" && sniffed.container === "ogg";
}

const transcodeLimits = { maxSeconds: 10 * 60, maxMs: 20_000 } as const;

/** Whether a channel has a voice bubble this can make. */
export function canMakeVoiceBubble(
  formats: ConversationCapabilities["voiceNote"]["formats"]
) {
  return bubbleTarget(formats) !== undefined;
}

/**
 * Ready for `ChannelPort.sendVoice`, with how long it runs where the speech said. A channel with
 * no voice bubble is an error here.
 */
export async function renderVoiceReply(
  input: {
    readonly text: string;
    /** `capabilities.voiceNote.formats`, for the conversation this is going to. */
    readonly formats: ConversationCapabilities["voiceNote"]["formats"];
    readonly voice?: string | undefined;
    /** What the words are in, read from them by `speechLanguageOf`. */
    readonly language?: SpeechLanguage | undefined;
    /** How they are said, from the reply's shape (`deliveryFor`). Left out, `warm`. */
    readonly delivery?: SpeechDelivery | undefined;
  },
  ports: { readonly voice: VoicePort; readonly media: MediaPort },
  ctl: Ctl
): Promise<OutFile & { readonly durationMs?: number | undefined }> {
  const target = bubbleTarget(input.formats);
  if (target === undefined) {
    throw new PortError(
      "media.no_voice_bubble",
      "This conversation has no voice bubble this can make."
    );
  }
  const spoken = await ports.voice.speak(
    {
      text: input.text,
      voice: input.voice,
      language: input.language,
      format: speechFormats[target],
      delivery: input.delivery,
    },
    ctl
  );
  // A conversational speech model is heard back by the transcriber before the note goes, where
  // the words' script is one it writes back: Hinglish comes back in Devanagari, so there the
  // model's own account of what it said, already checked, is what stands (decisions VR7, FI8).
  if (spoken.saidAs !== undefined && input.language?.romanised !== true) {
    const heard = await ports.voice
      .transcribe(
        {
          audio: {
            bytes: spoken.bytes,
            mediaType: spoken.mediaType,
            durationMs: spoken.durationMs,
          },
          languageHints: [input.language?.code ?? "en"],
        },
        ctl
      )
      .catch(() => undefined);
    if (heard !== undefined && !readsAsSaid(input.text, heard.text)) {
      throw new PortError(
        "voice.not_verbatim",
        "The spoken reply, heard back, is not the words it should say."
      );
    }
  }
  const out = { ...outFiles[target], durationMs: spoken.durationMs };
  if (alreadyInTarget(spoken.bytes, target)) {
    return { ...out, bytes: spoken.bytes };
  }
  const sniffed = sniffMedia(spoken.bytes);
  if (sniffed.family !== "audio") {
    throw new PortError(
      "media.speech_unreadable",
      "The voice came back as something that is not audio."
    );
  }
  const converted = await ports.media.transcodeAudio(
    {
      bytes: spoken.bytes,
      container: sniffed.container,
      to: target,
      profile: "listening",
      ...transcodeLimits,
    },
    ctl
  );
  return { ...out, bytes: converted.bytes };
}
