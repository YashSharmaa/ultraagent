/**
 * Slides, written with pptxgenjs as a structured deck (field round 1, decisions THM7 to THM9):
 * one theme, a slide layout per frame with named placeholders, the footer and slide number on the
 * layout, and the theme's twelve colours written into ppt/theme/theme1.xml after the deck is
 * written, so every scheme colour on a slide resolves to the theme and not to Office's own.
 *
 * Nothing on a slide runs or links anywhere. A slide with more points than its density allows is
 * split onto a continuation slide, and its type is never shrunk below the 14 pt floor. A layout is
 * never used three times running: the third gets the same layout's mirror.
 *
 * Since the acceptance run of 2026-11-26 (SXSY1-1 to SXSY1-5): our own title slide is left out where
 * the deck opens with its own or where it would make one more than they asked for; our label sits
 * in the file's properties, and on the slides unless the caller keeps it off them, as
 * `make_document` does wherever no law asks for a label; every slide has speaker notes, drafted
 * from its own words where none were written; the title slide's date reads as the market writes a
 * date; and two to four figures can sit side by side as cards.
 */
import PptxGenJS from "pptxgenjs";
import { z } from "zod";
import { densityRules, slideBodyFloorPt } from "@core/ports/document";
import type {
  DesignDensity,
  SlideLayout,
  SlideSpec,
} from "@core/ports/document";
import { logoBox } from "./brand";
import type { DrawTheme } from "./brand";
import { cellText } from "./text";
import { applyTheme } from "./scheme";

const deckClass = z.custom<typeof PptxGenJS>(
  (value) => value instanceof Function
);

/** Some loaders hand this package over wrapped in a second `default`, and some do not. */
function deckConstructor() {
  const direct = deckClass.safeParse(PptxGenJS);
  if (direct.success) return direct.data;
  return deckClass.parse(
    z.looseObject({ default: z.unknown() }).parse(PptxGenJS).default
  );
}

type Deck = InstanceType<typeof PptxGenJS>;
type MasterProps = Parameters<Deck["defineSlideMaster"]>[0];
type MasterObject = NonNullable<MasterProps["objects"]>[number];

/**
 * What a drawn slide is laid out as: a layout a slide may name, or a row of stat cards, whose frame
 * comes from its `stats` alone (SXSY1-9).
 */
type DrawnLayout = SlideLayout | "stats";

/** A frame is a slide layout in the file. Each layout has a mirror for the rhythm rule. */
const frames = {
  title: ["TITLE", "TITLE_LIGHT"],
  section: ["SECTION", "SECTION_LIGHT"],
  bullets: ["BULLETS", "BULLETS_SIDE"],
  "two-column": ["TWO_COLUMN", "TWO_COLUMN_BAND"],
  stat: ["STAT", "STAT_DARK"],
  stats: ["STATS", "STATS_BAND"],
  chart: ["CHART", "CHART_LEFT"],
  table: ["TABLE", "TABLE_BAND"],
  closing: ["CLOSING", "CLOSING_LIGHT"],
} as const satisfies Record<DrawnLayout, readonly [string, string]>;
type Frame = (typeof frames)[DrawnLayout][number];

const darkFrames: ReadonlySet<Frame> = new Set([
  "TITLE",
  "SECTION",
  "STAT_DARK",
  "CLOSING",
]);

/** Wide 16:9, in inches. */
const wide = { w: 13.333, h: 7.5 } as const;
const edge = 0.6;
const full = wide.w - edge * 2;

/** Scheme colours, which resolve through theme1.xml once the theme is written into it. */
const ink = "tx1";
const ink2 = "tx2";
const paper = "bg1";
const panel = "bg2";
const accent = "accent1";

interface Drawn {
  readonly layout: DrawnLayout;
  readonly title: string;
  readonly bullets: readonly string[];
  readonly notes?: string | undefined;
  readonly chart?: SlideSpec["chart"];
  readonly stat?: SlideSpec["stat"];
  readonly stats?: SlideSpec["stats"];
  readonly columns?: SlideSpec["columns"];
  readonly table?: SlideSpec["table"];
}

/** Points under a row of stat cards: the rest of the slide's go on a continuation slide. */
const pointsUnderCards = 2;

/**
 * Speaker notes drafted from a slide's own words, where none were written for it (SXSY1-2): its
 * title, then each thing on it a line, in the words it shows, so the notes are in the deck's own
 * language and add nothing the slide does not hold.
 */
function draftedNotes(slide: Drawn): string {
  const lines = [
    slide.title,
    ...(slide.stat
      ? [`${slide.stat.value}: ${slide.stat.label}`, slide.stat.note]
      : []),
    ...(slide.stats ?? []).map((card) =>
      [`${card.value}: ${card.label}`, card.note].filter(Boolean).join(". ")
    ),
    ...(slide.chart ? [slide.chart.title] : []),
    ...(slide.columns ?? []).flatMap((column) =>
      [column.heading].concat(column.bullets)
    ),
    ...(slide.table ? [slide.table.columns.join(", ")] : []),
    ...slide.bullets,
  ];
  return lines
    .filter((line): line is string => line !== undefined && line.trim() !== "")
    .join("\n");
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  if (items.length <= size) return [[...items]];
  // Even pieces: 7 points at 6 a slide is 4 and 3, not 6 and 1.
  const count = Math.ceil(items.length / size);
  const each = Math.ceil(items.length / count);
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += each) {
    out.push(items.slice(start, start + each));
  }
  return out;
}

const headed = (heading: string | undefined) =>
  heading === undefined ? {} : { heading };

const continued = (title: string) => `${title} (continued)`;

/**
 * What a slide spec becomes on screen: its own frame, read from what it holds, then any points
 * past the density limit, and any second kind of content, on continuation slides. Nothing is
 * dropped.
 */
export function slidesFor(
  spec: SlideSpec,
  density: DesignDensity
): readonly Drawn[] {
  const limit = densityRules[density].bulletsPerSlide;
  const pieces: Drawn[] = [];
  const none: readonly string[] = [];
  const base = { title: spec.title, bullets: none };
  if (spec.chart) pieces.push({ ...base, layout: "chart", chart: spec.chart });
  if (spec.stat) pieces.push({ ...base, layout: "stat", stat: spec.stat });
  if (spec.stats) pieces.push({ ...base, layout: "stats", stats: spec.stats });
  let columns = spec.columns;
  let bullets = spec.bullets;
  if (!columns && spec.layout === "two-column" && bullets.length >= 2) {
    const half = Math.ceil(bullets.length / 2);
    columns = [
      { bullets: bullets.slice(0, half) },
      { bullets: bullets.slice(half) },
    ];
    bullets = [];
  }
  if (columns) {
    const [left, right] = columns;
    if (left && right) {
      // Both columns share the slide's count, so each takes half of it (FDY2).
      const each = Math.max(1, Math.floor(limit / 2));
      const leftParts = chunks(left.bullets, each);
      const rightParts = chunks(right.bullets, each);
      const count = Math.max(leftParts.length, rightParts.length);
      for (let index = 0; index < count; index += 1) {
        pieces.push({
          ...base,
          layout: "two-column",
          columns: [
            { ...headed(left.heading), bullets: leftParts[index] ?? [] },
            { ...headed(right.heading), bullets: rightParts[index] ?? [] },
          ],
        });
      }
    }
  }
  if (spec.table) pieces.push({ ...base, layout: "table", table: spec.table });
  const own: SlideLayout =
    spec.layout === "title" ||
    spec.layout === "section" ||
    spec.layout === "closing"
      ? spec.layout
      : "bullets";
  const parts = bullets.length > 0 ? chunks(bullets, limit) : [];
  if (pieces.length === 0) {
    pieces.push({ ...base, layout: own, bullets: parts.shift() ?? [] });
  } else if (pieces[0] && parts.length > 0) {
    // The first chart or stat carries the first points beside it, as its commentary; a row of
    // stat cards carries at most two under it, and the rest go on as their own slide.
    const first = pieces[0];
    if (first.layout === "chart" || first.layout === "stat") {
      pieces[0] = { ...first, bullets: parts.shift() ?? [] };
    } else if (first.layout === "stats") {
      const rest = parts.flat();
      pieces[0] = { ...first, bullets: rest.slice(0, pointsUnderCards) };
      parts.splice(
        0,
        parts.length,
        ...chunksOrNone(rest.slice(pointsUnderCards), limit)
      );
    }
  }
  for (const part of parts) {
    pieces.push({ ...base, layout: "bullets", bullets: part });
  }
  const out: Drawn[] = [];
  for (const [index, piece] of pieces.entries()) {
    const drawn = {
      ...piece,
      title: index === 0 ? piece.title : continued(piece.title),
    };
    // Every slide has notes (SXSY1-2): the ones written for it, else drafted from its own words.
    out.push({
      ...drawn,
      notes:
        index === 0 && spec.notes !== undefined && spec.notes.trim() !== ""
          ? spec.notes
          : draftedNotes(drawn),
    });
  }
  return out;
}

const chunksOrNone = <T>(items: readonly T[], size: number) =>
  items.length === 0 ? [] : chunks(items, size);

/** The frame for each slide: a layout's own, unless the two before it were that already. */
function framesFor(layouts: readonly DrawnLayout[]): readonly Frame[] {
  const out: Frame[] = [];
  for (const layout of layouts) {
    const [own, mirror] = frames[layout];
    const twice = out.length >= 2 && out.at(-1) === own && out.at(-2) === own;
    out.push(twice ? mirror : own);
  }
  return out;
}

/**
 * Titles at 36 pt, the floor of the pptx skill's range; a long one at 28 so it fits in two lines,
 * and a very long one at the 24 pt title floor (FDY3).
 */
const titleSize = (text: string) =>
  text.length > 100 ? 24 : text.length > 60 ? 28 : 36;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A named place on a layout that a slide fills by name, with its own size and colour. */
function placeholder(
  type: "title" | "body",
  name: string,
  box: Box,
  color: string,
  size: number
): MasterObject {
  return {
    placeholder: {
      options: {
        name,
        type,
        ...box,
        fontSize: type === "body" ? Math.max(slideBodyFloorPt, size) : size,
        bold: type === "title",
        color,
        valign: "top",
        margin: 0,
      },
      text: "",
    },
  };
}

const title = (box: Box, color: string, size = 36) =>
  placeholder("title", "title", box, color, size);

/** Points as bullets, one paragraph each. */
const points = (items: readonly string[]) =>
  items.map((text) => ({
    text,
    options: { bullet: true, breakLine: true, paraSpaceAfter: 8 },
  }));

/** A team kit's logo, placed at the foot of every layout beside the slide number (TMK7). */
function logoObject(logo: NonNullable<DrawTheme["logo"]>): MasterObject {
  const frame = { x: 10.35, y: 6.9, w: 1.55, h: 0.45 };
  const box = logoBox(logo, frame);
  return {
    image: {
      data: `${logo.mediaType};base64,${Buffer.from(logo.bytes).toString("base64")}`,
      x: frame.x + frame.w - box.w,
      y: frame.y + (frame.h - box.h) / 2,
      w: box.w,
      h: box.h,
      altText: "Logo",
    },
  };
}

function masters(
  deck: Deck,
  footer: string | undefined,
  bodyPt: number,
  logo: DrawTheme["logo"]
): void {
  // A footer only where a market's law asks for a label on the slides (SXSY1-3).
  const foot = (dark: boolean): MasterObject[] => [
    ...(logo ? [logoObject(logo)] : []),
    ...(footer === undefined
      ? []
      : [
          {
            text: {
              text: footer,
              options: {
                x: edge,
                y: 6.95,
                w: logo ? 9.6 : 10.5,
                h: 0.35,
                fontSize: 10,
                color: dark ? paper : ink2,
              },
            },
          },
        ]),
  ];
  const number = (dark: boolean) => ({
    x: 12.1,
    y: 6.95,
    w: 0.65,
    h: 0.35,
    fontSize: 10,
    color: dark ? paper : ink2,
    align: "right" as const,
  });
  const body = (
    name: string,
    box: Box,
    color: string,
    size = bodyPt
  ): MasterObject => placeholder("body", name, box, color, size);
  const define = (name: Frame, background: string, objects: MasterObject[]) => {
    const dark = darkFrames.has(name);
    deck.defineSlideMaster({
      title: name,
      background: { color: background },
      margin: [0.5, edge, 0.6, edge],
      objects: [...objects, ...foot(dark)],
      slideNumber: number(dark),
    });
  };
  const top = { x: edge, y: 0.45, w: full, h: 1.2 };

  define("TITLE", ink2, [
    title({ x: 0.8, y: 2.2, w: 11.7, h: 1.9 }, paper, 40),
    body("byline", { x: 0.8, y: 4.3, w: 11.7, h: 0.8 }, paper, 18),
  ]);
  define("TITLE_LIGHT", paper, [
    title({ x: 0.8, y: 2.2, w: 11.7, h: 1.9 }, ink, 40),
    body("byline", { x: 0.8, y: 4.3, w: 11.7, h: 0.8 }, ink2, 18),
  ]);
  define("SECTION", ink2, [
    title({ x: 0.8, y: 2.6, w: 11.7, h: 1.4 }, paper),
    body("body", { x: 0.8, y: 4.2, w: 11.7, h: 2.2 }, paper),
  ]);
  define("SECTION_LIGHT", panel, [
    title({ x: 0.8, y: 2.6, w: 11.7, h: 1.4 }, ink),
    body("body", { x: 0.8, y: 4.2, w: 11.7, h: 2.2 }, ink),
  ]);
  define("BULLETS", paper, [
    title(top, ink),
    body("body", { x: edge, y: 1.85, w: full, h: 4.85 }, ink),
  ]);
  define("BULLETS_SIDE", paper, [
    { rect: { x: 0, y: 0, w: 4.4, h: wide.h, fill: { color: panel } } },
    title({ x: 0.5, y: 0.7, w: 3.5, h: 5.6 }, ink, 32),
    body("body", { x: 5.0, y: 0.75, w: 7.7, h: 5.95 }, ink),
  ]);
  define("TWO_COLUMN", paper, [
    title(top, ink),
    body("leftHead", { x: edge, y: 1.85, w: 5.85, h: 0.6 }, accent, 20),
    body("left", { x: edge, y: 2.55, w: 5.85, h: 4.15 }, ink),
    body("rightHead", { x: 6.85, y: 1.85, w: 5.85, h: 0.6 }, accent, 20),
    body("right", { x: 6.85, y: 2.55, w: 5.85, h: 4.15 }, ink),
  ]);
  define("TWO_COLUMN_BAND", paper, [
    { rect: { x: 0, y: 1.75, w: wide.w, h: 0.8, fill: { color: panel } } },
    title(top, ink),
    body("leftHead", { x: edge, y: 1.85, w: 5.85, h: 0.6 }, ink, 20),
    body("left", { x: edge, y: 2.75, w: 5.85, h: 3.95 }, ink),
    body("rightHead", { x: 6.85, y: 1.85, w: 5.85, h: 0.6 }, ink, 20),
    body("right", { x: 6.85, y: 2.75, w: 5.85, h: 3.95 }, ink),
  ]);
  define("STAT", paper, [
    title(top, ink),
    body("value", { x: edge, y: 1.9, w: 5.6, h: 2.2 }, accent, 72),
    body("label", { x: edge, y: 4.2, w: 5.6, h: 0.9 }, ink, 20),
    body("source", { x: edge, y: 5.2, w: 5.6, h: 1.2 }, ink2, 14),
    body("body", { x: 6.85, y: 1.9, w: 5.85, h: 4.8 }, ink),
  ]);
  define("STAT_DARK", ink2, [
    title(top, paper),
    body("value", { x: edge, y: 1.9, w: 5.6, h: 2.2 }, paper, 72),
    body("label", { x: edge, y: 4.2, w: 5.6, h: 0.9 }, paper, 20),
    body("source", { x: edge, y: 5.2, w: 5.6, h: 1.2 }, paper, 14),
    body("body", { x: 6.85, y: 1.9, w: 5.85, h: 4.8 }, paper),
  ]);
  // A row of stat cards, drawn on the slide, with at most two points under them.
  define("STATS", paper, [
    title(top, ink),
    body("body", { x: edge, y: 5.05, w: full, h: 1.65 }, ink),
  ]);
  define("STATS_BAND", paper, [
    { rect: { x: 0, y: 0, w: wide.w, h: 1.6, fill: { color: panel } } },
    title(top, ink),
    body("body", { x: edge, y: 5.05, w: full, h: 1.65 }, ink),
  ]);
  define("CHART", paper, [
    title(top, ink),
    body("body", { x: edge, y: 1.85, w: 4.6, h: 4.85 }, ink),
  ]);
  define("CHART_LEFT", paper, [
    title(top, ink),
    body("body", { x: 8.1, y: 1.85, w: 4.63, h: 4.85 }, ink),
  ]);
  define("TABLE", paper, [title(top, ink)]);
  define("TABLE_BAND", paper, [
    { rect: { x: 0, y: 0, w: wide.w, h: 1.6, fill: { color: panel } } },
    title(top, ink),
  ]);
  define("CLOSING", ink2, [
    title({ x: 0.8, y: 2.4, w: 11.7, h: 1.6 }, paper, 40),
    body("body", { x: 0.8, y: 4.2, w: 11.7, h: 2.2 }, paper),
  ]);
  define("CLOSING_LIGHT", panel, [
    title({ x: 0.8, y: 2.4, w: 11.7, h: 1.6 }, ink, 40),
    body("body", { x: 0.8, y: 4.2, w: 11.7, h: 2.2 }, ink),
  ]);
}

/** Chart colours in hex: chart options that take only hex get the theme's own (pptx skill). */
function chartColors(theme: DrawTheme, series: number, pie: boolean) {
  const { colors } = theme;
  const all = [
    colors.accent1,
    colors.accent2,
    colors.accent4,
    colors.accent5,
    colors.accent6,
    colors.accent3,
  ];
  return pie || series > 1 ? all : [colors.accent1];
}

/**
 * The day a deck was made, as the market writes a date in its own long form ("26 November 2026",
 * "November 26, 2026"), in the person's zone where it is known and in UTC where it is not
 * (SXSY1-5); ISO 8601 where no locale was given or the locale or zone cannot be read.
 */
function deckDate(
  createdAt: number,
  dates:
    | { readonly locale: string; readonly timeZone?: string | undefined }
    | undefined
) {
  const iso = new Date(createdAt).toISOString().slice(0, 10);
  if (dates === undefined) return iso;
  try {
    // Where their zone is not known, the day in UTC, as the ISO day always was; never the server's.
    return new Intl.DateTimeFormat(dates.locale, {
      dateStyle: "long",
      timeZone: dates.timeZone ?? "UTC",
    }).format(createdAt);
  } catch {
    return iso;
  }
}

/**
 * Whether the deck gets our own title slide ahead of the model's (SXSY1-1): not where its first
 * slide is a title slide already, and not where ours would make the deck longer than they asked.
 */
function addsOwnTitle(
  slides: readonly SlideSpec[],
  drawnCount: number,
  slidesAsked: number | undefined
) {
  if (slides[0]?.layout === "title") return false;
  return slidesAsked === undefined || drawnCount + 1 <= slidesAsked;
}

/** The value's size on a stat card, by how long the longest value in the row is. */
const cardValuePt = (longest: number) =>
  longest <= 5 ? 48 : longest <= 8 ? 40 : longest <= 12 ? 30 : 24;

/** A stat card's words sit this far inside its edge, in points (about 0.2 inch). */
const cardInsetPt = 14;

export async function renderPptx(input: {
  readonly title: string;
  readonly madeFor?: string | undefined;
  readonly slides: readonly SlideSpec[];
  readonly slidesAsked?: number | undefined;
  readonly author: string;
  readonly createdAt: number;
  readonly label?: string | undefined;
  readonly labelOnSlides?: boolean | undefined;
  readonly dates?:
    | { readonly locale: string; readonly timeZone?: string | undefined }
    | undefined;
  readonly theme: DrawTheme;
  readonly density: DesignDensity;
}) {
  const Deck = deckConstructor();
  const deck = new Deck();
  deck.layout = "LAYOUT_WIDE";
  deck.author = input.author;
  deck.company = input.author;
  deck.title = input.title;
  // Our label in the file's own properties, where a reader of the file finds it (SXSY1-3); with
  // none, the title, so the subject never stays the writer's own default, which names it.
  deck.subject = input.label ?? input.title;
  deck.theme = {
    headFontFace: input.theme.fonts.heading,
    bodyFontFace: input.theme.fonts.body,
  };
  const bodyPt = Math.max(
    slideBodyFloorPt,
    densityRules[input.density].slideBodyPt
  );
  const byline = [
    input.madeFor ? `Made for ${input.madeFor}` : undefined,
    deckDate(input.createdAt, input.dates),
  ]
    .filter(Boolean)
    .join(" · ");
  // Off the slides only when the caller says so (SXSY1-3): left out, on every slide (fail closed).
  masters(
    deck,
    input.labelOnSlides === false ? undefined : input.label,
    bodyPt,
    input.theme.logo
  );

  const theirs = input.slides.flatMap((spec) => slidesFor(spec, input.density));
  const ownTitle = addsOwnTitle(input.slides, theirs.length, input.slidesAsked);
  const titleSlide: Drawn = {
    layout: "title",
    title: input.title,
    bullets: [byline],
  };
  const drawn: Drawn[] = ownTitle
    ? [{ ...titleSlide, notes: draftedNotes(titleSlide) }, ...theirs]
    : theirs;
  const chosen = framesFor(drawn.map((slide) => slide.layout));
  const { colors } = input.theme;

  drawn.forEach((spec, index) => {
    const frame = chosen[index] ?? "BULLETS";
    const slide = deck.addSlide({ masterName: frame });
    const size = frame.startsWith("TITLE")
      ? 40
      : frame === "BULLETS_SIDE"
        ? Math.min(32, titleSize(spec.title))
        : titleSize(spec.title);
    // The size goes on the run: pptxgenjs drops a placeholder's own fontSize and writes the
    // master's, so a long title was drawn at 36 pt and overflowed its box (FDY3).
    slide.addText([{ text: spec.title, options: { fontSize: size } }], {
      placeholder: "title",
    });
    if (frame.startsWith("TITLE")) {
      // A title slide of theirs says its own line under the title, else ours: who for, and when.
      const line = spec.bullets
        .filter((text) => text.trim() !== "")
        .join(" · ");
      slide.addText(line === "" ? byline : line, { placeholder: "byline" });
    } else if (spec.columns) {
      const [left, right] = spec.columns;
      if (left?.heading)
        slide.addText(left.heading, { placeholder: "leftHead" });
      if (right?.heading) {
        slide.addText(right.heading, { placeholder: "rightHead" });
      }
      if (left && left.bullets.length > 0) {
        slide.addText(points(left.bullets), { placeholder: "left" });
      }
      if (right && right.bullets.length > 0) {
        slide.addText(points(right.bullets), { placeholder: "right" });
      }
    } else if (spec.bullets.length > 0) {
      const plain =
        spec.layout === "section" || spec.layout === "closing"
          ? spec.bullets.map((text) => ({ text, options: { breakLine: true } }))
          : points(spec.bullets);
      slide.addText(plain, { placeholder: "body" });
    }
    if (spec.stat) {
      slide.addText(spec.stat.value, { placeholder: "value", bold: true });
      slide.addText(spec.stat.label, { placeholder: "label" });
      if (spec.stat.note)
        slide.addText(spec.stat.note, { placeholder: "source" });
    }
    if (spec.stats) {
      // Cards side by side, each its own box: the figure large in the accent, its label under it.
      const cards = spec.stats;
      const gap = 0.3;
      const w = (full - gap * (cards.length - 1)) / cards.length;
      const valuePt = cardValuePt(
        Math.max(...cards.map((card) => card.value.length))
      );
      cards.forEach((card, at) => {
        slide.addText(
          [
            {
              text: card.value,
              options: {
                fontSize: valuePt,
                bold: true,
                color: accent,
                breakLine: true,
              },
            },
            {
              text: card.label,
              options: {
                fontSize: 16,
                color: ink,
                breakLine: card.note !== undefined,
              },
            },
            // The note at the body floor, never under it, as every word on a slide.
            ...(card.note === undefined
              ? []
              : [
                  {
                    text: card.note,
                    options: { fontSize: slideBodyFloorPt, color: ink2 },
                  },
                ]),
          ],
          {
            x: edge + at * (w + gap),
            y: 1.95,
            w,
            h: 2.85,
            // A card on the theme's panel colour, its words inset by 14 pt (a text box's margin is
            // in points, so 0.15 here sat its words on the card's very edge).
            fill: { color: panel },
            valign: "top",
            margin: cardInsetPt,
            fontFace: input.theme.fonts.body,
          }
        );
      });
    }
    if (spec.chart) {
      const { chart } = spec;
      const type =
        chart.kind === "pie"
          ? deck.ChartType.pie
          : chart.kind === "line"
            ? deck.ChartType.line
            : deck.ChartType.bar;
      const commentary = spec.bullets.length > 0;
      const box = !commentary
        ? { x: 0.8, y: 1.8, w: 11.7, h: 4.95 }
        : frame === "CHART_LEFT"
          ? { x: edge, y: 1.8, w: 7.2, h: 4.95 }
          : { x: 5.5, y: 1.8, w: 7.23, h: 4.95 };
      const pie = chart.kind === "pie";
      slide.addChart(
        type,
        chart.series.map((series) => ({
          name: series.name,
          labels: [...chart.categories],
          values: [...series.values],
        })),
        {
          ...box,
          showTitle: true,
          title: chart.title,
          titleColor: colors.dk1,
          titleFontFace: input.theme.fonts.heading,
          titleFontSize: 16,
          showLegend: chart.series.length > 1 || pie,
          legendPos: "b",
          legendColor: colors.dk1,
          legendFontSize: 12,
          chartColors: chartColors(input.theme, chart.series.length, pie),
          showValue: chart.kind === "bar" && chart.series.length === 1,
          dataLabelColor: colors.dk1,
          dataLabelFontSize: 12,
          showPercent: pie,
          catAxisLabelColor: colors.dk1,
          valAxisLabelColor: colors.dk1,
          catAxisLabelFontSize: 12,
          valAxisLabelFontSize: 12,
          valGridLine: { color: colors.lt2, size: 0.75 },
          catGridLine: { style: "none" },
        }
      );
    }
    if (spec.table) {
      const { table } = spec;
      const head = table.columns.map((text) => ({
        text,
        options: { bold: true, fill: { color: colors.lt2 }, color: colors.dk1 },
      }));
      const rows = table.rows.map((row) =>
        table.columns.map((_, column) => ({
          text: cellText(row[column] ?? null),
          options: { color: colors.dk1 },
        }))
      );
      slide.addTable([head, ...rows], {
        x: edge,
        y: 1.85,
        w: full,
        fontSize: 14,
        fontFace: input.theme.fonts.body,
        border: { type: "solid", pt: 0.75, color: colors.lt2 },
        valign: "middle",
        margin: 0.08,
      });
    }
    // Every slide has notes for the presenter (SXSY1-2): written, or drafted from its words.
    slide.addNotes(
      spec.notes !== undefined && spec.notes.trim() !== ""
        ? spec.notes
        : draftedNotes(spec)
    );
  });
  const written = await deck.write({ outputType: "uint8array" });
  if (!(written instanceof Uint8Array)) {
    throw new TypeError("The slide writer did not hand back bytes.");
  }
  return applyTheme(
    written,
    {
      name: input.theme.name,
      colors,
      fonts: input.theme.fonts,
      base: input.theme.base,
    },
    input.createdAt
  );
}
