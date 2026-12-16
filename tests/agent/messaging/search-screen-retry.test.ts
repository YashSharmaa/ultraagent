/**
 * A search result the guard failed on or did not answer is asked once more before it is held
 * (decision WSS11). The v0.33.33 gate's `e2e-errands` lost a job's one search result to one guard
 * check of 71 that went unanswered: the result was held as unchecked, its address was never
 * listed, and the job could not open the page it needed. Now such a result is asked again once,
 * after a short jittered wait inside the read's own budget, and counted by what that came to on
 * `content_screen.search_retry`'s closed list; still unchecked, it is held and said as before; and a
 * guard that is down still hands on nothing. Made-up sites, a stand-in guard, $0.
 */
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { screenWithSettings } from "@compose/gated-ports/content-screen";
import { keptVerdicts } from "@core/content-screen/screen";
import type { ScreenOutcome } from "@core/content-screen/screen";
import type { Ctl } from "@core/ports/common";
import {
  ScreenUnavailableError,
  screenUnavailable,
} from "@core/ports/content-screen";
import type { ContentScreenPort } from "@core/ports/content-screen";
import type { ScreenLike } from "@agent/lib/messaging/screen";
import { closeCounterLabels } from "@core/telemetry/counters";
import { contentScreenConfig } from "@config/settings";

const metrics: {
  readonly name: string;
  readonly labels: Readonly<Record<string, string | undefined>>;
}[] = [];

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
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: (
    name: string,
    _value: number,
    labels: Readonly<Record<string, string | undefined>>
  ) => {
    metrics.push({ name, labels });
  },
}));

const { screenedResults, screenedSearchFor, searchResultText } =
  await import("@agent/lib/messaging/screen");

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

function resultsOf(count: number, search = 0) {
  return Array.from({ length: count }, (_, index) => ({
    url: `https://rail${String(search)}.example/route-${String(index)}`,
    title: `Route ${String(index)} timetable`,
    snippet: `Trains on route ${String(index)}, twice a day, seats from 400.`,
  }));
}

function outcomeOf(
  text: string,
  status: ScreenOutcome["status"],
  unreadBecause: readonly string[] = []
): ScreenOutcome {
  const whole = { start: 0, end: text.length, labels: [] };
  return {
    status,
    windows: [
      {
        ...whole,
        verdict:
          status === "unscreened"
            ? "unread"
            : status === "injected"
              ? "injected"
              : "clean",
      },
    ],
    canonicalWindows: [],
    ms: 1,
    model: "guard-stand-in",
    unreadBecause,
  };
}

/** A screen that answers each text by `verdict`, counting how often each was asked. */
function screenBy(
  verdict: (text: string, asked: number) => ScreenOutcome["status"] | "gone"
) {
  const asked = new Map<string, number>();
  return {
    asked,
    screen(input: { readonly text: string }): Promise<ScreenOutcome> {
      const times = (asked.get(input.text) ?? 0) + 1;
      asked.set(input.text, times);
      const said = verdict(input.text, times);
      // An unanswered check, as `screenText` folds one: unscreened, the guard unavailable.
      return Promise.resolve(
        said === "gone"
          ? outcomeOf(input.text, "unscreened", [screenUnavailable])
          : outcomeOf(input.text, said)
      );
    },
  };
}

describe("a queued search result waits for a slot until the search's own budget (OPA7)", () => {
  it("asks the screen to end its wait with the budget, never at guardWaitMs from when all began", async () => {
    const asked: Parameters<ScreenLike["screen"]>[3][] = [];
    const screen: ScreenLike = {
      screen(
        input: { readonly text: string },
        _ctl: Ctl,
        _now?: () => number,
        how?: Parameters<ScreenLike["screen"]>[3]
      ): Promise<ScreenOutcome> {
        asked.push(how);
        return Promise.resolve(outcomeOf(input.text, "clean"));
      },
    };
    await screenedResults(screen, { results: resultsOf(2) }, ctl, {
      queued: true,
    });
    expect(asked).toEqual([
      { queued: true, untilBudget: true, whole: true },
      { queued: true, untilBudget: true, whole: true },
    ]);
    asked.length = 0;
    await screenedResults(screen, { results: resultsOf(1) }, ctl, {
      queued: false,
    });
    expect(asked).toEqual([{ whole: true }]);
  });
});

describe("a search result the guard did not answer is asked once more (WSS11)", () => {
  const found = resultsOf(3);
  const [, middle] = found;
  if (middle === undefined) throw new Error("Three results were made.");
  const second = searchResultText(middle);

  it("one unanswered check: asked again, it passes and is handed on", async () => {
    const screen = screenBy((text, asked) =>
      text === second && asked === 1 ? "gone" : "clean"
    );
    const screened = await screenedResults(screen, { results: found }, ctl);
    expect(screened.results).toEqual(found);
    expect(screened.heldBack).toEqual([]);
    expect(screened.status).toBe("clean");
    expect(screened.retried).toEqual(["passed"]);
    expect(screen.asked.get(second)).toBe(2);
    // Only that one was asked again.
    expect([...screen.asked.values()].toSorted((a, b) => a - b)).toEqual([
      1, 1, 2,
    ]);
  });

  it("asked again and held by the screen: out, as any held result is", async () => {
    const screen = screenBy((text, asked) =>
      text === second ? (asked === 1 ? "gone" : "injected") : "clean"
    );
    const screened = await screenedResults(screen, { results: found }, ctl);
    expect(screened.heldBack.map(({ why }) => why)).toEqual(["held"]);
    expect(screened.status).toBe("injected");
    expect(screened.retried).toEqual(["held"]);
  });

  it("still unanswered on its second ask: held as unchecked and said as before, asked only once more", async () => {
    const screen = screenBy((text) => (text === second ? "gone" : "clean"));
    const screened = await screenedResults(screen, { results: found }, ctl);
    expect(screened.results).toEqual([found[0], found[2]]);
    expect(screened.heldBack).toEqual([{ result: found[1], why: "unchecked" }]);
    expect(screened.status).toBe("clean");
    expect(screened.retried).toEqual(["unchecked"]);
    expect(screen.asked.get(second)).toBe(2);
  });

  it("a guard that is down: every result asked once more, none handed on, the search unscreened", async () => {
    const screen = screenBy(() => "gone");
    const screened = await screenedResults(
      screen,
      { results: found, answer: "Trains run twice a day." },
      ctl
    );
    expect(screened.results).toEqual([]);
    expect(screened.answer).toBeUndefined();
    expect(screened.status).toBe("unscreened");
    expect(screened.heldBack.map(({ why }) => why)).toEqual([
      "unchecked",
      "unchecked",
      "unchecked",
    ]);
    expect(screened.answerHeld).toBe("unchecked");
    expect([...screen.asked.values()]).toEqual([2, 2, 2, 2]);
  });

  it("a guard that throws: the same, held and asked only once more", async () => {
    const asked: string[] = [];
    const screened = await screenedResults(
      {
        screen: (input: { readonly text: string }) => {
          asked.push(input.text);
          return Promise.reject(new Error("the guard did not answer"));
        },
      },
      { results: found },
      ctl
    );
    expect(screened.results).toEqual([]);
    expect(screened.status).toBe("unscreened");
    expect(asked).toHaveLength(6);
  });

  it("a read the budget cut off, or a text too long, is not asked again", async () => {
    const asked = new Map<string, number>();
    const screened = await screenedResults(
      {
        screen: (input: { readonly text: string }) => {
          asked.set(input.text, (asked.get(input.text) ?? 0) + 1);
          return Promise.resolve(
            input.text === second
              ? outcomeOf(input.text, "unscreened", ["too_long"])
              : outcomeOf(input.text, "unscreened", ["aborted"])
          );
        },
      },
      { results: found },
      ctl
    );
    expect(screened.retried).toEqual([]);
    expect(screened.heldBack.map(({ why }) => why)).toEqual([
      "late",
      "unchecked",
      "late",
    ]);
    expect([...asked.values()]).toEqual([1, 1, 1]);
  });

  it("where the budget ends before the second ask, nothing is asked again and it is counted as no time", async () => {
    const budget = new AbortController();
    const screen = screenBy((text) => {
      if (text === second) budget.abort();
      return text === second ? "gone" : "clean";
    });
    const screened = await screenedResults(
      screen,
      { results: found },
      { ...ctl, signal: budget.signal }
    );
    expect(screened.retried).toEqual(["no_time"]);
    expect(screened.heldBack).toEqual([{ result: found[1], why: "unchecked" }]);
    expect(screen.asked.get(second)).toBe(1);
  });

  it("is counted on content_screen.search_retry, on its closed list, codes only", async () => {
    metrics.length = 0;
    const screen = screenBy((text, asked) =>
      text === second && asked === 1 ? "gone" : "clean"
    );
    await screenedSearchFor(screen, { results: found }, ctl);
    const retries = metrics.filter(
      ({ name }) => name === "content_screen.search_retry"
    );
    expect(retries).toEqual([
      {
        name: "content_screen.search_retry",
        labels: { market: "us", outcome: "passed" },
      },
    ]);
    // Every code it can say is on the label's closed list, and no label is one it may not carry.
    for (const outcome of ["passed", "held", "unchecked", "late", "no_time"]) {
      const closed = closeCounterLabels("content_screen.search_retry", {
        market: "us",
        outcome,
      });
      expect(closed).toMatchObject({ notAllowed: 0, offList: 0 });
    }
    expect(
      closeCounterLabels("content_screen.search_retry", {
        market: "us",
        outcome: "rail0.example",
      }).offList
    ).toBe(1);
    // The checks are counted once a text, by the verdict it was handed on by.
    expect(
      metrics.filter(({ name }) => name === "content_screen.checks")
    ).toHaveLength(3);
  });
});

/**
 * A draw in [0, 1) fixed by the seed and a key alone (a SHA-256 of both), so which check goes
 * unanswered hangs neither on the order the checks happen to be sent in nor on the last draw.
 */
function drawFor(seed: number, key: string) {
  return (
    createHash("sha256")
      .update(`${String(seed)}\u0000${key}`)
      .digest()
      .readUInt32BE(0) / 4_294_967_296
  );
}

/**
 * A stand-in guard on the production settings' reads (`screenWithSettings`, a list item's, as a
 * search's results are read), with the process's kept verdicts as production keeps them (CO-3), so
 * a text asked again sends only the checks that were not answered. Every check is clean, but one in
 * `every` goes unanswered at random: each check alone (`per: "check"`, about four checks to a
 * result), or a whole read at once (`per: "read"`, every check of it); or, `down`, none answers.
 * `reads` counts the texts the screen was asked to read.
 */
function standInGuard(input: {
  readonly every?: number;
  readonly seed?: number;
  readonly per?: "check" | "read";
  readonly down?: boolean;
}) {
  const seed = input.seed ?? 1;
  const every = input.every ?? 20;
  /** How often each key has been drawn for: a check's words, or a read's text, asked again. */
  const draws = new Map<string, number>();
  const unanswered = (key: string) => {
    const nth = (draws.get(key) ?? 0) + 1;
    draws.set(key, nth);
    return drawFor(seed, `${key}\u0000${String(nth)}`) < 1 / every;
  };
  let checks = 0;
  let dropped = 0;
  let reads = 0;
  const portFor = (gone: boolean): ContentScreenPort => ({
    maxChars: 2000,
    screen: (request) => {
      checks += 1;
      if (gone || (input.per !== "read" && unanswered(request.text))) {
        dropped += 1;
        return Promise.reject(
          new ScreenUnavailableError("The guard did not answer.")
        );
      }
      return Promise.resolve({
        verdict: "clean",
        labels: [],
        model: "guard-stand-in",
      });
    },
  });
  const kept = keptVerdicts({
    maxEntries: 10_000,
    keepMs: contentScreenConfig.verdictKeepMs,
    now: Date.now,
  });
  return {
    counts: () => ({ checks, dropped, reads }),
    screen: {
      screen: (
        text: { readonly text: string; readonly source: "web_page" },
        on: Ctl
      ) => {
        reads += 1;
        const gone =
          input.down === true ||
          (input.per === "read" && unanswered(text.text));
        return screenWithSettings(
          portFor(gone),
          text,
          on,
          Date.now,
          undefined,
          false,
          { verdicts: kept, key: "guard-stand-in" },
          true
        );
      },
    },
  };
}

/** Forty searches of twelve results each, every result its own made-up site. */
async function fortySearches(
  screen: ReturnType<typeof standInGuard>["screen"]
) {
  return Promise.all(
    Array.from({ length: 40 }, (_, search) =>
      screenedResults(screen, { results: resultsOf(12, search) }, ctl)
    )
  );
}

/**
 * Before: a result whose first read went unanswered was held there and then, so each one asked
 * again is one a search lost before WSS11. After: those still unanswered on the second ask.
 */
async function measure(guard: ReturnType<typeof standInGuard>, what: string) {
  const searches = await fortySearches(guard.screen);
  const before = searches.reduce(
    (sum, screened) => sum + screened.retried.length,
    0
  );
  const after = searches.reduce(
    (sum, screened) =>
      sum + screened.heldBack.filter(({ why }) => why === "unchecked").length,
    0
  );
  const handed = searches.reduce(
    (sum, screened) => sum + screened.results.length,
    0
  );
  const { checks, dropped, reads } = guard.counts();
  console.log(
    `stand-in guard, ${what}: ${String(reads)} reads, ${String(checks)} checks, ${String(dropped)} dropped; results lost before ${String(before)} of 480, after ${String(after)}; handed on ${String(handed)}`
  );
  expect(reads).toBe(480 + before);
  expect(handed + after).toBe(480);
  return { before, after };
}

describe("the measure: a guard that leaves one in twenty unanswered, over forty searches of twelve results (WSS11)", () => {
  it("one read in twenty unanswered: 17 results lost before, none after", async () => {
    // Ten seeds: 17 to 26 before, 0 to 3 after, 1.1 on average (WSS11).
    const { before, after } = await measure(
      standInGuard({ every: 20, seed: 20_261_207, per: "read" }),
      "1 read in 20 dropped"
    );
    expect(before).toBe(17);
    expect(after).toBe(0);
  });

  it("one check in twenty unanswered (about four to a result): 62 results lost before, 2 after", async () => {
    // Harsher than the gate's run (1 check of 71): a result is lost only where a check that went
    // unanswered goes unanswered again, about one in twenty of before. Ten seeds: 50 to 81 before,
    // 1 to 10 after, 3.5 on average (WSS11).
    const { before, after } = await measure(
      standInGuard({ every: 20, seed: 20_261_207, per: "check" }),
      "1 check in 20 dropped"
    );
    expect(before).toBe(62);
    expect(after).toBe(2);
  });

  it("a guard that is down still hands on nothing, in any of the forty, each result asked twice", async () => {
    const guard = standInGuard({ down: true });
    const searches = await fortySearches(guard.screen);
    expect(searches.flatMap((screened) => screened.results)).toEqual([]);
    expect(searches.every((screened) => screened.status === "unscreened")).toBe(
      true
    );
    expect(guard.counts().reads).toBe(40 * 12 * 2);
  });
});
