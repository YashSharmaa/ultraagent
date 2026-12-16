import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { sniffMedia } from "@core/media/sniff";
import { mediaLimits } from "@core/media/limits";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type { ImageFormat, ImageLimits } from "@core/ports/media";
import { localMediaDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));

const port = localMediaDefinition.create({
  env: {},
  fetch: () => Promise.reject(new Error("Decoding needs no network.")),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

const limits: ImageLimits = {
  maxPixels: mediaLimits.image.maxPixels,
  maxBytes: mediaLimits.image.maxBytes,
  maxSidePx: mediaLimits.image.maxSidePx,
  maxMs: mediaLimits.image.maxMs,
};

function normalize(
  bytes: Uint8Array,
  format: ImageFormat,
  overrides: Partial<ImageLimits> = {}
) {
  return port.normalizeImage(
    { bytes, format, limits: { ...limits, ...overrides } },
    ctl
  );
}

async function failureOf(work: Promise<unknown>) {
  return work.then(
    () => "decoded it",
    (cause: unknown) =>
      cause instanceof PortError ? cause.code : "other error"
  );
}

/** What the picture is known to hold: red barn, green grass, blue sky. */
async function dominantColours(bytes: Uint8Array) {
  const { data, info } = await sharp(bytes)
    .resize(8, 8, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => {
    const offset = (y * info.width + x) * 3;
    return [data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0];
  };
  return { sky: at(1, 0), grass: at(1, 7) };
}

const realFormats: readonly (readonly [string, string, ImageFormat, string])[] =
  [
    ["HEIC from macOS", "photo.heic", "heic", "image/jpeg"],
    ["JPEG with EXIF", "photo-tagged.jpg", "jpeg", "image/jpeg"],
    ["PNG", "photo.png", "png", "image/png"],
    ["GIF", "photo.gif", "gif", "image/png"],
    ["WebP", "photo.webp", "webp", "image/jpeg"],
    ["AVIF", "photo.avif", "avif", "image/jpeg"],
    ["TIFF", "photo.tiff", "tiff", "image/jpeg"],
  ];

function solidFrame(background: string) {
  return sharp({
    create: { width: 32, height: 32, channels: 3, background },
  })
    .png()
    .toBuffer();
}

describe("real image files", () => {
  it.each(realFormats)(
    "%s comes out as a clean picture of the same thing",
    async (_label, name, format, mediaType) => {
      const original = fixture(name);
      expect(sniffMedia(original)).toEqual({ family: "image", format });

      const image = await normalize(original, format);

      expect(image.mediaType).toBe(mediaType);
      expect(image.width).toBeGreaterThan(0);
      expect(image.bytes.length).toBeLessThanOrEqual(limits.maxBytes);
      // What came out decodes, and is what the header says.
      const metadata = await sharp(image.bytes).metadata();
      expect(metadata.width).toBe(image.width);
      expect(metadata.height).toBe(image.height);
      expect(metadata.exif).toBeUndefined();
      expect(metadata.xmp).toBeUndefined();
      expect(metadata.iptc).toBeUndefined();
      // The picture survived: a blue sky above green grass.
      const { sky, grass } = await dominantColours(image.bytes);
      expect(sky[2]).toBeGreaterThan(sky[0] ?? 255);
      expect(grass[1]).toBeGreaterThan(grass[0] ?? 255);
    }
  );

  it("takes the first frame of an animation, and says how many it left", async () => {
    const animated = await sharp(
      [
        await solidFrame("#ff0000"),
        await solidFrame("#00ff00"),
        await solidFrame("#0000ff"),
      ],
      { join: { animated: true } }
    )
      .gif()
      .toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(3);
    const image = await normalize(new Uint8Array(animated), "gif");
    expect(image.droppedFrames).toBe(2);
    expect(image.mediaType).toBe("image/png");
    expect((await sharp(image.bytes).metadata()).pages).toBeUndefined();
    const { data } = await sharp(image.bytes)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(200);
    expect(data[1]).toBeLessThan(60);
  });

  it("turns the HEIC photo into a JPEG at its full size", async () => {
    const image = await normalize(fixture("photo.heic"), "heic");
    expect(sniffMedia(image.bytes)).toEqual({
      family: "image",
      format: "jpeg",
    });
    expect([image.width, image.height]).toEqual([1600, 1200]);
  });
});

describe("what is left behind", () => {
  const sentinel = "LOCATION-SENTINEL";

  it("really had a location to strip, in both files", async () => {
    const tagged = await sharp(fixture("photo-tagged.jpg")).metadata();
    expect(tagged.exif?.includes(sentinel)).toBe(true);
    // GPS IFD pointer tag, in either of EXIF's byte orders.
    const gpsTags = [Buffer.from([0x25, 0x88]), Buffer.from([0x88, 0x25])];
    expect(gpsTags.some((tag) => tagged.exif?.includes(tag))).toBe(true);
    expect(Buffer.from(fixture("photo.heic")).includes(sentinel)).toBe(true);
  });

  it.each([
    ["JPEG", "photo-tagged.jpg", "jpeg"],
    ["HEIC", "photo.heic", "heic"],
  ] as const)(
    "strips EXIF and location from a %s",
    async (_label, name, format) => {
      const image = await normalize(fixture(name), format);
      const bytes = Buffer.from(image.bytes);
      expect(bytes.includes(sentinel)).toBe(false);
      expect(bytes.includes("SentinelCamera")).toBe(false);
      expect(bytes.includes("Exif")).toBe(false);
      expect(bytes.includes("http://ns.adobe.com/xap")).toBe(false);
    }
  );

  it("strips a PNG's text chunks too", async () => {
    const png = await sharp(fixture("photo.png"))
      .withExif({ IFD0: { ImageDescription: "PNG-SENTINEL" } })
      .png()
      .toBuffer();
    expect(png.includes("PNG-SENTINEL")).toBe(true);
    const image = await normalize(new Uint8Array(png), "png");
    expect(Buffer.from(image.bytes).includes("PNG-SENTINEL")).toBe(false);
  });

  it("drops anything hidden after the end of the file", async () => {
    const polyglot = Buffer.concat([
      fixture("photo-tagged.jpg"),
      Buffer.from("PK\u0003\u0004 a zip full of APPENDED-SENTINEL"),
    ]);
    const image = await normalize(new Uint8Array(polyglot), "jpeg");
    expect(Buffer.from(image.bytes).includes("APPENDED-SENTINEL")).toBe(false);
  });

  it("applies the camera's rotation before throwing that fact away", async () => {
    const sideways = await sharp({
      create: { width: 400, height: 200, channels: 3, background: "#ff0000" },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect((await sharp(sideways).metadata()).orientation).toBe(6);
    const image = await normalize(new Uint8Array(sideways), "jpeg");
    expect([image.width, image.height]).toEqual([200, 400]);
    expect((await sharp(image.bytes).metadata()).orientation).toBeUndefined();
  });

  it("flattens transparency onto white when a JPEG is the only way to fit", async () => {
    const see_through = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .webp()
      .toBuffer();
    const image = await normalize(new Uint8Array(see_through), "webp");
    expect(image.mediaType).toBe("image/jpeg");
    const { data } = await sharp(image.bytes)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(250);
  });
});

/** Nothing compresses this, which is the point. */
const noise = (width: number, height: number) =>
  sharp(randomBytes(width * height * 3), {
    raw: { width, height, channels: 3 },
  });

describe("sizes", () => {
  it("brings a wide panorama inside the side limit", async () => {
    const png = await noise(9000, 300).png({ compressionLevel: 1 }).toBuffer();
    const image = await normalize(new Uint8Array(png), "png");
    expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(8000);
    expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(
      limits.maxSidePx
    );
    expect(image.bytes.length).toBeLessThanOrEqual(3 * 1024 * 1024);
  });

  it("gets a big noisy PNG under 3 MiB, by giving up on PNG", async () => {
    const png = await noise(2400, 2400).png({ compressionLevel: 1 }).toBuffer();
    expect(png.length).toBeGreaterThan(3 * 1024 * 1024);
    const image = await normalize(new Uint8Array(png), "png");
    expect(image.mediaType).toBe("image/jpeg");
    expect(image.bytes.length).toBeLessThanOrEqual(limits.maxBytes);
  });

  it("gets a detailed photo under the limit, whatever that takes", async () => {
    const jpeg = await noise(2500, 2500).jpeg({ quality: 100 }).toBuffer();
    const image = await normalize(new Uint8Array(jpeg), "jpeg", {
      maxBytes: 300 * 1024,
    });
    expect(image.bytes.length).toBeLessThanOrEqual(300 * 1024);
  });

  it("never makes a small picture bigger", async () => {
    const image = await normalize(fixture("photo.png"), "png");
    expect(image.width).toBe(640);
  });
});

function pngChunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
}

describe("bombs and broken files", () => {
  /** A real PNG of a blank page: 2 GB of pixels and a few KB on the wire. */
  function decompressionBomb(width: number, height: number) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 1;
    const row = Buffer.alloc(Math.ceil(width / 8) + 1);
    const rows = Buffer.alloc(row.length * 64);
    const body = deflateSync(rows);
    return new Uint8Array(
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk("IHDR", header),
        pngChunk("IDAT", body),
        pngChunk("IEND", Buffer.alloc(0)),
      ])
    );
  }

  // Sharp has a limit of its own, 268 MP, so only a limit below it shows ours is the one in force.
  it.each([
    ["photo.png", "png"],
    ["photo.tiff", "tiff"],
    ["photo-tagged.jpg", "jpeg"],
  ] as const)("holds %s to the limit it was given", async (name, format) => {
    expect(
      await failureOf(normalize(fixture(name), format, { maxPixels: 1000 }))
    ).toBe(mediaFailureCodes.tooLarge);
  });

  it("refuses a decompression bomb at the pixel limit, before decoding it", async () => {
    const started = Date.now();
    const bomb = decompressionBomb(30_000, 30_000);
    expect(bomb.length).toBeLessThan(100_000);
    expect(await failureOf(normalize(bomb, "png"))).toBe(
      mediaFailureCodes.tooLarge
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.each([
    ["an empty file", new Uint8Array(), "jpeg"],
    [
      "a JPEG cut in half",
      fixture("photo-tagged.jpg").subarray(0, 4000),
      "jpeg",
    ],
    ["a PNG cut in half", fixture("photo.png").subarray(0, 4000), "png"],
    ["a WebP cut in half", fixture("photo.webp").subarray(0, 800), "webp"],
    ["a HEIC cut in half", fixture("photo.heic").subarray(0, 8000), "heic"],
    [
      "a HEIC missing its last byte",
      fixture("photo.heic").subarray(0, -1),
      "heic",
    ],
    [
      "a JPEG header and noise",
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]),
      "jpeg",
    ],
    [
      "HEIC brand and nothing else",
      new Uint8Array(
        Buffer.from(
          "\u0000\u0000\u0000\u0018ftypheic\u0000\u0000\u0000\u0000mif1heic"
        )
      ),
      "heic",
    ],
  ] as const)(
    "refuses %s with a code, not a crash",
    async (_label, bytes, format) => {
      expect(await failureOf(normalize(bytes, format))).toBe(
        mediaFailureCodes.unreadable
      );
    }
  );

  it("stops a HEIC decode that runs past its time limit", async () => {
    expect(
      await failureOf(normalize(fixture("photo.heic"), "heic", { maxMs: 1 }))
    ).toBe(mediaFailureCodes.timedOut);
  });

  it("keeps the event loop free while a HEIC decodes", async () => {
    const heic = fixture("photo.heic");
    let longestStall = 0;
    let last = Date.now();
    const ticker = setInterval(() => {
      longestStall = Math.max(longestStall, Date.now() - last);
      last = Date.now();
    }, 2);
    await normalize(heic, "heic");
    clearInterval(ticker);
    expect(longestStall).toBeLessThan(100);
  });
});

describe("a drawing we made ourselves", () => {
  it("is drawn without core naming the SVG namespace", async () => {
    const drawn = await port.rasterizeSvg(
      {
        svg: '<svg width="40" height="20"><rect width="40" height="20" fill="#123456"/></svg>',
        maxMs: 3000,
      },
      ctl
    );
    expect(drawn.mediaType).toBe("image/png");
    const { info } = await sharp(Buffer.from(drawn.bytes))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.width).toBeGreaterThan(0);
  });

  it("refuses one that reaches outside itself", async () => {
    await expect(
      port.rasterizeSvg(
        { svg: '<svg><image href="https://x.test/a.png"/></svg>', maxMs: 3000 },
        ctl
      )
    ).rejects.toBeInstanceOf(PortError);
  });
});

describe("a grid of a picture's pixels, for a card's colours (CD2)", () => {
  it("comes back as asked, four bytes a pixel, as the picture is drawn", async () => {
    const red = await sharp({
      create: {
        width: 300,
        height: 200,
        channels: 3,
        background: { r: 210, g: 20, b: 30 },
      },
    })
      .jpeg()
      .toBuffer();
    const image = await port.normalizeImage(
      { bytes: new Uint8Array(red), format: "jpeg", limits, sample: 32 },
      ctl
    );
    expect(image.sample?.width).toBe(32);
    expect(image.sample?.height).toBe(32);
    expect(image.sample?.rgba).toHaveLength(32 * 32 * 4);
    const [r = 0, g = 0, b = 0, a = 0] = image.sample?.rgba ?? [];
    expect(r).toBeGreaterThan(180);
    expect(g + b).toBeLessThan(90);
    expect(a).toBe(255);
  });

  it("is left out unless asked, so nothing else pays for it", async () => {
    const image = await normalize(fixture("photo.png"), "png");
    expect(image.sample).toBeUndefined();
  });
});
