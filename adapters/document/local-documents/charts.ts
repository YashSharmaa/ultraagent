/**
 * A chart part read back (decision SXSY1-10): what a chart in a made deck or workbook draws, from
 * the figures its own part keeps (`c:chartSpace`'s caches), so a formula column reads as the value
 * the file shows and never as the plan that asked for it. Read by plain matching over parts that
 * `readback.ts` already validated. A chart of a kind we do not draw, or with no series, reads as
 * none: nothing is drawn of what was not read.
 */
import type { LaidChart } from "@core/ports/design-layout";

/** At most this many points of a series are read: a sheet's rows. */
const mostPoints = 20_000;

/** The plot a chart part names, as the three kinds we draw. */
const plots: readonly (readonly [RegExp, LaidChart["kind"]])[] = [
  [/<c:bar(?:3D)?Chart[\s>]/u, "bar"],
  [/<c:line(?:3D)?Chart[\s>]/u, "line"],
  [/<c:(?:pie(?:3D)?|doughnut)Chart[\s>]/u, "pie"],
];

function decode(value: string) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** What the first `<tag>` element holds, or undefined where there is none. */
function inside(xml: string, tag: string) {
  const open = new RegExp(`<${tag}(?:\\s[^>]*)?>`, "u").exec(xml);
  if (open === null) return undefined;
  const from = open.index + open[0].length;
  const close = xml.indexOf(`</${tag}>`, from);
  return close === -1 ? undefined : xml.slice(from, close);
}

/** Every `<a:t>` run inside `xml`, joined: a title's words. */
function wordsIn(xml: string) {
  return [...xml.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/gu)]
    .map((match) => decode(match[1] ?? ""))
    .join("");
}

/**
 * A cache's points by their index, a gap where one has none, as many as it counts: of a cache over
 * several levels of categories, its first level's.
 */
function pointsOf(cache: string | undefined): (string | undefined)[] {
  if (cache === undefined) return [];
  const count = Math.min(
    Number(/<c:ptCount\s+val="(\d+)"/u.exec(cache)?.[1] ?? "0"),
    mostPoints
  );
  const found = new Map<number, string>();
  const level = inside(cache, "c:lvl") ?? cache;
  for (const match of level.matchAll(
    /<c:pt\s+idx="(\d+)"[^>]*>\s*<c:v>([^<]*)<\/c:v>/gu
  )) {
    found.set(Number(match[1]), decode(match[2] ?? ""));
  }
  return Array.from({ length: count }, (_, at) => found.get(at));
}

/** A point's figure, or null where it holds none. */
function figureOf(text: string | undefined) {
  if (text === undefined || text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** The chart a chart part draws, or undefined where it is not one we can read and draw. */
export function chartOfPart(xml: string): LaidChart | undefined {
  const plotAt = xml.indexOf("<c:plotArea");
  const plotArea = inside(xml, "c:plotArea");
  if (plotAt === -1 || plotArea === undefined) return undefined;
  const kind = plots.find(([plot]) => plot.test(plotArea))?.[1];
  if (kind === undefined) return undefined;
  const series = [
    ...plotArea.matchAll(/<c:ser(?:\s[^>]*)?>([\s\S]*?)<\/c:ser>/gu),
  ].map((match) => match[1] ?? "");
  if (series.length === 0) return undefined;
  // The chart's own title comes before its plot; an axis's title sits inside the plot.
  const title = inside(xml.slice(0, plotAt), "c:title");
  const categories = series
    .map((part) => inside(part, "c:cat"))
    .find((cache) => cache !== undefined);
  return {
    kind,
    title: title === undefined ? "" : wordsIn(title),
    categories: pointsOf(categories).map((text) => text ?? ""),
    series: series.map((part) => ({
      name: decode(
        /<c:v>([^<]*)<\/c:v>/u.exec(inside(part, "c:tx") ?? "")?.[1] ?? ""
      ),
      values: pointsOf(inside(part, "c:val")).map(figureOf),
    })),
  };
}
