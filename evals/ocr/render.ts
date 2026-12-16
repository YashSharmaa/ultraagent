/**
 * Pages to pictures, three ways (MX16): `clean` is the page as drawn at about 190 dpi; `scan` is a
 * flatbed copy, greyscale, turned 1.2 degrees, softened and saved as a JPEG at quality 55; `photo`
 * is a phone's picture, turned 3 degrees, unevenly lit, blurred, shrunk to 1,100 pixels wide and
 * saved at quality 45. Chromium draws, sharp ages, both seeded by nothing but the page.
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import sharp from "sharp";
import type { OcrPage } from "./pages";

export type Condition = "clean" | "scan" | "photo";
export const conditions: readonly Condition[] = ["clean", "scan", "photo"];

/** The newest headless shell Playwright has fetched to this machine, or Playwright's own choice. */
function chromiumHere() {
  const cache = path.join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(cache)) return undefined;
  const shells = readdirSync(cache)
    .filter((name) => name.startsWith("chromium_headless_shell-"))
    .toSorted()
    .toReversed();
  for (const shell of shells) {
    const binary = path.join(
      cache,
      shell,
      "chrome-headless-shell-mac-arm64/chrome-headless-shell"
    );
    if (existsSync(binary)) return binary;
  }
  return undefined;
}

export async function drawPages(
  pages: readonly OcrPage[]
): Promise<ReadonlyMap<string, Buffer>> {
  const browser = await chromium.launch({ executablePath: chromiumHere() });
  try {
    const context = await browser.newContext({
      viewport: { width: 840, height: 600 },
      deviceScaleFactor: 2,
    });
    const tab = await context.newPage();
    const drawn = new Map<string, Buffer>();
    /* oxlint-disable eslint/no-await-in-loop -- One tab draws one page at a time. */
    for (const page of pages) {
      await tab.setContent(page.html, { waitUntil: "load" });
      drawn.set(page.id, await tab.screenshot({ fullPage: true }));
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return drawn;
  } finally {
    await browser.close();
  }
}

export async function aged(png: Buffer, condition: Condition) {
  if (condition === "clean")
    return { bytes: png, mimeType: "image/png" as const };
  const meta = await sharp(png).metadata();
  const { width, height } = meta;
  if (condition === "scan") {
    const bytes = await sharp(png)
      .greyscale()
      .rotate(1.2, { background: "#f4f4f0" })
      .blur(0.6)
      .linear(0.92, 12)
      .jpeg({ quality: 55 })
      .toBuffer();
    return { bytes, mimeType: "image/jpeg" as const };
  }
  // A light that falls off to one corner, as a phone over a desk gives.
  const shade = Buffer.from(
    `<svg width="${String(width)}" height="${String(height)}"><defs><radialGradient id="g" cx="30%" cy="25%" r="90%"><stop offset="0%" stop-color="#fff" stop-opacity="0"/><stop offset="100%" stop-color="#6b5a3a" stop-opacity="0.38"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`
  );
  const lit = await sharp(png)
    .composite([{ input: shade, blend: "multiply" }])
    .toBuffer();
  const bytes = await sharp(lit)
    .rotate(3, { background: "#8a8070" })
    .blur(1)
    .resize({ width: 1100 })
    .jpeg({ quality: 45 })
    .toBuffer();
  return { bytes, mimeType: "image/jpeg" as const };
}
