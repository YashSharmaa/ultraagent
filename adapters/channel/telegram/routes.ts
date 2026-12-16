/**
 * How a file lands on Telegram, by what its bytes are, how big it is and how the caller asked for it
 * to arrive (decisions MCH1, MCH2), from the Bot API page read on 2026-11-16:
 *
 * - sendAnimation takes "GIF or H.264/MPEG-4 AVC video without sound", up to 50 MB, so a GIF and an
 *   MP4 with no sound track play inline and loop.
 * - sendAudio takes ".MP3 or .M4A" up to 50 MB for the music player, with a title and a performer.
 * - sendVideoNote is "a rounded square MPEG4 video of up to 1 minute long", with no caption, and it
 *   goes only when asked for: a square clip is not a round note unless someone wants one.
 * - sendSticker takes an uploaded .WEBP, with no caption. Telegram's sticker page asks for one side
 *   of exactly 512 pixels and the other at most 512, and its sets hold files of 512 KB or less.
 * - sendMediaGroup mixes photos and videos in one album; documents and audio only with their own.
 */
import type { JsonValue } from "@core/control-plane/types";
import type { OutFile, SendFileOptions } from "@core/ports/channel";
import { baseTypeOf, readMp4, readWebp } from "@core/ports/out-media";

const megabyte = 1024 * 1024;
export const photoUploadLimit = 10 * megabyte;
/** A sticker set's own limit, which a sticker we send keeps to. */
const stickerMaxBytes = 512 * 1024;
const stickerSide = 512;
const videoNoteMaxSeconds = 60;

export interface FileRoute {
  readonly method: string;
  readonly field: string;
  /** Why it did not go as asked or as itself, where it did not. */
  readonly degraded?: string | undefined;
  /** Fields of this method's own, such as a track's title. An undefined one is left off. */
  readonly fields?: Readonly<Record<string, JsonValue | undefined>> | undefined;
  /** The method takes no caption, so the words follow it as a message. */
  readonly noCaption?: boolean | undefined;
}

/** What a caller says about how a file should arrive. */
type RouteAsk = Pick<
  SendFileOptions,
  "as" | "title" | "performer" | "width" | "height" | "durationSeconds"
>;

const photoTypes = /^image\/(?:jpeg|png|webp)$/u;
const trackTypes = /^audio\/(?:mpeg|mp3|mp4|m4a|x-m4a)$/u;

function wholeSeconds(seconds: number | undefined) {
  return seconds !== undefined && Number.isFinite(seconds) && seconds > 0
    ? Math.max(1, Math.round(seconds))
    : undefined;
}

function pixels(value: number | undefined) {
  return value !== undefined && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

/** A track's words, kept to what a player shows. Control characters never go. */
function trackWords(value: string | undefined) {
  const clean = value
    ?.replaceAll(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .slice(0, 200);
  return clean === "" ? undefined : clean;
}

function asSticker(file: OutFile): FileRoute | undefined {
  if (baseTypeOf(file.mediaType) !== "image/webp") return undefined;
  const facts = readWebp(file.bytes);
  if (
    facts === undefined ||
    Math.max(facts.width, facts.height) !== stickerSide ||
    file.bytes.byteLength > stickerMaxBytes
  ) {
    return undefined;
  }
  return { method: "sendSticker", field: "sticker", noCaption: true };
}

function asVideoNote(file: OutFile): FileRoute | undefined {
  if (baseTypeOf(file.mediaType) !== "video/mp4") return undefined;
  const facts = readMp4(file.bytes);
  if (
    facts?.hasVideo !== true ||
    facts.width === undefined ||
    facts.width !== facts.height ||
    facts.durationSeconds === undefined ||
    facts.durationSeconds > videoNoteMaxSeconds
  ) {
    return undefined;
  }
  return {
    method: "sendVideoNote",
    field: "video_note",
    noCaption: true,
    fields: {
      length: facts.width,
      duration: wholeSeconds(facts.durationSeconds),
    },
  };
}

/** The route a file takes on its own, by its bytes and the caller's words for it. */
function ownRoute(file: OutFile, options: RouteAsk): FileRoute {
  const type = baseTypeOf(file.mediaType);
  if (type === "image/gif") {
    return {
      method: "sendAnimation",
      field: "animation",
      fields: { width: pixels(options.width), height: pixels(options.height) },
    };
  }
  if (photoTypes.test(type)) {
    return file.bytes.byteLength <= photoUploadLimit
      ? { method: "sendPhoto", field: "photo" }
      : {
          method: "sendDocument",
          field: "document",
          degraded: "over the 10 MB photo limit",
        };
  }
  if (type === "video/mp4") {
    const facts = readMp4(file.bytes);
    const sized = {
      width: pixels(options.width) ?? facts?.width,
      height: pixels(options.height) ?? facts?.height,
      duration: wholeSeconds(options.durationSeconds ?? facts?.durationSeconds),
    };
    // Only a clip read to have a picture and no sound plays as an animation: a clip with sound,
    // or one this cannot read, is a video, so no one's sound is ever dropped.
    const silent = facts?.hasVideo === true && !facts.hasAudio;
    if (silent)
      return { method: "sendAnimation", field: "animation", fields: sized };
    return {
      method: "sendVideo",
      field: "video",
      fields: sized,
      degraded:
        options.as === "animation" && facts?.hasAudio === true
          ? "it has sound, so it plays as a video"
          : undefined,
    };
  }
  if (trackTypes.test(type)) {
    return {
      method: "sendAudio",
      field: "audio",
      fields: {
        title: trackWords(options.title),
        performer: trackWords(options.performer),
        duration: wholeSeconds(options.durationSeconds),
      },
    };
  }
  if (type.startsWith("video/")) {
    return {
      method: "sendDocument",
      field: "document",
      degraded: "only MP4 plays as a video",
    };
  }
  return {
    method: "sendDocument",
    field: "document",
    degraded:
      options.as === "audio" && type.startsWith("audio/")
        ? "only MP3 and M4A play as a track"
        : undefined,
  };
}

/** How a file lands, by what it really is, how big it is, and how it was asked to arrive. */
export function fileRoute(file: OutFile, options: RouteAsk): FileRoute {
  if (options.as === "sticker") {
    const sticker = asSticker(file);
    if (sticker) return sticker;
    const own = ownRoute(file, options);
    return {
      ...own,
      degraded: own.degraded ?? "not a 512 px WebP, so not a sticker",
    };
  }
  if (options.as === "video_note") {
    const note = asVideoNote(file);
    if (note) return note;
    const own = ownRoute(file, options);
    return {
      ...own,
      degraded:
        own.degraded ??
        "not a square MP4 of a minute or less, so not a round video",
    };
  }
  return ownRoute(file, options);
}

/** What an album may hold: a photo it would take on its own, or an MP4 video. */
export function albumItemOf(file: OutFile): "photo" | "video" | undefined {
  const type = baseTypeOf(file.mediaType);
  if (photoTypes.test(type) && file.bytes.byteLength <= photoUploadLimit) {
    return "photo";
  }
  return type === "video/mp4" ? "video" : undefined;
}
