/**
 * A card's colours from its photo (CD2): every pair of words and ground reads at 4.5:1 or more,
 * whatever colour the photo is, and the band is a pastel of the photo's own telling colour.
 */
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  minimumContrast,
  neutralTone,
  photoColourOf,
  rgbOfHex,
  toneOf,
  toneOfName,
  toneOfPhoto,
} from "@core/cards/palette";
import type { CardTone, PixelSample, Rgb } from "@core/cards/palette";

const side = 32;

/** A photo of one colour, or a thing of one colour on a backdrop of another. */
function sample(
  thing: Rgb,
  backdrop?: Rgb,
  options: { readonly clear?: boolean } = {}
): PixelSample {
  const rgba = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const inside = x >= 8 && x < 24 && y >= 6 && y < 26;
      const colour = inside || backdrop === undefined ? thing : backdrop;
      const at = (y * side + x) * 4;
      rgba[at] = colour.r;
      rgba[at + 1] = colour.g;
      rgba[at + 2] = colour.b;
      rgba[at + 3] = options.clear && !inside ? 0 : 255;
    }
  }
  return { width: side, height: side, rgba };
}

function rgb(hex: string) {
  const found = rgbOfHex(hex);
  if (!found) throw new Error(`not a colour: ${hex}`);
  return found;
}

/** Every pair of words and ground a card draws, with its contrast. */
function pairs(tone: CardTone) {
  return [
    ["title on band", tone.ink, tone.band],
    ["domain on band", tone.muted, tone.band],
    ["chip words", tone.chipInk, tone.chip],
    ["price chip", tone.band, tone.ink],
    ["badge letter", tone.onAccent, tone.accent],
  ].map(([name, words, ground]) => ({
    name,
    ratio: contrastRatio(rgb(words ?? ""), rgb(ground ?? "")),
  }));
}

/** HSL to a screen colour, for a sweep round the wheel. */
function hsl(hue: number, saturation: number, lightness: number): Rgb {
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const h = hue / 60;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const [r, g, b] =
    h < 1
      ? [c, x, 0]
      : h < 2
        ? [x, c, 0]
        : h < 3
          ? [0, c, x]
          : h < 4
            ? [0, x, c]
            : h < 5
              ? [x, 0, c]
              : [c, 0, x];
  const m = lightness - c / 2;
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

describe("contrast, whatever the photo", () => {
  // 12 hues x 4 saturations x 6 lightnesses, as a whole photo and as a thing on white, plus
  // black, white, greys and see-through cut-outs: 590 photos.
  const photos: { readonly name: string; readonly sample: PixelSample }[] = [];
  for (let hue = 0; hue < 360; hue += 30) {
    for (const saturation of [0.15, 0.45, 0.75, 1]) {
      for (const lightness of [0.08, 0.25, 0.45, 0.6, 0.8, 0.95]) {
        const colour = hsl(hue, saturation, lightness);
        photos.push({
          name: `hsl(${String(hue)} ${String(saturation)} ${String(lightness)})`,
          sample: sample(colour),
        });
        photos.push({
          name: `on white, hsl(${String(hue)} ${String(saturation)} ${String(lightness)})`,
          sample: sample(colour, { r: 255, g: 255, b: 255 }),
        });
      }
    }
  }
  for (const grey of [0, 30, 90, 128, 180, 230, 255]) {
    photos.push({
      name: `grey ${String(grey)}`,
      sample: sample({ r: grey, g: grey, b: grey }),
    });
    photos.push({
      name: `cut-out grey ${String(grey)}`,
      sample: sample(
        { r: grey, g: grey, b: grey },
        { r: 0, g: 0, b: 0 },
        {
          clear: true,
        }
      ),
    });
  }

  it("reads at 4.5:1 or more for every pair, on every one of them", () => {
    expect(photos.length).toBe(590);
    const failing = photos.flatMap(({ name, sample: pixels }) =>
      pairs(toneOfPhoto(pixels))
        .filter(({ ratio }) => ratio < minimumContrast)
        .map(
          ({ name: pair, ratio }) =>
            `${name}: ${String(pair)} ${ratio.toFixed(2)}`
        )
    );
    expect(failing).toEqual([]);
  });

  it("puts the title at 7:1 or more, for a phone's thumbnail", () => {
    const least = Math.min(
      ...photos.map(({ sample: pixels }) => {
        const tone = toneOfPhoto(pixels);
        return contrastRatio(rgb(tone.ink), rgb(tone.band));
      })
    );
    expect(least).toBeGreaterThanOrEqual(7);
  });

  it("keeps the band a pastel: light, whatever the photo", () => {
    for (const { sample: pixels } of photos) {
      const band = rgb(toneOfPhoto(pixels).band);
      expect(Math.min(band.r, band.g, band.b)).toBeGreaterThan(180);
    }
  });

  it("holds for a name's tone and the neutral one too", () => {
    for (const tone of [
      neutralTone(),
      toneOfName("IndiGo"),
      toneOfName("decathlon.in"),
      toneOfName("Air India Express"),
    ]) {
      expect(pairs(tone).every(({ ratio }) => ratio >= minimumContrast)).toBe(
        true
      );
    }
  });
});

describe("the photo's own colour", () => {
  const white = { r: 255, g: 255, b: 255 };

  it("is the thing's colour over a plain backdrop, which it keeps for the plate", () => {
    const red = { r: 200, g: 30, b: 40 };
    const found = photoColourOf(sample(red, white));
    expect(found?.plain).toBe(true);
    expect(found?.backdrop).toEqual(white);
    const colour = found?.colour ?? white;
    expect(colour.r).toBeGreaterThan(colour.g + 80);
    // The band is a pink, not a grey: the photo's own hue.
    const band = rgb(toneOfPhoto(sample(red, white)).band);
    expect(band.r).toBeGreaterThan(band.g);
    expect(toneOfPhoto(sample(red, white)).plate).toBe("#ffffff");
  });

  it("is the backdrop's own warmth when the thing has no colour, as a beige studio's", () => {
    const beige = { r: 215, g: 200, b: 183 };
    const black = { r: 25, g: 25, b: 25 };
    const tone = toneOfPhoto(sample(black, beige));
    const band = rgb(tone.band);
    // Warm: more red than blue, and a light pastel.
    expect(band.r).toBeGreaterThan(band.b);
    expect(tone.plate).toBe("#d7c8b7");
  });

  it("stays grey for a grey photo, with no colour made up", () => {
    const band = rgb(toneOfPhoto(sample({ r: 120, g: 120, b: 120 })).band);
    expect(
      Math.max(band.r, band.g, band.b) - Math.min(band.r, band.g, band.b)
    ).toBeLessThanOrEqual(4);
  });

  it("calls a cut-out's see-through edge its backdrop, and white its plate", () => {
    const blue = { r: 30, g: 80, b: 200 };
    const found = photoColourOf(sample(blue, white, { clear: true }));
    expect(found?.plain).toBe(true);
    expect(toneOfPhoto(sample(blue, white, { clear: true })).plate).toBe(
      "#ffffff"
    );
    const band = rgb(toneOfPhoto(sample(blue, white, { clear: true })).band);
    expect(band.b).toBeGreaterThan(band.r);
  });

  it("is a scene, cropped to fill, when its edge is not one colour", () => {
    const rgba = new Uint8Array(side * side * 4);
    for (let at = 0; at < side * side; at += 1) {
      const colour =
        at % 3 === 0
          ? [20, 120, 200]
          : at % 3 === 1
            ? [240, 200, 60]
            : [40, 160, 80];
      rgba.set([...colour, 255], at * 4);
    }
    expect(photoColourOf({ width: side, height: side, rgba })?.plain).toBe(
      false
    );
  });

  it("gives the neutral tone for nothing to read, never a failure", () => {
    expect(toneOfPhoto(undefined)).toEqual(neutralTone());
    expect(
      toneOfPhoto({ width: side, height: side, rgba: new Uint8Array(4) })
    ).toEqual(neutralTone());
    expect(toneOfPhoto(sample(white, white, { clear: true }))).toBeDefined();
  });

  it("gives one name one tone, every time", () => {
    expect(toneOfName("IndiGo")).toEqual(toneOfName("indigo"));
    expect(toneOfName("IndiGo")).not.toEqual(toneOfName("Air India"));
  });

  it("writes only #rrggbb, so a tone can go straight into a stylesheet", () => {
    const tone = toneOf({ r: 12, g: 240, b: 99 });
    const colours = [
      tone.band,
      tone.ink,
      tone.muted,
      tone.chip,
      tone.chipInk,
      tone.accent,
      tone.onAccent,
      tone.plate,
    ];
    expect(colours.filter((value) => !/^#[0-9a-f]{6}$/u.test(value))).toEqual(
      []
    );
  });
});
