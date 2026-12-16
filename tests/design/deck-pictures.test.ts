/**
 * Pictures of what a made deck or chart holds (decisions SXSY1-6, SXSY1-7 and SXSY1-10), as the
 * HTML our own card renderer draws: a deck's slides from the file's read-back, by the parser that
 * did not write it, and a chart from the figures the file's own chart part keeps, so a formula
 * column is drawn as the value the file shows. Pure: no browser draws here.
 */
import { describe, expect, it, vi } from "vitest";
import {
  chartPictureHtml,
  chartPictureSize,
  chartSvg,
  hasFigures,
  slideSheetsHtml,
  slidesPerSheet,
} from "@core/documents/slide-pictures";
import type { LaidChart } from "@core/ports/design-layout";
import { documentSpecSchema } from "@core/ports/document";
import type { DocumentSpecInput, SheetSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";

// Cases draw real files and read them back: room past the 5 s default on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const port = createLocalDocumentsPort();
const ctl = { market: "in", signal: new AbortController().signal };

/** Scenario 14's chart, the run's own figures (INR thousand): a slide's chart, and as one is drawn. */
const byRegion = {
  kind: "line",
  title: "Monthly revenue by region (₹ thousands)",
  categories: ["Jan", "Feb", "Mar", "Apr", "May", "Jun"],
  series: [
    { name: "North", values: [420, 435, 410, 450, 465, 480] },
    { name: "South", values: [610, 640, 655, 700, 720, 760] },
    { name: "East", values: [280, 270, 290, 275, 300, 285] },
    { name: "West", values: [190, 210, 230, 270, 310, 345] },
  ],
} satisfies LaidChart;

/** Scenario 08's one chart: a single series of two bars. */
const mrr = {
  kind: "bar",
  title: "Monthly recurring revenue ($k)",
  categories: ["Seed round", "Now"],
  series: [{ name: "MRR", values: [18, 54] }],
} satisfies LaidChart;

/** A file made by the real renderer and read back by the parser that had no part in writing it. */
async function madeAndRead(input: DocumentSpecInput) {
  const spec = documentSpecSchema.parse(input);
  const file = await port.render(
    { spec, author: "Zephyr", createdAt: Date.parse("2026-11-26T08:00:00Z") },
    ctl
  );
  return port.readBack({ format: spec.format, bytes: file.bytes }, ctl);
}

async function readBack(input: DocumentSpecInput) {
  const back = await madeAndRead(input);
  if (back.layout?.format !== "pptx") throw new Error("no deck layout");
  return { back, slides: back.layout.slides };
}

/**
 * Scenario 14's question as a workbook: each region's growth worked out by a formula column, as a
 * founder's sheet has it (officeExtras), and charted with a column of words beside it. The run's
 * own figures: West +46.8%, East +2.4%.
 */
const regions = {
  name: "Regions",
  columns: [
    { header: "Region" },
    { header: "Q1", kind: "number" },
    { header: "Q2", kind: "number" },
    { header: "Growth", kind: "percent", formula: "=(C{r}-B{r})/B{r}" },
    { header: "Note" },
  ],
  rows: [
    ["West", 630, 925, null, "fastest"],
    ["East", 840, 860, null, "flat"],
  ],
  chart: {
    kind: "bar",
    title: "Growth, Q2 on Q1",
    categoryColumn: 0,
    valueColumns: [3, 4],
  },
} satisfies SheetSpecInput;

const growth = {
  format: "xlsx",
  title: "Q1 to Q2 by region",
  sheets: [regions],
} satisfies DocumentSpecInput;

describe("the charts a file holds, read back from its own chart parts (SXSY1-10)", () => {
  it("are a deck's chart slides in order, each with the figures and names its chart keeps", async () => {
    const { back, slides } = await readBack({
      format: "pptx",
      title: "Two charts",
      slides: [
        { title: "One", chart: mrr },
        { title: "Words", bullets: ["No chart here"] },
        { title: "Two", chart: byRegion },
      ],
    });
    expect(back.charts).toEqual([mrr, byRegion]);
    // Each chart box carries its own chart, so a picture of a slide draws the one it holds.
    expect(
      slides.map((slide) =>
        slide.boxes.flatMap((box) => (box.chart ? [box.chart.title] : []))
      )
    ).toEqual([[], [mrr.title], [], [byRegion.title]]);
  });

  it("are a workbook's charts with a formula column's worked-out values, as the file shows them", async () => {
    const back = await madeAndRead(growth);
    const [chart] = back.charts ?? [];
    expect(chart?.title).toBe("Growth, Q2 on Q1");
    expect(chart?.categories).toEqual(["West", "East"]);
    expect(chart?.series[0]?.name).toBe("Growth");
    // The plan held no figure in this column: the file's own formula worked each one out.
    expect(chart?.series[0]?.values.map((value) => value?.toFixed(3))).toEqual([
      "0.468",
      "0.024",
    ]);
    // A column of words has no figure to draw.
    expect(chart?.series[1]).toEqual({ name: "Note", values: [null, null] });
    expect(chart === undefined ? false : hasFigures(chart)).toBe(true);
  });

  it("has nothing to draw where every series holds words, and holds none where a file has no chart", async () => {
    const words = await madeAndRead({
      ...growth,
      sheets: [{ ...regions, chart: { ...regions.chart, valueColumns: [4] } }],
    });
    const [chart] = words.charts ?? [];
    expect(chart?.series).toEqual([{ name: "Note", values: [null, null] }]);
    expect(chart === undefined ? true : hasFigures(chart)).toBe(false);
    const none = await madeAndRead({
      format: "pdf",
      title: "Words",
      blocks: [{ type: "paragraph", text: "No chart" }],
    });
    expect(none.charts ?? []).toEqual([]);
  });
});

describe("a chart drawn", () => {
  it("starts its bars at zero and gives a single series' bars their values", () => {
    const svg = chartSvg(mrr, 600, 360);
    const bars = [
      ...svg.matchAll(
        /<rect x="[^"]+" y="([^"]+)" width="[^"]+" height="([^"]+)"/gu
      ),
    ].map((match) => Number(match[1]) + Number(match[2]));
    expect(bars).toHaveLength(2);
    // Both bars stand on the same line: zero.
    expect(new Set(bars.map((bottom) => bottom.toFixed(1))).size).toBe(1);
    expect(svg).toContain(">18<");
    expect(svg).toContain(">54<");
    expect(svg).toContain("Seed round");
  });

  it("names every series of several in a legend, and draws a line each", () => {
    const svg = chartSvg(byRegion, 900, 450);
    for (const series of byRegion.series) {
      expect(svg).toContain(`>${series.name}<`);
    }
    expect(svg.match(/<polyline /gu)).toHaveLength(4);
  });

  it("cuts a label that would run into the next with an ellipsis, and escapes every word", () => {
    const svg = chartSvg(
      {
        kind: "bar",
        title: "t",
        categories: [
          "Today, nine months after the seed round closed",
          "<b>Seed</b>",
        ],
        series: [{ name: "MRR", values: [54, 18] }],
      },
      300,
      240
    );
    expect(svg).toContain("…");
    expect(svg).not.toContain("Today, nine months after the seed round closed");
    expect(svg).not.toContain("<b>");
    expect(svg).toContain("&lt;b&gt;");
  });

  it("is a 16:9 card with its title and nothing of ours, and a market's own label only when given", () => {
    const plain = chartPictureHtml(byRegion);
    expect(plain).toContain('id="card"');
    expect(plain).toContain("Monthly revenue by region (₹ thousands)");
    expect(plain).toContain("<svg");
    expect(plain).not.toContain("Made by");
    expect(chartPictureSize.width / chartPictureSize.height).toBeCloseTo(
      16 / 9,
      2
    );
    const labelled = chartPictureHtml(
      byRegion,
      "AI가 작성한 내용입니다. · Zephyr"
    );
    expect(labelled).toContain("AI가 작성한 내용입니다. · Zephyr");
  });
});

describe("a deck's slides as pictures to look at", () => {
  it("draws each slide from the read-back, six to a sheet, the chart box holding the file's own chart", async () => {
    const { slides } = await readBack({
      format: "pptx",
      title: "Seven slides",
      slides: [
        {
          title: "Revenue tripled",
          // The same chart as `mrr`, as a slide's own chart is written.
          chart: {
            kind: "bar",
            title: mrr.title,
            categories: ["Seed round", "Now"],
            series: [{ name: "MRR", values: [18, 54] }],
          },
        },
        ...Array.from({ length: 5 }, (_, at) => ({
          title: `Point ${String(at + 1)}`,
          bullets: [`Reason ${String(at + 1)}`],
        })),
      ],
    });
    // Ours first, then six of theirs: seven.
    expect(slides).toHaveLength(7);
    const sheets = slideSheetsHtml(slides);
    expect(sheets).toHaveLength(Math.ceil(7 / slidesPerSheet));
    const [first, second] = sheets;
    expect(first?.html).toContain("Seven slides");
    expect(first?.html).toContain("Revenue tripled");
    expect(first?.html).toContain("Reason 4");
    expect(first?.html).not.toContain("Reason 5");
    expect(first?.html).toContain(">54<");
    expect(second?.html).toContain("Reason 5");
    expect(second?.html).not.toContain("Revenue tripled");
    for (const sheet of sheets) {
      expect(sheet.html).toContain('id="card"');
      expect(sheet.width).toBeLessThanOrEqual(1600);
      expect(sheet.height).toBeLessThanOrEqual(4000);
    }
  });
});
