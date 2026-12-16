import { describe, expect, it } from "vitest";
import { burstTimings, burstWaitMs, looksLikeFragment } from "../burst";

describe("fragment detection", () => {
  it.each([
    "what's the weather in",
    "so i was thinking about the",
    "hey so",
    "wait",
    "also",
    "ok so",
    "my flight is on friday and",
    "the address is:",
    "well...",
    "first of all,",
    "because of the (",
  ])("treats %j as unfinished", (text) => {
    expect(looksLikeFragment(text)).toBe(true);
  });

  it.each([
    "hi",
    "hey",
    "thanks",
    "ok",
    "like",
    "cool",
    "no",
    "what's the weather in delhi",
    "book a table for 2 at 7",
    "is it raining?",
    "that's it.",
    "haha 😂",
    "",
  ])("treats %j as finished", (text) => {
    expect(looksLikeFragment(text)).toBe(false);
  });
});

describe("the burst window", () => {
  it("is the contract's 350 ms for a finished message", () => {
    expect(burstWaitMs({ text: "hello there", waitedMs: 0 })).toBe(350);
  });

  it("is the contract's 1500 ms for a fragment", () => {
    expect(burstWaitMs({ text: "so i was thinking", waitedMs: 0 })).toBe(350);
    expect(burstWaitMs({ text: "so i was thinking about", waitedMs: 0 })).toBe(
      1500
    );
  });

  it("never lets a burst hold someone past the cap", () => {
    expect(
      burstWaitMs({ text: "and then", waitedMs: burstTimings.capMs - 100 })
    ).toBe(100);
    expect(burstWaitMs({ text: "and then", waitedMs: 60_000 })).toBe(0);
  });
});

describe("a clock that disagrees", () => {
  // created_at rounds to the millisecond, so an age read right away can be just below zero.
  it("treats a negative age as no wait at all, and does not throw", () => {
    expect(burstWaitMs({ text: "hello there.", waitedMs: -0.458 })).toBe(
      burstTimings.baseMs
    );
    expect(burstWaitMs({ text: "hello there.", waitedMs: -5000 })).toBe(
      burstTimings.baseMs
    );
  });
});

describe("a message with a file in it", () => {
  it("is a whole thing to have sent, however its caption trails off", () => {
    expect(
      burstWaitMs({ text: "look at this and", waitedMs: 0, hasFiles: true })
    ).toBe(burstTimings.baseMs);
    expect(burstWaitMs({ text: "look at this and", waitedMs: 0 })).toBe(
      burstTimings.fragmentMs
    );
  });

  it("does not read as unfinished with no caption at all", () => {
    expect(burstWaitMs({ text: "", waitedMs: 0, hasFiles: true })).toBe(
      burstTimings.baseMs
    );
  });
});

describe("a voice note on its own", () => {
  // Reversed by SXR3I-29: a note that waited for nobody was claimed before a second note sent with
  // it was stored, so a card said across the two reached a model in halves (v0.33.20's gate 2).
  it("waits the normal window, as typed words do, for a note sent with it", () => {
    expect(
      burstWaitMs({ text: "", waitedMs: 0, hasFiles: true, onlyAudio: true })
    ).toBe(burstTimings.baseMs);
  });

  it("never waits past the cap, however long the burst has waited", () => {
    expect(
      burstWaitMs({
        text: "",
        waitedMs: burstTimings.capMs - 100,
        hasFiles: true,
        onlyAudio: true,
      })
    ).toBe(100);
  });

  it("is any other file once it has words with it", () => {
    expect(burstWaitMs({ text: "listen", waitedMs: 0, hasFiles: true })).toBe(
      burstTimings.baseMs
    );
  });
});
