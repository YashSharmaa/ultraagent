/**
 * Routing a job to the flow that ends in a card, without the person naming a tool (decision CC4);
 * the words beside a card numbered by the card alone (CC6); a part that did not finish said as what
 * it was (CC3); and a small budget given a plan that still fits the card and the hand-back (CC8).
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { shoppingQuestionId } from "@core/commerce/shopping";
import {
  answerAsAsked,
  composeMessages,
  numberedByCard,
  numbersOnlyFromCard,
  offerFiguresHedged,
  partInWords,
  unhedgedOfferFigures,
  picksOnlyFromCard,
  whyFromCard,
  withoutPickNumbers,
} from "@core/orchestration/fan-in";
import { taskCopySchema } from "@core/control-plane/types";
import {
  flightQuestionId,
  jobKindQuestions,
  kindOfJob,
  siteSearchQuestionId,
} from "@core/orchestration/job-kind";
import { flightWords } from "@tests/helpers/flight-words";
import {
  cardKinds,
  taskKindSchema,
  workerKinds,
} from "@core/orchestration/kinds";
import {
  budgetPlanLine,
  callsBudgetHolds,
  decideStep,
  stepCostMicros,
} from "@core/orchestration/limits";
import type { DecideAnswer, LlmMessage } from "@core/ports/llm";

/** What a message's parts say, as one string: a system part's registered text by its words. */
const said = (part: LlmMessage | undefined) =>
  part === undefined
    ? ""
    : part.role === "system"
      ? part.content.map((piece) => piece.text.text).join("")
      : part.content
          .map((piece) => (piece.type === "text" ? piece.text : ""))
          .join("");

const yes = (id: string, probability: number): DecideAnswer => ({
  id,
  value: probability >= 0.5,
  probability,
});

describe("a job goes the way its answer is a card, whatever kind the coordinator named (CC4)", () => {
  it("asks the product, flight and site-search questions in one request", () => {
    expect(jobKindQuestions(seedPrompts).map(({ id }) => id)).toEqual([
      shoppingQuestionId,
      flightQuestionId,
      siteSearchQuestionId,
    ]);
  });

  it("moves a flight to the flight kind from research or the browser", () => {
    // The live ask of 2026-11-08 ran as research and came back as text with no card.
    expect(kindOfJob([yes(flightQuestionId, 0.94)], "research")).toBe("flight");
    expect(kindOfJob([yes(flightQuestionId, 0.94)], "browser")).toBe("flight");
  });

  it("moves research to shopping for a product, and to the browser for a site's own options", () => {
    expect(kindOfJob([yes(shoppingQuestionId, 0.9)], "research")).toBe(
      "shopping"
    );
    expect(kindOfJob([yes(siteSearchQuestionId, 0.88)], "research")).toBe(
      "browser"
    );
    // A browser job is never moved to shopping, and with no site-search answer it stays.
    expect(kindOfJob([yes(shoppingQuestionId, 0.9)], "browser")).toBe(
      "browser"
    );
  });

  it("runs a browser job that needs no site as research, on a clear no alone (AR6)", () => {
    // A plan, an itinerary or a comparison is read from pages: the browser answered a fragment.
    expect(kindOfJob([yes(siteSearchQuestionId, 0.05)], "browser")).toBe(
      "research"
    );
    expect(kindOfJob([yes(siteSearchQuestionId, 0.4)], "browser")).toBe(
      "browser"
    );
    expect(kindOfJob([yes(siteSearchQuestionId, 0.9)], "browser")).toBe(
      "browser"
    );
    expect(
      kindOfJob(
        [{ id: siteSearchQuestionId, value: false, refused: true }],
        "browser"
      )
    ).toBe("browser");
  });

  it("keeps the coordinator's kind on an unsure, refused or missing answer", () => {
    expect(kindOfJob([yes(flightQuestionId, 0.6)], "research")).toBe(
      "research"
    );
    expect(
      kindOfJob(
        [{ id: flightQuestionId, value: true, refused: true }],
        "research"
      )
    ).toBe("research");
    expect(kindOfJob([], "research")).toBe("research");
    expect(kindOfJob([yes(flightQuestionId, 0.99)], "shopping")).toBe(
      "shopping"
    );
  });

  it("is a kind of its own, sized and tooled as a browser job, whose answer is a card", () => {
    expect(taskKindSchema.parse("flight")).toBe("flight");
    // A browser job's tools, and `report_options` for the card from its own search's listings
    // when no site shows fares (W20, KJ3, KB12): one tool more, nothing else.
    // The browser job holds the card tools too since CBK1, so a comparison it reads is a card.
    const cardTools = new Set(["report_options", "show_photo"]);
    expect(
      workerKinds.flight.tools.filter((tool) => tool !== "report_options")
    ).toEqual(workerKinds.browser.tools.filter((tool) => !cardTools.has(tool)));
    expect(workerKinds.flight.tools).toContain("report_options");
    expect(workerKinds.browser.tools).toEqual(
      expect.arrayContaining(["report_options", "show_photo"])
    );
    expect(workerKinds.flight.readOnly).toBe(false);
    expect([...cardKinds].toSorted()).toEqual(["flight", "shopping"]);
  });

  it("tells a flight worker Google Flights first, the options into a card, and payment only when asked", () => {
    const plan = flightWords("Delhi to Sydney, a Friday in the next 6 weeks", {
      name: "Google Flights",
      address: "https://www.google.com/travel/flights",
    });
    expect(plan.startsWith("Delhi to Sydney")).toBe(true);
    expect(plan).toContain("https://www.google.com/travel/flights");
    expect(plan).toContain("report_options with kind flight");
    expect(plan).toContain(
      "Only if they asked to be taken to the step before payment"
    );
    expect(plan).toContain("never paying");
  });

  it("names no site where the file names none, since core names no host (WY1)", () => {
    const plan = flightWords("Delhi to Sydney", undefined);
    expect(plan).toContain("open a flight search site,");
    expect(plan).not.toMatch(/https?:\/\//u);
  });
});

describe("the words beside a card number its picks by the card (CC6)", () => {
  const rows = [
    "1. Comfy Baby Crib · ₹8,999 · babies.example",
    "2. Cuddle Up Wooden Cot · ₹12,999 · cots.example",
  ];

  it("takes a worker's own numbering off a claim", () => {
    expect(withoutPickNumbers("Pick 2: Cuddle Up converts.")).toBe(
      "Cuddle Up converts."
    );
    expect(withoutPickNumbers("#1 - Comfy Baby Crib is solid pine")).toBe(
      "Comfy Baby Crib is solid pine"
    );
    expect(withoutPickNumbers("3. Wooden Cradle")).toBe("Wooden Cradle");
    expect(withoutPickNumbers("Solid pine, 3 heights")).toBe(
      "Solid pine, 3 heights"
    );
  });

  it("holds a message only when every number it gives is on the card", () => {
    expect(numbersOnlyFromCard("1. The crib.\n2. The cot.", 2)).toBe(true);
    expect(numbersOnlyFromCard("My pick is option 2.", 2)).toBe(true);
    expect(numbersOnlyFromCard("1. The crib.\n3. The cradle.", 2)).toBe(false);
    expect(numbersOnlyFromCard("Pick #4 for the wheels.", 2)).toBe(false);
    expect(numbersOnlyFromCard("No numbers at all.", 2)).toBe(true);
  });

  it("numbers the claims by the card when it says them itself, and in the card's order", () => {
    const claims = [
      {
        text: "Pick 1: Cuddle Up Wooden Cot converts to a toddler bed.",
        evidence: [],
      },
      { text: "#2 Comfy Baby Crib, solid pine.", evidence: [] },
      { text: "Both ship in a week.", evidence: [] },
    ];
    expect(numberedByCard(claims, rows).split("\n")).toEqual([
      "1. Comfy Baby Crib, solid pine.",
      "2. Cuddle Up Wooden Cot converts to a toddler bed.",
      "Both ship in a week.",
    ]);
  });

  it("gives the model the card, with the worker's numbers taken off what it found", () => {
    const [system, user] = composeMessages(seedPrompts, {
      request: "a cot",
      claims: [{ text: "Pick 2: Cuddle Up converts.", evidence: [] }],
      shopping: true,
      card: rows,
    });
    expect(said(system)).toContain(
      "each starting with its number on that card"
    );
    expect(said(user)).toContain("<card>\n1. Comfy Baby Crib");
    expect(said(user)).toContain("Cuddle Up converts.");
    expect(said(user)).not.toContain("Pick 2");
    const flight = composeMessages(seedPrompts, {
      request: "a flight",
      claims: [
        {
          text: "Air India is the only one-stop under the limit.",
          evidence: [],
        },
      ],
      flight: true,
      card: ["1. Air India · ₹65,123 · 21:40–07:05+2"],
    });
    expect(said(flight[0])).toContain(
      "one short line naming the pick by its number"
    );
  });
});

describe("what was not covered is said as what it was (CC3)", () => {
  it("names a part by its assignment's first sentence, cut at a word", () => {
    expect(
      partInWords("HDFC's savings rates. Include the minimum balance.")
    ).toBe("HDFC's savings rates");
    expect(partInWords("")).toBe("");
    expect(
      partInWords(
        "the fees, the rates and the minimum balance at every one of the three biggest banks in the country"
      ).endsWith("…")
    ).toBe(true);
  });
});

describe("a small budget still fits the card and the hand-back (CC8)", () => {
  const base = {
    now: 0,
    stepsUsed: 0,
    stepLimit: 14,
    deadlineAt: 360_000,
    spentMicros: 0,
    stepMarginMicros: 10_000,
    wrapUpMs: 30_000,
  };

  it("prices the first call at the kind's own estimate, not the market's margin", () => {
    expect(
      stepCostMicros({
        stepsUsed: 0,
        spentMicros: 0,
        stepMarginMicros: 10_000,
        firstStepMicros: workerKinds.shopping.firstStepMicros,
      })
    ).toBe(20_000);
    // Once a call is measured, the measure counts.
    expect(
      stepCostMicros({
        stepsUsed: 2,
        spentMicros: 30_000,
        stepMarginMicros: 10_000,
        firstStepMicros: 20_000,
      })
    ).toBe(15_000);
  });

  it("never wraps up a first call with nothing spent, which has nothing to hand back", () => {
    expect(
      decideStep({ ...base, budgetMicros: 60_000, firstStepMicros: 20_000 })
        .action
    ).toBe("go");
    // After it, the hand-back's three calls at what it cost leave it to wrap up.
    expect(
      decideStep({
        ...base,
        budgetMicros: 60_000,
        firstStepMicros: 20_000,
        stepsUsed: 1,
        spentMicros: 20_000,
      }).action
    ).toBe("wrap_up");
  });

  it("gives a small budget a plan of its calls, and a full one none", () => {
    const calls = callsBudgetHolds({
      budgetMicros: 70_000,
      firstStepMicros: workerKinds.shopping.firstStepMicros,
      stepMarginMicros: 10_000,
    });
    expect(calls).toBe(3);
    expect(budgetPlanLine(seedPrompts, "shopping", calls)?.text).toBe(
      "Your budget holds about 3 model calls. Search and read in at most 1, several pages at once in each, then report_options, then finish_task: the photo is made for you if you have not made one."
    );
    expect(
      budgetPlanLine(
        seedPrompts,
        "shopping",
        callsBudgetHolds({
          budgetMicros: workerKinds.shopping.budgetMicros,
          firstStepMicros: workerKinds.shopping.firstStepMicros,
          stepMarginMicros: 10_000,
        })
      )
    ).toBeUndefined();
    expect(budgetPlanLine(seedPrompts, "research", 4)?.text).toContain(
      "keep the last for finish_task"
    );
  });
});

describe("honest money lines (2026-11-09)", () => {
  it("never lets a bank offer or an EMI plan stand as part of a price", () => {
    const [system] = composeMessages(seedPrompts, {
      request: "a phone",
      claims: [{ text: "10% instant discount with HDFC cards.", evidence: [] }],
    });
    expect(said(system)).toContain(
      "say it is separate and that the net cost after it is not verified"
    );
  });
});

describe("the bank offer and EMI line, checked in code (F69)", () => {
  it("fails an answer that gives an EMI or bank offer figure with no clause", () => {
    expect(
      offerFiguresHedged(
        "1. Hamilton cot, sturdy pinewood. No-cost EMI from ₹703 a month."
      )
    ).toBe(false);
    expect(
      unhedgedOfferFigures(
        "2. Malmo crib\n10% instant discount with HDFC cards on orders above ₹5,000."
      )
    ).toEqual(["10% instant discount with HDFC cards on orders above ₹5,000."]);
  });

  it("fails a card discount, a pay-later plan, a label over its figure, and a clause about something else (R3CY3)", () => {
    for (const bare of [
      "Get ₹1,250 off with HDFC Bank credit cards.",
      "Or 4 interest-free payments of $24.99 with Afterpay.",
      "As low as $40/mo with Affirm.",
      "Pay in 3 with Klarna: £33.33 each.",
      "Bank offer:\n₹1,500 off on ICICI cards",
      "Stock isn't confirmed. The HDFC bank offer gives ₹1,500 off.",
      "Delivery date not confirmed; EMI from ₹563/month.",
    ]) {
      expect({ bare, hedged: offerFiguresHedged(bare) }).toEqual({
        bare,
        hedged: false,
      });
    }
    expect(
      offerFiguresHedged(
        "Or 4 interest-free payments of $24.99 with Afterpay, and the net cost after it is not verified."
      )
    ).toBe(true);
    expect(offerFiguresHedged("EMI of ₹563/month (an unverified plan).")).toBe(
      true
    );
  });

  it("passes the same figure said with the clause, and an answer with no offer", () => {
    expect(
      offerFiguresHedged(
        "No-cost EMI from ₹703 a month is separate, and the net cost after it is not verified."
      )
    ).toBe(true);
    expect(
      offerFiguresHedged(
        "Card offers are extra: 10% off with HDFC. The price after them isn't checked."
      )
    ).toBe(true);
    expect(offerFiguresHedged("1. Hamilton cot, ₹8,999, 4.6 stars.")).toBe(
      true
    );
    // An EMI named with no figure is no figure to hedge.
    expect(offerFiguresHedged("EMI is available at checkout.")).toBe(true);
  });

  it("holds the composed words to it, so a bare figure falls back", () => {
    const claims = [
      { text: "Hamilton cot ₹8,999 on babyhug.in.", evidence: ["e1"] },
      { text: "Malmo crib ₹7,499 on babyhug.in.", evidence: ["e2"] },
    ];
    const stood = ["a cot", ...claims.map(({ text }) => text), "₹703"];
    const text = answerAsAsked({
      written: "Hamilton cot at ₹8,999, or no-cost EMI at ₹703 a month.",
      stood,
      claims,
      fallback: "fallback",
      request: "a cot",
      alsoHolds: offerFiguresHedged,
    });
    expect(text).toBe("fallback");
    const offerNotVerifiedWords = taskCopySchema.parse({}).offerNotVerified;
    expect(offerNotVerifiedWords).toMatch(/the cost after them isn't checked/u);
    expect(
      offerFiguresHedged(`EMI ₹703 a month. ${offerNotVerifiedWords}`)
    ).toBe(true);
  });
});

describe("the why-lines from the card's kept rows (F70)", () => {
  const rows = [
    "1. Hamilton Baby Cot · ₹8,999 · babyhug.in",
    "2. Malmo Wooden Crib · ₹7,499 · babyhug.in",
  ];

  it("drops a line on a pick the card dropped, and numbers the rest by the card", () => {
    const written = [
      "• Malmo Wooden Crib: cheaper, and converts to a bed.",
      "• 3, Dream N Play Plus is sold out.",
      "1. Hamilton cot: three height levels and lockable wheels.",
      "Both ship to Bangalore.",
    ].join("\n");
    expect(whyFromCard(written, rows).split("\n")).toEqual([
      "1. Hamilton cot: three height levels and lockable wheels.",
      "2. Malmo Wooden Crib: cheaper, and converts to a bed.",
      "Both ship to Bangalore.",
    ]);
  });

  it("judges a second pick run into the first one's line on its own (R3CY4)", () => {
    expect(
      whyFromCard(
        "1. Hamilton cot: sturdy pinewood. 3. Dream N Play Plus is sold out.",
        rows
      )
    ).toBe("1. Hamilton cot: sturdy pinewood.");
  });

  it("holds a pick the words name to the card's kept rows (R3CY4)", () => {
    expect(
      picksOnlyFromCard("My pick: Dream N Play Plus, the cheapest.", rows)
    ).toBe(false);
    expect(picksOnlyFromCard("I'd go with the Dream N Play Plus.", rows)).toBe(
      false
    );
    expect(
      picksOnlyFromCard("My pick: the Hamilton Baby Cot, for its wheels.", rows)
    ).toBe(true);
    expect(
      picksOnlyFromCard(
        "Both ship to Bangalore. Choose a size at checkout.",
        rows
      )
    ).toBe(true);
    expect(picksOnlyFromCard("My pick: Dream N Play Plus.", [])).toBe(true);
  });

  it("renumbers a pick the words numbered their own way, and leaves words with no card alone", () => {
    expect(whyFromCard("Pick 2: Hamilton Baby Cot, the sturdiest.", rows)).toBe(
      "1. Hamilton Baby Cot, the sturdiest."
    );
    expect(whyFromCard("• Something", [])).toBe("• Something");
  });
});
