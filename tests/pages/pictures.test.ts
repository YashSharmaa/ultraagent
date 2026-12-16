/**
 * A page's pictures on real Chromium (wave 6, 6E; decision PR2), through the same renderer that
 * draws every card of ours (`createCardRenderer`: offline, scripts off, `data:` only). What makes a
 * cut at a block's edge possible is checked here: each piece drawn alone is exactly as tall as it
 * is inside a picture of several, so heights measured one by one add up to the picture's own. And
 * the page's card is exactly 1200 x 630. The pictures are left in the system's temporary folder
 * for a person to look at.
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createCardRenderer } from "@adapters/browser/local-chromium/cards";
import { pageCardHtml, pageCardSize } from "@core/pages/card";
import {
  pagePictureUnits,
  pageUnitsHtml,
  pictureTopPx,
} from "@core/pages/render";
import { pageCopy, samplePage, tinyPng } from "@tests/fixtures/pages/sample";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("a page's pictures on real Chromium");
const renderer = createCardRenderer(chromiumPath, "local-chromium");
const width = 390;

afterAll(async () => {
  await renderer.close();
});

async function heightOf(html: string, maxHeight = 4000) {
  const drawn = await renderer.render(
    { html, width, maxHeight, scale: 1, maxMs: 8000 },
    AbortSignal.timeout(15_000)
  );
  return { height: drawn.height, bytes: drawn.bytes };
}

describe.skipIf(chromiumPath === undefined)("a page's pictures (PR2)", () => {
  it("draws each piece alone at exactly its height inside a picture of several", async () => {
    const units = pagePictureUnits(samplePage(), pageCopy).slice(0, 6);
    // Three at a time, under the renderer's own four.
    const alone = [
      ...(await Promise.all(
        units
          .slice(0, 3)
          .map((unit) => heightOf(pageUnitsHtml([unit], { after: false })))
      )),
      ...(await Promise.all(
        units
          .slice(3)
          .map((unit) => heightOf(pageUnitsHtml([unit], { after: false })))
      )),
    ].map(({ height }) => height);
    const together = await heightOf(pageUnitsHtml(units, { after: false }));
    const after = await heightOf(pageUnitsHtml(units, { after: true }));
    writeFileSync(join(tmpdir(), "page-pieces.png"), together.bytes);
    const sum = alone.reduce((total, height) => total + height, 0);
    expect(Math.abs(together.height - sum)).toBeLessThanOrEqual(units.length);
    expect(Math.abs(after.height - (sum + pictureTopPx))).toBeLessThanOrEqual(
      units.length
    );
    for (const height of alone) expect(height).toBeGreaterThan(10);
  }, 60_000);

  it("draws the page's card at exactly 1200 x 630", async () => {
    const drawn = await renderer.render(
      {
        html: pageCardHtml(
          samplePage(),
          { kind: "Comparison", checked: "Checked Nov 9, 2026" },
          { name: "Zephyr", line: "Made by Zephyr, an AI agent" },
          { uri: tinyPng }
        ),
        width: pageCardSize.width,
        maxHeight: pageCardSize.height,
        scale: pageCardSize.scale,
        maxMs: 8000,
      },
      AbortSignal.timeout(15_000)
    );
    writeFileSync(join(tmpdir(), "page-card.png"), drawn.bytes);
    expect(drawn.width).toBe(1200);
    expect(drawn.height).toBe(630);
  }, 30_000);
});
