import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import sharp from "sharp";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { linkCardHtml, linkCardOf } from "@core/cards/link-card";
import { cardModel } from "@core/cards/options";
import {
  contrastRatio,
  minimumContrast,
  rgbOfHex,
  toneOfPhoto,
} from "@core/cards/palette";
import type { Rgb } from "@core/cards/palette";
import { proofFrameHtml } from "@core/cards/proof";
import { optionsCardHtml } from "@core/cards/template";
import { pageMediaOf } from "@core/ports/page-media";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { cardFontWoff2 } from "../card-font";
import { createCardRenderer } from "../cards";
import { createLocalChromiumPort } from "../port";

// Each case opens a page in real Chromium, as `seeing.test.ts` does, and its cases missed the 5 s
// default under a full check's load while passing alone (decision DTS6).
vi.setConfig({ testTimeout: 30_000 });

const chromiumPath = chromiumForSuite("card rendering") ?? "";
const renderer = createCardRenderer(
  chromiumPath || undefined,
  "local-chromium"
);
const signal = new AbortController().signal;

afterAll(async () => {
  await renderer.close();
});

/** PNG width and height, from its header. */
function sizeOfPng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Whether a drawn pixel is the colour asked for, give or take what a PNG's encoding moves. */
function near(pixel: Rgb, hex: string) {
  const want = rgbOfHex(hex) ?? { r: 0, g: 0, b: 0 };
  return (
    Math.abs(pixel.r - want.r) +
      Math.abs(pixel.g - want.g) +
      Math.abs(pixel.b - want.b) <=
    12
  );
}

describe.skipIf(chromiumPath === "")("a card our own Chromium draws", () => {
  it("is a PNG as tall as the card, at twice the width", async () => {
    const model = cardModel({
      kind: "flight",
      heading: "DEL → BOM",
      options: [
        {
          title: "IndiGo",
          supplier: "IndiGo",
          code: "6E",
          price: { amountMinor: 542_000, currency: "INR" },
          departs: "06:10",
          arrives: "08:25",
          durationMinutes: 135,
          stops: 0,
        },
        {
          title: "Air India",
          supplier: "Air India",
          price: { amountMinor: 611_500, currency: "INR" },
          departs: "07:00",
          arrives: "09:05",
          durationMinutes: 125,
          stops: 0,
        },
      ],
    });
    const card = await renderer.render(
      {
        html: optionsCardHtml(model),
        width: 720,
        maxHeight: 2400,
        scale: 2,
        maxMs: 8000,
      },
      signal
    );
    expect(card.mediaType).toBe("image/png");
    expect(Array.from(card.bytes.subarray(0, 4))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
    const size = sizeOfPng(card.bytes);
    expect(size.width).toBe(1440);
    expect(size.height).toBeGreaterThan(400);
    expect(size.height).toBeLessThan(1400);
    expect(card).toMatchObject({ width: size.width, height: size.height });
  });

  it("reaches nothing on the network and runs no script, whatever the markup asks", async () => {
    let asked = 0;
    const server = createServer((_request, response) => {
      asked += 1;
      response.end("x");
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = z.object({ port: z.number() }).parse(server.address());
    const origin = `http://127.0.0.1:${String(port)}`;
    try {
      const card = await renderer.render(
        {
          html: `<!doctype html><html><head><link rel="stylesheet" href="${origin}/s.css"></head><body>
<div id="card" style="width:300px;height:120px;background:#fff">
<img src="${origin}/i.png"><iframe src="${origin}/f"></iframe>
<script>document.body.innerHTML='<div id=card style=height:900px></div>';fetch('${origin}/js')</script>
</div></body></html>`,
          width: 300,
          maxHeight: 2400,
          scale: 1,
          maxMs: 5000,
        },
        signal
      );
      // The script did not run: the card is the 120 px it was written as, not the 900 px it asked.
      expect(sizeOfPng(card.bytes).height).toBeLessThan(200);
      expect(asked).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  // A full Chrome in its new headless mode drew about half its captures at a scale of 2 as the
  // card's top-left corner tiled four times when the viewport was resized just before (GTM53). A
  // card of four coloured quarters shows a tiled draw at once: every quarter reads as the first.
  // Each drawn is drawn four times, since the fault came and went from one draw to the next.
  it.each([
    { name: "taller than the first viewport, at 2", w: 600, h: 900, scale: 2 },
    { name: "shorter than the first viewport, at 3", w: 400, h: 150, scale: 3 },
    { name: "at 1", w: 500, h: 700, scale: 1 },
    {
      name: "past its tallest, cut there, at 2",
      w: 600,
      h: 3000,
      scale: 2,
      tallest: 1200,
    },
  ])("is the whole card, never a corner tiled: $name", async (drawn) => {
    const quarter = (colour: string) =>
      `<div style="width:${String(drawn.w / 2)}px;height:${String(drawn.h / 2)}px;background:${colour}"></div>`;
    const html = `<!doctype html><html><body style="margin:0"><div id="card" style="display:grid;grid-template-columns:1fr 1fr;width:${String(drawn.w)}px">${quarter("#d01020")}${quarter("#10a040")}${quarter("#1030c0")}${quarter("#f0c010")}</div></body></html>`;
    const tallest = drawn.tallest ?? 2400;
    const shown = Math.min(drawn.h, tallest);
    for (let draw = 0; draw < 4; draw += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One draw after another, as a chat's cards come.
      const card = await renderer.render(
        {
          html,
          width: drawn.w,
          maxHeight: tallest,
          scale: drawn.scale,
          maxMs: 8000,
        },
        signal
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- Read each draw before the next.
      const pixels = await pixelsOf(card.bytes);
      expect(pixels.width).toBe(drawn.w * drawn.scale);
      expect(pixels.height).toBe(shown * drawn.scale);
      const x = (fraction: number) =>
        Math.round(drawn.w * drawn.scale * fraction);
      const y = (pageY: number) => Math.round(pageY * drawn.scale);
      // The top two quarters near the top, and the bottom row of what is shown.
      const top = y(Math.min(drawn.h / 4, shown / 4));
      const bottom = y(shown) - 2;
      const lowerHalf = shown > drawn.h / 2;
      const seen = {
        topLeft: near(pixels.at(x(0.25), top), "#d01020"),
        topRight: near(pixels.at(x(0.75), top), "#10a040"),
        bottomLeft: near(
          pixels.at(x(0.25), bottom),
          lowerHalf ? "#1030c0" : "#d01020"
        ),
        bottomRight: near(
          pixels.at(x(0.75), bottom),
          lowerHalf ? "#f0c010" : "#10a040"
        ),
      };
      expect(seen).toEqual({
        topLeft: true,
        topRight: true,
        bottomLeft: true,
        bottomRight: true,
      });
    }
  });

  it("refuses markup with no card in it", async () => {
    await expect(
      renderer.render(
        {
          html: "<p>no card</p>",
          width: 300,
          maxHeight: 400,
          scale: 1,
          maxMs: 3000,
        },
        signal
      )
    ).rejects.toMatchObject({ code: "browser.card_refused" });
  });
});

/** A photo of one colour on a backdrop, as our server draws it: a JPEG and its 32 px grid. */
async function photoOf(thing: Rgb, backdrop: Rgb) {
  const size = 400;
  const raw = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const inside = x > 100 && x < 300 && y > 80 && y < 320;
      const colour = inside ? thing : backdrop;
      raw.set([colour.r, colour.g, colour.b], (y * size + x) * 3);
    }
  }
  const image = sharp(raw, { raw: { width: size, height: size, channels: 3 } });
  const jpeg = await image.clone().jpeg({ quality: 90 }).toBuffer();
  const grid = await image
    .clone()
    .resize({ width: 32, height: 32, fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    uri: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
    sample: {
      width: grid.info.width,
      height: grid.info.height,
      rgba: new Uint8Array(grid.data),
    },
  };
}

/** A page of words in one family, to see which font draws them. */
function words(family: string) {
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:"></head><body style="margin:0"><div id="card" style="width:600px;padding:10px;font:40px ${family};background:#fff">Training Station 900</div></body></html>`;
}

/** A drawn card's pixels, to read colours off it as a phone would show them. */
async function pixelsOf(png: Uint8Array) {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    at: (x: number, y: number): Rgb => {
      const index = (y * info.width + x) * 3;
      return {
        r: data[index] ?? 0,
        g: data[index + 1] ?? 0,
        b: data[index + 2] ?? 0,
      };
    },
  };
}

describe.skipIf(chromiumPath === "")("our link card, drawn", () => {
  const white = { r: 255, g: 255, b: 255 };
  const photos: readonly {
    readonly name: string;
    readonly thing: Rgb;
    readonly backdrop: Rgb;
  }[] = [
    {
      name: "a red thing on white",
      thing: { r: 200, g: 30, b: 40 },
      backdrop: white,
    },
    {
      name: "a green thing on white",
      thing: { r: 30, g: 150, b: 70 },
      backdrop: white,
    },
    {
      name: "a yellow thing on white",
      thing: { r: 250, g: 210, b: 40 },
      backdrop: white,
    },
    {
      name: "a black thing on beige",
      thing: { r: 20, g: 20, b: 20 },
      backdrop: { r: 215, g: 200, b: 183 },
    },
    {
      name: "a navy scene",
      thing: { r: 15, g: 30, b: 90 },
      backdrop: { r: 25, g: 45, b: 120 },
    },
    { name: "a white thing on white", thing: white, backdrop: white },
  ];

  it.each(photos)(
    "paints the band its palette chose, and its title reads at 4.5:1 or more on it: $name",
    async ({ thing, backdrop }) => {
      const photo = await photoOf(thing, backdrop);
      const tone = toneOfPhoto(photo.sample);
      const card = linkCardOf({
        kind: "product",
        url: "https://www.decathlon.in/p/1/training-station-900",
        name: "Roman Weight Training Chair - Training Station 900",
        price: { amount: 19_999, currency: "INR" },
        images: ["https://x.example/a.jpg"],
        logos: [],
      });
      const html = card
        ? linkCardHtml(card, {
            photo: photo.uri,
            photoWidth: 400,
            photoHeight: 400,
            tone,
          })
        : undefined;
      expect(html).toBeDefined();
      const drawn = await renderer.render(
        {
          html: html ?? "",
          width: 600,
          maxHeight: 2400,
          scale: 2,
          maxMs: 8000,
        },
        signal
      );
      expect(drawn.width).toBe(1200);
      const pixels = await pixelsOf(drawn.bytes);
      // The band, beside the card's edge under the plate: the colour the palette picked.
      const band = pixels.at(12, Math.round(pixels.height * 0.7));
      const chosen = rgbOfHex(tone.band) ?? white;
      expect(
        Math.abs(band.r - chosen.r) +
          Math.abs(band.g - chosen.g) +
          Math.abs(band.b - chosen.b)
      ).toBeLessThanOrEqual(6);
      // The title's darkest pixel, read off the drawn words, against that band.
      const titleTop = Math.round((24 + 552 + 26) * 2);
      let darkest = band;
      for (let y = titleTop; y < titleTop + 70; y += 1) {
        for (let x = 60; x < 900; x += 3) {
          const pixel = pixels.at(x, y);
          if (pixel.r + pixel.g + pixel.b < darkest.r + darkest.g + darkest.b) {
            darkest = pixel;
          }
        }
      }
      expect(contrastRatio(darkest, band)).toBeGreaterThanOrEqual(
        minimumContrast
      );
    }
  );

  it("sets every card in our own font, carried in as the bytes we ship", async () => {
    // The same bytes as the font our pages ship, so the two can never drift apart.
    expect(cardFontWoff2).toBe(
      readFileSync("public/fonts/vault-variable.woff2").toString("base64")
    );
    const draw = async (family: string) =>
      (
        await renderer.render(
          {
            html: words(family),
            width: 600,
            maxHeight: 400,
            scale: 1,
            maxMs: 5000,
          },
          signal
        )
      ).bytes;
    const ours = await draw("'Card Sans'");
    const fallback = await draw("'No Such Family'");
    expect(Buffer.from(ours).equals(Buffer.from(fallback))).toBe(false);
  });

  it("frames a screenshot as proof, cropped to the part the page's reading found", async () => {
    const photo = await photoOf({ r: 30, g: 30, b: 30 }, white);
    const html = proofFrameHtml(
      {
        picture: photo.uri,
        width: 400,
        height: 400,
        focus: { x: 100, y: 80, width: 200, height: 240, viewportWidth: 400 },
      },
      { site: "vijaysales.com", stage: "cart" },
      toneOfPhoto(photo.sample)
    );
    const drawn = await renderer.render(
      { html: html ?? "", width: 600, maxHeight: 2400, scale: 2, maxMs: 8000 },
      signal
    );
    expect(drawn.width).toBe(1200);
    const pixels = await pixelsOf(drawn.bytes);
    // The crop is the dark thing alone: its middle is dark, as the page there was.
    const middle = pixels.at(600, Math.round(pixels.height * 0.55));
    expect(middle.r + middle.g + middle.b).toBeLessThan(200);
  });
});

describe.skipIf(chromiumPath === "")(
  "what a page in the browser says about itself",
  () => {
    it("is read by the page program, as drawn, with what each picture is shown at", async () => {
      const page = `<!doctype html><html><head><title>Blue mug | Mugs</title>
<meta property="og:site_name" content="Mugs"><meta property="og:image" content="/og.jpg">
<script type="application/ld+json">{"@type":"Product","name":"Blue mug","offers":{"price":"12.50","priceCurrency":"AUD"}}</script>
</head><body><img src="/logo.png" alt="Mugs" style="width:80px;height:24px">
<img src="/mug.jpg" alt="Blue mug" style="width:500px;height:500px"><input type="password" value="hunter2"></body></html>`;
      // A 1 px PNG for every picture, so each is drawn at the size its style gives it.
      const pixel = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64"
      );
      const server = createServer((request, response) => {
        const picture = /\.(?:png|jpg)$/u.test(request.url ?? "");
        response.setHeader("content-type", picture ? "image/png" : "text/html");
        response.end(picture ? pixel : page);
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const { port: listening } = z
        .object({ port: z.number() })
        .parse(server.address());
      const browser = createLocalChromiumPort({
        env: { CHROMIUM_PATH: chromiumPath },
        fetch,
        routeFor: () => ({ model: "none" }),
        now: Date.now,
        pinnedEgress: {
          // The made-up shop alone resolves: any other name Chromium asks for on its own was
          // tunnelled to a real address on the internet (R3Y3).
          resolve: (host: string) =>
            host === "mugs.example"
              ? Promise.resolve([
                  { address: "93.184.216.34", family: 4 as const },
                ])
              : Promise.reject(new Error("no")),
          fetch: (url: URL, init?: RequestInit) =>
            fetch(`http://127.0.0.1:${String(listening)}${url.pathname}`, init),
        },
      });
      const ctl = { market: "us", signal };
      try {
        const session = await browser.create(
          {
            workspaceId: "cards",
            persistProfile: false,
            takeoverExpected: false,
            startUrl: "http://mugs.example/blue",
          },
          ctl
        );
        const raw = await browser.readMedia(session.id, ctl);
        expect(JSON.stringify(raw)).not.toContain("hunter2");
        expect(
          raw.images.map(({ alt, shownWidth }) => [alt, shownWidth])
        ).toEqual([
          ["Mugs", 80],
          ["Blue mug", 500],
        ]);
        expect(pageMediaOf(raw)).toMatchObject({
          kind: "product",
          name: "Blue mug",
          store: "Mugs",
          price: { amount: 12.5, currency: "AUD" },
          images: ["http://mugs.example/og.jpg", "http://mugs.example/mug.jpg"],
          logos: [{ name: "Mugs", src: "http://mugs.example/logo.png" }],
        });
        await browser.destroy(session.id, ctl);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  }
);

describe("a card renderer whose browser will not start", () => {
  it("rejects every draw with the launch error and never counts one as still drawing (cold audit 12)", async () => {
    const broken = createCardRenderer(
      "/nonexistent/chromium-for-a-test",
      "local-chromium"
    );
    try {
      for (let draw = 0; draw < 6; draw += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a stalled queue would.
        const failed = await broken
          .render(
            {
              html: "<div id=card>x</div>",
              width: 400,
              maxHeight: 400,
              scale: 1,
              maxMs: 2000,
            },
            signal
          )
          .then(
            () => undefined,
            (cause: unknown) => cause
          );
        expect(failed).toBeDefined();
        expect(
          z.object({ code: z.string() }).safeParse(failed).data?.code
        ).not.toBe("browser.busy");
      }
    } finally {
      await broken.close();
    }
  });
});
