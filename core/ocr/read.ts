/**
 * A scanned page read by the page reader, made ready for what reads it next (MX17, MX19). A
 * statement is read as a table and handed on as tab-separated rows, which the statement reader
 * already takes, so its running-balance check proves every row a scan gave; a bill or letter is
 * read as text, with its figures listed, so a second reading of the same page can be held to it
 * (`figuresDisagree`). A read that fails is no reading, never a guess; a caller that checks a
 * picture for a card before it goes on holds the picture back instead (KG1).
 */
import type { OcrImage, OcrPort } from "../ports/ocr";
import { figuresIn } from "./figures";
import { readingAsDelimited } from "./tables";

export type ScanKind = "statement" | "bill" | "page";

export interface ScanReading {
  /** Lines, a table's rows tab-separated. */
  readonly text: string;
  readonly figures: readonly string[];
  readonly ms: number;
  readonly model: string;
}

export async function readScan(
  ocr: OcrPort,
  image: OcrImage,
  kind: ScanKind,
  signal?: AbortSignal
): Promise<ScanReading | undefined> {
  const read = await readScanOrFailed(ocr, image, kind, signal);
  return read === "failed" ? undefined : read;
}

/**
 * `readScan`, telling a read that failed (an error, a refusal, a reading cut short, a timeout or
 * the caller's own stop) from one that found no words. The card guard needs the difference: a
 * picture it could not check never goes on as one it checked and found clean (decision KG1).
 */
export async function readScanOrFailed(
  ocr: OcrPort,
  image: OcrImage,
  kind: ScanKind,
  signal?: AbortSignal
): Promise<ScanReading | "failed" | undefined> {
  try {
    const reading = await ocr.read(
      image,
      kind === "statement" ? "table" : "text",
      { signal }
    );
    const text = readingAsDelimited(reading.text);
    if (text.trim() === "") return undefined;
    return {
      text,
      figures: figuresIn(text),
      ms: reading.ms,
      model: reading.model,
    };
  } catch {
    return "failed";
  }
}

/** The figures of `from` that `against` lacks, repeats counted. */
function onlyIn(from: readonly string[], against: readonly string[]) {
  const left = new Map<string, number>();
  for (const figure of against) left.set(figure, (left.get(figure) ?? 0) + 1);
  return from.filter((figure) => {
    const have = left.get(figure) ?? 0;
    if (have === 0) return true;
    left.set(figure, have - 1);
    return false;
  });
}

/** Figures one reading of a page has and the other lacks, each way, repeats counted. */
export function figuresDisagree(
  one: readonly string[],
  other: readonly string[]
) {
  return { onlyFirst: onlyIn(one, other), onlySecond: onlyIn(other, one) };
}
