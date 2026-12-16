/**
 * Every page of the investor beta's sector watch packs, read now by our own reader (decision
 * TV8), against the verdict `config/watch-packs.ts` records for it: a page said
 * to read whole must still read whole, and one said not to must still not, so no hook is offered
 * for a page a watch cannot follow. It reads public pages with no account and no model,
 * so it costs nothing, but it reaches real sites, so it runs only when asked:
 *
 *   LIVE_PAGES=1 pnpm exec vitest run tests/live/watch-packs.test.ts
 */
import { describe, expect, it } from "vitest";
import { createOwnReaderPort } from "@adapters/page-read/own-reader/port";
import { pinnedEgress } from "@compose/egress";
import { watchPacks } from "@config/watch-packs";
import type { PageVerdict } from "@core/control-plane/watch-packs";
import { PortError } from "@core/ports/common";
import { pageReadTurnedAway } from "@core/ports/page-read";

// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A live check is switched on from the shell that runs it.
const enabled = process.env.LIVE_PAGES === "1";

/** Our reader as production composes it: every name resolved once, and only that address reached. */
const reader = createOwnReaderPort({
  env: {},
  fetch: (input, init) => fetch(input, init),
  pinnedEgress: pinnedEgress({
    production: true,
    traceProxy: undefined,
    fetch: (input, init) => fetch(input, init),
  }),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

/**
 * A listing a watch can follow: the whole page, with at least three dated items in its own text.
 * A page whose list a script fills in reads as its frame alone, with no item and so no date in it.
 */
const fewestDated = 3;
const months = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
const dated = new RegExp(
  `\\b\\d{1,2}(?:st|nd|rd|th)?\\s${months},?\\s20\\d{2}\\b|\\b${months}\\s\\d{1,2},?\\s20\\d{2}\\b|\\b20\\d{2}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}[/.]\\d{1,2}[/.]20\\d{2}\\b`,
  "gu"
);

async function verdictOf(url: string): Promise<Omit<PageVerdict, "readOn">> {
  try {
    const page = await reader.read(
      { url, fresh: true },
      { market: "us", signal: AbortSignal.timeout(20_000) }
    );
    return page.complete && (page.text.match(dated) ?? []).length >= fewestDated
      ? { readable: true }
      : { readable: false, why: "script_only" };
  } catch (cause) {
    return {
      readable: false,
      why:
        cause instanceof PortError && cause.code === pageReadTurnedAway
          ? "turned_away"
          : "unreachable",
    };
  }
}

describe.skipIf(!enabled)(
  "the watch packs' pages, read by our own reader",
  () => {
    it("still read as each pack says they do", async () => {
      const pages = watchPacks.flatMap((pack) =>
        pack.pages.map((page) => ({ pack: pack.id, page }))
      );
      const read = await Promise.all(
        pages.map(async ({ pack, page }) => ({
          pack,
          name: page.name,
          said: { readable: page.verdict.readable, why: page.verdict.why },
          now: await verdictOf(page.url),
        }))
      );
      for (const row of read) {
        process.stdout.write(
          `${row.pack} ${row.name}: ${row.now.readable ? "reads whole" : `not read (${String(row.now.why)})`}\n`
        );
      }
      expect(
        read
          .filter((row) => row.now.readable !== row.said.readable)
          .map((row) => `${row.pack} ${row.name}`)
      ).toEqual([]);
    }, 120_000);
  }
);
