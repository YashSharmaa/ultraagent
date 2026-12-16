/** A route's cap on what one call may write: a caller may ask for less, never more. */
import { describe, expect, it } from "vitest";
import { cappedOutput } from "@core/ports/llm-route/model";

describe("the route's output cap", () => {
  it("holds over a caller that asks for more or for nothing", () => {
    expect(cappedOutput({ maxOutputTokens: 2500 }, undefined)).toBe(2500);
    expect(cappedOutput({ maxOutputTokens: 2500 }, 100_000)).toBe(2500);
  });

  it("lets a caller ask for less, and leaves an uncapped route as it was", () => {
    expect(cappedOutput({ maxOutputTokens: 2500 }, 80)).toBe(80);
    expect(cappedOutput({}, 80)).toBe(80);
    expect(cappedOutput({}, undefined)).toBeUndefined();
  });
});
