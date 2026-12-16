/**
 * Sector watch packs for the investor beta (decision TV8): their shape, and
 * which may be offered. The packs themselves name public pages, so they live in the control plane's
 * file (`config/watch-packs.ts`), where a person edits them and core never names a host (decision
 * B4X). For each sector its one-line hook, the public pages a tester could ask us
 * to watch, with the words worth watching for, and what our own reader made of each page when it
 * was last read. A page loaded by script reads as empty to our reader, and a site can turn it away,
 * so a hook is offered only for a page our reader read whole. `tests/live/watch-packs.test.ts`
 * reads every page again, when asked, and fails on any page whose verdict there no longer holds.
 * Data only, and no person in it: public pages, read with no account.
 */

/** What our own reader made of a page, on the day it was read. */
export interface PageVerdict {
  /** `YYYY-MM-DD`, the day of the read. */
  readonly readOn: string;
  /**
   * Read whole: the page and the dated items it lists, which a watch can follow, not a shell whose
   * list a script fills in, a block or a timeout.
   */
  readonly readable: boolean;
  /** Why not, as a code, where it was not. */
  readonly why?: "turned_away" | "script_only" | "unreachable" | undefined;
}

interface WatchPage {
  readonly name: string;
  readonly url: string;
  /** Words a watch on it might listen for, to offer as an example. */
  readonly words: readonly string[];
  readonly verdict: PageVerdict;
}

export interface WatchPack {
  readonly id: string;
  readonly sector: string;
  /** The markets whose investors the pack is for. */
  readonly markets: readonly string[];
  /** The pack's one-line hook, shown only where a page reads whole. */
  readonly hook: string;
  readonly pages: readonly WatchPage[];
}

/** The packs whose hook may be shown: those with at least one page our reader reads whole. */
export function quotablePacks(packs: readonly WatchPack[]) {
  return packs.filter((pack) =>
    pack.pages.some((page) => page.verdict.readable)
  );
}
