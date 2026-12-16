/**
 * A Word file, written with `docx`. Text, headings, bullets and plain tables: nothing that runs.
 *
 * Themed from the vetted table (field round 1, decision THM10), following the Anthropic docx
 * skill's rules (Apache-2.0, anthropics/skills 1780c5e): table widths in DXA, because PERCENTAGE
 * widths break in Google Docs; the built-in heading styles overridden by their own ids, each with
 * keepNext so a heading never ends a page; shading as ShadingType.CLEAR.
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import {
  densityRules,
  linkRuns,
  withoutListMarker,
} from "@core/ports/document";
import type { DesignDensity, DocumentBlock } from "@core/ports/document";
import { logoBox } from "./brand";
import type { DrawTheme } from "./brand";
import { cellText } from "./text";

const headingLevels = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
} as const;

const thin = Object.freeze({
  style: BorderStyle.SINGLE,
  size: 4,
  color: "BFBFBF",
});

/** A4 at one-inch margins, in twentieths of a point (DXA): 11906 less 2 × 1440. */
const pageWidthDxa = 11_906;
const marginDxa = 1440;
export const contentWidthDxa = pageWidthDxa - marginDxa * 2;

/** Each column as wide as its longest words, between 3 and 40 characters, summing to the page. */
function columnWidths(
  columns: readonly string[],
  rows: readonly (readonly string[])[]
) {
  const longest = columns.map((header, index) =>
    Math.min(
      40,
      Math.max(
        header.length,
        ...rows.map((row) => (row[index] ?? "").length),
        3
      )
    )
  );
  const total = longest.reduce((sum, value) => sum + value, 0);
  const widths = longest.map((value) =>
    Math.floor((value / total) * contentWidthDxa)
  );
  const short = contentWidthDxa - widths.reduce((sum, value) => sum + value, 0);
  widths[widths.length - 1] = (widths.at(-1) ?? 0) + short;
  return widths;
}

function table(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  theme: DrawTheme
) {
  const widths = columnWidths(columns, rows);
  const row = (cells: readonly string[], header: boolean) =>
    new TableRow({
      tableHeader: header,
      cantSplit: true,
      children: columns.map(
        (_, index) =>
          new TableCell({
            width: { size: widths[index] ?? 0, type: WidthType.DXA },
            shading: header
              ? {
                  type: ShadingType.CLEAR,
                  color: "auto",
                  fill: theme.colors.lt2,
                }
              : undefined,
            children: [
              new Paragraph({
                children: [
                  new TextRun({
                    text: cells[index] ?? "",
                    bold: header,
                    size: 19,
                  }),
                ],
              }),
            ],
          })
      ),
    });
  return new Table({
    width: { size: contentWidthDxa, type: WidthType.DXA },
    columnWidths: widths,
    borders: {
      top: thin,
      bottom: thin,
      left: thin,
      right: thin,
      insideHorizontal: thin,
      insideVertical: thin,
    },
    rows: [row(columns, true), ...rows.map((cells) => row(cells, false))],
  });
}

/**
 * A line's words where a link is its label, a hyperlink to its web address, never the markup
 * typed out (the acceptance run's research Doc, 2026-11-26). Only an http(s) address is a link.
 */
function wordRuns(
  text: string,
  style: { italics?: boolean; size?: number; color?: string } = {}
) {
  return linkRuns(text).map((run) =>
    run.url === undefined
      ? new TextRun({ text: run.text, ...style })
      : new ExternalHyperlink({
          link: run.url,
          children: [
            new TextRun({ text: run.text, ...style, style: "Hyperlink" }),
          ],
        })
  );
}

function blocksToChildren(blocks: readonly DocumentBlock[], theme: DrawTheme) {
  return blocks.flatMap((block): (Paragraph | Table)[] => {
    switch (block.type) {
      case "heading":
        return [
          new Paragraph({
            text: block.text,
            heading: headingLevels[block.level],
          }),
        ];
      case "paragraph":
        return [
          new Paragraph({
            children: wordRuns(block.text),
            spacing: { after: 120 },
          }),
        ];
      case "note":
        return [
          new Paragraph({
            children: wordRuns(block.text, {
              italics: true,
              size: 18,
              color: theme.colors.dk2,
            }),
            spacing: { after: 120 },
          }),
        ];
      case "bullets":
        // The list draws the marker, so an item's own "• " is not written again (06's "• •").
        return block.items.map(
          (item) =>
            new Paragraph({
              children: wordRuns(withoutListMarker(item)),
              bullet: { level: 0 },
            })
        );
      case "table":
        return [
          table(
            block.columns,
            block.rows.map((row) => row.map(cellText)),
            theme
          ),
          new Paragraph({ text: "" }),
        ];
      default:
        return [];
    }
  });
}

export async function renderDocx(input: {
  readonly title: string;
  readonly madeFor?: string | undefined;
  readonly blocks: readonly DocumentBlock[];
  readonly author: string;
  readonly createdAt: number;
  readonly label?: string | undefined;
  /** Its label as its last paragraph, not the page footer: a Word file bound for their Drive. */
  readonly labelAtEnd?: boolean | undefined;
  readonly theme: DrawTheme;
  readonly density: DesignDensity;
}) {
  const { colors, fonts, logo } = input.theme;
  // The label's one line, in the footer or, for a file Drive turns into a Google Doc that shows no
  // page footer, as its last paragraph (VS3's placement, SXS2-P1-8): once, either way.
  const labelLine = () =>
    new Paragraph({
      alignment: AlignmentType.LEFT,
      children: [
        new TextRun({
          text: input.label ?? `Made by ${input.author}`,
          size: 16,
          color: colors.dk2,
        }),
      ],
    });
  // A team kit's logo at the right of every page's header, its own shape kept (TMK7).
  const header = logo
    ? new Header({
        children: [
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [
              new ImageRun({
                type: logo.mediaType === "image/png" ? "png" : "jpg",
                data: logo.bytes,
                transformation: (() => {
                  const box = logoBox(logo, { w: 150, h: 44 });
                  return {
                    width: Math.round(box.w),
                    height: Math.round(box.h),
                  };
                })(),
                altText: { name: "Logo", description: "Logo", title: "Logo" },
              }),
            ],
          }),
        ],
      })
    : undefined;
  const bodyHalfPoints = Math.round(densityRules[input.density].pageBodyPt * 2);
  // A heading has more room above it than below, keeps with what follows, and is its own level.
  const heading = (
    id: string,
    name: string,
    size: number,
    color: string,
    before: number,
    outlineLevel: number
  ) => ({
    id,
    name,
    basedOn: "Normal",
    next: "Normal",
    quickFormat: true,
    run: { font: fonts.heading, size, bold: true, color },
    paragraph: {
      spacing: { before, after: Math.round(before / 3) },
      keepNext: true,
      keepLines: true,
      outlineLevel,
    },
  });
  const byline = [
    input.madeFor ? `Made for ${input.madeFor}` : undefined,
    new Date(input.createdAt).toISOString().slice(0, 10),
  ]
    .filter(Boolean)
    .join(" · ");
  const doc = new Document({
    creator: input.author,
    title: input.title,
    lastModifiedBy: input.author,
    styles: {
      default: {
        document: {
          run: { font: fonts.body, size: bodyHalfPoints, color: colors.dk1 },
          paragraph: { spacing: { line: 300 } },
        },
      },
      paragraphStyles: [
        heading("Title", "Title", 52, colors.dk2, 0, 0),
        // 16 pt bold is large text, so the accent (3:1 at least) may carry it; smaller ones take
        // the dark ink (4.5:1 at least).
        heading("Heading1", "Heading 1", 32, colors.accent1, 360, 0),
        heading("Heading2", "Heading 2", 26, colors.dk2, 280, 1),
        heading("Heading3", "Heading 3", 23, colors.dk2, 240, 2),
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: pageWidthDxa, height: 16_838 },
            margin: {
              top: marginDxa,
              bottom: marginDxa,
              left: marginDxa,
              right: marginDxa,
            },
          },
        },
        headers: header ? { default: header } : {},
        footers:
          input.labelAtEnd === true
            ? {}
            : { default: new Footer({ children: [labelLine()] }) },
        children: [
          new Paragraph({ text: input.title, heading: HeadingLevel.TITLE }),
          new Paragraph({
            children: [
              new TextRun({ text: byline, size: 18, color: colors.dk2 }),
            ],
            spacing: { after: 240 },
          }),
          ...blocksToChildren(input.blocks, input.theme),
          ...(input.labelAtEnd === true ? [labelLine()] : []),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}
