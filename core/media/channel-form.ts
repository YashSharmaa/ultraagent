/**
 * A file put in a form the channel it is going to takes, before it goes (decision MCH3). A channel
 * says what it refuses and what it takes instead (`convertBefore`): iMessage takes no WebP or OGG,
 * so a WebP sticker goes as a PNG and an OGG narration as an M4A; WhatsApp has no GIF, so a GIF goes
 * as a short silent MP4. A channel that refuses nothing gets the file as it is.
 *
 * The bytes decide, never the name or the label: a file labelled WebP that is not one is not
 * converted, and goes as it is for the adapter to refuse. A GIF is measured before it is decoded,
 * so a decompression bomb dressed as a small file is turned away. Pure: the work is the media
 * port's.
 */
import type { Ctl } from "../ports/common";
import type {
  ConversationCapabilities,
  ConvertTarget,
  OutFile,
} from "../ports/channel";
import type { MediaPort } from "../ports/media";
import { baseTypeOf, readGif } from "../ports/out-media";
import { sniffMedia } from "./sniff";

/** What the caller allows a conversion, from `channelMedia` in the settings. */
export interface ChannelFormLimits {
  readonly imageMaxSidePx: number;
  readonly imageMaxPixels: number;
  readonly imageMaxBytes: number;
  readonly audioMaxSeconds: number;
  readonly animationMaxSeconds: number;
  readonly animationMaxWidth: number;
  /** Width times height of one GIF frame; past it nothing is decoded. */
  readonly animationMaxPixels: number;
  readonly animationMaxBytes: number;
  readonly maxMs: number;
}

export type ChannelForm =
  | {
      readonly ok: true;
      readonly file: OutFile;
      /** What it was turned into, where it was. */
      readonly converted?: ConvertTarget | undefined;
    }
  | {
      readonly ok: false;
      /** A code for a metric, never anything from the file. */
      readonly why: "cannot_convert" | "too_large";
    };

/** The extension each converted type goes by. A fixed table. */
const extensions: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["audio/mp4", "m4a"],
  ["video/mp4", "mp4"],
]);

/** The same name with the extension its new bytes go by. */
function renamed(name: string, mediaType: string) {
  const extension = extensions.get(mediaType) ?? "bin";
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.${extension}`;
}

export async function fitForChannel(input: {
  readonly file: OutFile;
  readonly capabilities: Pick<ConversationCapabilities, "convertBefore">;
  readonly media: Pick<
    MediaPort,
    "normalizeImage" | "transcodeAudio" | "animationToVideo"
  >;
  readonly limits: ChannelFormLimits;
  readonly ctl: Ctl;
}): Promise<ChannelForm> {
  const { file, limits, ctl } = input;
  const type = baseTypeOf(file.mediaType);
  const convert = input.capabilities.convertBefore;
  // Its own entries only, never one from a prototype.
  const target =
    convert === undefined
      ? undefined
      : Object.entries(convert).find(([from]) => from === type)?.[1];
  if (target === undefined) return { ok: true, file };
  const sniffed = sniffMedia(file.bytes);
  if (type === "image/webp" && target === "image/png") {
    if (sniffed.family !== "image" || sniffed.format !== "webp") {
      return { ok: true, file };
    }
    const picture = await input.media.normalizeImage(
      {
        bytes: file.bytes,
        format: "webp",
        limits: {
          maxPixels: limits.imageMaxPixels,
          maxBytes: limits.imageMaxBytes,
          maxSidePx: limits.imageMaxSidePx,
          maxMs: limits.maxMs,
        },
      },
      ctl
    );
    return {
      ok: true,
      file: {
        name: renamed(file.name, picture.mediaType),
        mediaType: picture.mediaType,
        bytes: picture.bytes,
      },
      converted: target,
    };
  }
  if (type === "audio/ogg" && target === "audio/mp4") {
    if (sniffed.family !== "audio" || sniffed.container !== "ogg") {
      return { ok: true, file };
    }
    const audio = await input.media.transcodeAudio(
      {
        bytes: file.bytes,
        container: "ogg",
        to: "m4a",
        profile: "listening",
        maxSeconds: limits.audioMaxSeconds,
        maxMs: limits.maxMs,
      },
      ctl
    );
    return {
      ok: true,
      file: {
        name: renamed(file.name, "audio/mp4"),
        mediaType: "audio/mp4",
        bytes: audio.bytes,
      },
      converted: target,
    };
  }
  if (type === "image/gif" && target === "video/mp4") {
    const facts = readGif(file.bytes);
    if (facts === undefined) return { ok: true, file };
    if (facts.width * facts.height > limits.animationMaxPixels) {
      return { ok: false, why: "too_large" };
    }
    if (input.media.animationToVideo === undefined) {
      return { ok: false, why: "cannot_convert" };
    }
    const clip = await input.media.animationToVideo(
      {
        bytes: file.bytes,
        maxSeconds: limits.animationMaxSeconds,
        maxBytes: limits.animationMaxBytes,
        maxWidth: limits.animationMaxWidth,
        maxMs: limits.maxMs,
      },
      ctl
    );
    return {
      ok: true,
      file: {
        name: renamed(file.name, "video/mp4"),
        mediaType: "video/mp4",
        bytes: clip.bytes,
      },
      converted: target,
    };
  }
  return { ok: true, file };
}
