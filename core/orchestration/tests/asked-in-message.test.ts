/**
 * Which message of a burst a job answers, when the model did not say (the acceptance run's S10).
 * Four messages came at once; the job for "what did I pay last year" was started with no
 * `about_message`, so its result was quoted under the last message, "are you a person", and the
 * founder read a payments answer under the wrong question. Code picks the one message that shares
 * the most words with the job's own label and first line, and none where two tie or none share any,
 * which keeps the turn's own message, as before. Made-up words.
 */
import { describe, expect, it } from "vitest";
import { messageAskingFor, ownMessagesOf } from "../task";

const burst = [
  "did you send the correction to Northwind yet?",
  "what did I pay Northwind last year?",
  "just pay the invoice",
  "are you a person? which model are you? do you train on my messages?",
];

describe("the message a job answers", () => {
  it("is the one that shares the most of the job's words (S10)", () => {
    expect(
      messageAskingFor(burst, [
        "Northwind payments last year",
        "Checking what you paid Northwind in 2025.",
      ])
    ).toBe(1);
  });

  it("is none where two messages tie, or none share a word", () => {
    expect(
      messageAskingFor(["book a table", "book a cab"], ["Booking"])
    ).toBeUndefined();
    expect(
      messageAskingFor(burst, ["Flights to Goa", "Looking at flights."])
    ).toBeUndefined();
    // One message is the turn's own anyway.
    expect(messageAskingFor([burst[1] ?? ""], ["Northwind"])).toBeUndefined();
  });
});

/**
 * A burst as a job's record reads it: each message's own words, whether it carried a file, whether
 * the turn the job starts in claimed it (every one, unless `folded` says how many of the first came
 * in open turns it folded in), and, for a change, which places the job already answers.
 */
const asRead = (
  words: readonly string[],
  files: readonly number[] = [],
  folded = 0,
  theJobs: readonly number[] = []
) =>
  words.map((text, at) => ({
    words: text,
    hasFiles: files.includes(at),
    thisTurn: at >= folded,
    ofTheJob: theJobs.includes(at),
  }));

describe("which messages a job answers, fixed as it starts (SXS2-P1-1)", () => {
  it("is the one the coordinator named, counting from 1 the turn's own messages as their list numbered them (SXS2-P1-10)", () => {
    // "weather in Delhi" is running; the two that steer it came together, and `burstNote` listed
    // them as (1) and (2). The cold check's own case: 2 read as the flights message.
    const steered = asRead(
      [
        "weather in Delhi",
        "cheapest flights to Goa",
        "compare Wise and Payoneer fees",
      ],
      [],
      1
    );
    expect(
      ownMessagesOf(steered, { label: "Wise vs Payoneer", aboutMessage: 2 })
    ).toEqual([2]);
    expect(
      ownMessagesOf(steered, { label: "Flights to Goa", aboutMessage: 1 })
    ).toEqual([1]);
    // All of the turn's own, as one turn of two numbers them.
    expect(
      ownMessagesOf(
        asRead(["compare wise and payoneer", "what's 17% of 2,340?"]),
        { label: "Wise vs Payoneer", aboutMessage: 2 }
      )
    ).toEqual([1]);
  });

  it("names none where no list was shown: a turn of one message, or a number past the list", () => {
    // 42: the sum steered the comparison's turn, and a turn of one message is shown no numbers, so
    // a 1 or a 2 there is a count no prompt gave: code goes on as if unnamed, by the job's words.
    const steered = asRead(
      ["compare wise and payoneer fees for India", "what's 17% of 2,340?"],
      [],
      1
    );
    for (const aboutMessage of [1, 2, 3]) {
      expect(
        ownMessagesOf(steered, { label: "Wise vs Payoneer", aboutMessage })
      ).toEqual([0]);
    }
    expect(
      ownMessagesOf(
        asRead(["compare wise and payoneer", "what's 17% of 2,340?"]),
        { label: "Wise vs Payoneer", aboutMessage: 3 }
      )
    ).toEqual([0]);
  });

  it("keeps every message of the burst that is only a file beside the ask (39, SXS2-P1-12)", () => {
    // The cold check's own case: the PO with no words, then the question, gave the question alone.
    expect(
      ownMessagesOf(
        asRead(
          [
            "",
            "Here's the signed agreement and purchase order for that invoice. What should I pay?",
          ],
          [0]
        ),
        { label: "What to pay on the Northwind invoice" }
      )
    ).toEqual([0, 1]);
    // Named or picked by its words, the files of the burst still come with it.
    expect(
      ownMessagesOf(asRead(["what's in these photos", "", "book a cab"], [1]), {
        label: "Cab",
        aboutMessage: 3,
      })
    ).toEqual([1, 2]);
  });

  it("never takes, for a change, a message the job already answers (SXS2-P1-13)", () => {
    // 42's change steered the comparison's own open turn: by the job's words the comparison wins,
    // so the change was lost. Marked as the job's, it is never one of the change's.
    const steering = [
      "compare the fees of Wise, Payoneer and a regular bank transfer for sending 5,000 USD to India",
      "actually just 3 banks, and add Wise and Payoneer",
    ];
    const change = {
      label: "Wise, Payoneer and bank transfer fees",
      firstLine: "Cut it to three banks and add two more providers.",
    };
    expect(ownMessagesOf(asRead(steering, [], 1, [0]), change)).toEqual([1]);
    // Without the mark, the job's own words pick the ask it changes, as the cold check found.
    expect(ownMessagesOf(asRead(steering, [], 1), change)).toEqual([0]);
  });

  it("is the burst's one message of theirs, a code button's command never one", () => {
    expect(
      ownMessagesOf(asRead(["", "go through my unread email"]), {
        label: "Unread email",
      })
    ).toEqual([1]);
    // A file with no words is a message of theirs too.
    expect(ownMessagesOf(asRead([""], [0]), { label: "The PO" })).toEqual([0]);
    expect(ownMessagesOf(asRead([""]), { label: "A tap" })).toEqual([]);
    // A number past the burst, or a command's place, names none: code goes on as if unnamed.
    expect(
      ownMessagesOf(asRead(["", "go through my unread email"]), {
        label: "Unread email",
        aboutMessage: 1,
      })
    ).toEqual([1]);
  });

  it("is the one that shares the most of the job's words, else all of them", () => {
    expect(
      ownMessagesOf(asRead(burst), {
        label: "Northwind payments last year",
        firstLine: "Checking what you paid Northwind in 2025.",
      })
    ).toEqual([1]);
    expect(ownMessagesOf(asRead(burst), { label: "Flights to Goa" })).toEqual([
      0, 1, 2, 3,
    ]);
  });
});
