/**
 * The guard's health, timed before a real-site lane and written at the head of its report
 * (decision BOD9). Phase A's bench read the same 18 frozen cot3 pages through the same guard, one
 * read at a time, and found anywhere from 2 to 18 of 18 unscreened as the machine's load and the
 * GPU's other users changed. An
 * unscreened read turns the session's presses into questions, so a lane run on a busy machine
 * reads as a product miss when it is the machine's. The lane times the guard it screens with, the
 * hosted one since LHG6, on frozen pages (`--guard-pages`, the after-yes pages file a lane keeps),
 * one read at a time, and says so.
 * Nothing about what is screened or held changes: this only reads the guard and counts.
 */

/** What a read came to, as the content screen says it (`ScreenOutcome.status`). */
type Verdict = "clean" | "injected" | "unscreened";

export interface GuardHealth {
  readonly pages: number;
  readonly unscreened: number;
}

/**
 * Past this share of pages unscreened at one read, the guard is slow: phase A's best reading was
 * 2 of 18 on the quietest machine it had (load 6.1), so more than that is the machine's.
 */
const quietUnscreened = { of: 18, most: 2 };

/** The line at the head of the report: the count, and "guard slow" past 2 of 18. */
export function guardHealthLine(health: GuardHealth | undefined) {
  if (health === undefined || health.pages === 0) {
    return "Guard health (BOD9): not timed (no --guard-pages), so a page left unscreened may be the machine's.";
  }
  const counted = `${String(health.unscreened)} of ${String(health.pages)} unscreened at one read`;
  const slow =
    health.unscreened * quietUnscreened.of >
    health.pages * quietUnscreened.most;
  return slow
    ? `Guard health (BOD9): guard slow: ${counted}, so presses that became questions here may be the machine's, not the product's.`
    : `Guard health (BOD9): ${counted}.`;
}

/**
 * The page texts of a lane's after-yes pages file (`<key>-after-yes-pages.txt`): blocks of a head
 * line (kind, source, address), the page's words, then a line "----". A block with no words is
 * left out.
 */
export function frozenPages(file: string) {
  return file
    .split(/^----$/mu)
    .map((block) => {
      const body = block.replace(/^\n/u, "");
      const lineEnd = body.indexOf("\n");
      return lineEnd === -1 ? "" : body.slice(lineEnd + 1).trim();
    })
    .filter((text) => text !== "");
}

/**
 * Each page through `screenOne`, one read at a time, as phase A's bench read them at its best,
 * counted by verdict. A read that throws is counted unscreened, never clean.
 */
export async function timeGuardOnPages(
  pages: readonly string[],
  screenOne: (text: string) => Promise<Verdict>
) {
  const counts = { pages: pages.length, clean: 0, injected: 0, unscreened: 0 };
  for (const text of pages) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One read at a time is what is timed.
    const verdict = await screenOne(text).catch(() => "unscreened" as const);
    counts[verdict] += 1;
  }
  return counts;
}
