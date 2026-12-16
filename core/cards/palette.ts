/**
 * The colours of a card, taken from its own photo (the cards round, CD2). Our server draws the
 * photo again and hands over a small grid of its pixels; here, in code, that grid gives the
 * photo's backdrop and its most telling colour, and that colour becomes a pastel for the card's
 * band with text dark enough to read on it. Every pair of text and background is checked against
 * WCAG's contrast ratio and darkened until it reads at 4.5:1 or more, whatever the photo was, so
 * a pale photo, a black one or a neon one all give a card someone can read. Worked in OKLab, where
 * equal steps look equal, and brought back inside sRGB before any colour is written. Pure.
 */

/** A colour as a screen shows it, each channel 0 to 255. */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** A small grid of a picture's pixels, four bytes each (red, green, blue, alpha), row by row. */
export interface PixelSample {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

interface Lab {
  readonly l: number;
  readonly a: number;
  readonly b: number;
}

/** What a card is painted with, each a `#rrggbb` a stylesheet can hold. */
export interface CardTone {
  /** The band under the photo, and the card's ground: a pastel of the photo's own colour. */
  readonly band: string;
  /** The title on the band. */
  readonly ink: string;
  /** The domain and anything quieter, still at 4.5:1 on the band. */
  readonly muted: string;
  /** A chip's ground on the band, and its words. */
  readonly chip: string;
  readonly chipInk: string;
  /** A small mark of the colour itself: a dot, a badge, a row's edge. */
  readonly accent: string;
  /** Words on the accent, such as a badge's letter. */
  readonly onAccent: string;
  /** Behind the photo where it does not fill its plate: the photo's own backdrop, or white. */
  readonly plate: string;
  /** The photo is a thing on a plain backdrop, so it is shown whole rather than cropped. */
  readonly plain: boolean;
  /**
   * The colour of each of the photo's own edges, for the bars beside it where it is shown whole,
   * so the photo runs on into its plate with no seam.
   */
  readonly edges?: PhotoEdges | undefined;
}

/** Each edge's colours along it, top to bottom or left to right, a few steps of `#rrggbb`. */
export interface PhotoEdges {
  readonly left: readonly string[];
  readonly right: readonly string[];
  readonly top: readonly string[];
  readonly bottom: readonly string[];
}

/** How many colours each edge is told in: enough to follow a studio's shading, and short. */
const edgeSteps = 8;

/** The least contrast any words on a card get (WCAG 2.2, 1.4.3, for normal text). */
export const minimumContrast = 4.5;

// Colour arithmetic -------------------------------------------------------------------------------

function toLinear(channel: number) {
  const c = channel / 255;
  return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function fromLinear(value: number) {
  const c = Math.min(1, Math.max(0, value));
  const encoded = c <= 0.003_130_8 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
}

function labOf(colour: Rgb): Lab {
  const r = toLinear(colour.r);
  const g = toLinear(colour.g);
  const b = toLinear(colour.b);
  const l = Math.cbrt(
    0.412_221_470_8 * r + 0.536_332_536_3 * g + 0.051_445_992_9 * b
  );
  const m = Math.cbrt(
    0.211_903_498_2 * r + 0.680_699_545_1 * g + 0.107_396_956_6 * b
  );
  const s = Math.cbrt(
    0.088_302_461_9 * r + 0.281_718_837_6 * g + 0.629_978_700_5 * b
  );
  return {
    l: 0.210_454_255_3 * l + 0.793_617_785 * m - 0.004_072_046_8 * s,
    a: 1.977_998_495_1 * l - 2.428_592_205 * m + 0.450_593_709_9 * s,
    b: 0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766 * s,
  };
}

/** Linear sRGB, which may fall outside 0 to 1 when the colour is not one a screen can show. */
function linearOf(lab: Lab) {
  const l = (lab.l + 0.396_337_777_4 * lab.a + 0.215_803_757_3 * lab.b) ** 3;
  const m = (lab.l - 0.105_561_345_8 * lab.a - 0.063_854_172_8 * lab.b) ** 3;
  const s = (lab.l - 0.089_484_177_5 * lab.a - 1.291_485_548 * lab.b) ** 3;
  return {
    r: 4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s,
    g: -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s,
    b: -0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701 * s,
  };
}

function inGamut(lab: Lab) {
  const { r, g, b } = linearOf(lab);
  const edge = 0.000_1;
  return [r, g, b].every((value) => value >= -edge && value <= 1 + edge);
}

/** Lightness, chroma and hue, with the chroma lowered until a screen can show it. */
function fromLch(lightness: number, chroma: number, hue: number): Rgb {
  const at = (c: number): Lab => ({
    l: lightness,
    a: c * Math.cos(hue),
    b: c * Math.sin(hue),
  });
  let low = 0;
  let high = Math.max(0, chroma);
  if (!inGamut(at(high))) {
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2;
      if (inGamut(at(middle))) low = middle;
      else high = middle;
    }
    high = low;
  }
  const { r, g, b } = linearOf(at(high));
  return { r: fromLinear(r), g: fromLinear(g), b: fromLinear(b) };
}

function chromaOf(lab: Lab) {
  return Math.hypot(lab.a, lab.b);
}

function hueOf(lab: Lab) {
  return Math.atan2(lab.b, lab.a);
}

function distance(one: Lab, two: Lab) {
  return Math.hypot(one.l - two.l, one.a - two.a, one.b - two.b);
}

function hexOf(colour: Rgb) {
  return `#${[colour.r, colour.g, colour.b]
    .map((channel) => Math.round(channel).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** `#rrggbb` back to a colour, or undefined for anything else. */
export function rgbOfHex(hex: string): Rgb | undefined {
  const found = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(hex);
  if (!found) return undefined;
  return {
    r: Number.parseInt(found[1] ?? "0", 16),
    g: Number.parseInt(found[2] ?? "0", 16),
    b: Number.parseInt(found[3] ?? "0", 16),
  };
}

/** WCAG's relative luminance. */
function luminanceOf(colour: Rgb) {
  return (
    0.2126 * toLinear(colour.r) +
    0.7152 * toLinear(colour.g) +
    0.0722 * toLinear(colour.b)
  );
}

/** WCAG's contrast ratio between two colours, 1 to 21. */
export function contrastRatio(one: Rgb, two: Rgb) {
  const first = luminanceOf(one);
  const second = luminanceOf(two);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/**
 * Words of this hue and lightness, darkened step by step until they read on `ground` at `least`
 * or better. Black is the floor, and black reads at 4.5:1 on anything a band can be.
 */
function readableOn(
  ground: Rgb,
  lightness: number,
  chroma: number,
  hue: number,
  least: number
) {
  for (let l = lightness; l > 0; l -= 0.02) {
    const colour = fromLch(l, chroma, hue);
    if (contrastRatio(colour, ground) >= least) return colour;
  }
  return { r: 0, g: 0, b: 0 };
}

/** White or near-black words on a colour, whichever reads better, at 4.5:1 or more. */
function wordsOn(ground: Rgb, hue: number) {
  const white = { r: 255, g: 255, b: 255 };
  return contrastRatio(white, ground) >= minimumContrast
    ? white
    : readableOn(ground, 0.22, 0.03, hue, minimumContrast);
}

// The photo's colour ------------------------------------------------------------------------------

/** What a photo is mostly, from its pixels. */
export interface PhotoColour {
  /** The colour the band is a pastel of. */
  readonly colour: Rgb;
  /** What its border mostly is, when its border is mostly one colour. */
  readonly backdrop?: Rgb | undefined;
  /** A thing on a plain backdrop, rather than a scene that fills the frame. */
  readonly plain: boolean;
  /** Each edge's own colour, as `#rrggbb`. */
  readonly edges?: PhotoEdges | undefined;
}

/** Steps of the quantised colour space a pixel falls in. */
const lightSteps = 10;
const hueSteps = 12;
/** OKLab's a and b run about this far either side for colours a screen shows. */
const abReach = 0.32;
/** Under this chroma a colour is grey, white or black. */
const greyChroma = 0.035;
/** A colour has to cover this share of the photo, outside its backdrop, to set the card's tone. */
const leastShare = 0.03;

/** Which of `steps` equal steps a value from 0 to 1 falls in. */
function stepOf(value: number, steps: number) {
  return Math.min(steps - 1, Math.max(0, Math.floor(value * steps)));
}

function median(values: readonly number[]) {
  const sorted = values.toSorted((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function rgbOfLab(lab: Lab): Rgb {
  const { r, g, b } = linearOf(lab);
  return { r: fromLinear(r), g: fromLinear(g), b: fromLinear(b) };
}

/**
 * The photo's colour: its most telling colour where it has one, a thing's own colour over a plain
 * backdrop, else the colour it mostly is. Undefined for a sample with nothing opaque in it.
 */
export function photoColourOf(sample: PixelSample): PhotoColour | undefined {
  const { width, height, rgba } = sample;
  if (width < 2 || height < 2 || rgba.length < width * height * 4) {
    return undefined;
  }
  const pixels: Lab[] = [];
  const border: Lab[] = [];
  const sides: Record<keyof PhotoEdges, Lab[]> = {
    left: [],
    right: [],
    top: [],
    bottom: [],
  };
  let clearBorder = 0;
  let borderCount = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const onBorder =
        x === 0 || y === 0 || x === width - 1 || y === height - 1;
      if (onBorder) borderCount += 1;
      // A see-through pixel is the backdrop of a cut-out, never the thing; it reads as white.
      const clear = (rgba[at + 3] ?? 0) < 128;
      const lab = clear
        ? { l: 1, a: 0, b: 0 }
        : labOf({
            r: rgba[at] ?? 0,
            g: rgba[at + 1] ?? 0,
            b: rgba[at + 2] ?? 0,
          });
      if (x === 0) sides.left.push(lab);
      if (x === width - 1) sides.right.push(lab);
      if (y === 0) sides.top.push(lab);
      if (y === height - 1) sides.bottom.push(lab);
      if (clear) {
        if (onBorder) clearBorder += 1;
        continue;
      }
      pixels.push(lab);
      if (onBorder) border.push(lab);
    }
  }
  if (pixels.length === 0) return undefined;

  // The backdrop: a border that is mostly one colour, or mostly see-through.
  let backdrop: Lab | undefined;
  if (clearBorder >= borderCount * 0.6) {
    backdrop = { l: 1, a: 0, b: 0 };
  } else if (border.length > 0) {
    const middle = {
      l: median(border.map(({ l }) => l)),
      a: median(border.map(({ a }) => a)),
      b: median(border.map(({ b }) => b)),
    };
    const near = border.filter((lab) => distance(lab, middle) < 0.05).length;
    if (near >= border.length * 0.6) backdrop = middle;
  }

  // Everything else, in steps of lightness and hue, with the mean of each step kept.
  const thing = backdrop
    ? pixels.filter((lab) => distance(lab, backdrop) >= 0.07)
    : pixels;
  const bins = new Map<
    number,
    { count: number; l: number; a: number; b: number }
  >();
  for (const lab of thing) {
    const key =
      stepOf(lab.l, lightSteps) * hueSteps * hueSteps +
      stepOf((lab.a + abReach) / (2 * abReach), hueSteps) * hueSteps +
      stepOf((lab.b + abReach) / (2 * abReach), hueSteps);
    const bin = bins.get(key) ?? { count: 0, l: 0, a: 0, b: 0 };
    bin.count += 1;
    bin.l += lab.l;
    bin.a += lab.a;
    bin.b += lab.b;
    bins.set(key, bin);
  }
  const means = [...bins.values()].map((bin) => ({
    count: bin.count,
    lab: { l: bin.l / bin.count, a: bin.a / bin.count, b: bin.b / bin.count },
  }));
  // The most telling colour: common enough to be the thing, weighted by how much colour it has.
  const telling = means
    .filter(
      ({ count, lab }) =>
        count >= Math.max(2, thing.length * leastShare) &&
        chromaOf(lab) >= greyChroma &&
        lab.l > 0.12 &&
        lab.l < 0.97
    )
    .toSorted(
      (x, y) =>
        y.count * Math.min(chromaOf(y.lab), 0.16) -
        x.count * Math.min(chromaOf(x.lab), 0.16)
    )[0];
  const common = means.toSorted((x, y) => y.count - x.count)[0];
  const chosen = telling?.lab ?? backdrop ?? common?.lab;
  if (!chosen) return undefined;
  // Each edge in a few steps along it, each step the middle of its stretch of pixels.
  const edgeOf = (side: readonly Lab[]) =>
    Array.from({ length: edgeSteps }, (_, step) => {
      const from = Math.floor((step * side.length) / edgeSteps);
      const to = Math.max(
        from + 1,
        Math.floor(((step + 1) * side.length) / edgeSteps)
      );
      const stretch = side.slice(from, to);
      return hexOf(
        rgbOfLab({
          l: median(stretch.map(({ l }) => l)),
          a: median(stretch.map(({ a }) => a)),
          b: median(stretch.map(({ b }) => b)),
        })
      );
    });
  return {
    colour: rgbOfLab(chosen),
    backdrop: backdrop ? rgbOfLab(backdrop) : undefined,
    plain: backdrop !== undefined,
    edges: {
      left: edgeOf(sides.left),
      right: edgeOf(sides.right),
      top: edgeOf(sides.top),
      bottom: edgeOf(sides.bottom),
    },
  };
}

// The card's tone ---------------------------------------------------------------------------------

/** How light the band is: a pastel, light enough for dark words and still plainly a colour. */
const bandLightness = 0.935;
/** The most colour a band carries, so a neon photo still gives a pastel. */
const bandChroma = 0.042;

/**
 * The card's colours from one colour: a pastel band of its hue, words of the same hue darkened to
 * read on it, chips a step deeper than the band, and the colour itself, deepened, as an accent.
 */
export function toneOf(
  colour: Rgb,
  options: {
    readonly backdrop?: Rgb | undefined;
    readonly plain?: boolean;
    readonly edges?: PhotoEdges | undefined;
  } = {}
): CardTone {
  const lab = labOf(colour);
  const hue = hueOf(lab);
  const chroma = chromaOf(lab);
  // A grey stays grey, with the faint warmth or coolness it had.
  const tint = chroma < greyChroma ? Math.min(chroma, 0.012) : bandChroma;
  const band = fromLch(bandLightness, tint, hue);
  const ink = readableOn(band, 0.25, Math.min(chroma, 0.045), hue, 7);
  const muted = readableOn(
    band,
    0.47,
    Math.min(chroma, 0.04),
    hue,
    minimumContrast
  );
  const chip = fromLch(
    0.885,
    chroma < greyChroma ? tint : bandChroma * 1.25,
    hue
  );
  const chipInk = readableOn(
    chip,
    0.25,
    Math.min(chroma, 0.05),
    hue,
    minimumContrast
  );
  const accent = fromLch(
    0.56,
    chroma < greyChroma
      ? Math.min(chroma, 0.02)
      : Math.min(Math.max(chroma, 0.09), 0.15),
    hue
  );
  const backdrop = options.backdrop;
  return {
    band: hexOf(band),
    ink: hexOf(ink),
    muted: hexOf(muted),
    chip: hexOf(chip),
    chipInk: hexOf(chipInk),
    accent: hexOf(accent),
    onAccent: hexOf(wordsOn(accent, hue)),
    plate: hexOf(backdrop ?? { r: 255, g: 255, b: 255 }),
    plain: options.plain ?? true,
    edges: options.edges,
  };
}

/** The tone a photo gives, or the quiet neutral one for a photo with nothing to read. */
export function toneOfPhoto(sample: PixelSample | undefined): CardTone {
  const found = sample === undefined ? undefined : photoColourOf(sample);
  if (!found) return neutralTone();
  return toneOf(found.colour, {
    backdrop: found.backdrop,
    plain: found.plain,
    edges: found.edges,
  });
}

/**
 * A tone from a name alone, for a row or a site with no picture to read: the same name is always
 * the same hue, picked from an even spread round the wheel.
 */
export function toneOfName(name: string): CardTone {
  let hash = 0;
  for (const character of name.toLowerCase()) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  }
  const hue = ((hash % 360) * Math.PI) / 180;
  return toneOf(fromLch(0.6, 0.12, hue));
}

/** A warm, quiet grey, for a card whose photo gave nothing. */
export function neutralTone(): CardTone {
  return toneOf({ r: 214, g: 211, b: 205 });
}

/**
 * Whether a picture is a mark (a logo or an icon on a plain ground) rather than content, read from
 * its own pixels alone (decision DDD7): most of it one plain colour that its border is, with a few
 * colours on it at most. A photo, a chart or a screenshot of a product has many. The founder's deep
 * dive went with one very large logo as its link's preview, which told him nothing. Never by the
 * site's name. False for a sample too small to read.
 */
export function looksLikeAMark(sample: PixelSample) {
  const { width, height, rgba } = sample;
  if (width < 4 || height < 4 || rgba.length < width * height * 4) {
    return false;
  }
  const pixels: Lab[] = [];
  const border: Lab[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      // A see-through pixel is the ground of a cut-out, read as white.
      const lab =
        (rgba[at + 3] ?? 0) < 128
          ? { l: 1, a: 0, b: 0 }
          : labOf({
              r: rgba[at] ?? 0,
              g: rgba[at + 1] ?? 0,
              b: rgba[at + 2] ?? 0,
            });
      pixels.push(lab);
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        border.push(lab);
      }
    }
  }
  const ground = {
    l: median(border.map(({ l }) => l)),
    a: median(border.map(({ a }) => a)),
    b: median(border.map(({ b }) => b)),
  };
  // No plain ground round its edge: a photo or a picture that fills its frame.
  const plainEdge =
    border.filter((lab) => distance(lab, ground) < 0.05).length >=
    border.length * 0.6;
  if (!plainEdge) return false;
  const on = pixels.filter((lab) => distance(lab, ground) >= 0.07);
  const share = 1 - on.length / pixels.length;
  // The colours on the ground, each counted where it holds a share of what is there.
  const bins = new Map<number, number>();
  for (const lab of on) {
    const key =
      stepOf(lab.l, 4) * 16 +
      stepOf((lab.a + abReach) / (2 * abReach), 4) * 4 +
      stepOf((lab.b + abReach) / (2 * abReach), 4);
    bins.set(key, (bins.get(key) ?? 0) + 1);
  }
  const colours = [...bins.values()].filter(
    (count) => count >= Math.max(2, on.length * 0.05)
  ).length;
  return share >= 0.8 || (share >= 0.5 && colours <= 4);
}
