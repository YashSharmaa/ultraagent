/**
 * The end of an act's stretch (decision BW51), by the adapter's own clock: a hop begun at its
 * settle wait plus `transitMs` is still the act's, one begun a second later is `late`, and a hop of
 * a tab opened after the stretch closed is none of the act's. Fifth cold check, on a driver that
 * only emits the events `causes.ts` listens to.
 */
import { EventEmitter } from "node:events";
import type { BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { newCauses } from "../causes";

function tab() {
  const events = new EventEmitter();
  const frame = { page: () => page, url: () => "about:blank" };
  const page = Object.assign(events, { mainFrame: () => frame });
  return { page, frame };
}

function driver() {
  const events = new EventEmitter();
  let clock = 0;
  // SAFETY: causes.ts reads only `on("request")` and `on("requestfailed")` of the context.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The events causes.ts uses.
  const context: BrowserContext = events as never;
  const causes = newCauses(context, () => clock, 15_000);
  const go = (on: ReturnType<typeof tab>, url: string) => {
    events.emit("request", {
      isNavigationRequest: () => true,
      frame: () => on.frame,
      url: () => url,
    });
  };
  return {
    causes,
    go,
    at: (ms: number) => {
      clock = ms;
    },
    page: (on: ReturnType<typeof tab>): Page =>
      // SAFETY: causes.ts reads only `on("framenavigated")` and `mainFrame()` of a tab.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As above.
      on.page as never,
  };
}

describe("the end of an act's stretch (BW51)", () => {
  it("a hop at the bound is the act's; one a second past it is late", () => {
    const one = tab();
    const run = driver();
    run.causes.watch(run.page(one));
    run.causes.begin(run.page(one));
    run.at(1_000);
    run.causes.settled();
    run.at(16_000);
    run.go(one, "http://other-b.example/at-bound");
    run.at(17_000);
    run.go(one, "http://other-b.example/one-past");
    expect(run.causes.journey()?.hops).toEqual([
      { url: "http://other-b.example/at-bound", late: false },
      { url: "http://other-b.example/one-past", late: true },
    ]);
  });

  it("a tab opened after the stretch closed is not the act's; one opened inside it is", () => {
    const first = tab();
    const inside = tab();
    const after = tab();
    const run = driver();
    run.causes.watch(run.page(first));
    run.causes.begin(run.page(first));
    run.causes.settled();
    run.at(5_000);
    run.causes.watch(run.page(inside));
    run.go(inside, "http://pay-g.example/window");
    run.at(15_001);
    run.causes.watch(run.page(after));
    run.go(after, "http://evil-e.example/late-window");
    expect(run.causes.journey()?.hops).toEqual([
      { url: "http://pay-g.example/window", late: false },
    ]);
  });

  it("a new act's journey never carries the last one's hops", () => {
    const one = tab();
    const run = driver();
    run.causes.watch(run.page(one));
    run.causes.begin(run.page(one));
    run.go(one, "http://first-a.example/next");
    run.causes.settled();
    run.causes.begin(run.page(one));
    expect(run.causes.journey()).toEqual({ act: 2, hops: [] });
  });
});
