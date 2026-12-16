/**
 * Clips, GIFs and WebPs built in code for the channel tests (decision MCH2): only the boxes and
 * blocks a router reads, so a test says exactly what a file holds. Nothing here is a real person's
 * media.
 */

/** A word's bytes: these are all plain ASCII box and chunk names. */
function bytesOf(text: string) {
  return [...new TextEncoder().encode(text)];
}

function be32(value: number) {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ];
}

function box(type: string, ...content: (readonly number[])[]) {
  const body = content.flat();
  return [...be32(8 + body.length), ...bytesOf(type), ...body];
}

function zeros(count: number) {
  return Array.from({ length: count }, () => 0);
}

function tkhd(width: number, height: number) {
  // Version 0: flags, two times, track id, reserved, duration, reserved, layer, group, volume,
  // reserved, the matrix, then the size in 16.16.
  return box(
    "tkhd",
    [0, 0, 0, 3],
    zeros(20),
    zeros(8 + 8),
    zeros(36),
    be32(width * 65_536),
    be32(height * 65_536)
  );
}

function hdlr(kind: "vide" | "soun") {
  return box("hdlr", zeros(4), zeros(4), bytesOf(kind), zeros(12), [0]);
}

/** An MP4 with a video track of this size, a sound track where asked, and this length. */
export function mp4Of(input: {
  readonly width?: number;
  readonly height?: number;
  readonly audio?: boolean;
  readonly video?: boolean;
  readonly seconds?: number;
}) {
  const timescale = 1000;
  const mvhd = box(
    "mvhd",
    [0, 0, 0, 0],
    zeros(8),
    be32(timescale),
    be32(Math.round((input.seconds ?? 5) * timescale)),
    zeros(80)
  );
  const tracks = [
    ...(input.video === false
      ? []
      : [
          box(
            "trak",
            tkhd(input.width ?? 480, input.height ?? 270),
            box("mdia", hdlr("vide"))
          ),
        ]),
    ...(input.audio
      ? [box("trak", tkhd(0, 0), box("mdia", hdlr("soun")))]
      : []),
  ];
  return new Uint8Array([
    ...box("ftyp", bytesOf("isom"), zeros(4)),
    ...box("moov", mvhd, ...tracks),
    ...box("mdat", zeros(16)),
  ]);
}

/** A GIF of this size with this many one-pixel frames. */
export function gifOf(frames: number, width = 64, height = 64) {
  const header = [
    ...bytesOf("GIF89a"),
    width & 0xff,
    width >> 8,
    height & 0xff,
    height >> 8,
    0x80,
    0,
    0,
    // A two-colour table.
    0,
    0,
    0,
    255,
    255,
    255,
  ];
  const loop = [0x21, 0xff, 11, ...bytesOf("NETSCAPE2.0"), 3, 1, 0, 0, 0];
  const frame = [
    0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44,
    0x01, 0,
  ];
  return new Uint8Array([
    ...header,
    ...loop,
    ...Array.from({ length: frames }, () => frame).flat(),
    0x3b,
  ]);
}

/** An extended WebP header of this size, moving where asked. */
export function webpOf(width: number, height: number, animated = false) {
  const vp8x = [
    animated ? 0x02 : 0,
    0,
    0,
    0,
    (width - 1) & 0xff,
    ((width - 1) >> 8) & 0xff,
    ((width - 1) >> 16) & 0xff,
    (height - 1) & 0xff,
    ((height - 1) >> 8) & 0xff,
    ((height - 1) >> 16) & 0xff,
  ];
  const chunks = [...bytesOf("VP8X"), 10, 0, 0, 0, ...vp8x];
  const size = 4 + chunks.length;
  return new Uint8Array([
    ...bytesOf("RIFF"),
    size & 0xff,
    (size >> 8) & 0xff,
    0,
    0,
    ...bytesOf("WEBP"),
    ...chunks,
  ]);
}
