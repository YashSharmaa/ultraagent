/**
 * The design lint (field round 1, B3; decisions DLT1 to DLT12): hard checks over what a made file
 * really holds, read back by a parser that had no part in writing it, so a file that cannot be read
 * as asked is never sent. A hard finding blocks the send; an advisory one is only said.
 *
 * Hard: contrast, type floors and bullets per slide; text that overflows its box or the slide, and
 * boxes that collide, judged from the boxes we placed; leftover placeholder words and skipped
 * heading levels; and three tells of a template, side stripes, accent bars under a title and
 * kicker labels above it. Advisory, never blocking on their own (our fail-closed rule: a word list
 * only pre-filters): copy tells such as em-dash saturation, buzzwords and the "Not X. Y." turn, and
 * table widths given as a percentage.
 *
 * The overflow and collision estimates follow the published approach of AeSlides
 * (arXiv 2604.22840): estimate each paragraph's wrapped lines from its characters'
 * widths and the box's inner width, add line heights and spacing, and compare with the box; then
 * test the rectangles text really occupies for intersection. That repository has no licence, so
 * this is our own code from the paper's description, with our own constants. Pure.
 */
import { z } from "zod";
import { contrast, contrastFloor, normalHex } from "./color";
import type {
  LaidBox,
  LaidParagraph,
  LaidRun,
  LaidSlide,
} from "../ports/design-layout";
import type { DesignLayout } from "../ports/design-layout";
import { densityRules, lookOf } from "../ports/document";
import type { DocumentReadBack, DocumentSpec } from "../ports/document";

// The floors ----------------------------------------------------------------------------------

/** The thresholds, set in `config/settings.ts` (`designLint`) and checked against this by its test. */
export const designLintSettingsSchema = z.strictObject({
  maxBulletsPerSlide: z.number().int().min(1),
  slideFloorPt: z.strictObject({
    title: z.number().positive(),
    body: z.number().positive(),
    caption: z.number().positive(),
  }),
  docFloorPt: z.number().positive(),
  /** How much past its box an estimate may run before it counts, as a share of the box. */
  overflowSlack: z.number().min(0).max(0.5),
  /** How much of the smaller of two boxes may be covered before it is a collision. */
  overlapShare: z.number().min(0).max(1),
  /** Em dashes per hundred words past which the copy reads as machine-made (advisory). */
  emDashesPer100Words: z.number().positive(),
});
export type DesignLintSettings = z.infer<typeof designLintSettingsSchema>;

// Findings ------------------------------------------------------------------------------------

const designFindingCodes = [
  "contrast",
  "type_floor",
  "too_many_bullets",
  "overflow",
  "off_slide",
  "overlap",
  "placeholder",
  "heading_skip",
  "side_stripe",
  "accent_bar",
  "kicker",
  "invented_number",
  // Advisory from here.
  "copy_em_dashes",
  "copy_buzzwords",
  "copy_not_x_y",
  "percent_width",
  "number_unchecked",
] as const;
export type DesignFindingCode = (typeof designFindingCodes)[number];

const advisoryCodes: ReadonlySet<DesignFindingCode> = new Set([
  "copy_em_dashes",
  "copy_buzzwords",
  "copy_not_x_y",
  "percent_width",
  "number_unchecked",
]);

export interface DesignFinding {
  readonly code: DesignFindingCode;
  readonly severity: "hard" | "advisory";
  /** Where, as a person would say it: "slide 3", "sheet Budget, B4", "the document". */
  readonly where: string;
  /** What to change, in a line a model can act on. */
  readonly detail: string;
}

export function finding(
  code: DesignFindingCode,
  where: string,
  detail: string
): DesignFinding {
  return {
    code,
    severity: advisoryCodes.has(code) ? "advisory" : "hard",
    where,
    detail,
  };
}

// Text measures -------------------------------------------------------------------------------

/** A glyph's advance as a share of the font size, close enough for a sans at text sizes. */
function advance(char: string) {
  if (/[ᄀ-ᇿ⺀-鿿가-힯豈-﫿＀-￯]/u.test(char)) {
    return 1;
  }
  if (char === " ") return 0.28;
  if (/[il.,:;'!|]/u.test(char)) return 0.28;
  if (/[mwMW]/u.test(char)) return 0.82;
  if (/\p{Lu}/u.test(char)) return 0.64;
  if (/\p{N}/u.test(char)) return 0.56;
  return 0.52;
}

function widthOf(text: string, sizePt: number, bold: boolean) {
  let em = 0;
  for (const char of text) em += advance(char);
  return em * sizePt * (bold ? 1.06 : 1);
}

/** Greedy word wrap: how many lines a paragraph takes in this width. */
function linesOf(
  text: string,
  sizePt: number,
  innerWidth: number,
  bold = false
) {
  if (innerWidth <= 0) return Number.POSITIVE_INFINITY;
  let lines = 0;
  for (const hard of text.split("\n")) {
    lines += 1;
    let used = 0;
    for (const word of hard.split(/\s+/u).filter(Boolean)) {
      const wide = widthOf(word, sizePt, bold);
      const space = used === 0 ? 0 : widthOf(" ", sizePt, bold);
      if (used + space + wide <= innerWidth) {
        used += space + wide;
        continue;
      }
      if (used > 0) lines += 1;
      // A word longer than the line breaks where it must.
      lines += Math.max(0, Math.ceil(wide / innerWidth) - 1);
      used = wide > innerWidth ? wide % innerWidth : wide;
    }
  }
  return lines;
}

const defaultInsets: readonly [number, number, number, number] = [
  7.2, 3.6, 7.2, 3.6,
];
/** How far a bullet's words sit in from the box's edge. */
const bulletIndentPt = 22;
/** A paragraph whose size the file does not say is drawn at 18 pt. */
const unsaidSizePt = 18;

/** The height a box's words need, in points, by the estimate above. */
function heightNeeded(box: LaidBox) {
  const [left, top, right, bottom] = box.insets ?? defaultInsets;
  let height = top + bottom;
  for (const [at, paragraph] of box.paragraphs.entries()) {
    const size = paragraph.sizePt ?? unsaidSizePt;
    const width =
      box.w - left - right - (paragraph.bullet ? bulletIndentPt : 0);
    const lines = linesOf(paragraph.text, size, width, paragraph.bold === true);
    height += lines * size * 1.2 * (paragraph.lineSpacing ?? 1);
    if (at > 0) height += paragraph.spaceBeforePt ?? 0;
    if (at < box.paragraphs.length - 1) height += paragraph.spaceAfterPt ?? 0;
  }
  return height;
}

function wordsOf(box: LaidBox) {
  return box.paragraphs
    .map((paragraph) => paragraph.text)
    .join(" ")
    .trim();
}

const hasWords = (box: LaidBox) => wordsOf(box) !== "";

/** The rectangle a box's content really covers: words take only the height they need. */
function occupied(box: LaidBox) {
  if (box.kind !== "text" && box.kind !== "shape") return box;
  if (!hasWords(box)) return box;
  const need = Math.min(box.h, heightNeeded(box));
  const y =
    box.anchor === "middle"
      ? box.y + (box.h - need) / 2
      : box.anchor === "bottom"
        ? box.y + box.h - need
        : box.y;
  return { ...box, y, h: need };
}

function intersection(
  a: Pick<LaidBox, "x" | "y" | "w" | "h">,
  b: Pick<LaidBox, "x" | "y" | "w" | "h">
) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function contains(
  outer: Pick<LaidBox, "x" | "y" | "w" | "h">,
  inner: Pick<LaidBox, "x" | "y" | "w" | "h">
) {
  const slack = 1;
  return (
    inner.x >= outer.x - slack &&
    inner.y >= outer.y - slack &&
    inner.x + inner.w <= outer.x + outer.w + slack &&
    inner.y + inner.h <= outer.y + outer.h + slack
  );
}

function isLarge(paragraph: LaidParagraph) {
  const size = paragraph.sizePt ?? unsaidSizePt;
  return size >= 18 || (paragraph.bold === true && size >= 14);
}

function cut(text: string, most = 40) {
  const flat = text.replaceAll(/\s+/gu, " ").trim();
  return flat.length <= most ? flat : `${flat.slice(0, most - 1)}…`;
}

// Words ---------------------------------------------------------------------------------------

const placeholderPatterns: readonly {
  readonly pattern: RegExp;
  readonly what: string;
}[] = [
  { pattern: /\blorem\b|\bipsum\b|\bdolor sit amet\b/iu, what: "lorem ipsum" },
  {
    pattern:
      /\[(?:insert|add|your|placeholder|todo|name|company|date)\b[^\]]{0,40}\]/iu,
    what: "a bracketed placeholder",
  },
  { pattern: /\{\{[^}]{0,40}\}\}/u, what: "a {{template}} field" },
  {
    pattern: /\bclick to (?:add|edit) (?:title|text|subtitle)\b/iu,
    what: '"Click to add" text',
  },
  {
    pattern: /\byour (?:title|text|name|company|logo|headline) here\b/iu,
    what: '"your text here"',
  },
  { pattern: /\bTODO\b|\bFIXME\b/u, what: "a TODO" },
  {
    pattern: /\bX{2,}%|\$X[X,.]{2,}|\bX{3,}\b/u,
    what: "an XX placeholder figure",
  },
  {
    pattern: /\bplaceholder (?:text|image|title)\b/iu,
    what: "placeholder text",
  },
];

function placeholdersIn(text: string) {
  return placeholderPatterns
    .filter(({ pattern }) => pattern.test(text))
    .map(({ what }) => what);
}

/**
 * Words a reader recognises as machine-made. Adapted in our own list from the tells Impeccable
 * names (Apache-2.0) and the pptx skill's avoid list; advisory only.
 */
const buzzwords = [
  "leverage",
  "synergy",
  "synergies",
  "seamless",
  "seamlessly",
  "cutting-edge",
  "game-changer",
  "game-changing",
  "unlock",
  "elevate",
  "delve",
  "empower",
  "revolutionize",
  "revolutionise",
  "streamline",
  "robust",
  "holistic",
  "paradigm",
  "best-in-class",
  "world-class",
  "next-generation",
  "transformative",
  "fast-paced world",
  "in today's",
  "tapestry",
] as const;

export function copyTells(
  text: string,
  where: string,
  settings: DesignLintSettings
): DesignFinding[] {
  const found: DesignFinding[] = [];
  const words = text.split(/\s+/u).filter(Boolean).length;
  const dashes = (text.match(/—|\s--\s/gu) ?? []).length;
  if (
    dashes >= 3 &&
    (dashes / Math.max(words, 1)) * 100 > settings.emDashesPer100Words
  ) {
    found.push(
      finding(
        "copy_em_dashes",
        where,
        `${String(dashes)} em dashes in ${String(words)} words reads machine-made; use commas, colons or full stops.`
      )
    );
  }
  const lower = text.toLowerCase();
  const hits = buzzwords.filter((word) =>
    new RegExp(`(?<![\\p{L}-])${word}(?![\\p{L}-])`, "u").test(lower)
  );
  if (hits.length >= 2) {
    found.push(
      finding(
        "copy_buzzwords",
        where,
        `Plain words instead of ${hits.slice(0, 4).join(", ")}.`
      )
    );
  }
  if (
    /\b(?:not|isn['’]t|aren['’]t|wasn['’]t)\b[^.!?\n]{1,60}[.!?]\s+(?:it['’]s|it is|this is|that['’]s|we['’]re|they['’]re|you['’]re)\b/iu.test(
      text
    ) ||
    /\bnot just\b[^.!?\n]{1,60}[.!?;,]\s*(?:it['’]s|it is|but)\b/iu.test(text)
  ) {
    found.push(
      finding(
        "copy_not_x_y",
        where,
        'The "Not X. It\'s Y." turn reads as a template; say the point once.'
      )
    );
  }
  return found;
}

// Slides --------------------------------------------------------------------------------------

/** The box that reads as the slide's title: its title placeholder, or the largest words up top. */
function titleOf(slide: LaidSlide) {
  const named = slide.boxes.find(
    (box) => box.placeholder === "title" || box.placeholder === "ctrTitle"
  );
  if (named && hasWords(named)) return named;
  const candidates = slide.boxes.filter(
    (box) => hasWords(box) && box.y < slide.height * 0.45
  );
  let best: LaidBox | undefined;
  let bestSize = 0;
  for (const box of candidates) {
    const size = Math.max(...box.paragraphs.map((p) => p.sizePt ?? 0));
    if (size > bestSize) {
      best = box;
      bestSize = size;
    }
  }
  return bestSize >= 20 ? best : undefined;
}

function groundUnder(slide: LaidSlide, box: LaidBox) {
  if (box.fill) return box.fill;
  const centre = { x: box.x + box.w / 2, y: box.y + box.h / 2, w: 0.1, h: 0.1 };
  const index = slide.boxes.indexOf(box);
  for (let at = index - 1; at >= 0; at -= 1) {
    const under = slide.boxes[at];
    if (!under) continue;
    if (under.kind === "picture" && contains(under, centre)) return undefined;
    if (under.fill && contains(under, centre)) return under.fill;
  }
  return slide.background;
}

function isBare(box: LaidBox) {
  return !hasWords(box) && (box.kind === "shape" || box.kind === "line");
}

function lintSlide(
  slide: LaidSlide,
  settings: DesignLintSettings,
  bulletsPerSlide: number
) {
  const where = `slide ${String(slide.number)}`;
  const found: DesignFinding[] = [];
  const floors = settings.slideFloorPt;
  const title = titleOf(slide);
  let bullets = 0;

  for (const box of slide.boxes) {
    // Off the slide.
    const slack = 2;
    if (
      box.x < -slack ||
      box.y < -slack ||
      box.x + box.w > slide.width + slack ||
      box.y + box.h > slide.height + slack
    ) {
      found.push(
        finding(
          "off_slide",
          where,
          `${hasWords(box) ? `"${cut(wordsOf(box))}"` : `A ${box.kind}`} runs past the slide's edge; move it inside.`
        )
      );
    }
    if (!hasWords(box)) continue;
    // Words that overflow the box.
    if (!box.growsToFit && box.kind !== "table") {
      const need = heightNeeded(box);
      if (need > box.h * (1 + settings.overflowSlack) + 2) {
        found.push(
          finding(
            "overflow",
            where,
            `"${cut(wordsOf(box))}" needs about ${String(Math.round(need))} pt in a ${String(Math.round(box.h))} pt box; cut words or split the slide.`
          )
        );
      } else if (box.y + Math.min(need, box.h) > slide.height + slack) {
        found.push(
          finding(
            "off_slide",
            where,
            `"${cut(wordsOf(box))}" runs off the bottom of the slide.`
          )
        );
      }
    }
    const ground = groundUnder(slide, box);
    const isTitle = box === title;
    const many = box.paragraphs.filter((p) => p.text.trim() !== "").length;
    for (const paragraph of box.paragraphs) {
      if (paragraph.text.trim() === "") continue;
      if (paragraph.bullet) bullets += 1;
      // Contrast.
      const ink =
        paragraph.color === undefined ? undefined : normalHex(paragraph.color);
      const under = ground === undefined ? undefined : normalHex(ground);
      if (ink && under) {
        const ratio = contrast(ink, under);
        const floor = isLarge(paragraph)
          ? contrastFloor.large
          : contrastFloor.body;
        if (ratio < floor) {
          found.push(
            finding(
              "contrast",
              where,
              `"${cut(paragraph.text)}" is ${ratio.toFixed(1)}:1 on its ground, under ${String(floor)}:1; darken the words or lighten what is behind.`
            )
          );
        }
      }
      // Type floors.
      if (paragraph.sizePt !== undefined) {
        const role = isTitle
          ? "title"
          : paragraph.bullet || many >= 2 || paragraph.text.length > 90
            ? "body"
            : "caption";
        const floor = floors[role];
        if (paragraph.sizePt < floor) {
          found.push(
            finding(
              "type_floor",
              where,
              `${role === "title" ? "The title" : role === "body" ? "Body text" : "A caption"} is ${String(paragraph.sizePt)} pt, under ${String(floor)} pt; split the slide rather than shrink it.`
            )
          );
        }
      }
    }
  }

  if (bullets > bulletsPerSlide) {
    found.push(
      finding(
        "too_many_bullets",
        where,
        `${String(bullets)} bullets, over ${String(bulletsPerSlide)}; split it into two slides or keep the strongest.`
      )
    );
  }

  // Collisions between the rectangles content really covers.
  const content = slide.boxes.filter(
    (box) =>
      (hasWords(box) && box.kind !== "picture") ||
      box.kind === "chart" ||
      box.kind === "table"
  );
  for (let a = 0; a < content.length; a += 1) {
    for (let b = a + 1; b < content.length; b += 1) {
      const first = content[a];
      const second = content[b];
      if (!first || !second) continue;
      const one = occupied(first);
      const two = occupied(second);
      const covered = intersection(one, two);
      const smaller = Math.min(one.w * one.h, two.w * two.h);
      if (smaller > 0 && covered / smaller > settings.overlapShare) {
        const named = (box: LaidBox) =>
          hasWords(box) ? `"${cut(wordsOf(box), 30)}"` : `the ${box.kind}`;
        found.push(
          finding(
            "overlap",
            where,
            `${named(first)} and ${named(second)} overlap; give each its own space.`
          )
        );
      }
    }
  }

  // Template tells: a side stripe, an accent bar under the title, a kicker above it.
  for (const box of slide.boxes) {
    if (!isBare(box)) continue;
    const solid = box.fill !== undefined || box.kind === "line";
    if (!solid) continue;
    const tall = box.h >= 28 && box.h >= box.w * 4 && box.w <= 9;
    if (tall) {
      const besideWords = slide.boxes.some(
        (other) =>
          other !== box &&
          (hasWords(other) || other.fill !== undefined) &&
          Math.abs(other.x - (box.x + box.w)) <= 22 &&
          intersection({ ...box, w: box.w + 22 }, other) > 0
      );
      if (besideWords || box.x <= 14) {
        found.push(
          finding(
            "side_stripe",
            where,
            "A coloured stripe down the side of a block reads as a template; take it out."
          )
        );
        continue;
      }
    }
    const flat =
      box.h <= 6 &&
      box.w >= Math.max(box.h * 5, 18) &&
      box.w <= slide.width * 0.5;
    if (flat && title) {
      const below = box.y - (title.y + Math.min(title.h, heightNeeded(title)));
      const near = below >= -4 && below <= 40;
      const under = box.x <= title.x + title.w && box.x + box.w >= title.x;
      if (near && under) {
        found.push(
          finding(
            "accent_bar",
            where,
            "An accent line under the title reads as a template; let the title stand alone."
          )
        );
      }
    }
  }
  if (title) {
    const titleSize = Math.max(
      ...title.paragraphs.map((p) => p.sizePt ?? unsaidSizePt)
    );
    for (const box of slide.boxes) {
      if (box === title || !hasWords(box)) continue;
      const lines = box.paragraphs.filter((p) => p.text.trim() !== "");
      if (lines.length !== 1) continue;
      const [line] = lines;
      if (!line) continue;
      const words = line.text.trim().split(/\s+/u).length;
      const letters = line.text.replaceAll(/[^\p{L}]/gu, "");
      const caps = letters.length >= 3 && letters === letters.toUpperCase();
      const small = (line.sizePt ?? unsaidSizePt) <= titleSize * 0.6;
      const above =
        box.y + box.h <= title.y + 6 && title.y - (box.y + box.h) <= 40;
      if (above && small && words <= 5 && (caps || line.spaced === true)) {
        found.push(
          finding(
            "kicker",
            where,
            `"${cut(line.text)}" is a kicker label above the title; fold it into the title or drop it.`
          )
        );
      }
    }
  }
  return found;
}

// Documents and sheets ------------------------------------------------------------------------

/** Heading levels that skip a step down: an h2 followed by an h4. A title (0) counts as 1. */
export function headingSkips(levels: readonly number[]) {
  const skips: { readonly from: number; readonly to: number }[] = [];
  let previous = 1;
  for (const level of levels) {
    if (level === 0) continue;
    if (level > previous + 1) skips.push({ from: previous, to: level });
    previous = level;
  }
  return skips;
}

function lintRuns(
  runs: readonly (LaidRun & { readonly where?: string })[],
  fallbackWhere: string,
  floorPt: number | undefined
) {
  const found: DesignFinding[] = [];
  const seen = new Set<string>();
  for (const run of runs) {
    if (run.text.trim() === "") continue;
    const where = run.where ?? fallbackWhere;
    const ink = run.color === undefined ? undefined : normalHex(run.color);
    const ground = normalHex(run.ground ?? "FFFFFF");
    if (ink && ground) {
      const ratio = contrast(ink, ground);
      const size = run.sizePt ?? 11;
      const floor =
        size >= 18 || (run.bold === true && size >= 14)
          ? contrastFloor.large
          : contrastFloor.body;
      const key = `contrast:${ink}:${ground}`;
      if (ratio < floor && !seen.has(key)) {
        seen.add(key);
        found.push(
          finding(
            "contrast",
            where,
            `"${cut(run.text)}" is ${ratio.toFixed(1)}:1 on its ground, under ${String(floor)}:1; darken the words or lighten what is behind.`
          )
        );
      }
    }
    if (
      floorPt !== undefined &&
      run.sizePt !== undefined &&
      run.sizePt < floorPt
    ) {
      const key = `size:${String(run.sizePt)}`;
      if (!seen.has(key)) {
        seen.add(key);
        found.push(
          finding(
            "type_floor",
            where,
            `Text at ${String(run.sizePt)} pt is under ${String(floorPt)} pt; make it larger.`
          )
        );
      }
    }
  }
  return found;
}

// The whole file ------------------------------------------------------------------------------

export interface DesignLintInput {
  /** Every word in it, in reading order, as read back. */
  readonly text: string;
  readonly layout?: DesignLayout | undefined;
  /** Heading levels the spec asked for, for a format whose reading has none (a PDF). */
  readonly specHeadings?: readonly number[] | undefined;
  /**
   * The points a slide may hold at the density the file was asked for (THM4), when it says: a
   * dense pre-read holds 8, which the renderer draws as asked, so the lint holds it to the same
   * number and never blocks what our own renderer made right (FDY2). Without it, the setting's.
   */
  readonly bulletsPerSlide?: number | undefined;
}

export function lintDesign(
  input: DesignLintInput,
  settings: DesignLintSettings
): DesignFinding[] {
  const found: DesignFinding[] = [];
  const layout = input.layout;
  // Leftover placeholders, wherever they are.
  const slides = layout?.format === "pptx" ? layout.slides : undefined;
  if (slides) {
    for (const slide of slides) {
      const words = slide.boxes.map(wordsOf).join("\n");
      for (const what of placeholdersIn(words)) {
        found.push(
          finding(
            "placeholder",
            `slide ${String(slide.number)}`,
            `Leftover ${what}; write the real words or take it out.`
          )
        );
      }
    }
  } else {
    for (const what of placeholdersIn(input.text)) {
      found.push(
        finding(
          "placeholder",
          "the file",
          `Leftover ${what}; write the real words or take it out.`
        )
      );
    }
  }
  if (layout?.format === "pptx") {
    const most = input.bulletsPerSlide ?? settings.maxBulletsPerSlide;
    for (const slide of layout.slides)
      found.push(...lintSlide(slide, settings, most));
  }
  const headings =
    layout?.format === "docx" ? layout.headings : input.specHeadings;
  for (const skip of headingSkips(headings ?? [])) {
    found.push(
      finding(
        "heading_skip",
        "the document",
        `A level ${String(skip.from)} heading is followed by a level ${String(skip.to)}; use level ${String(skip.from + 1)}.`
      )
    );
  }
  if (layout?.format === "docx") {
    found.push(...lintRuns(layout.runs, "the document", settings.docFloorPt));
    if (layout.leftRules > 0) {
      found.push(
        finding(
          "side_stripe",
          "the document",
          `${String(layout.leftRules)} paragraphs have a coloured rule down their left side; take it out.`
        )
      );
    }
    if (layout.percentWidths > 0) {
      found.push(
        finding(
          "percent_width",
          "the document",
          "Table widths are a percentage, which Google Docs draws wrong; give them in DXA."
        )
      );
    }
  }
  if (layout?.format === "xlsx") {
    found.push(...lintRuns(layout.cells, "the sheet", undefined));
  }
  found.push(...copyTells(input.text, "the file", settings));
  return found;
}

export function hardFindings(found: readonly DesignFinding[]) {
  return found.filter((item) => item.severity === "hard");
}

/**
 * The lint over a file we made, read back: the spec's heading levels where the reading has none
 * (a PDF), and the density's own count of points a slide (FDY2). What `make_document` runs.
 */
export function lintMadeFile(
  spec: DocumentSpec,
  back: Pick<DocumentReadBack, "text" | "layout">,
  settings: DesignLintSettings
): DesignFinding[] {
  return lintDesign(
    {
      text: back.text,
      layout: back.layout,
      specHeadings:
        spec.format === "pdf"
          ? spec.blocks.flatMap((block) =>
              block.type === "heading" ? [block.level] : []
            )
          : undefined,
      bulletsPerSlide:
        spec.format === "pptx"
          ? densityRules[lookOf(spec).density].bulletsPerSlide
          : undefined,
    },
    settings
  );
}
