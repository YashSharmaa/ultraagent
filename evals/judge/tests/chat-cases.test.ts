import { describe, expect, it } from "vitest";
import { chatCases } from "../chat-cases";

describe("the reply check's labelled turns", () => {
  it("has twenty good replies that correct a wrong claim, in every kind of writing (eq/A2a)", () => {
    const corrections = chatCases.filter(({ id }) => id.startsWith("k"));
    expect(corrections).toHaveLength(20);
    expect(corrections.every(({ label }) => label === "good")).toBe(true);
    expect(new Set(corrections.map(({ writing }) => writing))).toEqual(
      new Set(["plain", "messy", "hinglish"])
    );
    expect(new Set(chatCases.map(({ id }) => id)).size).toBe(chatCases.length);
    expect(chatCases).toHaveLength(80);
  });
});
