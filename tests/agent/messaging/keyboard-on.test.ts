/**
 * The one rule every offer's buttons are held to (decision LQC11): they answer exactly the question
 * the message ends on, and that question is the offer's own. Live on 2026-12-02's check, a long
 * result ended on "Want the rest?" with the restart offer's [Yes] [No] under it, so a tap for the
 * rest restarted the job. Each source of buttons asks `keyboardOn`: a job's result and its resend,
 * a reach, a turn's own offer and an automation's card. Made-up words only.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import {
  keyboardOn,
  keyboardRows,
  restartQuestionOf,
} from "@agent/lib/errands/offers";
import type { ButtonRows } from "@core/ports/channel";

const hint = controlPlane.copy.overflowHint;
const said = controlPlane.copy.overflowSaid;
const keepGoing = "Want me to keep going?";

describe("an offer's own question, placed last (LQC11)", () => {
  it("puts it after the hint said as a statement where a cut ended the message on 'Want the rest?'", () => {
    const ruled = keyboardOn({
      bubbles: ["Priya went quiet in October.", hint],
      question: keepGoing,
      hints: [hint],
      hintSaid: said,
    });
    expect(ruled.rides).toBe(true);
    expect(ruled.bubbles).toEqual([
      "Priya went quiet in October.",
      `${said}\n${keepGoing}`,
    ]);
  });

  it("puts it on the line of the hint within a bubble, after the line said as a statement", () => {
    const ruled = keyboardOn({
      bubbles: [`Priya went quiet in October.\n${hint}`],
      question: keepGoing,
      hints: [hint],
      hintSaid: said,
    });
    expect(ruled.bubbles).toEqual([
      `Priya went quiet in October.\n${said}\n${keepGoing}`,
    ]);
  });

  it("joins a sentence's line, and stands on its own after a link", () => {
    expect(
      keyboardOn({
        bubbles: ["I hit my limit."],
        question: keepGoing,
        hints: [hint],
      }).bubbles
    ).toEqual([`I hit my limit. ${keepGoing}`]);
    expect(
      keyboardOn({
        bubbles: ["I hit my limit.\nhttps://page.example/r/1"],
        question: keepGoing,
        hints: [hint],
      }).bubbles
    ).toEqual([`I hit my limit.\nhttps://page.example/r/1\n${keepGoing}`]);
  });

  it("leaves words that already end on it as they are", () => {
    const bubbles = [`It didn't finish. ${keepGoing}`];
    expect(
      keyboardOn({ bubbles, question: keepGoing, hints: [hint] }).bubbles
    ).toBe(bubbles);
  });
});

describe("an offer the words make themselves (LQC11)", () => {
  it("rides under the words' own last line, and never under 'Want the rest?' in any language", () => {
    expect(
      keyboardOn({ bubbles: ["Want me to book the 7:10?"], hints: [hint] })
        .rides
    ).toBe(true);
    for (const asked of [
      hint,
      ...Object.values(controlPlane.copy.overflowHintIn),
    ]) {
      expect(
        keyboardOn({
          bubbles: ["Here are the first three.", asked],
          hints: [hint, ...Object.values(controlPlane.copy.overflowHintIn)],
        }).rides
      ).toBe(false);
    }
  });

  it("keeps a link's button where the taps do not ride, and every button where they do", () => {
    const rows: ButtonRows = [
      [
        { kind: "callback", label: "Yes", value: "f:0123abcd:y" },
        { kind: "callback", label: "No", value: "f:0123abcd:n" },
      ],
      [{ kind: "url", label: "Open", value: "https://page.example/r/1" }],
    ];
    expect(keyboardRows(rows, true)).toBe(rows);
    expect(keyboardRows(rows, false)).toEqual([rows[1]]);
    expect(keyboardRows([rows[0] ?? []], false)).toBeUndefined();
  });
});

describe("a restart offer's question (LQC5, LQC11)", () => {
  it("is the words' own last question, never our hint, else to keep going", () => {
    expect(
      restartQuestionOf("Coworking didn't finish. Want me to try again?", [
        hint,
      ])
    ).toBe("Want me to try again?");
    expect(restartQuestionOf(`Priya went quiet.\n${hint}`, [hint])).toBe(
      keepGoing
    );
    expect(restartQuestionOf("I hit my limit.", [hint])).toBe(keepGoing);
  });
});
