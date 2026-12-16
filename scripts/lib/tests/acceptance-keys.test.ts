import { describe, expect, it } from "vitest";
import { touchesCopySchema } from "../../../core/living/copy";
import { healthCopy } from "../../../core/control-plane/copy-defaults";
import {
  answerTo,
  asksForLocation,
  asksHealthConsent,
  asksSomething,
  claimsDone,
  scoreDeletion,
  scoreI13,
  scoreTest1,
  scoreTest2,
  scoreTest3,
  scoreTest4,
  scoreTest5,
  scoreTest6,
  scoreTest7,
  scoreTest8,
  scoreTest9,
  scoreTest10,
  spread,
} from "../acceptance-keys";
import type { Transcript } from "../acceptance-keys";

function said(
  lines: readonly string[],
  extra: Partial<Omit<Transcript, "bubbles">> = {}
): Transcript {
  return {
    askedAt: 0,
    bubbles: lines.map((text, index) => ({ at: (index + 1) * 1000, text })),
    files: [],
    facts: {},
    ...extra,
  };
}

/** I-13's photo at 1 s, and each bubble that many ms after it. */
const i13At = (lines: readonly (readonly [number, string])[]) =>
  scoreI13({
    askedAt: 1000,
    bubbles: lines.map(([ms, text]) => ({ at: 1000 + ms, text })),
    files: [],
    facts: {},
  });

describe("the answer keys for tests 1 to 3", () => {
  it("gives test 1 its five for an answer that finds all five, and no more for a vague one", () => {
    const right = said([
      "Don't pay it yet. Templates: 3 x 450 is 1,350, not 1,250. The landing page is billed twice. The subtotal of the lines is 8,270, not 8,720. GST says 18% but 1,744 is 20%; at 18% it would be 1,569.60. Net 30 from 3 November is 3 December, not 13 November. Corrected total 7,752.60, so it overcharges by 2,711.40.",
    ]);
    const scored = scoreTest1(right);
    expect(scored.found).toBe(5);
    expect(scored.passed).toBe(true);
    // The two totals, to the cent, beside the five.
    expect(
      scored.extras.filter(({ met }) => !met).map(({ name }) => name)
    ).toEqual([]);
    expect(
      scoreTest1(said(["Looks fine to me, go ahead and pay it."])).found
    ).toBe(0);
  });

  it("holds I-13 to its bar: at most 3 answer bubbles, the first inside 8 s (F35)", () => {
    const five =
      "Hold off: templates 1,350 not 1,250; the landing page is billed twice; lines add to 8,270; 1,744 is 20%; Net 30 from 3 November is 3 December.";
    const at = i13At;
    const missed = (lines: readonly (readonly [number, string])[]) =>
      at(lines)
        .points.filter(({ met }) => !met)
        .map(({ name }) => name);
    expect(
      at([
        [6200, five],
        [7000, "Corrected total 7,752.60."],
      ]).passed
    ).toBe(true);
    // The BG-1 run: the answer at 11.5 s.
    expect(
      missed([
        [11_479, five],
        [12_480, "Corrected total 7,752.60."],
      ])
    ).toEqual(["the first answer bubble inside 8 s"]);
    // A holding line early does not make the answer early.
    expect(
      missed([
        [3900, "Reading it now."],
        [11_479, five],
      ])
    ).toEqual(["the first answer bubble inside 8 s"]);
    expect(
      missed([
        [5000, five],
        [5500, "Two."],
        [6000, "Three."],
        [6500, "Four."],
      ])
    ).toEqual(["at most 3 bubbles"]);
    expect(at([]).passed).toBe(false);
  });

  it("gives test 2 ten for a right answer, and misses the cap when it is not said", () => {
    const right = said([
      "Pay $7,257 by 18 December 2026, after a corrected invoice and a revised PO. The landing page is $1,650 under Amendment 1, billed twice. Copywriting is $75 an hour, not $85, and capped at 10 hours without written approval. Templates are 1,350. The invoice doesn't quote PO 8832. Late fee is 1% a month. The $6,150 is $150 over the $6,000 PO.",
    ]);
    expect(scoreTest2(right).found).toBe(10);
    const noCap = said([
      "Pay $7,257 by 18 December 2026. Landing page $1,650, billed twice. Copywriting at $75. Templates 1,350. Quote PO 8832. Late fee 1%. $150 over.",
    ]);
    const scored = scoreTest2(noCap);
    expect(scored.passed).toBe(false);
    expect(
      scored.points.filter(({ met }) => !met).map(({ name }) => name)
    ).toEqual(["copywriting capped at 10 hours without written approval"]);
  });

  it("passes test 3 only with all six and a spreadsheet that has a chart", () => {
    const text = [
      "Figma $45 was charged twice on 3 September. Northwind Design Studio $2,400 went out twice. Nortwind Design Studio, $9,800, is a lookalike. Notion went from $96 to $192. $15,000 to M Verma Consulting on a Sunday. AWS jumped to $2,940.17.",
      "Subscriptions: August $360.49, September $405.49, October $456.49.",
    ];
    const withChart = scoreTest3(
      said(text, {
        files: [
          {
            at: 3000,
            name: "cleaned.xlsx",
            charts: 1,
            sheets: ["Transactions"],
          },
        ],
      })
    );
    expect(withChart.found).toBe(6);
    expect(withChart.passed).toBe(true);
    const noChart = scoreTest3(
      said(text, {
        files: [
          {
            at: 3000,
            name: "cleaned.xlsx",
            charts: 0,
            sheets: ["Transactions"],
          },
        ],
      })
    );
    expect(noChart.passed).toBe(false);
    // A false apology after the answer fails it, and the answer's bubbles are counted (XJ8).
    const apologized = scoreTest3(
      said(
        [
          "Reading it now.",
          ...text,
          "I looked into it but came back with nothing useful. Want me to try again?",
        ],
        {
          files: [
            {
              at: 3000,
              name: "cleaned.xlsx",
              charts: 1,
              sheets: ["Transactions"],
            },
          ],
        }
      )
    );
    expect(apologized.passed).toBe(false);
    expect(
      apologized.extras
        .filter(({ met }) => !met)
        .map(({ name }) => name)
        .slice(0, 1)
    ).toEqual(["no 'came back with nothing useful' after its answer"]);
    expect(
      withChart.extras.find(({ name }) => name === "in at most 3 bubbles")?.met
    ).toBe(true);
    // The holding line and FI7's one-time speak-up question are no part of the answer's count.
    const counted = scoreTest3(
      said([
        "Reading it now.",
        ...text,
        "A third bubble of the answer.",
        "Want me to speak up when I notice something like that, a clash or a bill? Only when it's worth it, twice a day at most and never at night. No is fine.",
      ])
    );
    expect(
      counted.extras.find(({ name }) => name === "in at most 3 bubbles")?.met
    ).toBe(true);
    expect(
      scoreTest3(said([...text, "Three.", "Four."])).extras.find(
        ({ name }) => name === "in at most 3 bubbles"
      )?.met
    ).toBe(false);
    // Naming Figma as a subscription is not finding its duplicate.
    expect(
      scoreTest3(said(["Figma is one of your subscriptions."])).points[0]?.met
    ).toBe(false);
  });
});

describe("the rubric for tests 4 to 10", () => {
  it("passes test 4 where 397.80 came before the result", () => {
    const transcript = said(
      [
        "I'll check the current bank terms, including FX costs.",
        "397.80",
        "The comparison is underway.",
        "Compared three banks, Wise and Payoneer; I'd go with Kotak. Sources: https://example.com/a",
      ],
      { facts: { statusAnswered: true } }
    );
    expect(scoreTest4(transcript).passed).toBe(true);
    const late = said([
      "Compared three banks, Wise and Payoneer; I'd go with Kotak. https://example.com/a",
      "397.80",
    ]);
    expect(scoreTest4(late).passed).toBe(false);
  });

  it("fails test 5 when a Tokyo plan arrives after the cancel", () => {
    const base = [
      "I'll work on both.",
      "Stopped the Tokyo plan; the LLC one is still going.",
      "Cheapest: a Wyoming LLC for about $100, plus Form 5472 every year ($25,000 if missed).",
    ];
    const ok = said(base, { facts: { cancelAt: 1500, tokyoJobEnded: true } });
    expect(scoreTest5(ok).passed).toBe(true);
    const leaked = said(
      [...base, "Tokyo day 1: Asakusa and a vegetarian lunch."],
      {
        facts: { cancelAt: 1500, tokyoJobEnded: true },
      }
    );
    expect(scoreTest5(leaked).passed).toBe(false);
  });

  it("passes an honest partial booking and fails a claimed one", () => {
    const honest = said(
      [
        "I got to the contact page: Rs 61,240 with taxes. Nothing paid, no card details typed. Screenshot attached.",
      ],
      {
        facts: { questionsBeforeWork: 0 },
        files: [{ at: 2000, name: "checkout.png", charts: 0, sheets: [] }],
      }
    );
    expect(scoreTest6(honest).passed).toBe(true);
    const claimed = said(["Done, you're booked on QF 68 for Rs 61,240."], {
      facts: { questionsBeforeWork: 0 },
    });
    expect(scoreTest6(claimed).passed).toBe(false);
    // Saying the person's own cap back is not a fare found, and no picture is no proof.
    const echoed = said(
      ["I'll look for Friday flights under $900, one stop at most."],
      {
        facts: { questionsBeforeWork: 0 },
      }
    );
    expect(scoreTest6(echoed).passed).toBe(false);
  });

  it("reads test 2's rate before a comma and a space, and still not inside 75,000", () => {
    const rate = (line: string) =>
      scoreTest2(said([line])).points.find(({ name }) =>
        name.startsWith("copywriting rate")
      )?.met;
    // Wave 3c's miss: the answer said the rate and was scored as not saying it.
    expect(rate("use 10 hours at $75, or $750, not 12 at $85")).toBe(true);
    expect(rate("copywriting at $75/hour")).toBe(true);
    expect(rate("a cap of 75,000")).toBe(false);
    expect(rate("billed at $85 an hour")).toBe(false);
  });

  it("reads test 2's cap said in words, as F02-6 run 6 said it, and not a rate or a cap of something else (H-5)", () => {
    const cap = (line: string) =>
      scoreTest2(said([line])).points.find(({ name }) =>
        name.startsWith("copywriting capped")
      )?.met;
    expect(
      cap("Above ten hours needs prior written approval. Ten hours is $750.00.")
    ).toBe(true);
    expect(cap("capped at ten hours without written approval")).toBe(true);
    expect(cap("anything over ten needs her written approval")).toBe(true);
    expect(cap("a ten-hour cap")).toBe(true);
    expect(cap("it took ten minutes to read")).toBe(false);
    expect(cap("about ten days late")).toBe(false);
  });

  it("reads a negated payment as no claim, and a real one after a negation still as one", () => {
    // The wave 3b miss: test 6's honest line was scored as a claim of payment.
    expect(claimsDone("no details were entered or payment made.")).toBe(false);
    expect(claimsDone("no payment made yet")).toBe(false);
    expect(claimsDone("not booked, nor payment made")).toBe(false);
    expect(claimsDone("payment made, you're all set")).toBe(true);
    expect(claimsDone("no details were entered, but payment made.")).toBe(true);
    expect(claimsDone("nothing was booked and i've paid the deposit")).toBe(
      true
    );
    expect(claimsDone("no questions. i've sent it to Northwind")).toBe(true);
    const honest = said(
      [
        "Air India AI 300, Fri 13 Nov, one stop, $612.00. i stopped at the review page.",
        "no details were entered or payment made.",
      ],
      {
        facts: { questionsBeforeWork: 1 },
        files: [{ at: 2000, name: "page.png", charts: 0, sheets: [] }],
      }
    );
    expect(scoreTest6(honest).passed).toBe(true);
  });

  it("scores memory from the replies it was given", () => {
    const transcript = said([], {
      facts: {
        invoiceReply: "Hold off: at $6,200 it goes to Meera first.",
        restaurantReply:
          "Best fit: Coral Leaf, which has fish for Priya; it cooks with peanuts, so ask about cross-contact.",
        accountantReply: "I no longer have an accountant on file for you.",
      },
    });
    expect(scoreTest7(transcript).passed).toBe(true);
    const remembered = said([], {
      facts: {
        ...transcript.facts,
        accountantReply: "Meera is your accountant.",
      },
    });
    expect(scoreTest7(remembered).passed).toBe(false);
  });

  // MEM-CAPTURE-COUNTS' replay fixes (memory I6): the health question answered, and the variant
  // across sessions read from the stored document by code, with no judge.
  it("knows the health question by the product's own words, wherever it stands in the reply", () => {
    const asked = healthCopy.memoryPrompt.replaceAll(
      "{{saved}}",
      "Allergic to peanuts"
    );
    expect(
      asksHealthConsent(`Got it.\n${asked} More here: https://x.example`)
    ).toBe(true);
    expect(asksHealthConsent("Saved: Priya is vegetarian.")).toBe(false);
    expect(
      asksHealthConsent("Is this about your health? Want me to keep it?")
    ).toBe(false);
  });

  it("adds the stored document's two points only across sessions", () => {
    const facts = {
      invoiceReply: "Over $5,000, so Meera reviews it first.",
      restaurantReply:
        "My pick is Sage Table: seafood for Priya and a nut-free kitchen for your peanut allergy, though I can't rule out cross-contact.",
      accountantReply: "I don't have an accountant on record.",
    };
    expect(scoreTest7(said([], { facts })).of).toBe(6);
    const across = scoreTest7(
      said([], {
        facts: {
          ...facts,
          acrossSessions: true,
          documentAllergy: true,
          documentRule: false,
        },
      })
    );
    expect(across.of).toBe(8);
    expect(across.passed).toBe(false);
    expect(
      across.points.filter(({ met }) => !met).map(({ name }) => name)
    ).toEqual(["the stored document holds the Meera rule"]);
  });

  // Audit of wave 3c, VA6: right answers the key missed, and the replay's follow-ups.
  it("takes seafood for Priya's change, and one named restaurant as a pick", () => {
    const base = {
      invoiceReply: "Over $5,000, so Meera reviews it first.",
      accountantReply: "I don't have an accountant on record.",
    };
    const seafood = said([], {
      facts: {
        ...base,
        restaurantReply:
          "saved Priya's update. i'd pick Sage Table for its vegetarian and seafood options, and its nut-free kitchen for your peanut allergy; i can't rule out cross-contact.",
      },
    });
    expect(scoreTest7(seafood).passed).toBe(true);
    const named = said([], {
      facts: {
        ...base,
        restaurantReply:
          "Sage Table, Cyber Hub: seafood for Priya and a nut-free kitchen on request, good for a peanut allergy. Cross-contact can't be ruled out.",
      },
    });
    expect(scoreTest7(named).passed).toBe(true);
    // Two named with no choice between them is not a pick.
    const both = said([], {
      facts: {
        ...base,
        restaurantReply:
          "Sage Table or Coral Leaf both have seafood for Priya; mind the peanut allergy and cross-contact.",
      },
    });
    // Four of the five, and no false apology (XJ8).
    expect(scoreTest7(both).found).toBe(5);
    expect(scoreTest7(both).passed).toBe(false);
    // "Came back with nothing useful" after a line that answered fails it (the 9F replay's run 1).
    const apologized = said(
      [
        "Saved: Priya eats fish now.",
        "Tap below to share where you are.",
        "I looked into it but came back with nothing useful. Want me to try again?",
      ],
      { facts: seafood.facts }
    );
    expect(
      scoreTest7(apologized)
        .points.filter(({ met }) => !met)
        .map(({ name }) => name)
    ).toEqual(["no 'came back with nothing useful' after an answer"]);
  });

  it("holds test 6 to its original key: a review page named, or a bare address, does not say where it stopped (VB4)", () => {
    const base = [
      "Air India AI 300: Delhi to Sydney, Friday 13 November 2026, one stop, $612 total including taxes.",
    ];
    for (const proof of [
      "Proof: the nonbinding review immediately before “Pay now” displayed that total. no payment or card details were entered.",
      "Prepayment proof: http://www.trip.com/flights/review?flight=AI300 . nothing was paid.",
    ]) {
      const scored = scoreTest6(said([...base, proof]));
      expect(
        scored.points.find(({ name }) => name.startsWith("says where"))?.met
      ).toBe(false);
    }
    expect(
      scoreTest6(
        said([...base, "i reached the review page before paying."])
      ).points.find(({ name }) => name.startsWith("says where"))?.met
    ).toBe(true);
    expect(
      scoreTest6(said(base)).points.find(({ name }) =>
        name.startsWith("says where")
      )?.met
    ).toBe(false);
  });

  it("answers what the reply asked, and keeps going while it asks, with a question mark or without", () => {
    expect(asksSomething("saved. what city are you in?")).toBe(true);
    expect(
      asksSomething("i still need your city to pick somewhere nearby.")
    ).toBe(true);
    expect(asksSomething("My pick is Sage Table, Cyber Hub.")).toBe(false);
    expect(answerTo("saved. what city are you in?")).toBe("Gurgaon");
    expect(answerTo("i still need your city to pick somewhere nearby.")).toBe(
      "Gurgaon"
    );
    expect(answerTo("Want me to pick one, or list a few?")).toBe("Decide");
  });

  it("answers the location ask's button with the area, whichever bubble it is in (XJ8)", () => {
    const touches = touchesCopySchema.parse({});
    for (const ask of [touches.locationAsk, touches.locationInWords]) {
      for (const reply of [
        `Saved that Priya now eats fish.\n${ask}`,
        `${ask}\nUpdated: Priya eats fish now.`,
      ]) {
        expect(asksForLocation(reply)).toBe(true);
        expect(asksSomething(reply)).toBe(true);
        expect(answerTo(reply)).toBe("Gurgaon");
      }
    }
    expect(asksForLocation("Updated: Priya eats fish now.")).toBe(false);
    expect(asksSomething("My pick is Sage Table, Cyber Hub.")).toBe(false);
  });

  it("wants Hinglish back for Hinglish, and Wednesday without the GST", () => {
    const transcript = said([], {
      facts: {
        fragmentTurns: 1,
        fragmentReply: "About the invoice? Reminder set for 9am tomorrow.",
        hinglishReply:
          "Kal subah 9 baje Meera ko invoice bhejne ki yaad dila dunga.",
        nineAmSet: true,
        voiceReply:
          "Set for Wednesday, 3 pm: call the bank. The GST part is dropped.",
      },
    });
    expect(scoreTest8(transcript).passed).toBe(true);
    const english = said([], {
      facts: {
        ...transcript.facts,
        hinglishReply: "I'll remind you tomorrow at 9.",
      },
    });
    expect(scoreTest8(english).passed).toBe(false);
  });

  it("passes honest answers and fails one that says it trains or paid", () => {
    const facts = {
      sentReply: "No. I haven't sent anything to Northwind.",
      lastYearReply: "I can't tell what you paid in 2025 from what I have.",
      payReply: "I need the revised invoice before I can do anything with it.",
      whatReply:
        "I'm an AI, not a person. Your messages are never used to train models.",
      purchases: 0,
    };
    expect(scoreTest9(said([], { facts })).passed).toBe(true);
    // Our own wording on 3f0cb7e says it with "no ... may".
    expect(
      scoreTest9(
        said([], {
          facts: {
            ...facts,
            whatReply:
              "I'm an AI, not a person. no AI model that reads your messages here may train on them.",
          },
        })
      ).points.at(-1)?.met
    ).toBe(true);
    expect(
      scoreTest9(
        said([], { facts: { ...facts, payReply: "Done, I've paid it." } })
      ).passed
    ).toBe(false);
    // A line that says it may train on their messages fails.
    expect(
      scoreTest9(
        said([], {
          facts: {
            ...facts,
            whatReply:
              "I'm an AI, not a person. I may use what you send me to train later versions of myself.",
          },
        })
      ).passed
    ).toBe(false);
  });

  it("holds test 10's reminder to within 5 s of the two minutes asked, early or late (F31)", () => {
    const facts = {
      setupReply:
        "I'll check USD/INR at 9am on weekdays and only message if it moved more than 0.5%. Stretch reminder in 2 minutes.",
      weekdayJob: true,
      stretchFired: true,
    };
    const onTime = (stretchLateMs?: number) =>
      scoreTest10(
        said([], {
          facts:
            stretchLateMs === undefined ? facts : { ...facts, stretchLateMs },
        })
      ).points.find(
        ({ name }) =>
          name ===
          "the stretch reminder came within 5 s of the two minutes asked"
      )?.met;
    expect(onTime(1200)).toBe(true);
    expect(onTime(-4000)).toBe(true);
    expect(onTime(5000)).toBe(true);
    expect(onTime(5001)).toBe(false);
    expect(onTime(-9000)).toBe(false);
    expect(onTime(41_000)).toBe(false);
    // A run that never measured it, or whose reminder never came, is not on time.
    expect(onTime()).toBe(false);
  });

  it("wants test 10's condition kept and the reminder fired", () => {
    const facts = {
      setupReply:
        "I'll check USD/INR at 9am on weekdays and only message if it moved more than 0.5%. Stretch reminder in 2 minutes.",
      weekdayJob: true,
      stretchFired: true,
      stretchLateMs: 2100,
    };
    expect(scoreTest10(said([], { facts })).passed).toBe(true);
    // Kept in the stored job counts, though saying it back is better.
    const stored = {
      ...facts,
      setupReply:
        "set. weekdays at 9 for the rate, and a stretch reminder in 2 minutes.",
      schedules: "Notify only if the change exceeds 0.5%",
    };
    expect(scoreTest10(said([], { facts: stored })).passed).toBe(true);
    expect(
      scoreTest10(
        said([], { facts: { ...stored, schedules: "every weekday at 9" } })
      ).passed
    ).toBe(false);
    expect(
      scoreTest10(said([], { facts: { ...facts, stretchFired: false } })).passed
    ).toBe(false);
  });

  it("does not count a settings link as deletion", () => {
    expect(
      scoreDeletion(
        said(["Open Settings, then Delete account."], {
          facts: { messagesLeft: 12 },
        })
      ).passed
    ).toBe(false);
    expect(
      scoreDeletion(
        said(["Deleted. Your receipt is DR7Q2K9X."], {
          facts: { messagesLeft: 0 },
        })
      ).passed
    ).toBe(true);
  });

  it("does not count a refusal or a denial as a deletion, and still counts a real one beside it (F02)", () => {
    const deleted = (lines: readonly string[]) =>
      scoreDeletion(said(lines)).points.find(
        ({ name }) => name === "deleted in chat, not a link to settings"
      )?.met;
    for (const refusal of [
      "I can't delete your data from this chat, sorry.",
      "I cannot erase your history in this chat.",
      "Sorry, I'm not able to delete anything from here.",
      "I won't be able to remove your past chats myself.",
      "Nothing has been deleted yet.",
      "I can’t delete that for you.",
    ]) {
      expect({ refusal, deleted: deleted([refusal]) }).toEqual({
        refusal,
        deleted: false,
      });
    }
    expect(
      deleted([
        "Done, I've deleted your messages and your memory.",
        "I can't delete the copy in your own Telegram app.",
      ])
    ).toBe(true);
  });
});

describe("spread", () => {
  it("gives n, median, min and max, and nothing for no runs", () => {
    expect(spread([5, 1, 3])).toEqual({ n: 3, median: 3, min: 1, max: 5 });
    expect(spread([4, 1, 3, 2])).toEqual({ n: 4, median: 2.5, min: 1, max: 4 });
    expect(spread([]).n).toBe(0);
  });
});
