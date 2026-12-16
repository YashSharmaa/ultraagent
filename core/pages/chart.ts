/**
 * Charts drawn on our side from the numbers a model gave, as plain markup and inline SVG (wave 4,
 * A; decision HP5). Nothing is fetched and nothing runs: a bar is a box sized by a percentage and a
 * line is a path, so the chart is as wide as a phone and as sharp as print. Words sit in HTML, not
 * in the SVG, so they keep their size on any screen. Colours follow each series in a fixed order
 * that holds for colour-blind readers, text never wears a series colour, a legend shows for two
 * series or more, and every chart carries its numbers as a table. Pure.
 */
import { escaped } from "./html";
import type { StoredBlock } from "./model";

type ChartBlock = Extract<StoredBlock, { type: "chart" }>;

const currencyPrefix: ReadonlySet<string> = new Set([
  "$",
  "€",
  "£",
  "₹",
  "¥",
  "A$",
  "C$",
  "US$",
]);

/** A number as a person reads it, with the chart's unit where it belongs. */
export function formatValue(value: number, unit: string | undefined) {
  const abs = Math.abs(value);
  const digits = abs >= 100 || Number.isInteger(value) ? 0 : abs >= 10 ? 1 : 2;
  const number = value.toLocaleString("en-US", {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
  if (unit === undefined) return number;
  if (currencyPrefix.has(unit)) {
    return value < 0 ? `-${unit}${number.slice(1)}` : `${unit}${number}`;
  }
  return unit === "%" ? `${number}%` : `${number} ${unit}`;
}

/** Axis ticks: a short version of a big number, one style for the whole axis. */
function tickLabel(value: number, unit: string | undefined, compact: boolean) {
  if (!compact) return formatValue(value, unit);
  const abs = Math.abs(value);
  const [scale, suffix] =
    abs >= 1e9 ? [1e9, "B"] : abs >= 1e6 ? [1e6, "M"] : [1e3, "K"];
  const short = `${String(Number((value / scale).toFixed(1)))}${suffix}`;
  if (unit !== undefined && currencyPrefix.has(unit)) return `${unit}${short}`;
  return unit === "%" ? `${short}%` : short;
}

/** A clean step for about `count` ticks between low and high. */
function niceStep(span: number, count: number) {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  const fraction = raw / power;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * power;
}

/** The axis's range and ticks, from zero where every value is above it. */
export function axisOf(values: readonly number[], fromZero: boolean) {
  const low = Math.min(...values, ...(fromZero ? [0] : []));
  const high = Math.max(...values, ...(fromZero ? [0] : []));
  if (low === high) {
    const pad = low === 0 ? 1 : Math.abs(low) * 0.5;
    return axisOf([low - pad, high + pad], fromZero);
  }
  const step = niceStep(high - low, 4);
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  const ticks: number[] = [];
  for (let at = min; at <= max + step / 2; at += step) {
    ticks.push(Number(at.toPrecision(12)));
  }
  return { min, max, ticks };
}

function numbersOf(block: ChartBlock) {
  return block.series.flatMap((series) =>
    series.values.filter((value): value is number => value !== null)
  );
}

function legend(block: ChartBlock) {
  if (block.series.length < 2) return "";
  return `<ul class="legend">${block.series
    .map(
      (series, at) =>
        `<li><span class="key s${String(at + 1)}"></span>${escaped(series.name)}</li>`
    )
    .join("")}</ul>`;
}

/** The numbers, as a table anyone can read, for a screen reader, print and a colour-blind eye. */
function dataTable(block: ChartBlock) {
  const head = `<tr><th scope="col"></th>${block.series
    .map((series) => `<th scope="col">${escaped(series.name)}</th>`)
    .join("")}</tr>`;
  const rows = block.labels
    .map(
      (label, at) =>
        `<tr><th scope="row">${escaped(label)}</th>${block.series
          .map((series) => {
            const value = series.values[at];
            return `<td class="num">${value === null || value === undefined ? "–" : escaped(formatValue(value, block.unit))}</td>`;
          })
          .join("")}</tr>`
    )
    .join("");
  return `<details class="data"><summary>See the numbers</summary><div class="scroll"><table><thead>${head}</thead><tbody>${rows}</tbody></table></div></details>`;
}

/** Share of the axis, as a CSS percentage with no more digits than a screen can use. */
function percent(value: number, min: number, max: number) {
  return `${String(Number((((value - min) / (max - min)) * 100).toFixed(2)))}%`;
}

function barChart(block: ChartBlock) {
  const values = numbersOf(block);
  const max = Math.max(0, ...values);
  const rows = block.labels
    .map((label, at) => {
      const bars = block.series
        .map((series, which) => {
          const value = series.values[at];
          if (value === null || value === undefined) {
            return `<div class="bar-row"><span class="bar-none">no figure</span></div>`;
          }
          const width = max <= 0 ? "0%" : percent(Math.max(0, value), 0, max);
          const shown = formatValue(value, block.unit);
          return `<div class="bar-row" title="${escaped(`${series.name}: ${shown}`)}"><span class="bar-track"><span class="bar s${String(which + 1)}" style="width:${width}"><span class="bar-value">${escaped(shown)}</span></span></span></div>`;
        })
        .join("");
      return `<div class="bar-group"><div class="bar-label">${escaped(label)}</div>${bars}</div>`;
    })
    .join("");
  return `<div class="bars">${rows}</div>`;
}

function columnChart(block: ChartBlock) {
  const values = numbersOf(block);
  const axis = axisOf(values, true);
  const compact = Math.max(...axis.ticks.map(Math.abs)) >= 10_000;
  const grid = axis.ticks
    .map(
      (tick) =>
        `<div class="tick" style="bottom:${percent(tick, axis.min, axis.max)}"><span>${escaped(tickLabel(tick, block.unit, compact))}</span></div>`
    )
    .join("");
  const groups = block.labels
    .map((label, at) => {
      const columns = block.series
        .map((series, which) => {
          const value = series.values[at];
          if (value === null || value === undefined)
            return `<span class="col-gap"></span>`;
          const shown = formatValue(value, block.unit);
          return `<span class="col s${String(which + 1)}" style="height:${percent(Math.max(0, value), axis.min, axis.max)}" title="${escaped(`${label}, ${series.name}: ${shown}`)}"></span>`;
        })
        .join("");
      return `<div class="col-group"><div class="col-bars">${columns}</div><div class="col-label">${escaped(label)}</div></div>`;
    })
    .join("");
  return `<div class="columns"><div class="grid">${grid}</div><div class="col-plot">${groups}</div></div>`;
}

function lineChart(block: ChartBlock) {
  const values = numbersOf(block);
  const axis = axisOf(
    values,
    values.every((value) => value >= 0)
  );
  const compact = Math.max(...axis.ticks.map(Math.abs)) >= 10_000;
  const last = block.labels.length - 1;
  const x = (at: number) => (last === 0 ? 50 : (at / last) * 100);
  const y = (value: number) =>
    100 - ((value - axis.min) / (axis.max - axis.min)) * 100;
  const grid = axis.ticks
    .map(
      (tick) =>
        `<line x1="0" x2="100" y1="${y(tick).toFixed(2)}" y2="${y(tick).toFixed(2)}" class="gridline"/>`
    )
    .join("");
  const paths = block.series
    .map((series, which) => {
      // A missing figure breaks the line rather than drawing through a guess.
      let path = "";
      let pen = false;
      series.values.forEach((value, at) => {
        if (value === null) {
          pen = false;
          return;
        }
        path += `${pen ? "L" : "M"}${x(at).toFixed(2)} ${y(value).toFixed(2)}`;
        pen = true;
      });
      return `<path d="${path}" class="line s${String(which + 1)}"/>`;
    })
    .join("");
  const ticks = axis.ticks
    .map(
      (tick) =>
        `<span class="y-tick" style="top:${y(tick).toFixed(2)}%">${escaped(tickLabel(tick, block.unit, compact))}</span>`
    )
    .join("");
  // The ends and the middle, so the labels never crowd a phone's width.
  const shownLabels = [...new Set([0, Math.round(last / 2), last])]
    .map(
      (at) =>
        `<span class="x-tick" style="left:${x(at).toFixed(2)}%">${escaped(block.labels[at] ?? "")}</span>`
    )
    .join("");
  // Each series' last figure, at its end, so the reader has the latest without the table.
  const ends = block.series
    .map((series, which) => {
      const at = series.values.findLastIndex((value) => value !== null);
      const value = series.values[at];
      if (value === null || value === undefined) return "";
      return `<span class="dot s${String(which + 1)}" style="left:${x(at).toFixed(2)}%;top:${y(value).toFixed(2)}%" title="${escaped(`${series.name}, ${block.labels[at] ?? ""}: ${formatValue(value, block.unit)}`)}"></span>`;
    })
    .join("");
  const lastValues = block.series
    .map((series) => {
      const at = series.values.findLastIndex((value) => value !== null);
      const value = series.values[at];
      return value === null || value === undefined
        ? ""
        : `<span>${block.series.length > 1 ? `${escaped(series.name)} ` : ""}<b>${escaped(formatValue(value, block.unit))}</b> ${escaped(block.labels[at] ?? "")}</span>`;
    })
    .filter((part) => part !== "")
    .join("");
  return `<div class="linechart"><div class="y-axis">${ticks}</div><div class="plot"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${grid}${paths}</svg>${ends}</div><div class="x-axis">${shownLabels}</div></div><p class="latest">${lastValues}</p>`;
}

export function chartHtml(block: ChartBlock) {
  const body =
    block.kind === "bar"
      ? barChart(block)
      : block.kind === "column"
        ? columnChart(block)
        : lineChart(block);
  const label = `${block.title}${block.unit ? ` (${block.unit})` : ""}`;
  return `<figure class="chart chart-${block.kind}" role="group" aria-label="${escaped(label)}"><figcaption class="chart-title">${escaped(block.title)}</figcaption>${legend(block)}${body}${block.caption ? `<p class="chart-note">${escaped(block.caption)}</p>` : ""}${dataTable(block)}</figure>`;
}
