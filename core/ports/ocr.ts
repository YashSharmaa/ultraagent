/**
 * Reading a scanned or photographed page (MS; research round 2026-11-14, item 10; decisions MX13
 * to MX20, LO1 to LO6). A bill, a bank statement or a letter goes in as an image and comes back as
 * text, tables as Markdown tables. Whether a vendor sees the page is the adapter's, and its
 * data-handling declaration says so. No vendor nouns live here.
 */
import type { Ctl } from "./common";

export interface OcrImage {
  readonly bytes: Uint8Array;
  readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
}

export interface OcrCall {
  readonly signal?: AbortSignal | undefined;
  /** The gate's accounting seam, for a reader billed per call (decision LO4). */
  readonly account?: Ctl["account"];
  /** Whose market the read is for, so a reader on the product's routes reads their models (L12). */
  readonly market?: Ctl["market"];
  /**
   * The call's trace, from the gate, so a read on a turn takes the registry's words that turn
   * pinned, for its population, and its cost row names the words it sent (PRG190, PRG204).
   */
  readonly trace?: Ctl["trace"];
}

export interface OcrReading {
  /** The page's words in reading order, a table as a Markdown table. */
  readonly text: string;
  /** Wall time of the read, in milliseconds. */
  readonly ms: number;
  readonly model: string;
}

/**
 * `text` reads the page in reading order. `table` reads its grid, for a statement or a bill's
 * lines, in whatever markup the model writes; `core/ocr/tables.ts` turns any of them into rows.
 */
export type OcrMode = "text" | "table";

export interface OcrPort {
  readonly model: string;
  read(image: OcrImage, mode: OcrMode, call?: OcrCall): Promise<OcrReading>;
}
