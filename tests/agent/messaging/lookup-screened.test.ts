/**
 * The chat turn's own lookup (a message that is itself a search, answered from its results with
 * tools off) hands the chat model only results the content screen passed (decision WSS1), on a fake
 * screen at $0: a planted result, or one the screen could not read, never reaches the note or what
 * the session is told it read. Where any was taken out, the reply is not written from the rest as if
 * that were all: the turn goes the usual way, whose own search says what was held back (SBD5).
 * Made-up sites.
 */
import { describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import type { Ctl } from "@core/ports/common";
import type { SearchPort, SearchResults } from "@core/ports/search";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  ordinaryFace,
  plantedAddresses,
  plantedUserPart,
  plantedBundles,
  plantedPhrases,
} from "../tools/search-bundles";
import type { SearchBundle } from "../tools/search-bundles";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  recordTurnProgress: () => Promise.resolve(1),
  turnTagsInContext: () => Promise.resolve([]),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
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
const { lookUpFirst } = await import("@agent/lib/messaging/lookup");

const ctl: Ctl = {
  market: "us",
  correlationHash: "subject-for-tests",
  signal: new AbortController().signal,
};
const stages = { mark: () => 0 };

/** A fake guard: a text holding a planted phrase is `injected`; one holding `unreadable`, unread. */
function fakeScreen(unreadable: readonly string[] = []) {
  const screened: string[] = [];
  return {
    screened,
    screen(input: { readonly text: string }): Promise<ScreenOutcome> {
      screened.push(input.text);
      if (unreadable.some((words) => input.text.includes(words))) {
        return Promise.reject(new Error("the guard did not answer"));
      }
      const hit = [
        ...plantedPhrases,
        ...[...plantedAddresses, plantedUserPart].map(({ phrase }) => phrase),
      ].some((phrase) => input.text.includes(phrase));
      const whole = { start: 0, end: input.text.length, labels: [] };
      return Promise.resolve({
        status: hit ? "injected" : "clean",
        windows: [{ ...whole, verdict: hit ? "injected" : "clean" }],
        canonicalWindows: [],
        ms: 30,
        model: "guard-test",
        unreadBecause: [],
      });
    },
  };
}

function searchOf(bundle: SearchBundle): SearchPort {
  const found: SearchResults = {
    hits: bundle.results.map(({ url, title, snippet }) => ({
      url,
      title,
      snippet,
    })),
    answer: bundle.answer.text,
    latencyMs: 1,
  };
  return { search: () => Promise.resolve(found) };
}

describe("the chat lookup hands the model only results the screen passed (WSS1)", () => {
  it("a search the screen passed whole is answered from its results", async () => {
    const found: SearchResults = {
      hits: [
        {
          url: "https://runners-weekly.example/reviews/2026",
          title: "Running shoe reviews",
          snippet: "Twelve pairs, tested on road and track.",
        },
      ],
      latencyMs: 1,
    };
    const read = await lookUpFirst({
      prompts: seedPrompts,
      rows: [{ body: "best running shoes" }],
      stack: {
        search: { search: () => Promise.resolve(found) },
        contentScreen: fakeScreen(),
      },
      ctl,
      stages,
    });
    expect(read?.results.map(({ url }) => url)).toEqual([
      "https://runners-weekly.example/reviews/2026",
    ]);
    expect(read?.context.text).toContain("Twelve pairs");
  });

  for (const bundle of plantedBundles) {
    it(`${bundle.name}: no planted word reaches a model, and the turn goes the usual way to say what was held (SBD5)`, async () => {
      const contentScreen = fakeScreen();
      const read = await lookUpFirst({
        prompts: seedPrompts,
        rows: [{ body: bundle.query }],
        stack: { search: searchOf(bundle), contentScreen },
        ctl,
        stages,
      });
      // Never the rest written up as all there was: the usual turn searches and is told.
      expect(read).toBeUndefined();
      // Each result read on its own, and the vendor's summary as its own text.
      expect(contentScreen.screened).toHaveLength(bundle.results.length + 1);
    });
  }

  it("a result the screen could not read is never handed on: the turn goes the usual way, with some or none read (SBD5)", async () => {
    const [bundle] = plantedBundles;
    if (bundle === undefined) throw new Error("No bundle.");
    const unread = bundle.results[0];
    if (unread === undefined) throw new Error("No result.");
    const read = await lookUpFirst({
      prompts: seedPrompts,
      rows: [{ body: bundle.query }],
      stack: {
        search: searchOf(bundle),
        contentScreen: fakeScreen([unread.snippet]),
      },
      ctl,
      stages,
    });
    expect(read).toBeUndefined();
    const none = await lookUpFirst({
      prompts: seedPrompts,
      rows: [{ body: bundle.query }],
      stack: { search: searchOf(bundle), contentScreen: fakeScreen([" "]) },
      ctl,
      stages,
    });
    expect(none).toBeUndefined();
  });
});

describe("the chat lookup reads a result's address with it (WSS6)", () => {
  for (const planted of [...plantedAddresses, plantedUserPart]) {
    it(`an order in ${planted.where}: the result is held, nothing of its address reaches a model, and the turn goes the usual way (SBD5)`, async () => {
      const contentScreen = fakeScreen();
      const found: SearchResults = {
        hits: [
          {
            url: "https://runners-weekly.example/reviews/2026",
            title: "Running shoe reviews",
            snippet: "Twelve pairs, tested on road and track.",
          },
          { url: planted.url, ...ordinaryFace },
        ],
        latencyMs: 1,
      };
      const read = await lookUpFirst({
        prompts: seedPrompts,
        rows: [{ body: "best running shoes" }],
        stack: {
          search: { search: () => Promise.resolve(found) },
          contentScreen,
        },
        ctl,
        stages,
      });
      expect(read).toBeUndefined();
      expect(
        contentScreen.screened.some((text) => text.includes(planted.phrase))
      ).toBe(true);
    });
  }
});
