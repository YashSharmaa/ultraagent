/**
 * Pictures of what a made deck or chart holds (the acceptance run of 2026-11-26, decisions SXSY1-6,
 * SXSY1-7 and SXSY1-10), as HTML for our own card renderer: nothing is fetched and nothing runs.
 *
 * Everything here is drawn from the file's read-back, what a separate parser found in the file and
 * not the plan the model wrote, so a look at it judges the file that would be sent: a deck's slides
 * from their boxes, with their words, sizes, colours and fills, and a chart from the figures its
 * own chart part keeps, a formula's worked-out value among them. Words are laid out by the browser
 * and left to spill past a box that cannot hold them, so an overflow shows as one.
 *
 * A chart the person asked for is drawn the same way, as one picture for the chat. Pure.
 */
import { cardFontStack } from "../cards/look";
import { escaped } from "../pages/html";
import { axisOf, formatValue } from "../pages/chart";
import type { LaidBox, LaidChart, LaidSlide } from "../ports/design-layout";

/**
 * Series colours in a fixed order that differ in lightness as well as hue, so two series stay apart
 * in grey and for colour-blind readers (the charts skill's rule).
 */
const seriesColours = [
  "#2563eb",
  "#ea580c",
  "#0f766e",
  "#be185d",
  "#6d28d9",
  "#64748b",
] as const;

const colourOf = (at: number) =>
  seriesColours[at % seriesColours.length] ?? "#2563eb";

/**
 * Whether a chart has a figure to draw: one finite number in any series. A chart with none would be
 * an empty frame, so it is not sent as "the chart" (SXSY1-10).
 */
export function hasFigures(chart: LaidChart) {
  return chart.series.some((series) =>
    series.values.some((value) => value !== null && Number.isFinite(value))
  );
}

/** A short form of a big number for an axis, one style for the whole axis. */
function tick(value: number) {
  const abs = Math.abs(value);
  if (abs < 1000) return formatValue(value, undefined);
  const [scale, suffix] =
    abs >= 1e9 ? [1e9, "B"] : abs >= 1e6 ? [1e6, "M"] : [1e3, "K"];
  return `${String(Number((value / scale).toFixed(1)))}${suffix}`;
}

/**
 * Words cut to what `room` CSS pixels hold at 12 px, with an ellipsis where they were cut, so a
 * label never runs into the next one and never ends mid-word without saying so.
 */
function fitted(words: string, room: number) {
  const most = Math.max(3, Math.floor(room / 7));
  return words.length <= most
    ? words
    : `${words.slice(0, most - 1).trimEnd()}…`;
}

/**
 * A chart as SVG inside a card's HTML, whose parser gives it the SVG namespace, so it names none,
 * `width` by `height` CSS pixels: bars start at zero, lines end in a dot,
 * a pie shows its shares, every series is named in a legend when there are two or more, and every
 * bar of a single series carries its value. The axis is the page chart's own (`axisOf`), so a
 * chart in the chat and one on a page share their ticks.
 */
export function chartSvg(chart: LaidChart, width: number, height: number) {
  const legendRow = chart.series.length > 1 || chart.kind === "pie" ? 28 : 0;
  if (chart.kind === "pie") return pieSvg(chart, width, height);
  const values = chart.series.flatMap((series) =>
    series.values.flatMap((value) => (value === null ? [] : [value]))
  );
  const axis = axisOf(values.length === 0 ? [0] : values, true);
  const left = 64;
  const right = 16;
  const top = 16;
  const bottom = 40 + legendRow;
  const plotW = Math.max(10, width - left - right);
  const plotH = Math.max(10, height - top - bottom);
  const y = (value: number) =>
    top + plotH - ((value - axis.min) / (axis.max - axis.min)) * plotH;
  const parts: string[] = [];
  for (const at of axis.ticks) {
    parts.push(
      `<line x1="${String(left)}" x2="${String(left + plotW)}" y1="${y(at).toFixed(1)}" y2="${y(at).toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>`,
      `<text x="${String(left - 8)}" y="${(y(at) + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="#334155">${escaped(tick(at))}</text>`
    );
  }
  const count = Math.max(1, chart.categories.length);
  const band = plotW / count;
  const every = Math.max(1, Math.ceil(count / Math.max(1, plotW / 70)));
  chart.categories.forEach((label, at) => {
    if (at % every !== 0) return;
    parts.push(
      `<text x="${(left + band * (at + 0.5)).toFixed(1)}" y="${String(top + plotH + 20)}" text-anchor="middle" font-size="12" fill="#334155">${escaped(fitted(label, band * every - 8))}</text>`
    );
  });
  if (chart.kind === "bar") {
    const groups = chart.series.length;
    const barW = (band * 0.7) / groups;
    chart.series.forEach((series, which) => {
      series.values.forEach((value, at) => {
        if (value === null) return;
        const x = left + band * at + band * 0.15 + barW * which;
        const from = y(Math.max(0, axis.min));
        const to = y(value);
        parts.push(
          `<rect x="${x.toFixed(1)}" y="${Math.min(from, to).toFixed(1)}" width="${Math.max(1, barW - 2).toFixed(1)}" height="${Math.abs(from - to).toFixed(1)}" fill="${colourOf(which)}"/>`
        );
        if (groups === 1) {
          parts.push(
            `<text x="${(x + barW / 2).toFixed(1)}" y="${(Math.min(from, to) - 6).toFixed(1)}" text-anchor="middle" font-size="12" fill="#0f172a">${escaped(tick(value))}</text>`
          );
        }
      });
    });
  } else {
    chart.series.forEach((series, which) => {
      const points = series.values.flatMap((value, at) =>
        value === null ? [] : [[left + band * (at + 0.5), y(value)] as const]
      );
      if (points.length === 0) return;
      parts.push(
        `<polyline points="${points.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" ")}" fill="none" stroke="${colourOf(which)}" stroke-width="3" stroke-linejoin="round"/>`
      );
      const [lastX, lastY] = points.at(-1) ?? [0, 0];
      parts.push(
        `<circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="4" fill="${colourOf(which)}"/>`
      );
    });
  }
  parts.push(legendSvg(chart, width, height - 10));
  return `<svg width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}">${parts.join("")}</svg>`;
}

/** The series' names in a row under the chart, each beside its colour. */
function legendSvg(chart: LaidChart, width: number, baseline: number) {
  const names =
    chart.kind === "pie"
      ? chart.categories
      : chart.series.length > 1
        ? chart.series.map((series) => series.name)
        : [];
  if (names.length === 0) return "";
  const each = Math.max(60, Math.min(160, (width - 40) / names.length));
  return names
    .map((name, at) => {
      const x = 20 + each * at;
      return `<rect x="${x.toFixed(1)}" y="${String(baseline - 10)}" width="12" height="12" fill="${colourOf(at)}"/><text x="${(x + 18).toFixed(1)}" y="${String(baseline)}" font-size="12" fill="#334155">${escaped(fitted(name, each - 24))}</text>`;
    })
    .join("");
}

function pieSvg(chart: LaidChart, width: number, height: number) {
  const values = (chart.series[0]?.values ?? []).map((value) =>
    value === null || value < 0 ? 0 : value
  );
  const total = values.reduce((sum, value) => sum + value, 0) || 1;
  const radius = Math.max(10, Math.min(width, height - 40) / 2 - 16);
  const cx = width / 2;
  const cy = (height - 40) / 2 + 8;
  let angle = -Math.PI / 2;
  const slices = values.map((value, at) => {
    const share = value / total;
    const next = angle + share * Math.PI * 2;
    const large = share > 0.5 ? 1 : 0;
    const path =
      share >= 0.9999
        ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" fill="${colourOf(at)}"/>`
        : `<path d="M${cx.toFixed(1)},${cy.toFixed(1)} L${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)} A${radius.toFixed(1)},${radius.toFixed(1)} 0 ${String(large)} 1 ${(cx + radius * Math.cos(next)).toFixed(1)},${(cy + radius * Math.sin(next)).toFixed(1)} Z" fill="${colourOf(at)}" stroke="#ffffff" stroke-width="2"/>`;
    const middle = (angle + next) / 2;
    const label =
      share >= 0.05
        ? `<text x="${(cx + radius * 0.62 * Math.cos(middle)).toFixed(1)}" y="${(cy + radius * 0.62 * Math.sin(middle) + 4).toFixed(1)}" text-anchor="middle" font-size="13" fill="#ffffff">${String(Math.round(share * 100))}%</text>`
        : "";
    angle = next;
    return path + label;
  });
  return `<svg width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}">${slices.join("")}${legendSvg(chart, width, height - 10)}</svg>`;
}

/**
 * The size a chat picture of a chart is drawn at, in CSS pixels, at twice that: 16:9, taller only
 * where a long title takes a second or third line, so nothing at its foot is cut.
 */
export const chartPictureSize = {
  width: 960,
  height: 540,
  maxHeight: 660,
  scale: 2,
} as const;

/**
 * A chart the person asked for, as one card: its title and the chart, on white, with nothing of
 * ours on it, so it drops into their own slide as it is (SXSY1-7). `label` is a market's own label
 * where its law asks for one on what leaves the service, set small at the card's foot.
 */
export function chartPictureHtml(chart: LaidChart, label?: string) {
  const { width, height } = chartPictureSize;
  const foot =
    label === undefined
      ? ""
      : `<p style="margin:6px 0 0;font-size:13px;line-height:16px;color:#475569">${escaped(label)}</p>`;
  const chartHeight = height - 48 - 42 - (label === undefined ? 0 : 22);
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#ffffff}#card{width:${String(width)}px;min-height:${String(height)}px;box-sizing:border-box;padding:24px 28px;font-family:${cardFontStack};color:#0f172a;background:#ffffff}h1{margin:0 0 12px;font-size:24px;font-weight:700;line-height:1.25}svg{display:block}</style></head><body><div id="card"><h1>${escaped(chart.title)}</h1>${chartSvg(chart, width - 56, chartHeight)}${foot}</div></body></html>`;
}

/** Slides drawn this many CSS pixels wide on a sheet of them, two to a row. */
const slideWidthPx = 640;
const sheetColumns = 2;
const gapPx = 16;
/** Slides on one picture: three rows of two, so a five or six slide deck is one picture. */
export const slidesPerSheet = 6;

/** A colour as the read-back gives it, six hex digits, or the fallback. */
function hex(colour: string | undefined, fallback: string) {
  return colour !== undefined && /^[0-9a-f]{6}$/iu.test(colour)
    ? `#${colour}`
    : fallback;
}

function boxHtml(box: LaidBox, scale: number): string {
  const place = `left:${(box.x * scale).toFixed(1)}px;top:${(box.y * scale).toFixed(1)}px;width:${(box.w * scale).toFixed(1)}px;height:${(box.h * scale).toFixed(1)}px`;
  const fill =
    box.fill === undefined ? "" : `background:${hex(box.fill, "transparent")};`;
  if (box.kind === "chart") {
    // The chart its own part holds, as the file draws it; a box whose part did not read is empty.
    const inner =
      box.chart === undefined
        ? ""
        : chartSvg(
            box.chart,
            Math.max(40, box.w * scale),
            Math.max(40, box.h * scale)
          );
    return `<div class="b" style="${place}">${inner}</div>`;
  }
  const [left, topInset, right, bottomInset] = box.insets ?? [
    7.2, 3.6, 7.2, 3.6,
  ];
  const anchor =
    box.anchor === "middle"
      ? "center"
      : box.anchor === "bottom"
        ? "flex-end"
        : "flex-start";
  const paragraphs = box.paragraphs
    .map((paragraph) => {
      const size = (paragraph.sizePt ?? 18) * scale;
      const style = [
        `font-size:${size.toFixed(1)}px`,
        `color:${hex(paragraph.color, "#000000")}`,
        paragraph.bold === true ? "font-weight:700" : "",
        `line-height:${String(1.15 * (paragraph.lineSpacing ?? 1))}`,
        `margin:${((paragraph.spaceBeforePt ?? 0) * scale).toFixed(1)}px 0 ${((paragraph.spaceAfterPt ?? 0) * scale).toFixed(1)}px`,
      ]
        .filter((part) => part !== "")
        .join(";");
      const text = `${paragraph.bullet ? "• " : ""}${paragraph.text}`;
      return `<p style="${style}">${escaped(text)}</p>`;
    })
    .join("");
  return `<div class="b" style="${place};${fill}display:flex;flex-direction:column;justify-content:${anchor};padding:${(topInset * scale).toFixed(1)}px ${(right * scale).toFixed(1)}px ${(bottomInset * scale).toFixed(1)}px ${(left * scale).toFixed(1)}px">${paragraphs}</div>`;
}

/**
 * A deck's slides as pictures to look at: sheets of up to `slidesPerSheet` slides each, in order,
 * each slide drawn from the file's read-back at `slideWidthPx`, a chart box from its own chart.
 */
export function slideSheetsHtml(slides: readonly LaidSlide[]): readonly {
  readonly html: string;
  readonly width: number;
  readonly height: number;
}[] {
  const drawn = slides.map((slide) => {
    const scale = slideWidthPx / Math.max(1, slide.width);
    const height = slide.height * scale;
    const boxes = slide.boxes.map((box) => boxHtml(box, scale)).join("");
    return {
      height,
      html: `<div class="s" style="height:${height.toFixed(1)}px;background:${hex(slide.background, "#ffffff")}">${boxes}</div>`,
    };
  });
  const sheets: { html: string; width: number; height: number }[] = [];
  for (let start = 0; start < drawn.length; start += slidesPerSheet) {
    const group = drawn.slice(start, start + slidesPerSheet);
    const rows = Math.ceil(group.length / sheetColumns);
    const tallest = Math.max(...group.map((slide) => slide.height));
    const width = sheetColumns * slideWidthPx + (sheetColumns + 1) * gapPx;
    const height = rows * tallest + (rows + 1) * gapPx;
    sheets.push({
      width,
      height: Math.ceil(height),
      html: `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#d4d4d8}#card{width:${String(width)}px;box-sizing:border-box;padding:${String(gapPx)}px;display:grid;grid-template-columns:repeat(${String(sheetColumns)},${String(slideWidthPx)}px);gap:${String(gapPx)}px;background:#d4d4d8;font-family:${cardFontStack}}.s{position:relative;width:${String(slideWidthPx)}px;overflow:hidden;box-shadow:0 0 0 1px #a1a1aa}.b{position:absolute;box-sizing:border-box}.b p{margin:0;white-space:pre-wrap;overflow-wrap:break-word}</style></head><body><div id="card">${group.map((slide) => slide.html).join("")}</div></body></html>`,
    });
  }
  return sheets;
}
