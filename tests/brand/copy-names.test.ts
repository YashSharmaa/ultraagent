/**
 * Every word we say on our own behalf names us through `{{name}}`, never by spelling today's name
 * (decision VS3, VS4): rename the product and no line of copy, and no word on the live view page,
 * keeps the old one. The brand check catches a spelled name in code; this catches it in the copy
 * itself, whatever shape the line takes.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { viewerPage, viewerWords } from "@agent/lib/live/viewer/page";
import type { ControlPlane } from "@core/control-plane/types";

const today = controlPlane.product.name;
const renamed: ControlPlane = {
  ...controlPlane,
  product: { ...controlPlane.product, name: "Zephyr" },
};

/** Every string in it, as its JSON writes them: each line of copy, and keys, which are names. */
function lines(value: ControlPlane["copy"] | ControlPlane["markets"]) {
  return [...JSON.stringify(value).matchAll(/"((?:[^"\\]|\\.)*)"/gu)].map(
    ([, text = ""]) => text
  );
}

/** The name as a word, in the case config gives it: "agent" in a sentence is not our name. */
const spelled = new RegExp(`\\b${today}\\b`, "u");

describe("copy names us through {{name}}", () => {
  it("has lines to check", () => {
    expect(lines(controlPlane.copy).length).toBeGreaterThan(200);
  });

  it("spells today's name in no line of copy", () => {
    const found = lines(controlPlane.copy).filter((text) => spelled.test(text));
    expect(found).toEqual([]);
  });

  it("spells it in no market's own notices either", () => {
    const found = lines(controlPlane.markets).filter((text) =>
      spelled.test(text)
    );
    expect(found).toEqual([]);
  });
});

describe("the live view page", () => {
  it("fills the name into every word it shows and hands its script", () => {
    const words = viewerWords(renamed);
    expect(words.chip).toBe("Zephyr paused · only you see what you type");
    for (const text of Object.values(words)) {
      expect(text).not.toContain("{{name}}");
      expect(text).not.toMatch(spelled);
    }
    const html = viewerPage({ words, nonce: "n" });
    expect(html).toContain(
      '<span id="chip">Zephyr paused · only you see what you type</span>'
    );
    expect(html).toContain(
      '"chip":"Zephyr paused · only you see what you type"'
    );
    expect(html).not.toMatch(spelled);
    expect(html).not.toContain("{{name}}");
  });

  it("says today's name with config as it ships", () => {
    expect(viewerWords(controlPlane).chip).toBe(
      `${today} paused · only you see what you type`
    );
  });
});
