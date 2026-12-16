/**
 * What an outbound clip, GIF or WebP is, read from its own bytes, so every channel adapter routes it
 * the same way (decision MCH2): whether an MP4 has a sound track, how long it plays and how big it is,
 * whether a GIF or a WebP moves, and its size. A name or a media type is what someone chose, so the
 * routing that matters (a silent clip plays as a looping animation, a square one of a minute or less
 * may be a round video note, a 512 px WebP may be a sticker) reads the bytes.
 *
 * The bytes can be anyone's (a made file holds what a person sent), so every read is bounded: a box
 * or a block that claims more than the file holds ends the read, a size below a header's ends it,
 * and the walk stops after a fixed number of steps. Anything unread is unknown, never a guess. Pure.
 */

/** The most boxes or blocks one read visits, far past any real file's and short of a long loop. */
const maxSteps = 4096;

export interface Mp4Facts {
  readonly hasVideo: boolean;
  readonly hasAudio: boolean;
  /** Seconds, from the movie header; undefined where it does not say. */
  readonly durationSeconds?: number | undefined;
  /** The first video track's display size; undefined where it does not say. */
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

export interface PictureFacts {
  readonly width: number;
  readonly height: number;
  /** More than one frame: it moves. */
  readonly animated: boolean;
}

function u32(bytes: Uint8Array, at: number) {
  if (at < 0 || at + 4 > bytes.length) return undefined;
  return (
    ((bytes[at] ?? 0) * 0x1_00_00_00 +
      ((bytes[at + 1] ?? 0) << 16) +
      ((bytes[at + 2] ?? 0) << 8) +
      (bytes[at + 3] ?? 0)) >>>
    0
  );
}

function u64(bytes: Uint8Array, at: number) {
  const high = u32(bytes, at);
  const low = u32(bytes, at + 4);
  if (high === undefined || low === undefined) return undefined;
  return high * 0x1_00_00_00_00 + low;
}

function u16le(bytes: Uint8Array, at: number) {
  if (at < 0 || at + 2 > bytes.length) return undefined;
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function u24le(bytes: Uint8Array, at: number) {
  if (at < 0 || at + 3 > bytes.length) return undefined;
  return (
    (bytes[at] ?? 0) |
    ((bytes[at + 1] ?? 0) << 8) |
    ((bytes[at + 2] ?? 0) << 16)
  );
}

function ascii(bytes: Uint8Array, at: number, length: number) {
  if (at < 0 || at + length > bytes.length) return "";
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

interface Box {
  readonly type: string;
  /** Where its content starts and ends, inside the file. */
  readonly start: number;
  readonly end: number;
}

/** The boxes between two offsets, each inside them, or none past the first that does not fit. */
function boxesIn(
  bytes: Uint8Array,
  from: number,
  to: number,
  budget: { steps: number }
): Box[] {
  const boxes: Box[] = [];
  let at = from;
  while (at + 8 <= to && budget.steps > 0) {
    budget.steps -= 1;
    const size32 = u32(bytes, at);
    const type = ascii(bytes, at + 4, 4);
    if (size32 === undefined) break;
    let header = 8;
    let size = size32;
    if (size32 === 1) {
      const large = u64(bytes, at + 8);
      if (large === undefined) break;
      header = 16;
      size = large;
    } else if (size32 === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) break;
    boxes.push({ type, start: at + header, end: at + size });
    at += size;
  }
  return boxes;
}

function find(boxes: readonly Box[], type: string) {
  return boxes.find((box) => box.type === type);
}

/** An MP4's tracks, length and size, or undefined where it is not an MP4 this can read. */
export function readMp4(bytes: Uint8Array): Mp4Facts | undefined {
  if (ascii(bytes, 4, 4) !== "ftyp") return undefined;
  const budget = { steps: maxSteps };
  const top = boxesIn(bytes, 0, bytes.length, budget);
  const moov = find(top, "moov");
  if (moov === undefined) return undefined;
  const inMoov = boxesIn(bytes, moov.start, moov.end, budget);
  let durationSeconds: number | undefined;
  const mvhd = find(inMoov, "mvhd");
  if (mvhd !== undefined) {
    const version = bytes[mvhd.start];
    const scale = u32(bytes, mvhd.start + (version === 1 ? 20 : 12));
    const length =
      version === 1 ? u64(bytes, mvhd.start + 24) : u32(bytes, mvhd.start + 16);
    if (scale && length !== undefined && length !== 0xff_ff_ff_ff) {
      durationSeconds = length / scale;
    }
  }
  let hasVideo = false;
  let hasAudio = false;
  let width: number | undefined;
  let height: number | undefined;
  for (const trak of inMoov.filter((box) => box.type === "trak")) {
    if (budget.steps <= 0) break;
    const inTrak = boxesIn(bytes, trak.start, trak.end, budget);
    const mdia = find(inTrak, "mdia");
    if (mdia === undefined) continue;
    const hdlr = find(boxesIn(bytes, mdia.start, mdia.end, budget), "hdlr");
    if (hdlr === undefined) continue;
    const handler = ascii(bytes, hdlr.start + 8, 4);
    if (handler === "soun") hasAudio = true;
    if (handler !== "vide") continue;
    hasVideo = true;
    const tkhd = find(inTrak, "tkhd");
    if (tkhd === undefined || width !== undefined) continue;
    const at = tkhd.start + (bytes[tkhd.start] === 1 ? 88 : 76);
    if (at + 8 > tkhd.end) continue;
    width = Math.round((u32(bytes, at) ?? 0) / 65_536) || undefined;
    height = Math.round((u32(bytes, at + 4) ?? 0) / 65_536) || undefined;
  }
  return { hasVideo, hasAudio, durationSeconds, width, height };
}

/** A GIF's size and whether it has more than one frame, or undefined where it is not a GIF. */
export function readGif(bytes: Uint8Array): PictureFacts | undefined {
  const signature = ascii(bytes, 0, 6);
  if (signature !== "GIF87a" && signature !== "GIF89a") return undefined;
  const width = u16le(bytes, 6);
  const height = u16le(bytes, 8);
  const flags = bytes[10];
  if (width === undefined || height === undefined || flags === undefined) {
    return undefined;
  }
  let at = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0);
  let frames = 0;
  /** Past the sub-blocks that start here, or undefined where they run off the end. */
  const skipSubBlocks = (from: number) => {
    let cursor = from;
    for (let step = 0; step < 65_536; step += 1) {
      const length = bytes[cursor];
      if (length === undefined) return undefined;
      cursor += 1 + length;
      if (length === 0) return cursor;
    }
    return undefined;
  };
  for (let step = 0; step < maxSteps && frames < 2; step += 1) {
    const marker = bytes[at];
    if (marker === 0x2c) {
      frames += 1;
      const local = bytes[at + 9];
      if (local === undefined) break;
      at += 10 + (local & 0x80 ? 3 * 2 ** ((local & 0x07) + 1) : 0);
      // The LZW minimum code size, then the frame's data.
      const next = skipSubBlocks(at + 1);
      if (next === undefined) break;
      at = next;
    } else if (marker === 0x21) {
      const next = skipSubBlocks(at + 2);
      if (next === undefined) break;
      at = next;
    } else {
      break;
    }
  }
  return { width, height, animated: frames > 1 };
}

/** A WebP's size and whether it moves, or undefined where it is not a WebP this can read. */
export function readWebp(bytes: Uint8Array): PictureFacts | undefined {
  if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") {
    return undefined;
  }
  const chunk = ascii(bytes, 12, 4);
  if (chunk === "VP8X") {
    const flags = bytes[20];
    const width = u24le(bytes, 24);
    const height = u24le(bytes, 27);
    if (flags === undefined || width === undefined || height === undefined) {
      return undefined;
    }
    return {
      width: width + 1,
      height: height + 1,
      animated: (flags & 0x02) !== 0,
    };
  }
  if (chunk === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return undefined;
    }
    const width = u16le(bytes, 26);
    const height = u16le(bytes, 28);
    if (width === undefined || height === undefined) return undefined;
    return {
      width: width & 0x3f_ff,
      height: height & 0x3f_ff,
      animated: false,
    };
  }
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f || bytes.length < 25) return undefined;
    const b1 = bytes[21] ?? 0;
    const b2 = bytes[22] ?? 0;
    const b3 = bytes[23] ?? 0;
    const b4 = bytes[24] ?? 0;
    return {
      width: 1 + (((b2 & 0x3f) << 8) | b1),
      height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
      animated: false,
    };
  }
  return undefined;
}

/** A media type without its parameters, in lower case: `audio/ogg; codecs=opus` is `audio/ogg`. */
export function baseTypeOf(mediaType: string) {
  return (mediaType.split(";")[0] ?? "").trim().toLowerCase();
}
