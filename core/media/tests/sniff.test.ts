import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { declaredImageSize, pictureMetadataOf, sniffMedia } from "../sniff";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));
const text = (value: string) => new TextEncoder().encode(value);

describe("what a file is, from its bytes", () => {
  it.each([
    ["photo.heic", { family: "image", format: "heic" }],
    ["photo-tagged.jpg", { family: "image", format: "jpeg" }],
    ["photo.png", { family: "image", format: "png" }],
    ["photo.gif", { family: "image", format: "gif" }],
    ["photo.webp", { family: "image", format: "webp" }],
    ["photo.avif", { family: "image", format: "avif" }],
    ["photo.tiff", { family: "image", format: "tiff" }],
    ["voice-aac.caf", { family: "audio", container: "caf" }],
    ["voice-opus.caf", { family: "audio", container: "caf" }],
    ["voice-opus.ogg", { family: "audio", container: "ogg" }],
    ["voice.aac", { family: "audio", container: "aac" }],
    ["voice.amr", { family: "audio", container: "amr" }],
    ["voice.3gp", { family: "audio", container: "3gp" }],
    ["voice.m4a", { family: "audio", container: "m4a" }],
    ["voice.mp3", { family: "audio", container: "mp3" }],
    ["voice.wav", { family: "audio", container: "wav" }],
    ["voice.webm", { family: "audio", container: "webm" }],
    ["voice.flac", { family: "audio", container: "flac" }],
    ["lease.docx", { family: "zip" }],
    ["budget.xlsx", { family: "zip" }],
  ])("knows %s", (name, expected) => {
    expect(sniffMedia(fixture(name))).toEqual(expected);
  });

  it("never reads a name or a header, so a renamed file stays what it is", () => {
    // A JPEG is a JPEG whatever anyone calls it, because nothing else goes in.
    expect(sniffMedia(fixture("photo-tagged.jpg"))).toEqual({
      family: "image",
      format: "jpeg",
    });
    expect(sniffMedia(text("<html><body>not a photo"))).toEqual({
      family: "html",
    });
  });

  it.each([
    ['<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ['  \n<svg width="1"></svg>'],
    ['<?xml version="1.0"?><svg></svg>'],
    ['<?xml version="1.0"?>\n<!-- made by hand -->\n<svg></svg>'],
    ['<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x"><svg></svg>'],
    ['<?xml version="1.0"?><!DOCTYPE svg><svg onload="alert(1)"></svg>'],
    ["﻿<svg></svg>"],
  ])("sees an SVG in %j", (markup) => {
    expect(sniffMedia(text(markup))).toEqual({ family: "svg" });
  });

  it.each([
    ["a PDF", "%PDF-1.7 stuff", { family: "pdf" }],
    ["a web page", "<!DOCTYPE html><html></html>", { family: "html" }],
    [
      "a page with no doctype",
      "<html><body>hi</body></html>",
      { family: "html" },
    ],
    ["CSV", "a,b\n1,2\n", { family: "text" }],
    ["plain text", "hello there", { family: "text" }],
    ["a playlist", "#EXTM3U\nhttp://x/y\n", { family: "text" }],
    ["XML that is no picture", '<?xml version="1.0"?><a/>', { family: "text" }],
  ])("knows %s", (_label, value, expected) => {
    expect(sniffMedia(text(value))).toEqual(expected);
  });

  it("knows the other things a person can send", () => {
    expect(sniffMedia(new Uint8Array())).toEqual({ family: "unknown" });
    expect(
      sniffMedia(
        new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
      )
    ).toEqual({ family: "ole" });
    expect(sniffMedia(text("RIFF\u0000\u0000\u0000\u0000AVI LIST"))).toEqual({
      family: "video",
      container: "avi",
    });
    // A plain MP4 could be either, so the channel's word is needed for that one.
    expect(
      sniffMedia(
        text("\u0000\u0000\u0000\u0018ftypisom\u0000\u0000\u0002\u0000isomiso2")
      )
    ).toEqual({
      family: "mp4",
    });
    expect(sniffMedia(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))).toEqual({
      family: "unknown",
    });
    // Random bytes that do not decode as text.
    expect(
      sniffMedia(new Uint8Array([0xc3, 0x28, 0xa0, 0xa1, 0xf0, 0x28]))
    ).toEqual({
      family: "unknown",
    });
  });

  it("does not take UTF-8 text cut mid-character for a binary file", () => {
    const long = text(`${"é".repeat(4095)}x${"é".repeat(100)}`);
    expect(sniffMedia(long)).toEqual({ family: "text" });
  });
});

describe("what an image's header says", () => {
  it.each([
    ["photo.png", "png", { width: 640, height: 480 }],
    ["photo.gif", "gif", { width: 320, height: 240 }],
    ["photo-tagged.jpg", "jpeg", { width: 800, height: 600 }],
    ["photo.webp", "webp", { width: 640, height: 480 }],
    ["photo.heic", "heic", { width: 1600, height: 1200 }],
  ] as const)("reads %s", (name, format, expected) => {
    expect(declaredImageSize(fixture(name), format)).toEqual(expected);
  });

  it("has no answer for a file too short to say, rather than a wrong one", () => {
    expect(declaredImageSize(new Uint8Array(4), "png")).toBeUndefined();
    expect(declaredImageSize(new Uint8Array(4), "gif")).toBeUndefined();
    expect(
      declaredImageSize(new Uint8Array([0xff, 0xd8]), "jpeg")
    ).toBeUndefined();
    expect(declaredImageSize(new Uint8Array(4), "heic")).toBeUndefined();
  });

  it("survives a HEIF whose boxes lie about their sizes", () => {
    const hostile = new Uint8Array(64);
    hostile.set(text("meta"), 4);
    hostile[3] = 4; // Smaller than a box can be.
    expect(declaredImageSize(hostile, "heic")).toBeUndefined();
    hostile[3] = 0;
    hostile[0] = 0x7f; // Far past the end of the file.
    expect(declaredImageSize(hostile, "heic")).toBeUndefined();
  });
});

/** A TIFF's first directory with these tags, little or big endian. */
function tiffWith(little: boolean, tags: readonly number[]) {
  const u16 = (value: number) =>
    little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff];
  const u32 = (value: number) =>
    little
      ? [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, value >>> 24]
      : [value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
  return new Uint8Array([
    ...(little ? [0x49, 0x49, 0x2a, 0] : [0x4d, 0x4d, 0, 0x2a]),
    ...u32(8),
    ...u16(tags.length),
    ...tags.flatMap((tag) => [...u16(tag), ...u16(4), ...u32(1), ...u32(0)]),
    ...u32(0),
  ]);
}

describe("the camera data a picture carries", () => {
  it("finds a camera's EXIF in a JPEG, and none in the clean pictures", () => {
    expect(pictureMetadataOf(fixture("photo-tagged.jpg"), "jpeg")).toEqual([
      "exif",
    ]);
    expect(pictureMetadataOf(fixture("photo.png"), "png")).toEqual([]);
    expect(pictureMetadataOf(fixture("photo.webp"), "webp")).toEqual([]);
  });

  it("reads XMP and IPTC segments in a JPEG, and stops at its image data", () => {
    const segment = (marker: number, body: string) => {
      const bytes = text(body);
      return [0xff, marker, 0, bytes.byteLength + 2, ...bytes];
    };
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      ...segment(0xe1, "http://ns.adobe.com/xap/1.0/\0<x/>"),
      ...segment(0xed, "Photoshop 3.0\0"),
      0xff,
      0xda,
      0,
      2,
      // Inside the image data: never read as a segment.
      0xff,
      0xe1,
      0,
      8,
      0x45,
      0x78,
      0x69,
      0x66,
      0,
      0,
    ]);
    expect(pictureMetadataOf(jpeg, "jpeg")).toEqual(["xmp", "iptc"]);
  });

  it("finds a PNG's eXIf chunk and its XMP text, and a WebP's EXIF and XMP chunks", () => {
    const chunk = (type: string, body: string) => {
      const bytes = text(body);
      return [0, 0, 0, bytes.byteLength, ...text(type), ...bytes, 0, 0, 0, 0];
    };
    const png = new Uint8Array([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...chunk("eXIf", "MM\0*"),
      ...chunk("iTXt", "XML:com.adobe.xmp\0"),
      ...chunk("IEND", ""),
    ]);
    expect(pictureMetadataOf(png, "png")).toEqual(["exif", "xmp"]);
    const riff = (type: string, body: string) => {
      const bytes = text(body);
      const padded = bytes.byteLength % 2 === 1 ? [0] : [];
      return [...text(type), bytes.byteLength, 0, 0, 0, ...bytes, ...padded];
    };
    const webp = new Uint8Array([
      ...text("RIFF"),
      0,
      0,
      0,
      0,
      ...text("WEBP"),
      ...riff("VP8X", "0123456789"),
      ...riff("EXIF", "MM\0*!"),
      ...riff("XMP ", "<x/>"),
    ]);
    expect(pictureMetadataOf(webp, "webp")).toEqual(["exif", "xmp"]);
  });

  it("finds a TIFF's EXIF, GPS, XMP and IPTC tags in either byte order, and none in a plain TIFF (PO8)", () => {
    // Width, height and the colour profile: a plain picture.
    expect(
      pictureMetadataOf(tiffWith(true, [0x100, 0x101, 0x8773]), "tiff")
    ).toEqual([]);
    expect(
      pictureMetadataOf(tiffWith(true, [0x100, 0x8825, 0x02bc]), "tiff")
    ).toEqual(["exif", "xmp"]);
    expect(
      pictureMetadataOf(tiffWith(false, [0x100, 0x8769, 0x83bb]), "tiff")
    ).toEqual(["exif", "iptc"]);
    // A directory that says it holds more than the file does is read only as far as it goes.
    const cut = tiffWith(true, [0x8825]).slice(0, 14);
    expect(pictureMetadataOf(cut, "tiff")).toEqual([]);
    expect(pictureMetadataOf(new Uint8Array([0x49, 0x49]), "tiff")).toEqual([]);
  });

  it("finds a HEIC's or an AVIF's Exif item and its XMP item, and none in a plain one (PO8)", () => {
    const box = (type: string, body: readonly number[]) => {
      const size = body.length + 8;
      return [
        size >>> 24,
        (size >> 16) & 0xff,
        (size >> 8) & 0xff,
        size & 0xff,
        ...text(type),
        ...body,
      ];
    };
    /** An item's entry, version 2: its id, no protection, its type, then its name. */
    const infe = (itemType: string, rest: readonly number[] = []) =>
      box("infe", [2, 0, 0, 0, 0, 1, 0, 0, ...text(itemType), 0, ...rest]);
    const heif = (items: readonly (readonly number[])[]) =>
      new Uint8Array([
        ...box("ftyp", [...text("heic"), 0, 0, 0, 0]),
        ...box("meta", [
          0,
          0,
          0,
          0,
          ...box("iinf", [0, 0, 0, 0, 0, items.length, ...items.flat()]),
        ]),
      ]);
    expect(pictureMetadataOf(heif([infe("hvc1")]), "heic")).toEqual([]);
    expect(
      pictureMetadataOf(
        heif([
          infe("hvc1"),
          infe("Exif"),
          infe("mime", [...text("application/rdf+xml"), 0]),
        ]),
        "avif"
      )
    ).toEqual(["exif", "xmp"]);
    // A mime item that is not XMP is nothing of theirs.
    expect(
      pictureMetadataOf(
        heif([infe("mime", [...text("image/jpeg"), 0])]),
        "heic"
      )
    ).toEqual([]);
  });

  it("never reads past the end of a cut-short picture", () => {
    const cut = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]);
    expect(pictureMetadataOf(cut, "jpeg")).toEqual(["xmp"]);
    expect(pictureMetadataOf(new Uint8Array([0x89, 0x50]), "png")).toEqual([]);
  });
});
