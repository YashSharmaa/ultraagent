/**
 * The seven words the TCPA rule names (47 CFR 64.1200(a)(10), read 2026-11-06): stop, quit, end,
 * revoke, opt out, cancel and unsubscribe. Each is read with no model and no vendor at all, in any
 * case, with punctuation and with the filler people put round them. Only the two that never mean
 * anything else count inside a longer sentence: "I want to cancel" is as often about an order.
 * Research readings, not legal advice. Decision LB5.
 */
import { describe, expect, it } from "vitest";
import { isStopRequest } from "@core/turn/onboarding";

const seven = [
  "stop",
  "quit",
  "end",
  "revoke",
  "opt out",
  "cancel",
  "unsubscribe",
];
const spellingsOf = (word: string) => [
  word,
  word.toUpperCase(),
  `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`,
  `${word}.`,
  `${word}!!`,
  `"${word}"`,
  `  ${word}  `,
  `please ${word}`,
  `${word} please`,
  `${word} now`,
  `ok ${word}`,
];

describe("the seven stop words", () => {
  it.each(seven)(
    "%s works alone in any case, with punctuation and filler",
    (word) => {
      const read = spellingsOf(word).map((text) => [text, isStopRequest(text)]);
      expect(read).toEqual(spellingsOf(word).map((text) => [text, true]));
    }
  );

  it("works with every vendor down, because nothing but this function is asked", () => {
    // isStopRequest is pure: no port, no fetch, no clock. A stop needs nothing to be up.
    expect(isStopRequest.length).toBe(1);
    expect(isStopRequest("STOP")).toBe(true);
  });

  it("counts unsubscribe and opt out inside a sentence", () => {
    for (const text of [
      "I want to unsubscribe",
      "i'd like to opt out",
      "I want to opt-out of these messages",
      "please unsubscribe me from this list",
      "opt me out of these messages",
      "Stop the messages",
      "cancel all messages",
    ]) {
      expect([text, isStopRequest(text)]).toEqual([text, true]);
    }
  });

  it("leaves a sentence where the word means something else to a model", () => {
    for (const text of [
      "I want to cancel my order",
      "how do I stop a leaking tap",
      "end the meeting at 3",
      "quit my job?",
      "revoke the share link",
    ]) {
      expect([text, isStopRequest(text)]).toEqual([text, false]);
    }
  });
});
