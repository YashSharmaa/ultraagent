/**
 * One map of screened words for a job's readings as its worker ends (sc-fix, the cost finding): the
 * figure reading, the readings of what a fact is about, of a reason, of a line of ours and of a gap
 * each screened the same facts and claims again, a few at a time, with nothing shared, so a ranking
 * of ten options waited on the same words being screened four times over. Each distinct text is
 * screened once for the job: a later reading of the same words waits on the first one's read. A
 * read that failed, or that the screen held, is held for every reading alike, so nothing is ever
 * asked about on a second try's words. Lives for one job's conclusion only, never across jobs.
 */
import type { ScreenedRead } from "../messaging/screen";

export type ScreenCache = Map<string, Promise<ScreenedRead | undefined>>;

/** A fresh map for one job's conclusion. */
export function newScreenCache(): ScreenCache {
  return new Map();
}

/** The read of these very words, screened once for the job through `read` where none is yet. */
export function screenedOnce(
  cache: ScreenCache | undefined,
  text: string,
  read: () => Promise<ScreenedRead | undefined>
): Promise<ScreenedRead | undefined> {
  if (cache === undefined) return read();
  const kept = cache.get(text);
  if (kept !== undefined) return kept;
  const reading = read().catch(() => undefined);
  cache.set(text, reading);
  return reading;
}
