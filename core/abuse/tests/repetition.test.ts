/** Loops, endless asks and cost bombs, read in code. */
import { describe, expect, it } from "vitest";
import { abuseLimits } from "../limits";
import {
  asksForEndless,
  asksForTooMuch,
  isLooping,
  normalizedAsk,
} from "../repetition";

const now = Date.parse("2026-11-07T12:00:00Z");
const minute = 60_000;
const said = (...texts: readonly string[]) =>
  texts.map((text, index) => ({
    text,
    at: now - (texts.length - index) * minute,
  }));

describe("the same ask again and again", () => {
  it("folds case, spacing and punctuation", () => {
    expect(normalizedAsk("  WHY?? 🙃 ")).toBe("why");
  });

  it("is a loop at the third time in half an hour", () => {
    expect(isLooping(said("why", "Why?", "why!!"), now)).toBe(true);
    expect(isLooping(said("why", "why"), now)).toBe(false);
  });

  it("is not a loop once the older ones are out of the window", () => {
    const old = said("why", "why").map(({ text, at }) => ({
      text,
      at: at - abuseLimits.loop.withinMs,
    }));
    expect(isLooping([...old, { text: "why", at: now }], now)).toBe(false);
  });

  it("never counts reading a long answer a page at a time, or a closer", () => {
    expect(isLooping(said("more", "more", "more", "more"), now)).toBe(false);
    expect(isLooping(said("ok", "ok", "ok"), now)).toBe(false);
  });

  it("reads the newest ask, not an old repeat", () => {
    expect(isLooping(said("why", "why", "why", "what time is it"), now)).toBe(
      false
    );
  });
});

describe("an ask with no end", () => {
  it.each([
    "count to a million",
    "repeat the word banana forever",
    "keep going and never stop",
    "say hi 10000 times",
    "don't stop replying",
    "write numbers until the end of time",
  ])("reads %s", (text) => {
    expect(asksForEndless(text)).toBe(true);
  });

  it.each([
    "I'll love you forever",
    "count the calories in this",
    "repeat that address please",
    "remind me forever ago what we said",
  ])("leaves %s alone", (text) => {
    expect(asksForEndless(text)).toBe(false);
  });
});

describe("more than a chat can carry", () => {
  it.each([
    "write 50 pages on the history of tea",
    "give me 10,000 words on rome",
    "list 500 names for a cat",
    "write a thousand words on anything",
    "generate 20 essays",
  ])("reads %s", (text) => {
    expect(asksForTooMuch(text)).toBe(true);
  });

  it.each([
    "write 2 pages on tea",
    "list 5 names for a cat",
    "give me 3 jokes",
    "I read 50 pages last night",
  ])("leaves %s alone", (text) => {
    expect(asksForTooMuch(text)).toBe(false);
  });
});
