/**
 * What a search costs, in millionths of a dollar. Writing to a prompt cache is dearer than plain
 * input, so a write that is read as plain input is a cost put down too low without anyone seeing.
 */
import { describe, expect, it } from "vitest";
import { openaiWebSearchPrice } from "../port";

const model = "gpt-6-luna";

describe("the price of a search", () => {
  it("is the search and its tokens", () => {
    expect(
      openaiWebSearchPrice({
        kind: "search",
        state: "finished",
        model,
        calls: 1,
        inputTokens: 1000,
        outputTokens: 100,
      })
    ).toBe(10_000 + 100 + 50);
  });

  it("counts what was read from the cache at its own price", () => {
    expect(
      openaiWebSearchPrice({
        kind: "search",
        state: "finished",
        model,
        calls: 1,
        inputTokens: 1000,
        cachedInputTokens: 1000,
        outputTokens: 0,
      })
    ).toBe(10_000 + 10);
  });

  it("counts what was written to the cache at its own price, and once", () => {
    expect(
      openaiWebSearchPrice({
        kind: "search",
        state: "finished",
        model,
        calls: 1,
        inputTokens: 1000,
        cacheWriteTokens: 800,
        outputTokens: 0,
      })
    ).toBe(10_000 + 200 * 0.1 + 800 * 0.125);
  });

  it("has no figure for a model it has no prices for, so it goes down as unknown", () => {
    expect(
      openaiWebSearchPrice({
        kind: "search",
        state: "finished",
        model: "a-model-with-no-price",
        calls: 1,
        inputTokens: 1,
        outputTokens: 1,
      })
    ).toBeUndefined();
  });
});
