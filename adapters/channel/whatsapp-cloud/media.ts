/**
 * What the Cloud API will carry, from Meta's media page, and how a voice note has to be
 * made. Meta takes a file it cannot play and fails it later on a webhook, so this says no
 * before anything is uploaded.
 */
import type { OutFile, SendFileOptions } from "@core/ports/channel";
import { readWebp } from "@core/ports/out-media";

const mb = 1024 * 1024;

export type MediaKind = "image" | "video" | "audio" | "document" | "sticker";

const accepted: ReadonlyMap<
  string,
  {
    readonly kind: MediaKind;
    readonly maxBytes: number;
    /** The type it is uploaded as, where Meta takes it only under another. */
    readonly uploadAs?: string;
  }
> = new Map([
  ["image/jpeg", { kind: "image", maxBytes: 5 * mb }],
  ["image/png", { kind: "image", maxBytes: 5 * mb }],
  ["image/webp", { kind: "image", maxBytes: 5 * mb }],
  ["video/mp4", { kind: "video", maxBytes: 16 * mb }],
  ["video/3gpp", { kind: "video", maxBytes: 16 * mb }],
  ["audio/aac", { kind: "audio", maxBytes: 16 * mb }],
  ["audio/amr", { kind: "audio", maxBytes: 16 * mb }],
  ["audio/mpeg", { kind: "audio", maxBytes: 16 * mb }],
  ["audio/mp4", { kind: "audio", maxBytes: 16 * mb }],
  ["audio/ogg", { kind: "audio", maxBytes: 16 * mb }],
  ["text/plain", { kind: "document", maxBytes: 100 * mb }],
  // Meta lists no CSV, calendar or contact card type, and takes each as the plain text it is
  // (decision MCH5): it opens as a file, and a phone that knows the name reads it as one.
  [
    "text/csv",
    { kind: "document", maxBytes: 100 * mb, uploadAs: "text/plain" },
  ],
  [
    "text/calendar",
    { kind: "document", maxBytes: 100 * mb, uploadAs: "text/plain" },
  ],
  [
    "text/vcard",
    { kind: "document", maxBytes: 100 * mb, uploadAs: "text/plain" },
  ],
  [
    "text/x-vcard",
    { kind: "document", maxBytes: 100 * mb, uploadAs: "text/plain" },
  ],
  ["application/pdf", { kind: "document", maxBytes: 100 * mb }],
  ["application/msword", { kind: "document", maxBytes: 100 * mb }],
  ["application/vnd.ms-excel", { kind: "document", maxBytes: 100 * mb }],
  ["application/vnd.ms-powerpoint", { kind: "document", maxBytes: 100 * mb }],
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    { kind: "document", maxBytes: 100 * mb },
  ],
  [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    { kind: "document", maxBytes: 100 * mb },
  ],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    { kind: "document", maxBytes: 100 * mb },
  ],
]);

export const mediaLimits = {
  imageBytes: 5 * mb,
  videoBytes: 16 * mb,
  audioBytes: 16 * mb,
  documentBytes: 100 * mb,
  /** Over this a voice note shows a download arrow instead of a play button. */
  voiceInlineBytes: 512 * 1024,
  /** Meta's sticker rules: 512 by 512 WebP, 100 KB still and 500 KB moving. */
  stickerSide: 512,
  stickerBytes: 100 * 1024,
  animatedStickerBytes: 500 * 1024,
} as const;

/** What each kind's limit is, said as a person would. */
const limitWords: Readonly<Record<MediaKind, string>> = {
  image: "a picture over 5 MB",
  video: "a video over 16 MB",
  audio: "audio over 16 MB",
  document: "a file over 100 MB",
  sticker: "a sticker over its size limit",
};

/** Before any parameters, such as `audio/ogg; codecs=opus`. */
export function baseMediaType(mediaType: string) {
  return (mediaType.split(";")[0] ?? "").trim().toLowerCase();
}

/** A sticker Meta takes: a 512 by 512 WebP, 100 KB still or 500 KB moving. */
function stickerOf(file: OutFile) {
  if (baseMediaType(file.mediaType) !== "image/webp") return undefined;
  const facts = readWebp(file.bytes);
  if (
    facts?.width !== mediaLimits.stickerSide ||
    facts.height !== mediaLimits.stickerSide
  ) {
    return undefined;
  }
  const most = facts.animated
    ? mediaLimits.animatedStickerBytes
    : mediaLimits.stickerBytes;
  return file.bytes.byteLength <= most ? facts : undefined;
}

/**
 * Where a file goes and the type it is uploaded as, or why it cannot, in words a person reads
 * (MCH5). A GIF has no place here: the core makes it a short MP4 first (MCH3).
 */
export function placementOf(
  file: OutFile,
  as?: SendFileOptions["as"]
):
  | {
      readonly kind: MediaKind;
      readonly uploadType: string;
      readonly problem: undefined;
    }
  | { readonly kind?: undefined; readonly problem: string } {
  const type = baseMediaType(file.mediaType);
  if (as === "sticker" && stickerOf(file) !== undefined) {
    return { kind: "sticker", uploadType: "image/webp", problem: undefined };
  }
  if (type === "image/gif") {
    return { problem: "a GIF, which it plays only as an MP4" };
  }
  const entry = accepted.get(type);
  if (!entry) return { problem: "this file type" };
  return file.bytes.byteLength > entry.maxBytes
    ? { problem: limitWords[entry.kind] }
    : {
        kind: entry.kind,
        uploadType: entry.uploadAs ?? type,
        problem: undefined,
      };
}

const textOf = (bytes: Uint8Array, start: number, length: number) =>
  new TextDecoder().decode(bytes.subarray(start, start + length));

/**
 * Whether this is the one thing Meta plays as a voice note: Ogg holding mono Opus. A file
 * with the right label and the wrong codec is accepted and its transcript fails, so this
 * reads the codec header in the file's first page rather than trusting the label.
 */
export function isMonoOpus(bytes: Uint8Array) {
  if (textOf(bytes, 0, 4) !== "OggS") return false;
  const segments = bytes[26];
  if (segments === undefined) return false;
  const payload = 27 + segments;
  return textOf(bytes, payload, 8) === "OpusHead" && bytes[payload + 9] === 1;
}

/**
 * A link Meta gave us for a file. Our bearer token goes with the request, so it only goes
 * to Meta's own hosts, over TLS, whatever a response or a webhook says.
 */
export function isMetaMediaUrl(value: string) {
  try {
    const { protocol, hostname } = new URL(value);
    return (
      protocol === "https:" &&
      /(?:^|\.)(?:facebook\.com|fbsbx\.com|fbcdn\.net|whatsapp\.net)$/u.test(
        hostname
      )
    );
  } catch {
    return false;
  }
}
