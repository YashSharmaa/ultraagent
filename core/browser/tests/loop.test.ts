import { describe, expect, it } from "vitest";
import {
  actionKey,
  bookingLike,
  countCall,
  loopStopLine,
  loopVerdict,
  newLoop,
  recordAction,
} from "../loop";
import type { LoopState } from "../loop";

const page = (fingerprint: string) => ({
  url: "https://book.example/a",
  fingerprint,
});

function repeat(loop: LoopState, times: number, key = "e1") {
  let state = loop;
  for (let index = 0; index < times; index += 1) {
    state = recordAction(
      state,
      { type: "click", ref: key },
      page(String(index)),
      page(String(index + 1)),
      false
    );
  }
  return state;
}

describe("the step loop", () => {
  it("nudges one action repeated 5, 8 and 12 times in 20, and never blocks it", () => {
    expect(loopVerdict(repeat(newLoop(), 4), 0).nudge).toMatch(
      /three times in the last six/u
    );
    expect(loopVerdict(repeat(newLoop(), 5), 0).nudge).toMatch(
      /5 times[^]*reconsider/u
    );
    expect(loopVerdict(repeat(newLoop(), 8), 0).nudge).toMatch(
      /8 times[^]*still making progress/u
    );
    expect(loopVerdict(repeat(newLoop(), 12), 0).nudge).toMatch(
      /12 times[^]*different approach/u
    );
    expect(loopVerdict(repeat(newLoop(), 12), 0).stop).toBeUndefined();
    expect(loopVerdict(repeat(newLoop(), 2), 0).nudge).toBeUndefined();
  });

  it("stops after four actions in a row that leave the page as it was", () => {
    let loop = newLoop();
    for (let index = 0; index < 4; index += 1) {
      loop = recordAction(
        loop,
        { type: "scroll", pages: 1 },
        page("same"),
        page("same"),
        false
      );
    }
    expect(loopVerdict(loop, 0).stop).toBe("stall");
    const moved = recordAction(
      loop,
      { type: "scroll", pages: 1 },
      page("same"),
      page("new"),
      false
    );
    expect(loopVerdict(moved, 0).stop).toBeUndefined();
  });

  it("stops after three presses in a row that did nothing", () => {
    let loop = newLoop();
    for (const fingerprint of ["a", "b", "c"]) {
      loop = recordAction(
        loop,
        { type: "click", ref: fingerprint },
        page(fingerprint),
        page(`${fingerprint}2`),
        true
      );
    }
    expect(loopVerdict(loop, 0).stop).toBe("no_effect");
  });

  it("counts the budget in model calls, warns once at three quarters, and gives a booking more", () => {
    let loop = newLoop();
    for (let index = 0; index < 11; index += 1) loop = countCall(loop);
    expect(loopVerdict(loop, 0).warn).toBeUndefined();
    loop = countCall(loop);
    expect(loopVerdict(loop, 0).warn).toMatch(/Three quarters/u);
    expect(loopVerdict({ ...loop, warned: true }, 0).warn).toBeUndefined();
    expect(loopVerdict({ ...loop, calls: 15 }, 0).stop).toBe("calls");
    expect(
      loopVerdict({ ...loop, calls: 15, booking: true }, 0).stop
    ).toBeUndefined();
    expect(
      loopVerdict({ ...loop, booking: true, warned: false }, 136_000).warn
    ).toMatch(/180 seconds/u);
  });

  it("keys a click by its element and a fill by its element and words", () => {
    expect(actionKey({ type: "click", ref: "e4" })).toBe("click|e4");
    expect(actionKey({ type: "fill", ref: "e4", text: " Lisbon " })).toBe(
      "fill|e4|lisbon"
    );
    expect(actionKey({ type: "scroll", pages: -1 })).toBe("scroll|up|");
  });

  it("knows a booking by its words", () => {
    expect(bookingLike("Reserve a table for 2")).toBe(true);
    expect(bookingLike("Opening hours and menu")).toBe(false);
  });

  it("gives a call back for each new page reached, so thirty pages fit, up to twice the budget", () => {
    let loop = newLoop(true);
    for (let step = 0; step < 33; step += 1) {
      loop = countCall(loop);
      loop = recordAction(
        loop,
        { type: "click", ref: `e${String(step)}` },
        {
          url: `https://book.example/steps?n=${String(step)}`,
          fingerprint: "a",
        },
        {
          url: `https://book.example/steps?n=${String(step + 1)}`,
          fingerprint: "b",
        },
        false
      );
    }
    expect(loopVerdict(loop, 60_000).stop).toBeUndefined();
    // Round in circles on pages already reached, nothing more is earned.
    expect(loopVerdict({ ...loop, calls: 60 }, 60_000).stop).toBe("calls");
  });
});

describe("the stop line for a run out of calls (cold audit 283)", () => {
  it("names no count, since reaching new pages raises the limit past the base figure", () => {
    expect(loopStopLine("calls", false)).not.toMatch(/\d/u);
    expect(loopStopLine("calls", true)).not.toMatch(/\d/u);
  });
});
