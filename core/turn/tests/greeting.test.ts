import { describe, expect, it } from "vitest";
import { greetingName, greetingText } from "../greeting";

const words = {
  named: "Hi {{person}}, I'm Agent, an AI agent, not a person.",
  plain: "Hey, I'm Agent, an AI agent, not a person.",
};

describe("greeting someone by name (decision OB1)", () => {
  it.each([
    ["Dhruv", "Dhruv"],
    ["Yash Sharma", "Yash"],
    ["  Anne-Marie ", "Anne-Marie"],
    ["O'Brien", "O'Brien"],
    ["राहुल", "राहुल"],
    ["Zoë", "Zoë"],
  ])("greets %s as %s", (shown, name) => {
    expect(greetingName(shown)).toBe(name);
    expect(greetingText(words, shown)).toBe(
      `Hi ${name}, I'm Agent, an AI agent, not a person.`
    );
  });

  it.each([
    undefined,
    "",
    "D4nny",
    "https://evil.example",
    "🙂",
    "-Dash",
    "Supercalifragilisticexpialidocious",
    "@handle",
  ])("says the plain line for %s", (shown) => {
    expect(greetingName(shown)).toBeUndefined();
    expect(greetingText(words, shown)).toBe(words.plain);
  });
});
