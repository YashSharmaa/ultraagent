/**
 * An album as one picture (F91, decision SFC5), with the real decoder and the real media pipeline:
 * six photos sent at once reach the model as one marked picture, every photo in it in the order
 * they came, so a call that keeps a message's newest three files (decision S4) loses none of them.
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { prepareInboundMedia } from "@core/media/inbound";
import type { InboundFile } from "@core/media/inbound";
import { mediaLimits } from "@core/media/limits";
import type { Ctl } from "@core/ports/common";
import { albumColumns } from "../album";
import { localMediaDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

const port = localMediaDefinition.create({
  env: {},
  fetch: () => Promise.reject(new Error("Drawing needs no network.")),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

/** Six plainly different colours, so each photo can be found again in the picture. */
const colours = [
  { r: 220, g: 30, b: 30 },
  { r: 30, g: 200, b: 40 },
  { r: 30, g: 60, b: 220 },
  { r: 230, g: 220, b: 30 },
  { r: 200, g: 40, b: 210 },
  { r: 30, g: 210, b: 220 },
] as const;

async function photoOf(colour: (typeof colours)[number], landscape: boolean) {
  return new Uint8Array(
    await sharp({
      create: {
        width: landscape ? 640 : 480,
        height: landscape ? 480 : 640,
        channels: 3,
        background: colour,
      },
    })
      .jpeg()
      .toBuffer()
  );
}

const voice = { transcribe: () => Promise.reject(new Error("no sound here")) };

describe("an album of six photos (F91)", () => {
  it("reaches the model as one marked picture holding every photo, in the order they came (was not)", async () => {
    const files: InboundFile[] = await Promise.all(
      colours.map(async (colour, at) => ({
        kind: "image" as const,
        bytes: await photoOf(colour, at % 2 === 0),
      }))
    );
    const prepared = await prepareInboundMedia(
      files,
      { media: port, voice },
      ctl
    );
    // One file, under what a call keeps, so none of the six is dropped from it.
    expect(prepared.files.map(({ filename }) => filename)).toEqual([
      "album-1.jpg",
    ]);
    expect(prepared.files.length).toBeLessThanOrEqual(
      mediaLimits.filesKeptOnACall
    );
    expect(prepared.context).toEqual([
      expect.stringContaining(
        "They sent 6 photos in this message. You are given them as one picture (album-1.jpg), 3 to a row"
      ),
    ]);
    const sheet = prepared.files[0];
    if (!sheet) throw new Error("No album.");
    expect(sheet.mediaType).toBe("image/jpeg");
    expect(sheet.bytes.byteLength).toBeLessThanOrEqual(
      mediaLimits.album.maxBytes
    );
    const { data, info } = await sharp(Buffer.from(sheet.bytes))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(Math.max(info.width, info.height)).toBeLessThanOrEqual(
      mediaLimits.album.maxSidePx
    );
    const columns = albumColumns(colours.length);
    const cell = (info.width - (columns - 1) * 8) / columns;
    // The middle of each cell is that photo, by its colour, in the order they sent them.
    for (const [at, colour] of colours.entries()) {
      const x = Math.round((at % columns) * (cell + 8) + cell / 2);
      const y = Math.round(Math.floor(at / columns) * (cell + 8) + cell / 2);
      const offset = (y * info.width + x) * info.channels;
      const seen = {
        r: data[offset],
        g: data[offset + 1],
        b: data[offset + 2],
      };
      for (const channel of ["r", "g", "b"] as const) {
        expect(Math.abs((seen[channel] ?? 0) - colour[channel])).toBeLessThan(
          24
        );
      }
    }
    // Each photo is still kept as it came where code is on: only what the model sees is one.
    const kept = await prepareInboundMedia(files, { media: port, voice }, ctl, {
      keepOriginals: true,
    });
    expect(kept.originals).toHaveLength(6);
  });

  it("leaves three photos as three, which a call keeps whole", async () => {
    const files: InboundFile[] = await Promise.all(
      colours.slice(0, 3).map(async (colour) => ({
        kind: "image" as const,
        bytes: await photoOf(colour, true),
      }))
    );
    const prepared = await prepareInboundMedia(
      files,
      { media: port, voice },
      ctl
    );
    expect(prepared.files.map(({ filename }) => filename)).toEqual([
      "image-1.jpg",
      "image-2.jpg",
      "image-3.jpg",
    ]);
  });
});
