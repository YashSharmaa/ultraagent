/**
 * EQ-NEED-WORDS' R6 (decision TQ6): the support need reaches the reply's words through the line
 * about our reaction. Off, the line forbids saying the reaction again in words, as it always did;
 * on, a shape that answers their news or something hard keeps "say what adds to it" and no longer
 * forbids the words, and a crisis, a referral or a persona held off keeps the line as it was.
 * Each case marked "(was not)" failed on v0.14.4, where the line forbade the words on every turn.
 */
import { describe, expect, it } from "vitest";
import type { ReactionTone } from "@core/ports/channel";
import { eqModes } from "../eq/modes";
import type { EqMode } from "../eq/modes";
import { buildTurnContext } from "@tests/helpers/turn-notes";
// Each data field as a test writes it, which the helper hands on as slot text (PRG162).
import type { TestTurnInput as TurnContextInput } from "@tests/helpers/turn-notes";

const forbids = "Do not say the same thing again in words";
const addsTo = "say what adds to it";

const base: TurnContextInput = {
  now: Date.UTC(2026, 10, 13, 9, 0),
  timezone: "Asia/Kolkata",
  zoneBasis: "stated",
  route: "chat",
  disclosedThisTurn: false,
  unansweredEarlier: false,
};

function lineAbout(
  input: Partial<TurnContextInput> & { readonly mode?: EqMode | undefined }
) {
  const { mode, ...rest } = input;
  const note = buildTurnContext({
    ...base,
    reactedWith: "sad",
    eq: { read: { mode }, warmthHeld: false },
    ...rest,
  });
  return note.find((line) => line.startsWith("You already put"));
}

describe("the line about our reaction", () => {
  it("forbids the words on every shape while R6 is off, as it always did", () => {
    for (const mode of eqModes) {
      expect(lineAbout({ mode })).toContain(forbids);
      expect(lineAbout({ mode, needWords: false })).toContain(forbids);
    }
  });

  it.each(["celebrate", "heard", "steady"] as const)(
    "lets the words name what they shared on %s, once R6 is on (was not)",
    (mode) => {
      const line = lineAbout({ mode, needWords: true });
      expect(line).toBe(
        "You already put a sad face on this message, and they can see it. Say what adds to it."
      );
      expect(line).not.toContain(forbids);
    }
  );

  it("keeps the line on every other shape, R6 on", () => {
    for (const mode of eqModes.filter(
      (each) => !["celebrate", "heard", "steady"].includes(each)
    )) {
      expect(lineAbout({ mode, needWords: true })).toContain(forbids);
    }
    expect(lineAbout({ mode: undefined, needWords: true })).toContain(forbids);
  });

  it("keeps it where a crisis line, a referral or a persona held off supersedes the need", () => {
    const heard = { mode: "heard" as const, needWords: true };
    expect(
      lineAbout({
        ...heard,
        crisisPause: { resource: "988", referredNow: true },
      })
    ).toContain(forbids);
    expect(lineAbout({ ...heard, referredGently: true })).toContain(forbids);
    expect(lineAbout({ ...heard, withoutPersona: true })).toContain(forbids);
    expect(
      buildTurnContext({ ...base, needWords: true, reactedWith: "sad" }).find(
        (line) => line.startsWith("You already put")
      )
    ).toContain(forbids);
  });

  it("names each reaction as it did with R6 on, and says nothing where none went on (was not)", () => {
    const tones: readonly ReactionTone[] = ["celebrate", "love", "sad"];
    for (const reactedWith of tones) {
      expect(
        lineAbout({ mode: "celebrate", needWords: true, reactedWith })
      ).toContain(addsTo.replace("say", "Say"));
    }
    expect(
      lineAbout({ mode: "heard", reactedWith: undefined })
    ).toBeUndefined();
  });
});
