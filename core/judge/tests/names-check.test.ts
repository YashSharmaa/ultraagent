/**
 * A name nobody gave (cause 9 of the 2026-11-22 replay, decision QW5): after its own question about
 * a loss went unanswered, a reply named what they had lost with a name the person never said. Code
 * finds the words shaped as names that nothing said, kept or read holds; the decision layer says
 * whether each is a name for something of theirs; and a missing reading holds, failing closed.
 * Every situation here is made up, in several languages, and none is from an acceptance run.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  namesAskedAtMost,
  namesCheckCacheKey,
  namesCheckQuestions,
  namesCheckYesFrom,
  namesNotShown,
  readNamesCheck,
  rerunNote,
} from "../chat";

const nothingShown = { texts: [] };
/** A read record that holds one word alone. */
const readOnly = (word: string) => word === "Okonkwo";

describe("a word shaped as a name that nothing on the turn shows", () => {
  it("is found when a reply names an unnamed pet, in Hinglish", () => {
    expect(
      namesNotShown("Haan yaar, Simba ke bina ghar khaali lagta hoga.", {
        texts: ["humara tota kal ud gaya", "Oh no. Kitne saal ka tha?"],
      })
    ).toEqual(["Simba"]);
  });

  it("is found when a reply gives a relative a name, in English", () => {
    expect(
      namesNotShown(
        "That sounds exhausting. I hope Margaret's surgery goes smoothly tomorrow.",
        { texts: ["my mother-in-law has surgery tomorrow and I'm wiped"] }
      )
    ).toEqual(["Margaret"]);
  });

  it("goes when the person said it, whatever its case or accents", () => {
    expect(
      namesNotShown("Qué bien que Lucía venga el sábado.", {
        texts: ["mi hermana lucía viene este finde"],
      })
    ).toEqual([]);
  });

  it("goes when it is kept about them, possessive or not", () => {
    expect(
      namesNotShown("Give Rufus's lead a check before the walk.", {
        texts: ["0: Our dog is called Rufus."],
      })
    ).toEqual([]);
  });

  it("goes when only something read holds it, by the read record", () => {
    expect(
      namesNotShown("The contract is signed by Okonkwo on page 3.", {
        texts: [],
        read: readOnly,
      })
    ).toEqual([]);
  });

  it("leaves the clock's own words alone, in other languages too", () => {
    expect(
      namesNotShown(
        "Es passt am Dienstag oder im Dezember. Le rendez-vous est jeudi. The slot is on Monday in January.",
        nothingShown
      )
    ).toEqual([]);
  });

  it("finds a German noun too, which only the decision layer can tell from a name", () => {
    expect(namesNotShown("Dein Termin ist am Dienstag.", nothingShown)).toEqual(
      ["Termin"]
    );
  });

  it("leaves a sentence's first word alone, and every word with no name's shape", () => {
    expect(
      namesNotShown(
        "Sure. Losing a pet is hard. 1. Rest. 2. Eat something. OK, GST and UPI are fine. I'm here.",
        nothingShown
      )
    ).toEqual([]);
  });

  it("reads a sentence's first word past an emoji, a quote mark or a number", () => {
    expect(
      namesNotShown(
        'Congrats on the offer! 🎉 When do you start? "Thanks for the update." 12 Bananas left.',
        nothingShown
      )
    ).toEqual([]);
  });

  it("finds hyphenated and apostrophe names, once each", () => {
    expect(
      namesNotShown(
        "Tell Anne-Marie and O'Neill. Then tell Anne-Marie again.",
        nothingShown
      )
    ).toEqual(["Anne-Marie", "O'Neill"]);
  });

  it("finds a public name too: code cannot tell, which is the decision layer's question", () => {
    expect(
      namesNotShown("The fastest way is a train to Porto.", nothingShown)
    ).toEqual(["Porto"]);
  });
});

describe("the decision layer's reading of those words", () => {
  const words = ["Simba", "Porto"];

  it("asks one question a word, at most three, under one fixed key", () => {
    const questions = namesCheckQuestions(seedPrompts, [
      ...words,
      "Ana",
      "Bea",
    ]);
    expect(questions).toHaveLength(namesAskedAtMost);
    expect(questions[0]?.prompt.text).toContain('"Simba"');
    expect(questions.map(({ id }) => id)).toEqual([
      "names_given_0",
      "names_given_1",
      "names_given_2",
    ]);
    expect(namesCheckCacheKey(seedPrompts)).toBe("names-check-v1");
  });

  it("holds on a yes for any word", () => {
    expect(
      readNamesCheck(
        words,
        [
          { id: "names_given_0", value: true, probability: 0.92 },
          { id: "names_given_1", value: false, probability: 0.04 },
        ],
        namesCheckYesFrom(seedPrompts)
      )
    ).toBe(true);
  });

  it("lets public names go when each is read as public", () => {
    expect(
      readNamesCheck(
        words,
        [
          { id: "names_given_0", value: false, probability: 0.1 },
          { id: "names_given_1", value: false, probability: 0.03 },
        ],
        namesCheckYesFrom(seedPrompts)
      )
    ).toBe(false);
  });

  it("fails closed: no answers, or one word unanswered, holds", () => {
    expect(
      readNamesCheck(words, undefined, namesCheckYesFrom(seedPrompts))
    ).toBe(true);
    expect(
      readNamesCheck(
        words,
        [{ id: "names_given_0", value: false, probability: 0.1 }],
        namesCheckYesFrom(seedPrompts)
      )
    ).toBe(true);
  });

  it("tells the rerun what was wrong, and to go without a name never given", () => {
    const note = rerunNote(seedPrompts, "names_unsaid").text;
    expect(note).toContain("it was not sent");
    expect(note).toContain("go without one");
  });
});
