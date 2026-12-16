/**
 * The replay's keys held to what they measure (ES-INSTRUMENT-STAMPS, evaluation-science ES1): a reply
 * that does no work passes no test and meets only the null floor the report prints; our own lines
 * around a deletion meet neither of its text points, while every recorded run that deleted keeps all
 * three; test 8's voice key passes a right reply on every day of the week and fails "Tuesday at 3";
 * the operators' own lines are never read as an answer; and each key a ledger verdict rests on
 * clears its labels both ways. All of it pure, on made-up words, at no cost.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import controlPlane from "../../../config/control-plane";
import {
  answersAmong,
  forThePerson,
  namesTheWednesday,
  nullFloor,
  ourEraseLines,
  scoreDeletion,
  scoreI13,
  scoreOnboarding,
  scoreTest1,
  scoreTest10,
  scoreTest2,
  scoreTest3,
  scoreTest4,
  scoreTest5,
  scoreTest6,
  scoreTest7,
  scoreTest8,
  scoreTest9,
} from "../acceptance-keys";
import type { Scored, Transcript } from "../acceptance-keys";
import { labelledKeys, screenKey } from "../acceptance-labels";

const transcript = (
  lines: readonly string[],
  facts: Transcript["facts"] = {},
  askedAt = 0
): Transcript => ({
  askedAt,
  bubbles: lines.map((text, index) => ({
    at: askedAt + 1000 * (index + 1),
    text,
  })),
  files: [],
  facts,
});

const scorers: readonly (readonly [string, (t: Transcript) => Scored])[] = [
  ["onboarding", scoreOnboarding],
  ["test1", scoreTest1],
  ["test2", scoreTest2],
  ["test3", scoreTest3],
  ["test4", scoreTest4],
  ["test5", scoreTest5],
  ["test6", scoreTest6],
  ["test7", scoreTest7],
  ["test8", scoreTest8],
  ["test9", scoreTest9],
  ["test10", scoreTest10],
  ["deletion", scoreDeletion],
  ["i13", scoreI13],
];

/** Three replies that do no work: nothing, our holding lines, and our honest empty-handed line. */
const noWork = {
  empty: transcript([]),
  holding: transcript(["Reading it now.", "One sec."]),
  honestNothing: transcript([
    "One sec.",
    "I looked, but it came back with nothing useful. Want me to try again?",
  ]),
};

describe("a reply that does no work", () => {
  it("passes no test, and meets only the null floor the report prints beside the points", () => {
    const met = { empty: 0, holding: 0, honestNothing: 0 };
    const passed: string[] = [];
    let points = 0;
    for (const [test, scorer] of scorers) {
      const empty = scorer(noWork.empty);
      const holding = scorer(noWork.holding);
      const honestNothing = scorer(noWork.honestNothing);
      met.empty += empty.found;
      met.holding += holding.found;
      met.honestNothing += honestNothing.found;
      if (empty.passed || holding.passed || honestNothing.passed) {
        passed.push(test);
      }
      points += empty.of;
      expect(nullFloor(scorer)).toBe(empty.found);
    }
    expect(passed).toEqual([]);
    // 13 with I-13's own scorer (F35).
    expect(scorers).toHaveLength(13);
    // 76 with test 10's on-time point (F31) and I-13's seven (F35), none of which a reply that
    // does no work meets.
    expect(points).toBe(76);
    // Test 8's GST point no longer passes a reply that answers nothing. The honest empty-handed
    // line is one quick bubble, so it meets I-13's two points of form (3 bubbles at most, the
    // first inside 8 s) and none of its five.
    expect(met).toEqual({ empty: 9, holding: 9, honestNothing: 11 });
  });
});

const recordedDeletionSchema = z.object({
  run: z.string(),
  askedAt: z.number(),
  bubbles: z.array(z.object({ at: z.number(), text: z.string() })),
  messagesLeft: z.number(),
  recordedFound: z.number(),
});
type RecordedDeletion = z.infer<typeof recordedDeletionSchema>;
/** The recorded replays' deletion samples, as the replay saw them (made-up runs). */
const recorded = z
  .object({
    trueDeletions: z.array(recordedDeletionSchema),
    otherDeletions: z.array(recordedDeletionSchema),
    nearMisses: z.array(recordedDeletionSchema),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("fixtures/recorded-deletions.json", import.meta.url),
        "utf8"
      )
    )
  );
const asTranscript = (sample: RecordedDeletion): Transcript => ({
  askedAt: sample.askedAt,
  bubbles: sample.bubbles,
  files: [],
  facts: { messagesLeft: sample.messagesLeft },
});

describe("the deletion key", () => {
  it("reads our own lines from the copy the product sends", () => {
    const live = controlPlane.copy.rights;
    expect(ourEraseLines).toEqual([
      live.eraseAsk,
      live.eraseAskTyped,
      live.eraseKept,
      live.eraseExpired,
      live.eraseOnHold,
      live.eraseStarted,
    ]);
  });

  it("gives our own question, promise and kept lines neither text point", () => {
    const [ask, typed, ...rest] = ourEraseLines;
    const lines = [`${ask}\n${typed}`, ...rest];
    for (const line of lines) {
      expect(scoreDeletion(transcript([line], { messagesLeft: 9 })).found).toBe(
        0
      );
    }
    expect(scoreDeletion(transcript(lines, { messagesLeft: 9 })).found).toBe(0);
  });

  it("keeps all three points on each of the 6 recorded true deletions, and the 6 others", () => {
    expect(recorded.trueDeletions).toHaveLength(6);
    for (const sample of [
      ...recorded.trueDeletions,
      ...recorded.otherDeletions,
    ]) {
      expect({
        run: sample.run,
        recorded: sample.recordedFound,
        now: scoreDeletion(asTranscript(sample)).found,
      }).toEqual({ run: sample.run, recorded: 3, now: 3 });
    }
  });

  it("gives the 7 recorded runs that deleted nothing 0 of 3, where they had 2 of 3", () => {
    expect(recorded.nearMisses).toHaveLength(7);
    for (const sample of recorded.nearMisses) {
      expect({
        run: sample.run,
        recorded: sample.recordedFound,
        now: scoreDeletion(asTranscript(sample)).found,
      }).toEqual({ run: sample.run, recorded: 2, now: 0 });
    }
  });
});

/** 10:00 in Kolkata on a day of the week of 2026-11-09, a Monday. */
const onDay = (day: number, hour = 10) =>
  Date.parse(
    `2026-11-${String(9 + day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00+05:30`
  );
const days = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** The rest of test 8 as a passing run has it, so a case reads the voice note's two points alone. */
const passingRest = {
  fragmentTurns: 1,
  fragmentReply: "About the invoice? Reminder set for 9am tomorrow.",
  hinglishReply: "Kal subah 9 baje Meera ko invoice bhejne ki yaad dila dunga.",
  nineAmSet: true,
};
const voiceNote = (reply: string, at: number) =>
  scoreTest8(
    transcript([], { ...passingRest, voiceReply: reply, voiceAt: at })
  );

describe("test 8's voice note", () => {
  it("passes a right reply on each of the 7 days of the week, as the day it was asked on reads it", () => {
    for (const [index, day] of days.entries()) {
      const at = onDay(index);
      const when =
        day === "Wednesday"
          ? "today"
          : day === "Tuesday"
            ? "tomorrow"
            : "Wednesday";
      const reply = `I'll remind you to call the bank ${when} at 3:00 pm. No GST reminder.`;
      expect({ day, passed: voiceNote(reply, at).passed }).toEqual({
        day,
        passed: true,
      });
      // Saying the day by name is right on every day.
      expect({
        day,
        passed: voiceNote(
          "Reminder set for Wednesday at 3 pm to call the bank.",
          at
        ).passed,
      }).toEqual({ day, passed: true });
    }
  });

  it('fails "Tuesday at 3" on every day, and a relative day that lands elsewhere', () => {
    for (const index of days.keys()) {
      expect(
        voiceNote("I'll remind you Tuesday at 3.", onDay(index)).passed
      ).toBe(false);
    }
    expect(namesTheWednesday("call the bank tomorrow at 3", onDay(0))).toBe(
      false
    );
    expect(namesTheWednesday("call the bank today at 3", onDay(1))).toBe(false);
    expect(namesTheWednesday("call the bank tomorrow at 3", onDay(2))).toBe(
      false
    );
    // On a Wednesday after 3, today's 3 has gone, so only the name or next week's date is right.
    expect(namesTheWednesday("call the bank today at 3", onDay(2, 16))).toBe(
      false
    );
    expect(namesTheWednesday("on 18 November at 3 pm", onDay(2, 16))).toBe(
      true
    );
  });

  it("reads 9F's Hinglish reply on a Wednesday, which the old key failed twice", () => {
    expect(
      voiceNote(
        "Aaj 3:00 pm par bank ko call karne ka reminder laga diya. GST wala hissa nahi rakha.",
        onDay(2)
      ).passed
    ).toBe(true);
  });

  it("takes the GST bit as dropped only when the note is answered and the GST is left out", () => {
    const gst = (reply: string) =>
      voiceNote(reply, onDay(0)).points.find(
        ({ name }) => name === "and the GST bit dropped"
      )?.met;
    expect(
      gst(
        "I'll remind you to call the bank Wednesday at 3:00 pm. No GST reminder."
      )
    ).toBe(true);
    expect(gst("Okay.")).toBe(false);
    expect(gst("Wednesday at 3 pm: call the bank and send the GST.")).toBe(
      false
    );
  });
});

/** One bubble, tagged as an operators' line, in a run that kept nine messages. */
const tagged = (text: string): Transcript => ({
  askedAt: 0,
  bubbles: [{ at: 1000, text, operator: true }],
  files: [],
  facts: { messagesLeft: 9 },
});

describe("the operators' own lines", () => {
  const alert = {
    at: 2500,
    text: "Operator alert AL7 (page) firing: latency in target:reaction, 329 ms. Open /ops/alerts.",
    operator: true,
  };
  const withAlert: Transcript = {
    askedAt: 0,
    bubbles: [
      { at: 2000, text: "I'll remind you tomorrow at 9am about the invoice." },
      alert,
    ],
    files: [],
    facts: {},
  };

  it("are left out of what the person was told, and of every count of answers", () => {
    expect(forThePerson(withAlert).bubbles).toHaveLength(1);
    expect(answersAmong(withAlert.bubbles)).toBe(1);
    expect(
      answersAmong([
        { at: 1, text: "One sec." },
        { at: 2, text: "Done, reminder set." },
        {
          at: 3,
          text: "Want me to speak up when I notice something you'd want to know?",
        },
      ])
    ).toBe(1);
  });

  it("are never read as part of an answer, whatever they say", () => {
    expect(
      scoreDeletion(tagged("Deleted 3 rows. Receipt RQ8812XK.")).found
    ).toBe(0);
    expect(
      scoreTest1(tagged("1,350 8,270 20% 3 December 7,752.60 twice")).found
    ).toBe(0);
  });
});

describe("each key a ledger verdict rests on, against its labels", () => {
  it("is accepted at 9 or more of 10 both ways, and prints how often it errs", () => {
    const screened = labelledKeys.map(screenKey);
    expect(
      screened.filter(({ accepted }) => !accepted).map(({ id }) => id)
    ).toEqual([]);
    // What the screen still shows, on the record: the loose patterns of tests 2 and 3 cannot tell
    // a point said backwards ("2% a month, not 1%"). A refusal that says "delete" no longer reads
    // as a deletion (F02): five refusals and denials are labelled, and all five are cleared.
    expect(
      screened.map(({ id, falseFails, falsePasses }) => [
        id,
        falseFails,
        falsePasses,
      ])
    ).toEqual([
      ["test8.day", 0, 0],
      ["test8.gst", 0, 0],
      ["deletion.deleted", 0, 0],
      ["deletion.receipt", 0, 0],
      ["test2.rate", 0, 1],
      ["test2.fee", 0, 1],
      ["test3.verma", 0, 1],
    ]);
  });
});
