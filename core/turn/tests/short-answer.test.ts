import { describe, expect, it } from "vitest";
import {
  answersOurQuestion,
  couldAnswerAQuestion,
  ourQuestionOf,
} from "../short-answer";

const said = (body: string) => ({ body });
const row = (body: string) => ({ body, attachments: [] });

describe("a short answer read against our last question (F06, KA1)", () => {
  it.each([
    ["the 7:10 or the 9:05 train to pune tomorrow?", "options"],
    ["which size, M or L?", "options"],
    ["kal ke liye 7 baje wala slot ya 9 baje wala?", "options"],
    [
      "found 3 hotels.\n1. Kai\n2. Tidewell\n3. Mirra\nWant me to hold one?",
      "options",
    ],
    ["what time should i remind you to call the plumber?", "detail"],
    ["for how many people should i book?", "detail"],
    ["any particular airline?", "detail"],
  ] as const)("reads %j as a %s question", (body, kind) => {
    expect(ourQuestionOf(said(body))?.kind).toBe(kind);
  });

  it("takes the last question of a longer message", () => {
    expect(
      ourQuestionOf(
        said("i can check prices on amazon or flipkart. which one?")
      )
    ).toEqual({ kind: "options", text: "which one?" });
  });

  it.each([
    "how did the event go?",
    "how are you feeling today?",
    "did you sleep okay?",
    "Done, your reminder is set for 6pm.",
    "tomorrow looks clear in delhi, about 24°",
  ])("leaves %j to triage: it asks about them, or asks nothing", (body) => {
    expect(ourQuestionOf(said(body))).toBeUndefined();
  });

  it.each([
    "the 9",
    "black",
    "apollo",
    "window pls",
    "the second one",
    "move it",
    "4 log",
  ])("%j can answer a pick or a detail", (body) => {
    expect(couldAnswerAQuestion(row(body))).toBe(true);
  });

  it.each([
    "thanks",
    "lol",
    "👍",
    "ok",
    "which one is cheaper?",
    "my dad passed away this morning",
    "could you also look at the other three flats in koramangala and send me a list",
  ])("%j is not a short answer", (body) => {
    expect(couldAnswerAQuestion(row(body))).toBe(false);
  });

  it("is not an answer when a file came with it", () => {
    expect(
      couldAnswerAQuestion({
        body: "this one",
        attachments: [{ kind: "image", name: "a.jpg" }],
      })
    ).toBe(false);
  });

  // Held out: none of these is in the sentinel's 34, so the reading is not fitted to them.
  it.each([
    ["shall i book the 8pm or the 9:30 slot at Tavo?", "9:30"],
    ["which charger should i order, the 65W or the 100W?", "100W"],
    ["how many nights should i search for?", "3"],
    ["what date should the invite go out?", "next monday"],
    ["kaunsi flight dekhun, subah wali ya shaam wali?", "shaam wali"],
    ["do you want me to text arjun or call him?", "text"],
  ])("lifts %j answered with %j", (ours, theirs) => {
    expect(
      answersOurQuestion({ lastOutbound: said(ours), rows: [row(theirs)] })
    ).toBeDefined();
  });

  // The turn note's question is made slot text where our last message is read, from
  // `ourQuestionOf` on it (decision PRG165), so what a lift hands back must be exactly that.
  it.each([
    ["shall i book the 8pm or the 9:30 slot at Tavo?", "9:30"],
    ["kaunsi flight dekhun, subah wali ya shaam wali?", "shaam wali"],
    [
      "found 3 hotels.\n1. Kai\n2. Tidewell\n3. Mirra\nWant me to hold one?",
      "2",
    ],
    [
      `${"Which of these should I book for the offsite, ".repeat(6)}or none?`,
      "none",
    ],
  ])("hands back our last message's own question for %j", (ours, theirs) => {
    const lastOutbound = said(ours);
    const lifted = answersOurQuestion({ lastOutbound, rows: [row(theirs)] });
    expect(lifted).toBeDefined();
    expect(lifted).toEqual(ourQuestionOf(lastOutbound));
  });

  it.each([
    ["how was the concert?", "amazing"],
    ["which flat should i ask about?", "thanks"],
    [undefined, "the 9"],
  ] as const)("does not lift %j answered with %j", (ours, theirs) => {
    expect(
      answersOurQuestion({
        lastOutbound: ours === undefined ? undefined : said(ours),
        rows: [row(theirs)],
      })
    ).toBeUndefined();
  });
});
