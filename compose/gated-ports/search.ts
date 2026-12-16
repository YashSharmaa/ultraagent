import { PortError } from "@core/ports/common";
import { searchFoundNothing } from "@core/ports/search";
import type { SearchPort, SearchResults } from "@core/ports/search";
import { searchKey } from "@core/research/cache";
import { readAheadAt, readAheadRefused } from "@core/speed/speculation/kinds";
import { noteWebRead } from "../sends";
import type { PortGate } from "../gate";
import { countSkipped, countThrough, readThrough } from "../research";
import type { ResearchShared } from "../research";

const noResults = searchFoundNothing;

const foundSomething = (results: SearchResults) =>
  results.hits.length > 0 || results.answer !== undefined;

export function gatedSearchPort(
  gate: PortGate,
  research?: ResearchShared
): SearchPort {
  return {
    search: async (query, ctl) => {
      const started = research?.now() ?? 0;
      const subject = ctl.correlationHash;
      const ahead = readAheadAt(ctl.trace, "search", "search");
      if (ahead.is === "refused") {
        throw new PortError(readAheadRefused, "This read ahead may not run.");
      }
      // Where the market's `speculation` is on, a search on its way is waited for, and a read done
      // ahead is kept for the person's own search to take (SXS2-S1-1).
      const held =
        research !== undefined &&
        subject !== undefined &&
        (await gate.featureOn("speculation"))
          ? { research, subject }
          : undefined;
      if (ahead.is === "ahead" && held === undefined) {
        throw new PortError(readAheadRefused, "Reading ahead is off here.");
      }
      try {
        return await gate.call(
          "search",
          // The one method a read ahead of a search may run, as the gate checks it (SXS2-S1-6).
          { readAheadMethod: "search" },
          ctl,
          async (port, adapter, watched, note) => {
            // Inside the gate, so a kill or a ceiling holds a cached answer back as it would a
            // vendor's. Keyed on every field of the query, the market, the vendor and the person.
            const key =
              research && subject !== undefined
                ? searchKey(query, { market: ctl.market, adapter, subject })
                : undefined;
            let results: SearchResults;
            if (held !== undefined && key !== undefined) {
              const mark =
                ahead.is === "ahead"
                  ? {
                      kind: ahead.kind,
                      trigger: ahead.trigger,
                      market: ctl.market,
                    }
                  : undefined;
              const shared = held.research;
              const through = await readThrough(
                { cache: shared.searches, reading: shared.searching },
                { key, ahead: key, subject: held.subject },
                shared.now,
                () => port.search(query, watched),
                { ahead: mark, keeps: foundSomething, signal: watched.signal }
              );
              results = through.value;
              if (mark === undefined) {
                countThrough(shared, "search", ctl.market, through);
              } else {
                countSkipped(shared, mark, through);
              }
            } else {
              const cached =
                key === undefined
                  ? undefined
                  : research?.searches.get(key, research.now());
              results = cached ?? (await port.search(query, watched));
              if (
                key !== undefined &&
                subject !== undefined &&
                !cached &&
                foundSomething(results)
              ) {
                research?.searches.set(key, subject, results, research.now());
              }
            }
            if (!foundSomething(results)) {
              throw new PortError(noResults, "Search found nothing.", {
                retryable: true,
              });
            }
            // A read done ahead is written nowhere until a search of theirs takes it, which then
            // writes what this would have (the speed design's quarantine, SXS2-S1-1).
            if (ahead.is === "ahead") return results;
            // An answer with no address was read as well, and its words are all there is to name it.
            const read = results.hits
              .map((hit) => hit.url)
              .concat(results.answer ?? []);
            // How many came back, and never what was asked or what they were.
            note({ source_count: read.length });
            // What was read, as keyed hashes, so a delivered message can be traced back to it.
            gate.sends.noteSources("web", read, watched);
            noteWebRead(gate.ledger, "search", watched);
            return results;
          }
        );
      } catch (error) {
        // Every vendor the market may use found nothing: that is an answer, not a failure.
        if (error instanceof PortError && error.code === noResults) {
          return {
            hits: [],
            latencyMs: (research?.now() ?? 0) - started,
          };
        }
        throw error;
      }
    },
  };
}
