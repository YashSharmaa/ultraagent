/**
 * A research answer's one link preview goes only where its picture adds something (decision DDD7,
 * the founders' rule of 2026-11-24): the founder's deep dive went with one very large logo. Read
 * from the picture's own size and pixels, never a site's name. The pictures are made up, as grids
 * of pixels: a mark on a plain ground, one filling its frame, a photo's noise, a chart.
 */
import { describe, expect, it } from "vitest";
import { looksLikeAMark } from "../../cards/palette";
import type { PixelSample } from "../../cards/palette";
import { previewPictureAdds } from "../link-preview";

const side = 32;

/** A sample drawn pixel by pixel. */
function drawn(
  colourAt: (x: number, y: number) => readonly number[]
): PixelSample {
  const rgba = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const [r = 0, g = 0, b = 0, a = 255] = colourAt(x, y);
      rgba.set([r, g, b, a], (y * side + x) * 4);
    }
  }
  return { width: side, height: side, rgba };
}

/** A round orange mark with a white letter-like bar, on white: a site's logo as its card. */
const logo = drawn((x, y) => {
  const inside = (x - 16) ** 2 + (y - 16) ** 2 < 64;
  if (!inside) return [255, 255, 255];
  return x >= 14 && x <= 17 ? [255, 255, 255] : [218, 85, 47];
});

/** The same mark on a dark ground, filling more of its frame. */
const darkLogo = drawn((x, y) =>
  (x - 16) ** 2 + (y - 16) ** 2 < 100 ? [40, 200, 120] : [12, 12, 14]
);

/** A see-through cut-out of a mark: the ground is no colour at all. */
const cutOut = drawn((x, y) =>
  (x - 16) ** 2 + (y - 16) ** 2 < 49 ? [30, 90, 220, 255] : [0, 0, 0, 0]
);

/** A photo's worth of colours, edge to edge, made up from a fixed sequence. */
const photo = drawn((x, y) => {
  const n = (x * 7919 + y * 104_729) % 251;
  return [(n * 37) % 256, (n * 91 + y * 5) % 256, (n * 53 + x * 3) % 256];
});

/** A product screenshot: a header bar, a sidebar and blocks of many colours, filling its frame. */
const screenshot = drawn((x, y) => {
  if (y < 4) return [30, 41, 59];
  if (x < 6) return [241, 245, 249];
  const n = (x * 31 + y * 17) % 97;
  return [(n * 13) % 256, (n * 29) % 256, (n * 7 + 80) % 256];
});

describe("a mark is told from content by its own pixels (DDD7)", () => {
  it("reads a logo on a plain ground, light, dark or see-through, as a mark", () => {
    expect(looksLikeAMark(logo)).toBe(true);
    expect(looksLikeAMark(darkLogo)).toBe(true);
    expect(looksLikeAMark(cutOut)).toBe(true);
  });

  it("reads a photo and a screenshot as content", () => {
    expect(looksLikeAMark(photo)).toBe(false);
    expect(looksLikeAMark(screenshot)).toBe(false);
  });
});

describe("a research answer's preview goes only where its picture adds something (DDD7)", () => {
  it("shows a page's content picture, and a page with none as its words alone", () => {
    expect(
      previewPictureAdds({ width: 1200, height: 630, sample: photo })
    ).toBe(true);
    expect(previewPictureAdds("none")).toBe(true);
  });

  it("shows no logo, no icon, and nothing it could not read and measure", () => {
    expect(previewPictureAdds({ width: 1200, height: 630, sample: logo })).toBe(
      false
    );
    expect(previewPictureAdds({ width: 120, height: 120, sample: photo })).toBe(
      false
    );
    expect(previewPictureAdds({ width: 1200, height: 630 })).toBe(false);
    expect(previewPictureAdds("unread")).toBe(false);
  });
});
