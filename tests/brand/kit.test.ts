/**
 * The brand kit (face round, FCS40 to FCS45): every picture of the mark is made by
 * `pnpm brand:render` from the one master drawing, so none can drift. A new drawing, a rename or a
 * picture edited by hand fails here until the script runs again; the pages that show the mark
 * (the landing page, the app's pages, the sign-up page, the server's short pages) all ask for the
 * same icons from our own origin; and each picture is the size the place that shows it needs.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { landingSite } from "@config/settings";
import { iconLinks, markDrawing, worldShortPage } from "@core/brand/page";

const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
const master = readFileSync("public/brand/mark.svg", "utf8");
const record = z
  .object({
    master: z.object({ path: z.string(), sha256: z.string() }),
    plush: z.record(z.string(), z.string()),
    nameSha256: z.string(),
    files: z.record(z.string(), z.string()),
  })
  .parse(JSON.parse(readFileSync("public/brand/brand.json", "utf8")));

describe("the brand kit", () => {
  it("is drawn from today's master and today's name", () => {
    expect(record.master.sha256).toBe(sha256(master));
    expect(record.nameSha256).toBe(sha256(controlPlane.product.name));
    expect(master).toContain(`d="${markDrawing.stroke}"`);
    expect(master).toContain(
      `stroke-width="${String(markDrawing.strokeWidth)}"`
    );
    expect(master).toContain(
      `cx="${String(markDrawing.dot.cx)}" cy="${String(markDrawing.dot.cy)}" r="${String(markDrawing.dot.r)}"`
    );
  });

  it("is made from today's mascot stills", () => {
    // The home-screen icons, the chat avatar, the share picture, the app's quiet-place mascots and
    // the fur dot come from the mascot's stills (LND2, LND3); new stills (pnpm site:render) mean
    // pnpm brand:render runs again.
    expect(Object.keys(record.plush).toSorted()).toEqual([
      "site/src/plush/dot.webp",
      "site/src/plush/mascot-large.webp",
      "site/src/plush/mascot-rest.webp",
      "site/src/plush/mascot-wait.webp",
    ]);
    const onDisk = Object.fromEntries(
      Object.keys(record.plush).map((path) => [
        path,
        sha256(readFileSync(path)),
      ])
    );
    expect(onDisk).toEqual(record.plush);
  });

  it("holds every picture exactly as the script made it", () => {
    const files = Object.keys(record.files);
    expect(files).toEqual(
      expect.arrayContaining([
        "app/icon.svg",
        "app/favicon.ico",
        "app/apple-icon.png",
        "public/brand/avatar.png",
        "public/brand/avatar-mascot.jpg",
        "public/brand/share.jpg",
        "public/brand/icon-maskable-512.png",
        "public/brand/lockup.svg",
      ])
    );
    const onDisk = Object.fromEntries(
      files.map((file) => [file, sha256(readFileSync(file))])
    );
    expect(onDisk).toEqual(record.files);
  });

  it("makes each picture the size the place that shows it needs", async () => {
    const sizes = {
      "app/apple-icon.png": [180, 180],
      "public/brand/avatar.png": [640, 640],
      "public/brand/avatar-mascot.jpg": [512, 512],
      "public/brand/share.jpg": [1200, 630],
      "public/brand/icon-192.png": [192, 192],
      "public/brand/icon-512.png": [512, 512],
      "public/brand/icon-maskable-512.png": [512, 512],
    };
    const measured = await Promise.all(
      Object.keys(sizes).map(async (file) => {
        const meta = await sharp(file).metadata();
        return [file, [meta.width, meta.height]] as const;
      })
    );
    expect(Object.fromEntries(measured)).toEqual(sizes);
    // A link preview is fetched by a chat app's server, which gives up on large pictures.
    expect(readFileSync("public/brand/share.jpg").length).toBeLessThan(
      300 * 1024
    );
    // The mascot as a chat's profile picture, made and set nowhere (LND3): under 100 KB.
    expect(readFileSync("public/brand/avatar-mascot.jpg").length).toBeLessThan(
      100 * 1024
    );
    const ico = readFileSync("app/favicon.ico");
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(3);
  });

  it("keeps each of the mascot's stills small, with how it was made beside it (LND2)", () => {
    for (const still of [
      "mascot-face",
      "mascot-rest",
      "mascot-wait",
      "mascot-lost",
    ]) {
      const file = `site/src/plush/${still}.webp`;
      expect({ file, small: readFileSync(file).length < 30 * 1024 }).toEqual({
        file,
        small: true,
      });
      expect(readFileSync(`${file}.json`, "utf8")).toMatch(/Not AI-generated/u);
    }
    expect(readFileSync("site/src/plush/provenance.json", "utf8")).toContain(
      "site/src/plush/studio.ts"
    );
  });

  it("is what every page asks for, from our own origin", () => {
    const landing = readFileSync("site/src/index.html", "utf8");
    for (const link of [
      'href="/favicon.ico"',
      'href="/icon.svg"',
      'href="/apple-touch-icon.png"',
      'href="/manifest.webmanifest"',
      'property="og:image" content="{{shareUrl}}"',
    ]) {
      expect(landing).toContain(link);
    }
    // The page's policy is filled by the build from the one list the `_headers` file is written
    // from too (SEO2), so the manifest is allowed from our own origin there.
    expect(landing).toContain('content="{{metaCsp}}"');
    expect(landingSite.contentSecurityPolicy).toContain("manifest-src 'self'");
    expect(iconLinks).not.toMatch(/(?:src|href)="(?:https?:)?\/\//u);
    expect(
      worldShortPage({
        title: "t",
        heading: "h",
        body: "<p>b</p>",
        productName: controlPlane.product.name,
      })
    ).toContain(iconLinks);
  });
});
