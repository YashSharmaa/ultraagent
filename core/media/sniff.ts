/**
 * What a file really is, read from its bytes. A channel's media type and a file's name
 * are things a sender chose, so nothing downstream takes them at their word.
 */
import type { AudioContainer, ImageFormat } from "../ports/media";

export type SniffedMedia =
  | { readonly family: "image"; readonly format: ImageFormat }
  | { readonly family: "svg" }
  | { readonly family: "audio"; readonly container: AudioContainer }
  /** An MP4 family file, which can be a voice note or a film. Its name will not say. */
  | { readonly family: "mp4" }
  /** A film in a container no voice note comes in. Which one picks how it is opened. */
  | { readonly family: "video"; readonly container: "avi" | "ogg" }
  | { readonly family: "pdf" }
  | { readonly family: "zip" }
  /** An old Office file or an encrypted new one. They share a container. */
  | { readonly family: "ole" }
  | { readonly family: "html" }
  | { readonly family: "text" }
  | { readonly family: "unknown" };

function ascii(bytes: Uint8Array, start: number, end: number) {
  return String.fromCharCode(...bytes.subarray(start, end));
}

function startsWith(bytes: Uint8Array, signature: readonly number[], at = 0) {
  return signature.every((value, index) => bytes[at + index] === value);
}

const heicBrands: ReadonlySet<string> = new Set([
  "heic",
  "heix",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "hevm",
  "hevs",
]);
const avifBrands: ReadonlySet<string> = new Set(["avif", "avis"]);
const m4aBrands: ReadonlySet<string> = new Set([
  "M4A ",
  "M4B ",
  "M4P ",
  "f4a ",
]);
const threeGpBrands = /^3g[2pegrs]/u;

function brandsOf(bytes: Uint8Array) {
  const boxSize =
    ((bytes[0] ?? 0) << 24) |
    ((bytes[1] ?? 0) << 16) |
    ((bytes[2] ?? 0) << 8) |
    (bytes[3] ?? 0);
  const end = Math.min(boxSize >>> 0, bytes.length, 256);
  const brands = [ascii(bytes, 8, 12)];
  for (let at = 16; at + 4 <= end; at += 4) {
    brands.push(ascii(bytes, at, at + 4));
  }
  return brands;
}

function sniffIsoBox(bytes: Uint8Array): SniffedMedia {
  const brands = brandsOf(bytes);
  const [major = ""] = brands;
  if (avifBrands.has(major)) return { family: "image", format: "avif" };
  if (heicBrands.has(major)) return { family: "image", format: "heic" };
  // A generic major brand says what it holds in the list after it.
  if (major === "mif1" || major === "msf1") {
    if (brands.some((brand) => avifBrands.has(brand))) {
      return { family: "image", format: "avif" };
    }
    return { family: "image", format: "heic" };
  }
  if (m4aBrands.has(major)) return { family: "audio", container: "m4a" };
  if (threeGpBrands.test(major)) return { family: "audio", container: "3gp" };
  return { family: "mp4" };
}

function isMpegAudioFrame(bytes: Uint8Array) {
  const first = bytes[0] ?? 0;
  const second = bytes[1] ?? 0;
  const third = bytes[2] ?? 0;
  if (first !== 0xff || (second & 0xe0) !== 0xe0) return false;
  const version = (second >> 3) & 3;
  const layer = (second >> 1) & 3;
  const bitrate = third >> 4;
  const sampleRate = (third >> 2) & 3;
  return version !== 1 && layer !== 0 && bitrate !== 15 && sampleRate !== 3;
}

/** The sync word of an ADTS frame, and a sampling rate that exists. */
function isAdtsFrame(bytes: Uint8Array) {
  const second = bytes[1] ?? 0;
  const third = bytes[2] ?? 0;
  return (
    bytes[0] === 0xff && (second & 0xf6) === 0xf0 && ((third >> 2) & 15) < 13
  );
}

function looksLikeOggVideo(bytes: Uint8Array) {
  return ascii(bytes, 28, 35).includes("theora");
}

const textSampleBytes = 8192;

function decodeSample(bytes: Uint8Array) {
  const sample = bytes.subarray(0, textSampleBytes);
  try {
    // Streaming, so a multi-byte character cut by the sample's end is not an error.
    return new TextDecoder("utf-8", { fatal: true }).decode(sample, {
      stream: true,
    });
  } catch {
    return undefined;
  }
}

function sniffText(bytes: Uint8Array): SniffedMedia {
  const utf16 =
    startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff]);
  const text = utf16
    ? new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(
        bytes.subarray(0, textSampleBytes)
      )
    : decodeSample(bytes);
  if (text === undefined) return { family: "unknown" };
  // A control character in the first few KB is a binary file that happens to decode.
  // oxlint-disable-next-line eslint/no-control-regex -- Control characters are the point.
  if (/[\u0000-\u0008\u000e-\u001f]/u.test(text)) return { family: "unknown" };
  const start = text
    .replace(/^\ufeff/u, "")
    .trimStart()
    .slice(0, 1024);
  const lowered = start.toLowerCase();
  if (
    lowered.startsWith("<svg") ||
    lowered.startsWith("<!doctype svg") ||
    /^<\?xml[^>]*>\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype svg[^>]*>\s*)?<svg/u.test(
      lowered
    )
  ) {
    return { family: "svg" };
  }
  if (/^<(?:!doctype html|html|head|body)\b/u.test(lowered)) {
    return { family: "html" };
  }
  return { family: "text" };
}

export function sniffMedia(bytes: Uint8Array): SniffedMedia {
  if (bytes.length === 0) return { family: "unknown" };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { family: "image", format: "jpeg" };
  }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { family: "image", format: "png" };
  }
  const head = ascii(bytes, 0, 12);
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) {
    return { family: "image", format: "gif" };
  }
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") {
    return { family: "image", format: "webp" };
  }
  if (
    startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return { family: "image", format: "tiff" };
  }
  if (head.slice(4, 8) === "ftyp") return sniffIsoBox(bytes);
  if (head.startsWith("%PDF-")) return { family: "pdf" };
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return { family: "zip" };
  // An empty archive still has a footer, and it is still not an office file.
  if (startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) return { family: "zip" };
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return { family: "ole" };
  }
  if (head.startsWith("caff")) return { family: "audio", container: "caf" };
  if (head.startsWith("OggS")) {
    return looksLikeOggVideo(bytes)
      ? { family: "video", container: "ogg" }
      : { family: "audio", container: "ogg" };
  }
  if (head.startsWith("#!AMR")) return { family: "audio", container: "amr" };
  if (head.startsWith("fLaC")) return { family: "audio", container: "flac" };
  if (head.startsWith("ID3")) return { family: "audio", container: "mp3" };
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WAVE") {
    return { family: "audio", container: "wav" };
  }
  if (head.startsWith("RIFF") && head.slice(8, 12) === "AVI ") {
    return { family: "video", container: "avi" };
  }
  if (
    head.startsWith("FORM") &&
    (head.slice(8, 12) === "AIFF" || head.slice(8, 12) === "AIFC")
  ) {
    return { family: "audio", container: "aiff" };
  }
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { family: "audio", container: "webm" };
  }
  if (isAdtsFrame(bytes)) return { family: "audio", container: "aac" };
  if (isMpegAudioFrame(bytes)) return { family: "audio", container: "mp3" };
  return sniffText(bytes);
}

// Dimensions ------------------------------------------------------------------

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

function u16be(bytes: Uint8Array, at: number) {
  return ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
}

function u32be(bytes: Uint8Array, at: number) {
  return (
    (((bytes[at] ?? 0) << 24) |
      ((bytes[at + 1] ?? 0) << 16) |
      ((bytes[at + 2] ?? 0) << 8) |
      (bytes[at + 3] ?? 0)) >>>
    0
  );
}

function u16le(bytes: Uint8Array, at: number) {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function u24le(bytes: Uint8Array, at: number) {
  return (
    (bytes[at] ?? 0) |
    ((bytes[at + 1] ?? 0) << 8) |
    ((bytes[at + 2] ?? 0) << 16)
  );
}

function jpegSize(bytes: Uint8Array): ImageSize | undefined {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const isFrameHeader =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isFrameHeader) {
      return { width: u16be(bytes, at + 7), height: u16be(bytes, at + 5) };
    }
    at += 2 + u16be(bytes, at + 2);
  }
  return undefined;
}

function webpSize(bytes: Uint8Array): ImageSize | undefined {
  const chunk = ascii(bytes, 12, 16);
  if (chunk === "VP8 ") {
    return {
      width: u16le(bytes, 26) & 0x3fff,
      height: u16le(bytes, 28) & 0x3fff,
    };
  }
  if (chunk === "VP8L") {
    const bits =
      (bytes[21] ?? 0) |
      ((bytes[22] ?? 0) << 8) |
      ((bytes[23] ?? 0) << 16) |
      ((bytes[24] ?? 0) << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 };
  }
  return undefined;
}

/**
 * The largest declared image in a HEIF file. A decoder holds all of those pixels, so
 * this is read before one starts. Boxes are walked by their own sizes, never past the
 * end of the file, and nesting is fixed at the depth the format has.
 */
function heifSize(bytes: Uint8Array): ImageSize | undefined {
  let largest: ImageSize | undefined;
  const walk = (start: number, end: number, depth: number) => {
    let at = start;
    let boxes = 0;
    while (at + 8 <= end && boxes < 4096) {
      boxes += 1;
      let size = u32be(bytes, at);
      const type = ascii(bytes, at + 4, at + 8);
      let body = at + 8;
      if (size === 1) {
        size = u32be(bytes, at + 12);
        body = at + 16;
      } else if (size === 0) {
        size = end - at;
      }
      if (size < 8 || at + size > end) return;
      if (type === "ispe" && body + 12 <= end) {
        const width = u32be(bytes, body + 4);
        const height = u32be(bytes, body + 8);
        if (width * height > (largest?.width ?? 0) * (largest?.height ?? 0)) {
          largest = { width, height };
        }
      } else if (depth < 4) {
        if (type === "meta") walk(body + 4, at + size, depth + 1);
        else if (type === "iprp" || type === "ipco") {
          walk(body, at + size, depth + 1);
        }
      }
      at += size;
    }
  };
  walk(0, bytes.length, 0);
  return largest;
}

/** What a file's header says it holds. A liar is caught by the decoder's own limit. */
export function declaredImageSize(
  bytes: Uint8Array,
  format: ImageFormat
): ImageSize | undefined {
  switch (format) {
    case "png":
      return bytes.length >= 24
        ? { width: u32be(bytes, 16), height: u32be(bytes, 20) }
        : undefined;
    case "gif":
      return bytes.length >= 10
        ? { width: u16le(bytes, 6), height: u16le(bytes, 8) }
        : undefined;
    case "jpeg":
      return jpegSize(bytes);
    case "webp":
      return webpSize(bytes);
    case "heic":
    case "avif":
      return heifSize(bytes);
    case "tiff":
      // Its size sits behind a pointer. The decoder's own pixel limit covers it.
      return undefined;
    default:
      return undefined;
  }
}

/** Camera and editing data a picture can carry, which can say where and when it was taken. */
export type PictureMetadata = "exif" | "xmp" | "iptc";

function jpegMetadata(bytes: Uint8Array): PictureMetadata[] {
  const found = new Set<PictureMetadata>();
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) break;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // The image data starts, or it ends: no segment of its own comes after.
    if (marker === 0xda || marker === 0xd9) break;
    const length = u16be(bytes, at + 2);
    if (length < 2) break;
    if (marker === 0xe1) {
      const head = ascii(bytes, at + 4, Math.min(at + 4 + 29, bytes.length));
      found.add(head.startsWith("Exif") ? "exif" : "xmp");
    } else if (marker === 0xed) {
      found.add("iptc");
    }
    at += 2 + length;
  }
  return [...found];
}

function pngMetadata(bytes: Uint8Array): PictureMetadata[] {
  const found = new Set<PictureMetadata>();
  let at = 8;
  let chunks = 0;
  while (at + 8 <= bytes.length && chunks < 100_000) {
    chunks += 1;
    const length = u32be(bytes, at);
    const type = ascii(bytes, at + 4, at + 8);
    if (type === "IEND") break;
    if (type === "eXIf") found.add("exif");
    else if (type === "iTXt" || type === "tEXt" || type === "zTXt") {
      const keyword = ascii(bytes, at + 8, Math.min(at + 8 + 17, bytes.length));
      if (keyword === "XML:com.adobe.xmp") found.add("xmp");
      else if (keyword.startsWith("Raw profile type")) found.add("exif");
    }
    at += 12 + length;
  }
  return [...found];
}

function webpMetadata(bytes: Uint8Array): PictureMetadata[] {
  const found = new Set<PictureMetadata>();
  let at = 12;
  let chunks = 0;
  while (at + 8 <= bytes.length && chunks < 100_000) {
    chunks += 1;
    const type = ascii(bytes, at, at + 4);
    const length = u32le(bytes, at + 4);
    if (type === "EXIF") found.add("exif");
    else if (type === "XMP ") found.add("xmp");
    // Chunks are padded to an even length.
    at += 8 + length + (length % 2);
  }
  return [...found];
}

function u32le(bytes: Uint8Array, at: number) {
  return (u16le(bytes, at) | (u16le(bytes, at + 2) << 16)) >>> 0;
}

/** TIFF's own tags that point at camera, place, editing or caption data (TIFF 6.0, EXIF 2.3). */
const tiffMetadataTags: ReadonlyMap<number, PictureMetadata> = new Map([
  [0x8769, "exif"],
  [0x8825, "exif"],
  [0x02bc, "xmp"],
  [0x83bb, "iptc"],
]);

/**
 * A TIFF's first directory, read by its own byte order and counts: a tag pointing at EXIF, GPS,
 * XMP or IPTC data is that data (decision PO8). A TIFF always has a directory of its own, so only
 * these tags count.
 */
function tiffMetadata(bytes: Uint8Array): PictureMetadata[] {
  const little = bytes[0] === 0x49 && bytes[1] === 0x49;
  const big = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if (!little && !big) return [];
  const u16 = (at: number) => (little ? u16le(bytes, at) : u16be(bytes, at));
  const u32 = (at: number) => (little ? u32le(bytes, at) : u32be(bytes, at));
  const found = new Set<PictureMetadata>();
  const directory = u32(4);
  if (directory < 8 || directory + 2 > bytes.length) return [];
  const entries = Math.min(u16(directory), 4096);
  for (let index = 0; index < entries; index += 1) {
    const at = directory + 2 + index * 12;
    if (at + 12 > bytes.length) break;
    const kind = tiffMetadataTags.get(u16(at));
    if (kind !== undefined) found.add(kind);
  }
  return [...found];
}

/**
 * A HEIC or AVIF picture's items, from its `meta` box's item list (ISO/IEC 23008-12): an `Exif`
 * item is EXIF, and a `mime` item of `application/rdf+xml` is XMP (decision PO8). Boxes are read by
 * their own sizes, never past their end.
 */
function heifMetadata(bytes: Uint8Array): PictureMetadata[] {
  const found = new Set<PictureMetadata>();
  const walk = (start: number, end: number, depth: number) => {
    let at = start;
    let boxes = 0;
    while (at + 8 <= end && boxes < 4096) {
      boxes += 1;
      let size = u32be(bytes, at);
      const type = ascii(bytes, at + 4, at + 8);
      let body = at + 8;
      if (size === 1) {
        size = u32be(bytes, at + 12);
        body = at + 16;
      } else if (size === 0) {
        size = end - at;
      }
      if (size < 8 || at + size > end) return;
      if (type === "meta" && depth < 2) {
        // A full box: version and flags first.
        walk(body + 4, at + size, depth + 1);
      } else if (type === "iinf" && depth < 3) {
        const version = bytes[body] ?? 0;
        walk(body + 4 + (version === 0 ? 2 : 4), at + size, depth + 1);
      } else if (type === "infe") {
        const version = bytes[body] ?? 0;
        // Version 2 and 3: id, protection index, then the item's type.
        if (version >= 2) {
          const typeAt = body + 4 + (version === 2 ? 2 : 4) + 2;
          const itemType = ascii(
            bytes,
            typeAt,
            Math.min(typeAt + 4, at + size)
          );
          if (itemType === "Exif") found.add("exif");
          if (itemType === "mime") {
            const nameEnd = bytes.indexOf(0, typeAt + 4);
            const contentAt = nameEnd === -1 ? at + size : nameEnd + 1;
            const contentEnd = bytes.indexOf(0, contentAt);
            const content = ascii(
              bytes,
              contentAt,
              Math.min(contentEnd === -1 ? at + size : contentEnd, at + size)
            );
            if (content === "application/rdf+xml") found.add("xmp");
          }
        }
      }
      at += size;
    }
  };
  walk(0, bytes.length, 0);
  return [...found];
}

/**
 * The camera, editing and caption data a picture carries (EXIF, XMP, IPTC), read from its own
 * segments, chunks, directory or items by their own lengths, never past its end: a JPEG, PNG or
 * WebP, and a TIFF, HEIC or AVIF (PO8). Empty for a picture that carries none, and for any other
 * format.
 */
export function pictureMetadataOf(
  bytes: Uint8Array,
  format: ImageFormat
): readonly PictureMetadata[] {
  switch (format) {
    case "jpeg":
      return jpegMetadata(bytes);
    case "png":
      return pngMetadata(bytes);
    case "webp":
      return webpMetadata(bytes);
    case "tiff":
      return tiffMetadata(bytes);
    case "heic":
    case "avif":
      return heifMetadata(bytes);
    default:
      return [];
  }
}
