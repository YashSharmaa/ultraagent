/**
 * `pnpm brand:render`: every picture of the mark, made from the one master drawing so none can
 * drift (face round, decisions FCS40 to FCS47). The master is `public/brand/mark.svg`, the U whose
 * last stroke lifted off as a dot, drawn by hand on a 32 grid. From it, in the world's colours
 * (`worldColours`, which a test holds equal to `world.css`):
 *
 *   app/icon.svg, app/favicon.ico, app/apple-icon.png   the app's tab icon and home-screen icon
 *   public/brand/                                         the kit: the mark and the name as SVG and
 *                                                         PNG on light and on dark, the manifest
 *                                                         icons, a round-safe avatar for Telegram
 *                                                         and other channels, and the share picture
 *                                                         a pasted link shows
 *   public/brand/brand.json                               what each was made from, with hashes
 *
 * The name is drawn from `core/brand/name-outline.ts` (outlines in Ultra Display, never a font at
 * render time). Since the growth plan's landing page (LND2) the plush is the brand's mascot, small:
 * the home-screen icons, the chat avatar the founders may set (`avatar-mascot.jpg`, set nowhere by
 * this script) and the share picture carry its face pose, and the kit's fur dot is its dot
 * (`site/src/plush/`, taken from its renderer by `pnpm site:render`). The tab icons stay the drawn
 * mark: fur at 16 and 32 px is a blur, and the mark is the mascot's own flat form. A rename, a new
 * drawing or new stills fail `tests/brand/kit.test.ts` until this runs again. `pnpm site:build` copies what the landing page
 * needs from here.
 *
 *   pnpm brand:render
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import controlPlane from "../config/control-plane.ts";
import { worldColours } from "../core/brand/page.ts";
import { nameOutline } from "../core/brand/name-outline.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const at = (path: string) => join(root, path);
const masterPath = "public/brand/mark.svg";
const master = readFileSync(at(masterPath), "utf8");
const stroke = /<path d="([^"]+)"/u.exec(master)?.[1];
const strokeWidth = Number(/stroke-width="([\d.]+)"/u.exec(master)?.[1]);
const dotMatch = /<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/u.exec(
  master
);
if (!stroke || !strokeWidth || !dotMatch)
  throw new Error(`${masterPath}: no stroke, stroke width or dot`);
const strokePath: string = stroke;
const dot = {
  cx: Number(dotMatch[1]),
  cy: Number(dotMatch[2]),
  r: Number(dotMatch[3]),
};

const light = worldColours.light;

/**
 * The mark's ink bounds on its 32 grid, measured from the drawing: the stroke from x 8.5 to 23.5
 * and down to the bowl at 16.25 + 7.5, widened by half the stroke, and the dot's top.
 */
const half = strokeWidth / 2;
const bounds = {
  left: 8.5 - half,
  right: Math.max(23.5 + half, dot.cx + dot.r),
  top: Math.min(8.25 - half, dot.cy - dot.r),
  bottom: 16.25 + 7.5 + half,
};
const markWidth = bounds.right - bounds.left;
const markHeight = bounds.bottom - bounds.top;
const markCentre = {
  x: (bounds.left + bounds.right) / 2,
  y: (bounds.top + bounds.bottom) / 2,
};

/** The mark's drawing, its U in `ink` and its dot in `orange`, for an SVG's own coordinates. */
function markInk(ink: string, orange: string) {
  return `<path d="${strokePath}" fill="none" stroke="${ink}" stroke-width="${String(strokeWidth)}" stroke-linecap="round"/><circle cx="${String(dot.cx)}" cy="${String(dot.cy)}" r="${String(dot.r)}" fill="${orange}"/>`;
}

/** The mark placed with its ink box centred at (x, y) and `height` tall. */
function markAt(
  x: number,
  y: number,
  height: number,
  ink: string,
  orange: string
) {
  const scale = height / markHeight;
  return `<g transform="translate(${(x - markCentre.x * scale).toFixed(3)} ${(y - markCentre.y * scale).toFixed(3)}) scale(${scale.toFixed(5)})">${markInk(ink, orange)}</g>`;
}

/**
 * The world's light for a tile: cream warming to sand at the foot, the apricot glow upper right,
 * as every screen stands in (FCS26). At dusk, plain charcoal: a dim orange on charcoal reads
 * brown in a still picture (the No Mud Rule), so a picture on dark carries no glow at all.
 */
function ground(
  width: number,
  height: number,
  scheme: "light" | "dark",
  id: string
) {
  const colour = worldColours[scheme];
  if (scheme === "dark")
    return `<rect width="${String(width)}" height="${String(height)}" fill="${colour.ground}"/>`;
  const glowAlpha = 0.95;
  return `<defs><linearGradient id="${id}-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${colour.ground}"/><stop offset="1" stop-color="${colour.sunk}"/></linearGradient><radialGradient id="${id}-l" cx="0.78" cy="0.2" r="0.75"><stop offset="0" stop-color="${colour.glow}" stop-opacity="${String(glowAlpha)}"/><stop offset="1" stop-color="${colour.glow}" stop-opacity="0"/></radialGradient></defs><rect width="${String(width)}" height="${String(height)}" fill="url(#${id}-g)"/><rect width="${String(width)}" height="${String(height)}" fill="url(#${id}-l)"/>`;
}

function svg(width: number, height: number, body: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}">${body}</svg>`;
}

/** A square tile: the world's ground with the mark centred at `share` of its height. */
function tile(
  size: number,
  share: number,
  scheme: "light" | "dark" = "light",
  radius = 0
) {
  const colour = worldColours[scheme];
  const clip = radius > 0;
  const body = `${clip ? `<clipPath id="r"><rect width="${String(size)}" height="${String(size)}" rx="${String(radius)}"/></clipPath><g clip-path="url(#r)">` : ""}${ground(size, size, scheme, "t")}${clip ? "</g>" : ""}${markAt(size / 2, size / 2, size * share, colour.ink, colour.orange)}`;
  return svg(size, size, body);
}

/**
 * The mascot's face pose (`site/src/plush/mascot-large.webp`) on the world's light ground, square,
 * `share` of the side tall and centred a touch high, as a picture. For the home-screen icons and
 * the chat avatar: a circle crop keeps all of it, and `radius` rounds the tile itself.
 */
async function mascotTile(size: number, share: number, radius = 0) {
  const side = Math.round(size * share);
  const face = await sharp(at("site/src/plush/mascot-large.webp"))
    .resize(side, side)
    .png()
    .toBuffer();
  const body = `${radius > 0 ? `<clipPath id="r"><rect width="${String(size)}" height="${String(size)}" rx="${String(radius)}"/></clipPath><g clip-path="url(#r)">` : ""}${ground(size, size, "light", "m")}${radius > 0 ? "</g>" : ""}`;
  return sharp(Buffer.from(svg(size, size, body)))
    .composite([
      {
        input: face,
        left: Math.round((size - side) / 2),
        top: Math.round((size - side) / 2 - size * 0.02),
      },
    ])
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

/** The mark alone on nothing, its ink box with a margin of `margin` of its height all round. */
function bare(size: number, scheme: "light" | "dark", margin = 0.12) {
  const colour = worldColours[scheme];
  return svg(
    size,
    size,
    markAt(
      size / 2,
      size / 2,
      size / (1 + margin * 2),
      colour.ink,
      colour.orange
    )
  );
}

/**
 * The favicon as SVG: the same cream tile as the ICO, the mark at 80 % of it. A bare mark that
 * follows the system's dark setting vanished wherever the tab's colour did not follow it too (a
 * light browser theme on a dark system: cream on white), so the tab icon carries its own ground
 * and reads on any tab (FCS41, from the inspection round).
 */
function faviconSvg() {
  return `${tile(32, 0.8, "light", 32 * 0.22).replace(
    'width="32" height="32"',
    'width="64" height="64"'
  )}\n`;
}

/** The master's colours swapped for dusk: cream U, the brighter orange. */
function markSvgFor(scheme: "light" | "dark") {
  const colour = worldColours[scheme];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="256" height="256">${markInk(colour.ink, colour.orange)}</svg>\n`;
}

/**
 * The mark beside the name in one line: the mark as tall as the capitals and a little more (its
 * dot rides above them, as on the landing page), a gap of half a capital, then the name's two
 * halves with a narrow gap between them, since the name in capitals as one run reads as a double A
 * (the landing page splits it the same way, FCW30).
 */
function lockupBody(ink: string, orange: string) {
  const [, top = 0, , height = 0] = nameOutline.viewBox.split(" ").map(Number);
  const cap = height;
  const markTall = cap * 1.18;
  const markWide = (markWidth / markHeight) * markTall;
  const gap = cap * 0.42;
  const between = cap * 0.2;
  let x = markWide + gap;
  const halves = nameOutline.halves
    .map((part) => {
      const [left = 0, , width = 0] = part.viewBox.split(" ").map(Number);
      const placed = `<g transform="translate(${(x - left).toFixed(1)} ${(-top).toFixed(1)})"><path d="${part.path}" fill="${ink}"/></g>`;
      x += width + between;
      return placed;
    })
    .join("");
  const totalWidth = x - between;
  const markX = markWide / 2;
  const markY = cap / 2 - (markTall - cap) / 2 + cap * 0.04;
  return {
    width: totalWidth,
    height: cap,
    body: `${markAt(markX, markY, markTall, ink, orange)}${halves}`,
    top: markY - markTall / 2,
  };
}

function lockupSvg(scheme: "light" | "dark") {
  const colour = worldColours[scheme];
  const lockup = lockupBody(colour.ink, colour.orange);
  const pad = lockup.height * 0.1;
  const y = Math.min(0, lockup.top) - pad;
  const h = lockup.height - y + pad;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${(-pad).toFixed(1)} ${y.toFixed(1)} ${(lockup.width + pad * 2).toFixed(1)} ${h.toFixed(1)}" width="${(((lockup.width + pad * 2) / h) * 120).toFixed(0)}" height="120">${lockup.body}</svg>\n`;
}

/** The lockup on its world's ground, `width` wide, with clear space of a capital all round. */
function lockupOnGround(width: number, scheme: "light" | "dark") {
  const colour = worldColours[scheme];
  const lockup = lockupBody(colour.ink, colour.orange);
  const space = lockup.height;
  const scale = width / (lockup.width + space * 2);
  const height = Math.round((lockup.height + space * 2) * scale);
  const inner = `<g transform="translate(${(space * scale).toFixed(2)} ${(space * scale).toFixed(2)}) scale(${scale.toFixed(5)})">${lockup.body}</g>`;
  return svg(width, height, `${ground(width, height, scheme, "k")}${inner}`);
}

/**
 * The share picture a pasted link shows (1200 by 630), since the growth plan's landing page (LND2):
 * the lockup, large, on the world's light, and the mascot beside it, small enough to be a
 * character and not the art, as on the page. No words but the name: a preview's own title and
 * description say the rest.
 */
async function sharePicture() {
  const width = 1200;
  const height = 630;
  const lockup = lockupBody(light.ink, light.orange);
  const lockupWidth = 620;
  const scale = lockupWidth / lockup.width;
  const lockupHeight = lockup.height * scale;
  const x = 96;
  const y = (height - lockupHeight) / 2;
  const body = [
    `<defs><linearGradient id="s-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${light.ground}"/><stop offset="1" stop-color="${light.sunk}"/></linearGradient><radialGradient id="s-l" cx="0.8" cy="0.42" r="0.55"><stop offset="0" stop-color="${light.glow}" stop-opacity="0.95"/><stop offset="1" stop-color="${light.glow}" stop-opacity="0"/></radialGradient></defs>`,
    `<rect width="${String(width)}" height="${String(height)}" fill="url(#s-g)"/><rect width="${String(width)}" height="${String(height)}" fill="url(#s-l)"/>`,
    `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(5)})">${lockup.body}</g>`,
  ].join("");
  const side = 330;
  const face = await sharp(at("site/src/plush/mascot-large.webp"))
    .resize(side, side)
    .png()
    .toBuffer();
  return sharp(Buffer.from(svg(width, height, body)))
    .composite([
      {
        input: face,
        left: width - side - 84,
        top: Math.round((height - side) / 2),
      },
    ])
    .png()
    .toBuffer();
}

/** An ICO holding PNGs (every browser since 2010 reads them), one per size. */
async function icoOf(sizes: readonly number[]) {
  const pictures = await Promise.all(
    sizes.map((size) =>
      sharp(Buffer.from(tile(size, 0.8, "light", size * 0.22)))
        .png()
        .toBuffer()
    )
  );
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(pictures[index]?.length ?? 0, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += pictures[index]?.length ?? 0;
  });
  return Buffer.concat([header, ...pictures]);
}

async function png(source: string, density = 72) {
  return sharp(Buffer.from(source), { density })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

const written = new Map<string, Buffer>();
function write(path: string, bytes: Buffer) {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), bytes);
  written.set(path, bytes);
}

// The browser tab and the home screen.
write("app/icon.svg", Buffer.from(faviconSvg()));
write("app/favicon.ico", await icoOf([16, 32, 48]));
// The home screen's icon carries the mascot (LND2); the tab's stays the drawn mark.
write("app/apple-icon.png", await mascotTile(180, 0.62));
// The kit: the mark and the name, as drawings and as pictures on light and on dark.
write("public/brand/mark-dark.svg", Buffer.from(markSvgFor("dark")));
write("public/brand/lockup.svg", Buffer.from(lockupSvg("light")));
write("public/brand/lockup-dark.svg", Buffer.from(lockupSvg("dark")));
write("public/brand/mark.png", await png(bare(1024, "light")));
write("public/brand/mark-dark.png", await png(bare(1024, "dark")));
write("public/brand/mark-on-light.png", await png(tile(1024, 0.5, "light")));
write("public/brand/mark-on-dark.png", await png(tile(1024, 0.5, "dark")));
write(
  "public/brand/lockup-on-light.png",
  await png(lockupOnGround(2400, "light"))
);
write(
  "public/brand/lockup-on-dark.png",
  await png(lockupOnGround(2400, "dark"))
);
// A web manifest's icons: two for any use and one whose mark sits inside the maskable safe circle.
write("public/brand/icon-192.png", await mascotTile(192, 0.64));
write("public/brand/icon-512.png", await mascotTile(512, 0.64));
write("public/brand/icon-maskable-512.png", await mascotTile(512, 0.5));
// Telegram's and other channels' avatar: 640 square, the mark well inside the circle they crop to.
write("public/brand/avatar.png", await png(tile(640, 0.5)));
// The mascot as the bot's chat picture (LND3), 512 square and well inside the circle a chat crops
// to. Made here and set nowhere: the founders choose whether the bot wears it.
write(
  "public/brand/avatar-mascot.jpg",
  await sharp(await mascotTile(512, 0.6))
    .jpeg({ quality: 88, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer()
);
// The mascot where a page of the app is quiet (LND3): a kept place on the waitlist, a page with
// nothing in it yet (`web/components/world/mascot.tsx`), as `pnpm site:render` took them.
for (const pose of ["rest", "wait"]) {
  write(
    `public/brand/mascot-${pose}.webp`,
    readFileSync(at(`site/src/plush/mascot-${pose}.webp`))
  );
}
// The fur dot the sign-up page settles when done (FCS24), as the landing page's own.
write("public/brand/dot.webp", readFileSync(at("site/src/plush/dot.webp")));
write(
  "public/brand/dot.webp.json",
  readFileSync(at("site/src/plush/dot.webp.json"))
);
// What a pasted link shows, as a JPEG so it stays well under the size chat apps fetch for a preview.
write(
  "public/brand/share.jpg",
  await sharp(await sharePicture())
    .jpeg({ quality: 88, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer()
);

function sha256(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

const record = {
  note: "Written by pnpm brand:render (scripts/render-brand.ts); do not edit. Every picture here is drawn by our own code from public/brand/mark.svg, core/brand/name-outline.ts (outlines of Hubot Sans, OFL 1.1) and, for the home-screen icons, avatar-mascot.jpg, share.jpg and dot.webp, the mascot's own stills, taken from the plush's renderer (site/src/plush/). Nothing is downloaded and nothing is AI-generated.",
  master: { path: masterPath, sha256: sha256(master) },
  // The mascot's pictures the icons, the avatar, share.jpg and dot.webp are made from, so new
  // stills fail the kit's test until this runs again.
  plush: Object.fromEntries(
    [
      "site/src/plush/mascot-large.webp",
      "site/src/plush/mascot-rest.webp",
      "site/src/plush/mascot-wait.webp",
      "site/src/plush/dot.webp",
    ].map((path) => [path, sha256(readFileSync(at(path)))])
  ),
  nameSha256: sha256(controlPlane.product.name),
  files: Object.fromEntries(
    [...written].map(([path, bytes]) => [path, sha256(bytes)])
  ),
};
write(
  "public/brand/brand.json",
  Buffer.from(`${JSON.stringify(record, null, 2)}\n`)
);
process.stdout.write(
  `brand: ${String(written.size)} files from ${relative(root, at(masterPath))}\n`
);
