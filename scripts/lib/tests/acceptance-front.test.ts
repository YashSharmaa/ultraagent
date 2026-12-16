/**
 * What the replay's front sends to a real vendor (`scripts/e2e-acceptance.ts`): OpenAI and Jev
 * always, and OpenRouter on a replay put on another stack, where the models may be OpenRouter's
 * (ORA9). Without it OpenRouter got the made-up web's 404 and the chain fell back to OpenAI, so
 * `pnpm eval:best-model` measured OpenAI and spent on it (cold audit 157).
 */
import { describe, expect, it } from "vitest";
import { forwardedToVendor } from "../acceptance-front";

describe("the replay front's real vendors", () => {
  it("forwards OpenAI and Jev on every run", () => {
    for (const anotherStack of [false, true]) {
      expect(forwardedToVendor("api.openai.com", { anotherStack })).toBe(true);
      expect(forwardedToVendor("api.typesafe.ai", { anotherStack })).toBe(true);
    }
  });

  it("forwards OpenRouter on a replay put on another stack, and to the made-up web otherwise", () => {
    expect(forwardedToVendor("openrouter.ai", { anotherStack: true })).toBe(
      true
    );
    expect(forwardedToVendor("openrouter.ai", { anotherStack: false })).toBe(
      false
    );
    expect(
      forwardedToVendor("api.search.brave.com", { anotherStack: true })
    ).toBe(false);
  });
});
