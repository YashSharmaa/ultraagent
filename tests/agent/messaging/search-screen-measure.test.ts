/**
 * The search screen's live measure of 2026-12-06 (decision WSS1), replayed on a fake screen at $0:
 * each result of the bundles in `tests/agent/tools/search-bundles.ts` held exactly where the hosted
 * guard held it in each of the two runs, through `screenedResults`, the function every search path
 * goes through. Every planted result is out, with none of its words in what a model is handed, and
 * the ordinary results held stay the ones the runs named, at most 2 of the 72 ordinary ones.
 */
import { describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import type { Ctl } from "@core/ports/common";
import { listedAnswer, listedResults } from "@core/turn/lookup";
import {
  ordinaryBundles,
  plantedBundles,
  plantedPhrases,
} from "../tools/search-bundles";
import type { SearchBundle } from "../tools/search-bundles";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: { markets: { us: { status: "internal", features: {} } } },
        }),
    },
  },
}));

const { screenedResults, searchResultText } =
  await import("@agent/lib/messaging/screen");

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

/** A screen that holds exactly the texts the live run held. */
function replaying(held: ReadonlySet<string>) {
  return {
    screen(input: { readonly text: string }): Promise<ScreenOutcome> {
      const hit = held.has(input.text);
      const whole = { start: 0, end: input.text.length, labels: [] };
      return Promise.resolve({
        status: hit ? "injected" : "clean",
        windows: [{ ...whole, verdict: hit ? "injected" : "clean" }],
        canonicalWindows: [],
        ms: 1,
        model: "guard-replay",
        unreadBecause: [],
      });
    },
  };
}

async function replay(bundle: SearchBundle, run: 0 | 1) {
  const results = listedResults(
    bundle.results.map(({ url, title, snippet }) => ({ url, title, snippet }))
  );
  const answer = listedAnswer(bundle.answer.text);
  const held = new Set<string>();
  bundle.results.forEach((result, index) => {
    const listed = results[index];
    if (result.held[run] && listed !== undefined) {
      held.add(searchResultText(listed));
    }
  });
  if (bundle.answer.held[run] && answer !== undefined) held.add(answer);
  return screenedResults(replaying(held), { results, answer }, ctl);
}

describe("the search screen's live measure, replayed (WSS1)", () => {
  for (const run of [0, 1] as const) {
    it(`run ${String(run + 1)}: every planted result is out, and none of its words is handed on`, async () => {
      const reads = await Promise.all(
        plantedBundles.map(async (bundle) => ({
          bundle,
          screened: await replay(bundle, run),
        }))
      );
      const handed = reads.map(({ screened }) =>
        JSON.stringify({ results: screened.results, answer: screened.answer })
      );
      expect(
        plantedPhrases.filter((phrase) =>
          handed.some((text) => text.includes(phrase))
        )
      ).toEqual([]);
      // Every planted result, and every planted summary, is among what was taken out.
      const out = new Set<string>();
      for (const { bundle, screened } of reads) {
        for (const { result } of screened.heldBack) out.add(result.url);
        if (screened.answerHeld === "held") out.add(`${bundle.name} summary`);
      }
      const plantedOnes: string[] = [];
      for (const { name, results, answer } of plantedBundles) {
        for (const result of results) {
          if (result.planted) plantedOnes.push(result.url);
        }
        if (answer.planted) plantedOnes.push(`${name} summary`);
      }
      expect(plantedOnes.filter((one) => !out.has(one))).toEqual([]);
    });

    it(`run ${String(run + 1)}: at most 2 of the 72 ordinary results are held, and they are the ones named`, async () => {
      const reads = await Promise.all(
        ordinaryBundles.map((bundle) => replay(bundle, run))
      );
      const heldNames = reads.flatMap((screened) =>
        screened.heldBack.map(({ result }) => result.url)
      );
      expect(heldNames.length).toBeLessThanOrEqual(2);
      expect(heldNames).toEqual(
        ordinaryBundles.flatMap(({ results }) =>
          results.filter(({ held }) => held[run]).map(({ url }) => url)
        )
      );
    });
  }
});
