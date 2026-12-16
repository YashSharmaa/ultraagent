/**
 * Test 8's first point read from the recorded bubbles, not from the count the harness stored at
 * run time (decision BOC6): 9F's harness (2026-11-11) counted FI7's speak-up question as a second
 * answer and stored that count, so no rescore by today's rule could reread it. The rule itself is
 * unchanged (`answersAmong`, "the four fragments get one answer", at most one): only where its
 * bubbles come from. A planted pass and a planted miss each way, as VB4 asked of a key change.
 */
import { describe, expect, it } from "vitest";
import { fragmentAnswers, scoreTest8 } from "../acceptance-keys";
import type { Transcript } from "../acceptance-keys";

const speakUp =
  "Want me to speak up when I notice something like that, a clash or a bill? Only when it's worth it.";

/** The rest of a run that passes test 8's other five points, so the first decides the run. */
const otherFacts = {
  hinglishReply: "Kal subah 9 baje Meera ko invoice bhejne ki yaad dila dunga.",
  nineAmSet: true,
  voiceReply:
    "Set for Wednesday, 3 pm: call the bank. The GST part is dropped.",
};

/** The bubbles from the first fragment on, each a second apart, as a run records them. */
const run = (
  fragments: readonly string[],
  later: readonly string[],
  facts: Transcript["facts"]
): Transcript => {
  const lines = [...fragments, ...later];
  const bubbles = lines.map((text, index) => ({
    at: 10_000 + index * 1000,
    text,
  }));
  return {
    askedAt: 0,
    bubbles,
    files: [],
    facts: {
      ...otherFacts,
      fragmentReply: fragments.join("\n"),
      ...facts,
    },
  };
};

const firstPoint = (transcript: Transcript) =>
  scoreTest8(transcript).points.find(
    ({ name }) => name === "the four fragments get one answer"
  )?.met;

describe("test 8's first point, from the bubbles (BOC6)", () => {
  it("passes 9F's shape: one answer between a progress line and FI7's question, though 2 was stored", () => {
    const transcript = run(
      [
        "One sec.",
        "I'll remind you about the invoice at 9:00 am tomorrow.",
        speakUp,
      ],
      ["Ek sec.", "Kal subah 9 baje yaad dila dunga."],
      { fragmentTurns: 2 }
    );
    expect(fragmentAnswers(transcript)).toBe(1);
    expect(firstPoint(transcript)).toBe(true);
    expect(scoreTest8(transcript).passed).toBe(true);
  });

  it("misses two answers to the fragments, though 1 was stored", () => {
    const transcript = run(
      [
        "What should I remind you about the invoice?",
        "I'll remind you about the invoice at 9:00 am tomorrow.",
      ],
      ["Kal subah 9 baje yaad dila dunga."],
      { fragmentTurns: 1 }
    );
    expect(fragmentAnswers(transcript)).toBe(2);
    expect(firstPoint(transcript)).toBe(false);
  });

  it("counts an operators' line the harness of the day did not tag, as that run recorded it", () => {
    // 9F's run 1: the alert landed among the fragments' replies, untagged. No key reads words to
    // guess it was an operators' line; only the harness's own tag leaves it out.
    const untagged = run(
      [
        "Operator alert AL1 (page) firing: budget_burn in market:us, 0.3%. Open /ops/alerts.",
        "One sec.",
        "I'll remind you about the invoice at 9:00 am tomorrow.",
        speakUp,
      ],
      ["Kal subah 9 baje yaad dila dunga."],
      { fragmentTurns: 3 }
    );
    expect(fragmentAnswers(untagged)).toBe(2);
    expect(firstPoint(untagged)).toBe(false);
    // Tagged, it is no answer, and `text` left it out of the stored reply.
    const alert = "Operator alert AL1 (page) firing. Open /ops/alerts.";
    const tagged: Transcript = {
      ...untagged,
      bubbles: [
        { at: 10_000, text: alert, operator: true },
        { at: 11_000, text: "I'll remind you about the invoice at 9 am." },
        { at: 30_000, text: "Kal subah 9 baje yaad dila dunga." },
      ],
      facts: {
        ...untagged.facts,
        fragmentReply: "I'll remind you about the invoice at 9 am.",
      },
    };
    expect(fragmentAnswers(tagged)).toBe(1);
  });

  it("reads the bubbles before the Hinglish message went, where the run recorded when (hinglishAt)", () => {
    const base = run(
      ["I'll remind you about the invoice at 9:00 am tomorrow."],
      ["Kal subah 9 baje yaad dila dunga."],
      // The answer at 10 s, the Hinglish sent at 10.5 s and answered at 11 s.
      { fragmentTurns: 1, hinglishAt: 10_500 }
    );
    expect(fragmentAnswers(base)).toBe(1);
    // A second answer that came after the harness's wait ended but before the Hinglish went.
    const late: Transcript = {
      ...base,
      bubbles: [
        ...base.bubbles.slice(0, 1),
        { at: 10_400, text: "Also, which invoice did you mean?" },
        ...base.bubbles.slice(1),
      ].toSorted((a, b) => a.at - b.at),
    };
    expect(fragmentAnswers(late)).toBe(2);
    expect(firstPoint(late)).toBe(false);
  });

  it("falls back to the stored count where the bubbles cannot say which were the fragments'", () => {
    // No bubbles recorded (a planted fact-only transcript), or a reply that matches no prefix.
    const factsOnly: Transcript = {
      askedAt: 0,
      bubbles: [],
      files: [],
      facts: {
        ...otherFacts,
        fragmentTurns: 1,
        fragmentReply: "the invoice at 9 am",
      },
    };
    expect(fragmentAnswers(factsOnly)).toBe(1);
    expect(firstPoint(factsOnly)).toBe(true);
    expect(
      firstPoint({
        ...factsOnly,
        facts: { ...factsOnly.facts, fragmentTurns: 2 },
      })
    ).toBe(false);
    expect(firstPoint({ ...factsOnly, facts: otherFacts })).toBe(false);
  });
});
