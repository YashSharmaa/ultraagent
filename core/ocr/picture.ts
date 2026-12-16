/**
 * A photographed page, read by the page reader before the reply model sees it (MS item 7, F98;
 * decisions WMS8 to WMS10; the reader is OpenAI vision since LO1). A picture is read as text; only a reading with enough words and figures to be a
 * document is kept, so a photo of a dog costs one quick read and changes nothing. A reading that
 * looks like a bank statement is then read as a table, by the table model (MX15), and that reading
 * is kept where the statement reader gets at least as many rows from it, so the running balance
 * check proves every row the scan gave. A reading that reads as no document is undefined, and
 * the turn goes on with the picture alone; a page read that failed is said (`failed`), so the
 * card guard can hold the picture back (KG1).
 */
import { readTransactions } from "../documents/ledger";
import type { OcrImage, OcrPort } from "../ports/ocr";
import { figuresIn } from "./figures";
import { readScan, readScanOrFailed } from "./read";
import type { ScanKind } from "./read";

interface PictureReading {
  /** Lines, a table's rows tab-separated. */
  readonly text: string;
  readonly kind: Exclude<ScanKind, "page">;
  /** Wall time of every read it took, in milliseconds. */
  readonly ms: number;
  /** Rows the statement reader proved from it, for a statement. */
  readonly rows: number;
}

interface PictureOptions {
  readonly minChars: number;
  readonly minFigures: number;
  readonly dayFirst?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

const statementWords =
  /\b(?:balance|statement|passbook|opening|closing|withdrawals?|deposits?)\b|शेष|जमा|नामे/iu;
const dayLike = () =>
  /\b\d{1,2}[/.-](?:\d{1,2}|[A-Za-z]{3})[/.-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/gu;

function rowsOf(text: string, dayFirst: boolean | undefined) {
  return readTransactions(text, { dayFirst })?.transactions.length ?? 0;
}

/** A statement: rows the reader proves, or its words and a run of dates. */
function readsAsStatement(text: string, rows: number) {
  if (rows > 0) return true;
  return statementWords.test(text) && [...text.matchAll(dayLike())].length >= 4;
}

/**
 * One read after the other (WMS10): a page read first, and a table read only for a statement.
 * Started together they cut a statement's wait from 27 s to 12 to 18 s at p50, but every bill and
 * photo then shared the machine with a table read it did not need, and a bill went from about
 * 1 s to 4 to 9 s. Bills and photos are the common case, so they keep the quick path.
 */
export async function readPicture(
  ocr: OcrPort,
  image: OcrImage,
  options: PictureOptions
): Promise<PictureReading | undefined> {
  return (await readPictureAndPage(ocr, image, options)).reading;
}

/**
 * `readPicture`, and the page's own words even where they read as no document, so the card guard
 * can look at every picture that was read, a photo of a card included (FCG3). `page` is undefined
 * where the read found no words or failed; `failed` says which, since a picture the guard could
 * not read is one it could not check (KG1).
 */
export async function readPictureAndPage(
  ocr: OcrPort,
  image: OcrImage,
  options: PictureOptions
): Promise<{
  readonly page: string | undefined;
  readonly reading: PictureReading | undefined;
  readonly failed: boolean;
}> {
  const page = await readScanOrFailed(ocr, image, "page", options.signal);
  if (page === "failed") {
    return { page: undefined, reading: undefined, failed: true };
  }
  if (!page) return { page: undefined, reading: undefined, failed: false };
  return {
    page: page.text,
    reading: await documentReading(ocr, image, options, page),
    failed: false,
  };
}

async function documentReading(
  ocr: OcrPort,
  image: OcrImage,
  options: PictureOptions,
  page: { readonly text: string; readonly ms: number }
): Promise<PictureReading | undefined> {
  const words = page.text.replaceAll(/\s+/gu, "");
  if (
    words.length < options.minChars ||
    figuresIn(page.text).length < options.minFigures
  ) {
    return undefined;
  }
  const pageRows = rowsOf(page.text, options.dayFirst);
  if (!readsAsStatement(page.text, pageRows)) {
    return { text: page.text, kind: "bill", ms: page.ms, rows: 0 };
  }
  const table = await readScan(ocr, image, "statement", options.signal);
  const tableRows = table ? rowsOf(table.text, options.dayFirst) : 0;
  return table && tableRows >= pageRows
    ? {
        text: table.text,
        kind: "statement",
        ms: page.ms + table.ms,
        rows: tableRows,
      }
    : {
        text: page.text,
        kind: "statement",
        ms: page.ms + (table?.ms ?? 0),
        rows: pageRows,
      };
}
