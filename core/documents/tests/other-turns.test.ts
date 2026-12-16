/**
 * Another turn's words on what a job made (decision SXS2-P1-6): every other stored message of
 * theirs, looked for whole in the made text with only letters and digits kept, so no layout hides
 * one; never a word list. Made-up messages.
 */
import { describe, expect, it } from "vitest";
import { otherTurnReader } from "../other-turns";

const diet =
  "By the way, a few things about me so you can keep them in mind: I'm vegetarian and my sister Meera's birthday is 14 December.";

describe("another message of theirs on what a job made", () => {
  it("is found whole whatever the layout: a break, a bullet, quotes, a link's markup", () => {
    const holds = otherTurnReader([diet], []);
    expect(holds(`Notes\n• "${diet}"`)).toBe(true);
    expect(
      holds(
        "by the way a few things about me so you can keep them in mind im vegetarian and my\nsister meeras birthday is 14 december"
      )
    ).toBe(true);
    expect(holds("Granola Business is $14 a seat a month.")).toBe(false);
  });

  it("finds it in another script, as written", () => {
    const hindi = "मेरी बहन मीरा का जन्मदिन चौदह दिसंबर को है";
    expect(otherTurnReader([hindi], [])(`नोट: ${hindi}।`)).toBe(true);
  });

  it("is not looked for where it is too short to tell from a coincidence", () => {
    const holds = otherTurnReader(["norway", "yes please", "what's 17%?"], []);
    expect(holds("Norway's rate is better. Yes, please note 17%.")).toBe(false);
  });

  it("is not looked for under eight words, which a label, a title or an address says again as easily (SXS2-P1-14)", () => {
    // An older ask of theirs, word for word a later job's label, held its whole page back; so did
    // an address they once sent, quoted by a page about the street.
    const holds = otherTurnReader(
      ["best coworking spaces in Bandra", "12 George Street, Sydney NSW 2000"],
      []
    );
    expect(
      holds(
        "Best coworking spaces in Bandra\nThe Hive is at 12 George Street, Sydney NSW 2000."
      )
    ).toBe(false);
    // Eight words is a sentence of theirs, and it is still looked for.
    const sentence = "remind me to call the plumber about it";
    expect(otherTurnReader([sentence], [])(`Notes: ${sentence}.`)).toBe(true);
  });

  it("is not another turn's where a page the job read holds the same words: it quotes that page", () => {
    const headline =
      "RBI keeps the repo rate unchanged at 6.5% for the eighth time in a row";
    // They pasted the headline last week; this job read the article, and its source line says it.
    const holds = otherTurnReader(
      [headline],
      [],
      [
        `Business news. ${headline}. The monetary policy committee voted 4 to 2.`,
      ]
    );
    expect(holds(`Source: ${headline}`)).toBe(false);
    // A page that does not hold it leaves it looked for.
    expect(
      otherTurnReader(
        [headline],
        [],
        ["The committee voted 4 to 2."]
      )(`Source: ${headline}`)
    ).toBe(true);
  });

  it("is not another turn's where the job's own message says it again", () => {
    const ask =
      "compare Granola, Otter and Fireflies for a 10-person startup, with sources";
    // The same ask sent twice: the earlier copy is a message of its own.
    const holds = otherTurnReader([ask], [`${ask}, please`]);
    expect(holds(`What was asked: ${ask}, please`)).toBe(false);
  });

  it("reads their own words only: a forward and a chat command are not theirs", () => {
    const holds = otherTurnReader(["/start LINK-062530"], []);
    expect(holds("/start LINK-062530")).toBe(false);
  });
});
