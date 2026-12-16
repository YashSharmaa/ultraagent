/**
 * What a document adapter reads back about where things sit in a file and how they are drawn, for
 * the design lint in `core/design/lint.ts` (field round 1, decision DLT1). Facts only: an adapter
 * fills these from the file's own parts, and leaves out anything it could not read.
 */
/** One paragraph of a box, as the file draws it. Sizes in points; a colour as six hex digits. */
export interface LaidParagraph {
  readonly text: string;
  readonly sizePt?: number | undefined;
  readonly bold?: boolean | undefined;
  readonly color?: string | undefined;
  readonly bullet: boolean;
  /** Extra letter spacing was set, which a kicker label often has. */
  readonly spaced?: boolean | undefined;
  /** The line height as a share of the usual (1 is single). */
  readonly lineSpacing?: number | undefined;
  /** Space before and after, in points. */
  readonly spaceBeforePt?: number | undefined;
  readonly spaceAfterPt?: number | undefined;
}

/**
 * A chart as the file draws it, read from the figures its own chart part holds, a formula's worked
 * out value among them, and not from the plan that made it (decision SXSY1-10): its kind, its
 * title, each point's category, and each series' name and figures, `null` where a point has none.
 */
export interface LaidChart {
  readonly kind: "bar" | "line" | "pie";
  readonly title: string;
  readonly categories: readonly string[];
  readonly series: readonly {
    readonly name: string;
    readonly values: readonly (number | null)[];
  }[];
}

/** One thing placed on a slide, in points from the slide's top left corner. */
export interface LaidBox {
  readonly kind: "text" | "shape" | "line" | "chart" | "picture" | "table";
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** Its own solid fill, when it has one. */
  readonly fill?: string | undefined;
  /** The placeholder it fills, as the file names it: title, ctrTitle, body, ftr and so on. */
  readonly placeholder?: string | undefined;
  readonly paragraphs: readonly LaidParagraph[];
  /** Inner margins in points: left, top, right, bottom. */
  readonly insets?: readonly [number, number, number, number] | undefined;
  /** The box grows to fit its words. */
  readonly growsToFit?: boolean | undefined;
  /** Where the words sit in it. */
  readonly anchor?: "top" | "middle" | "bottom" | undefined;
  /** What a chart box draws, where its own chart part could be read. */
  readonly chart?: LaidChart | undefined;
}

export interface LaidSlide {
  readonly number: number;
  readonly width: number;
  readonly height: number;
  /** The slide's solid background, when it has one and it could be read. */
  readonly background?: string | undefined;
  readonly boxes: readonly LaidBox[];
}

export interface LaidRun {
  readonly text: string;
  readonly sizePt?: number | undefined;
  readonly color?: string | undefined;
  /** What it sits on: a cell's or paragraph's shading, or the page. */
  readonly ground?: string | undefined;
  readonly bold?: boolean | undefined;
}

/** What a design lint reads in a file, by format. A PDF reads as words alone. */
export type DesignLayout =
  | { readonly format: "pptx"; readonly slides: readonly LaidSlide[] }
  | {
      readonly format: "docx";
      /** Heading levels in reading order; a title is 0. */
      readonly headings: readonly number[];
      readonly runs: readonly LaidRun[];
      /** Paragraphs drawn with a thick coloured rule down their left side. */
      readonly leftRules: number;
      /** Table or cell widths given as a share of the page. */
      readonly percentWidths: number;
    }
  | {
      readonly format: "xlsx";
      readonly cells: readonly (LaidRun & { readonly where: string })[];
    };
