/**
 * Colour arithmetic for files we make: WCAG 2.x contrast, and a brand colour brought into a
 * readable range or refused with the reason (decision THM6).
 *
 * Our own code. The idea of clamping a brand's colour instead of trusting it is from guizang's
 * slide skill (AGPL-3.0), taken as an idea only; nothing of its code or wording is here.
 */
import type { SchemeColors } from "./themes";

/** Six hex digits, upper case, no "#", or nothing when the input is not a colour. */
export function normalHex(input: string): string | undefined {
  const raw = input.trim().replace(/^#/u, "");
  if (/^[0-9a-f]{3}$/iu.test(raw)) {
    return raw.replaceAll(/(.)/gu, "$1$1").toUpperCase();
  }
  return /^[0-9a-f]{6}$/iu.test(raw) ? raw.toUpperCase() : undefined;
}

function channels(hex: string): readonly [number, number, number] {
  const value = Number.parseInt(hex, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toHex(rgb: readonly [number, number, number]) {
  return rgb
    .map((channel) =>
      Math.round(Math.min(255, Math.max(0, channel)))
        .toString(16)
        .padStart(2, "0")
    )
    .join("")
    .toUpperCase();
}

/** WCAG 2.x relative luminance of a six-digit hex colour. */
function linear(channel: number) {
  const unit = channel / 255;
  return unit <= 0.040_45 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string) {
  const [r, g, b] = channels(hex);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG 2.x contrast ratio, from 1 to 21. */
export function contrast(a: string, b: string) {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Body text: 4.5:1. Large text (18 pt, or 14 pt bold) and chart marks: 3:1. */
export const contrastFloor = { body: 4.5, large: 3 } as const;

function hsl(hex: string): readonly [number, number, number] {
  const [red, green, blue] = channels(hex);
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (max + min) / 2;
  if (max === min) return [0, 0, light];
  const span = max - min;
  const saturation = light > 0.5 ? span / (2 - max - min) : span / (max + min);
  const hue =
    max === r
      ? (g - b) / span + (g < b ? 6 : 0)
      : max === g
        ? (b - r) / span + 2
        : (r - g) / span + 4;
  return [hue / 6, saturation, light];
}

function fromHsl(hue: number, saturation: number, light: number) {
  if (saturation === 0) return toHex([light * 255, light * 255, light * 255]);
  const q =
    light < 0.5
      ? light * (1 + saturation)
      : light + saturation - light * saturation;
  const p = 2 * light - q;
  const part = (t: number) => {
    const turn = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (turn < 1 / 6) return p + (q - p) * 6 * turn;
    if (turn < 1 / 2) return q;
    if (turn < 2 / 3) return p + (q - p) * (2 / 3 - turn) * 6;
    return p;
  };
  return toHex([
    part(hue + 1 / 3) * 255,
    part(hue) * 255,
    part(hue - 1 / 3) * 255,
  ]);
}

export type ClampedColor =
  | {
      readonly ok: true;
      readonly color: string;
      /** False when the brand's own colour already read well and was kept as it is. */
      readonly changed: boolean;
      readonly contrast: number;
    }
  | { readonly ok: false; readonly reason: string };

/**
 * A brand colour used as text or a mark on a ground: kept if it already reads, else moved in
 * lightness only, hue and most of its saturation kept, until it reaches the floor. Refused when
 * it is not a colour, when the ground itself cannot carry text, or when reaching the floor would
 * move it so far it is no longer their colour.
 */
export function clampBrandColor(input: {
  readonly color: string;
  readonly ground: string;
  readonly floor?: number | undefined;
  /** How far in HSL lightness (0 to 1) it may move and still be theirs. */
  readonly maxShift?: number | undefined;
}): ClampedColor {
  const floor = input.floor ?? contrastFloor.body;
  const maxShift = input.maxShift ?? 0.5;
  const color = normalHex(input.color);
  if (!color) {
    return {
      ok: false,
      reason: `"${input.color.slice(0, 20)}" is not a colour we can read: give six hex digits, like 1E2761.`,
    };
  }
  const ground = normalHex(input.ground);
  if (!ground) {
    return { ok: false, reason: "The ground colour is not six hex digits." };
  }
  const kept = contrast(color, ground);
  if (kept >= floor) return { ok: true, color, changed: false, contrast: kept };
  if (
    Math.max(contrast("000000", ground), contrast("FFFFFF", ground)) < floor
  ) {
    return {
      ok: false,
      reason: `No text colour reaches ${String(floor)}:1 on ${ground}; pick a lighter or darker ground.`,
    };
  }
  const [hue, saturation, light] = hsl(color);
  // Text goes the opposite way from the ground: darker on a light ground, lighter on a dark one.
  const darker = luminance(ground) > 0.18;
  // Very saturated colours near the ends turn muddy or neon; keep some but not all of it.
  const tamed = Math.min(saturation, 0.85);
  for (let step = 1; step <= 100; step += 1) {
    const shift = (step / 100) * maxShift;
    const next = darker ? light - shift : light + shift;
    if (next < 0 || next > 1) break;
    const candidate = fromHsl(hue, tamed, next);
    const reached = contrast(candidate, ground);
    if (reached >= floor) {
      return { ok: true, color: candidate, changed: true, contrast: reached };
    }
  }
  return {
    ok: false,
    reason: `${color} would have to change too much to read on ${ground} (it reaches ${kept.toFixed(2)}:1 of ${String(floor)}:1); give a lighter or darker shade of it.`,
  };
}

/** Each pairing a theme promises, with the floor it must meet (THM1). */
export function themeContrasts(colors: SchemeColors) {
  return [
    {
      pair: "dk1 on lt1",
      ratio: contrast(colors.dk1, colors.lt1),
      floor: contrastFloor.body,
    },
    {
      pair: "dk1 on lt2",
      ratio: contrast(colors.dk1, colors.lt2),
      floor: contrastFloor.body,
    },
    {
      pair: "lt1 on dk2",
      ratio: contrast(colors.lt1, colors.dk2),
      floor: contrastFloor.body,
    },
    {
      pair: "accent1 on lt1",
      ratio: contrast(colors.accent1, colors.lt1),
      floor: contrastFloor.large,
    },
    {
      pair: "hlink on lt1",
      ratio: contrast(colors.hlink, colors.lt1),
      floor: contrastFloor.body,
    },
  ] as const;
}
