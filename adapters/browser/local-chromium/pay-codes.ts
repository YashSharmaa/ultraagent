/**
 * Pictures of what may be a payment page's QR code (decision FS9): each square element the page
 * marks (`markPayCodes`) is pictured on its own, in whichever frame holds it, and its PNG turned
 * into dark and light bits here, so code in `core/commerce/qr` can read the code in it. Never shown
 * to anyone and never kept: the bits go back with the page's media and nowhere else.
 */
import { inflateSync } from "node:zlib";
import type { Frame, Page } from "playwright-core";
import { z } from "zod";
import { markPayCodes, payCodeAttribute } from "@core/ports/page-media";
import type { PayCodePicture } from "@core/ports/page-media";
import { inPage } from "@core/ports/browser-page";

/** How many a page gets, and the most pixels one may have. */
const mostCodes = 3;
const mostPixels = 1_200_000;

/** The dark and light pixels of a PNG as Chromium writes one: 8 bits, not interlaced. */
function darkBitsOfPng(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (view.byteLength < 33 || view.getUint32(0) !== 0x89_50_4e_47)
    return undefined;
  let width = 0;
  let height = 0;
  let channels = 0;
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 8 <= view.byteLength;) {
    const length = view.getUint32(at);
    const type = String.fromCodePoint(...png.subarray(at + 4, at + 8));
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const depth = data[8];
      const colour = data[9];
      const interlaced = data[12];
      channels =
        colour === 0
          ? 1
          : colour === 2
            ? 3
            : colour === 4
              ? 2
              : colour === 6
                ? 4
                : 0;
      if (depth !== 8 || interlaced !== 0 || channels === 0) return undefined;
      if (width * height > mostPixels || width === 0 || height === 0) {
        return undefined;
      }
    } else if (type === "IDAT") {
      parts.push(data);
    } else if (type === "IEND") {
      break;
    }
    at += 12 + length;
  }
  if (channels === 0) return undefined;
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  if (raw.byteLength < (stride + 1) * height) return undefined;
  const pixels = new Uint8Array(stride * height);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)] ?? 0;
    const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    for (let index = 0; index < stride; index += 1) {
      const left =
        index >= channels ? (pixels[row * stride + index - channels] ?? 0) : 0;
      const up = row > 0 ? (pixels[(row - 1) * stride + index] ?? 0) : 0;
      const corner =
        row > 0 && index >= channels
          ? (pixels[(row - 1) * stride + index - channels] ?? 0)
          : 0;
      const value = line[index] ?? 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = Math.floor((left + up) / 2);
      else if (filter === 4) {
        const guess = left + up - corner;
        const toLeft = Math.abs(guess - left);
        const toUp = Math.abs(guess - up);
        const toCorner = Math.abs(guess - corner);
        predicted =
          toLeft <= toUp && toLeft <= toCorner
            ? left
            : toUp <= toCorner
              ? up
              : corner;
      }
      pixels[row * stride + index] = (value + predicted) & 0xff;
    }
  }
  // Light on white: each pixel's lightness, over white where it is see-through.
  const light = new Uint8Array(width * height);
  let lowest = 255;
  let highest = 0;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const base = pixel * channels;
    const grey =
      channels >= 3
        ? ((pixels[base] ?? 0) * 299 +
            (pixels[base + 1] ?? 0) * 587 +
            (pixels[base + 2] ?? 0) * 114) /
          1000
        : (pixels[base] ?? 0);
    const alpha =
      channels === 4
        ? (pixels[base + 3] ?? 255)
        : channels === 2
          ? (pixels[base + 1] ?? 255)
          : 255;
    const seen = Math.round((grey * alpha + 255 * (255 - alpha)) / 255);
    light[pixel] = seen;
    lowest = Math.min(lowest, seen);
    highest = Math.max(highest, seen);
  }
  if (highest - lowest < 60) return undefined;
  const middle = (lowest + highest) / 2;
  const bits = new Uint8Array(Math.ceil((width * height) / 8));
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    if ((light[pixel] ?? 255) < middle) {
      bits[pixel >> 3] = (bits[pixel >> 3] ?? 0) | (0x80 >> (pixel & 7));
    }
  }
  return { width, height, bits };
}

/**
 * Pictures of the elements that may be the page's payment QR code, from every frame, at most
 * three: each as the device draws it, animations stopped. A frame or element that fails is passed
 * over, and a page that names no UPI or QR code gives none.
 */
export async function payCodesOn(
  page: Page,
  timeoutMs: number
): Promise<readonly PayCodePicture[]> {
  const pictures: PayCodePicture[] = [];
  const frames: Frame[] = page.frames();
  for (const frame of frames) {
    if (pictures.length >= mostCodes) break;
    // oxlint-disable-next-line eslint/no-await-in-loop -- One frame at a time, in the page's order.
    const marked = await frame
      .evaluate(
        inPage(markPayCodes, {
          attribute: payCodeAttribute,
          most: mostCodes - pictures.length,
        })
      )
      .then((count) => z.number().int().nonnegative().catch(0).parse(count))
      .catch(() => 0);
    for (let index = 0; index < marked; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each element pictured on its own.
      const png = await frame
        .locator(`[${payCodeAttribute}="${String(index)}"]`)
        .first()
        .screenshot({
          type: "png",
          scale: "device",
          animations: "disabled",
          caret: "hide",
          timeout: timeoutMs,
        })
        .catch(() => undefined);
      const read =
        png === undefined ? undefined : darkBitsOfPng(new Uint8Array(png));
      if (read !== undefined) {
        pictures.push({
          width: read.width,
          height: read.height,
          bits: Buffer.from(read.bits).toString("base64"),
        });
      }
    }
  }
  return pictures;
}
