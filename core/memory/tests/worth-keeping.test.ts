import { describe, expect, it } from "vitest";
import { claimsToHaveKept, statesSomethingToKeep } from "../worth-keeping";

describe("a reply saying it kept something", () => {
  it.each([
    "got it, i'll keep peanuts in mind.",
    "noted.",
    "saved.",
    "i'll remember that",
    "i will remember that",
    "i've saved it",
    "keeping that in mind",
    "made a note of it",
    "won't forget",
    "theek hai, yaad rakhunga",
    "note kar liya",
    "ठीक है, याद रखूँगा",
  ])("%s", (reply) => {
    expect(claimsToHaveKept(reply)).toBe(true);
  });

  it.each([
    "42",
    "lisbon, for the food.",
    "so sorry about your grandma.",
    "got it.",
    "i don't remember the capital of that one, want me to check?",
    "you should keep the receipt",
  ])("not %s", (reply) => {
    expect(claimsToHaveKept(reply)).toBe(false);
  });
});

describe("a message stating something to keep", () => {
  it.each([
    "i'm allergic to peanuts",
    "any invoice over $5,000 goes to my accountant first",
    "every quote above 20000 needs my partner's ok",
    "always cc ravi on anything legal",
    "from now on send me the short version",
    "priya eats fish now",
    "she doesn't eat meat anymore",
    "my sister priya is vegetarian",
    "my accountant is meera",
    "my dog's name is biscuit",
    "we're vegan",
    "i can't eat gluten",
    "i prefer window seats",
    "remember that i take the 7am train",
    "forget meera",
    "meera ko bhool jao",
    "मीरा को भूल जाओ",
    "actually it's anil, not sunil",
  ])("%s", (words) => {
    expect(statesSomethingToKeep(words)).toBe(true);
  });

  it.each([
    "what's the weather in pune",
    "is my sister vegetarian?",
    "do you remember what i said about priya?",
    "hey",
    "thanks",
    "lol that's great",
    "my day was fine",
    "what should i cook tonight",
    "explain the history of rome",
    "",
  ])("not %s", (words) => {
    expect(statesSomethingToKeep(words)).toBe(false);
  });
});
