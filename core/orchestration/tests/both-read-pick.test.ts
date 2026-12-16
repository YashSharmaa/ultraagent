/**
 * STY24, from a hotel ask on v0.33.25: two hotels typed by link, a dated stay, "Pick one.", and this time both hotels were read (the
 * Tidewell's overview turned the browser away, its dining page did not) and both were priced by the
 * hotel search for the dates. The worker handed back facts for both, a gap and no pick, and the
 * answer said "I haven't named a pick, because nothing I found backs one over the others." beside
 * the two priced, described options; the card's buttons opened the search site; the price lines
 * read as the stay's totals while the listing said nothing of what they covered. The message, the
 * facts, pages, ids and prices are made up.
 */
import { describe, expect, it } from "vitest";
import { pickOwedBack } from "../hand-back";
import { aboutKey, leadLines, settleLead, theirLinkOf } from "../pick";
import { listedPrices, priceLines, staySearchEvidence } from "../priced";
import type { EvidenceItem, WorkerReport } from "../report";
import { priceBasisOf } from "../../browser/price-basis";
import { leadWordsFor } from "@tests/helpers/lead-words";

const message =
  "Which of these should I book for two nights in early March, two adults? https://www.tidewell.example/en-us/hotels/gtw-goa-tidewell-resort-and-spa/overview/ or https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa Pick one.";

const kai = "Kai Lumiera Resort & Spa, Goa";
const tidewell = "Goa Tidewell Resort & Spa";
const kaiFact =
  "Kai Lumiera Resort & Spa, Goa sits on Benaulim beach, with 800 metres of beachfront, a pool, a spa and golf.";
const tidewellFact =
  "Goa Tidewell Resort & Spa stands on the waterfront in Miramar, Panaji, 0.8 km from Miramar Beach.";

/** One stay the hotel search listed for the dates, as `report_options` keeps it. */
function offerOf(title: string, amountMinor: number, at: number, basis = "") {
  return {
    id: `o:${String(at + 1)}`,
    title,
    supplier: "Hotel search",
    link: `https://www.google.com/travel/hotels/entity/${String(at + 1)}`,
    price: { amountMinor, currency: "INR" },
    priceBasis: priceBasisOf(basis),
    startsAt: "2027-03-04",
    endsAt: "2027-03-06",
  };
}

const listing = (
  offers: readonly ReturnType<typeof offerOf>[]
): EvidenceItem => ({
  id: "options",
  kind: "options",
  source: "report_options",
  url: "https://www.google.com/travel/search",
  text: JSON.stringify({
    heading: "Goa resorts, 4 to 6 Mar",
    vertical: "stay",
    offers,
  }),
});

const read: readonly EvidenceItem[] = [
  {
    id: "search",
    kind: "tool_result",
    source: "hotel_search",
    text: staySearchEvidence({
      place: "Goa",
      checkIn: "2027-03-04",
      checkOut: "2027-03-06",
      adults: 2,
    }),
  },
  {
    id: "tidewell-dining",
    kind: "page",
    source: "browser",
    url: "https://www.tidewell.example/en-us/hotels/gtw-goa-tidewell-resort-and-spa/dining/",
    text: tidewellFact,
  },
  {
    id: "kai-page",
    kind: "page",
    source: "browser",
    url: "https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa",
    text: kaiFact,
  },
];

const evidence: readonly EvidenceItem[] = [
  ...read,
  listing([offerOf(tidewell, 3_256_000, 0), offerOf(kai, 5_169_000, 1)]),
];

/** What the worker handed back, in shape: both read, a gap, the two side by side, no pick. */
const report: WorkerReport = {
  claims: [
    { text: tidewellFact, evidence: ["tidewell-dining"] },
    { text: kaiFact, evidence: ["kai-page"] },
  ],
  could_not_check: [
    "Tidewell's official overview did not load, though its dining page was readable.",
  ],
  compared: {
    kind: "stay",
    columns: ["Hotel", "Where"],
    rows: [
      { cells: [kai, "Benaulim beach"], claim: 1 },
      { cells: [tidewell, "Miramar, Panaji"], claim: 0 },
    ],
  },
};

const stood = new Set([tidewellFact, kaiFact]);
const names = (option: string, text: string) => text.includes(option);
const words = leadWordsFor();
const cheaper =
  "It's the cheapest for the same dates, {{percent}}% less than the next: {{price}}, against {{others}}.";
const owed = (on: readonly EvidenceItem[] = evidence) => ({
  priceOf: listedPrices(on),
  cheaper,
});

describe("a pick asked between two hotels, both read and both priced (STY24)", () => {
  it("before: its shape settles to no pick, which is what the ask got", () => {
    expect(
      settleLead({ report, stood, evidence, request: message })?.pick
    ).toBe("unsettled");
  });

  it("picks on what the listing showed for the same dates, with the two prices as its reason, never the shrug", () => {
    const lead = settleLead({
      report,
      stood,
      evidence,
      request: message,
      pickOwed: owed(),
    });
    const pick = lead?.pick;
    expect(pick !== undefined && pick !== "unsettled").toBe(true);
    if (lead === undefined || pick === undefined || pick === "unsettled") {
      return;
    }
    expect(pick.choice).toBe(tidewell);
    expect(pick.reason).toBe(
      "It's the cheapest for the same dates, 37% less than the next: ₹32,560.00, against ₹51,690.00 for Kai Lumiera Resort & Spa, Goa."
    );
    expect(pick.facts).toEqual([tidewellFact]);
    const said = leadLines(lead, words).join("\n");
    expect(said).toContain(
      `My pick: ${tidewell}. It's the cheapest for the same dates, 37% less`
    );
    expect(said).not.toContain("I haven't named a pick");
  });

  it("makes no pick where one option has no fact that stood on something read", () => {
    const lead = settleLead({
      report,
      stood: new Set([kaiFact]),
      evidence,
      request: message,
      pickOwed: owed(),
    });
    expect(lead?.pick).toBe("unsettled");
  });

  it("makes no pick where nothing was read of either", () => {
    const lead = settleLead({
      report,
      stood: new Set(),
      evidence,
      request: message,
      pickOwed: owed(),
    });
    expect(lead?.pick).toBe("unsettled");
  });

  it("never weighs a night's price against a stay's, nor two prices a listing showed the same", () => {
    const mixed = [
      ...read,
      listing([
        offerOf(tidewell, 3_256_000, 0, "per night"),
        offerOf(kai, 5_169_000, 1, "total for 2 nights"),
      ]),
    ];
    expect(
      settleLead({
        report,
        stood,
        evidence: mixed,
        request: message,
        pickOwed: owed(mixed),
      })?.pick
    ).toBe("unsettled");
    const same = [
      ...read,
      listing([offerOf(tidewell, 5_169_000, 0), offerOf(kai, 5_169_000, 1)]),
    ];
    expect(
      settleLead({
        report,
        stood,
        evidence: same,
        request: message,
        pickOwed: owed(same),
      })?.pick
    ).toBe("unsettled");
  });

  it("keeps the compare-only reading: with no yes that one option was asked for, no pick is made", () => {
    const compare = settleLead({
      report,
      stood,
      evidence,
      request: "Compare these two for me.",
      noPickAsked: true,
    });
    expect(compare?.pick).toBeUndefined();
  });

  it("a worker's own pick stands as before: the price pick is only where none settled", () => {
    const lead = settleLead({
      report: {
        ...report,
        pick: { choice: kai, reason: kaiFact, rests_on: [1] },
      },
      stood,
      evidence,
      request: message,
      about: new Set([aboutKey(kai, kaiFact)]),
      pickOwed: owed(),
    });
    const pick = lead?.pick;
    expect(pick !== undefined && pick !== "unsettled" && pick.choice).toBe(kai);
  });
});

describe("a price line says plainly when the listing did not say what it covers (STY24)", () => {
  const priceWords = {
    priceNotFound:
      "I couldn't get a price for {{option}}{{when}}: no page I could open without signing in or booking showed one under its name.",
    pricedAs: "{{option}}: {{price}}{{when}}, as {{site}} showed it.",
    pricedAsUncovered:
      "{{option}}: {{price}}{{when}}, as {{site}} showed it; I couldn't tell from its listing whether that is a night's price or the whole stay's.",
  };

  it("says it once, on the line, where no words of what it covers were kept", () => {
    expect(
      priceLines({
        options: [tidewell, kai],
        kept: [],
        evidence,
        names,
        words: priceWords,
      })
    ).toEqual([
      "Goa Tidewell Resort & Spa: ₹32,560.00 for 4 to 6 March 2027, as google.com showed it; I couldn't tell from its listing whether that is a night's price or the whole stay's.",
      "Kai Lumiera Resort & Spa, Goa: ₹51,690.00 for 4 to 6 March 2027, as google.com showed it; I couldn't tell from its listing whether that is a night's price or the whole stay's.",
    ]);
  });

  it("keeps the listing's own words where it said what it covers", () => {
    const night = [
      ...read,
      listing([
        offerOf(tidewell, 3_256_000, 0, "a night"),
        offerOf(kai, 5_169_000, 1, "a night"),
      ]),
    ];
    expect(
      priceLines({
        options: [tidewell, kai],
        kept: [],
        evidence: night,
        names,
        words: priceWords,
      })[0]
    ).toBe(
      "Goa Tidewell Resort & Spa: ₹32,560.00 a night for 4 to 6 March 2027, as google.com showed it."
    );
  });
});

describe("the worker is sent back once for the pick they asked for (STY24)", () => {
  const room = {
    stepLimit: 16,
    stepsUsed: 6,
    budgetMicros: 400_000,
    spentMicros: 100_000,
  };
  const ask = (input: Partial<Parameters<typeof pickOwedBack>[0]>) =>
    pickOwedBack({
      kind: "browser",
      evidence,
      report,
      request: message,
      room,
      ...input,
    });

  it("where both options were read and none was named", () => {
    expect(ask({})).toBe(true);
  });

  it("never twice, never with no room, never a product search, never where it named one", () => {
    expect(
      ask({
        evidence: [
          ...evidence,
          {
            id: "finish-pick-asked",
            kind: "tool_result",
            source: "finish_task",
            text: "",
          },
        ],
      })
    ).toBe(false);
    expect(ask({ room: { ...room, stepsUsed: 15 } })).toBe(false);
    expect(ask({ kind: "shopping" })).toBe(false);
    expect(
      ask({
        report: {
          ...report,
          pick: { choice: kai, reason: kaiFact, rests_on: [1] },
        },
      })
    ).toBe(false);
  });

  it("not where only one thing was read, nor where no pick was asked", () => {
    const oneRead: WorkerReport = {
      ...report,
      claims: [
        { text: tidewellFact, evidence: ["tidewell-dining"] },
        { text: kaiFact, evidence: ["tidewell-dining"] },
      ],
    };
    expect(ask({ report: oneRead })).toBe(false);
    expect(ask({ request: "Tell me about these two hotels." })).toBe(false);
  });
});

describe("a card's row for a hotel they linked opens their link (STY24, PCM1)", () => {
  it("ties each listed hotel to the one link they typed for it", () => {
    expect(theirLinkOf(tidewell, message, [tidewell, kai])).toBe(
      "https://www.tidewell.example/en-us/hotels/gtw-goa-tidewell-resort-and-spa/overview/"
    );
    expect(theirLinkOf(kai, message, [tidewell, kai])).toBe(
      "https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa"
    );
    // A hotel they did not link keeps the listing's own row.
    expect(
      theirLinkOf("The Mirra Goa", message, [tidewell, kai, "The Mirra Goa"])
    ).toBeUndefined();
  });
});

// The cold check's own shapes through the same code (STY29).
describe("the cold check of STY24 to STY28: six more shapes (STY29)", () => {
  const priced = (offers: readonly ReturnType<typeof offerOf>[]) => [
    ...read,
    listing(offers),
  ];
  const settle = (
    on: readonly EvidenceItem[],
    over: Partial<WorkerReport> = {}
  ) =>
    settleLead({
      report: { ...report, ...over },
      stood,
      evidence: on,
      request: message,
      pickOwed: owed(on),
    })?.pick;

  it("a third, close option: the reason's figure is against the next cheapest, so it holds for each", () => {
    const mirra = "The Mirra Goa";
    const mirraFact =
      "The Mirra Goa stands on Mobor beach, with a lagoon and a nine-hole golf course.";
    const on = [
      ...read,
      {
        id: "mirra-page",
        kind: "page",
        source: "browser",
        url: "https://www.themirra.example/the-mirra-goa",
        text: mirraFact,
      } satisfies EvidenceItem,
      listing([
        offerOf(tidewell, 3_256_000, 0),
        offerOf(kai, 5_169_000, 1),
        offerOf(mirra, 3_300_000, 2),
      ]),
    ];
    const pick = settleLead({
      report: {
        ...report,
        claims: [
          ...report.claims,
          { text: mirraFact, evidence: ["mirra-page"] },
        ],
        compared: {
          kind: "stay",
          columns: ["Hotel", "Where"],
          rows: [
            ...(report.compared?.rows ?? []),
            { cells: [mirra, "Mobor beach"], claim: 2 },
          ],
        },
      },
      stood: new Set([...stood, mirraFact]),
      evidence: on,
      request: message,
      pickOwed: owed(on),
    })?.pick;
    expect(pick !== undefined && pick !== "unsettled" && pick.choice).toBe(
      tidewell
    );
    if (pick === undefined || pick === "unsettled") return;
    // 32,560 against 33,000 is 1% less, never the 37% it is against the dearest.
    const reason = pick.reason ?? "";
    expect(reason).toContain("1% less");
    expect(reason).not.toContain("37%");
    expect(reason.indexOf("₹33,000.00")).toBeLessThan(
      reason.indexOf("₹51,690.00")
    );
  });

  it("two currencies: no pick on price", () => {
    const usd = {
      ...offerOf(kai, 61_900, 1),
      price: { amountMinor: 61_900, currency: "USD" },
    };
    expect(settle(priced([offerOf(tidewell, 3_256_000, 0), usd]))).toBe(
      "unsettled"
    );
  });

  it("the same basis in other words ('per night' and 'a night') is one basis, as the card's cheapest reads it", () => {
    const pick = settle(
      priced([
        offerOf(tidewell, 1_621_600, 0, "per night"),
        offerOf(kai, 2_574_050, 1, "a night"),
      ])
    );
    expect(pick !== undefined && pick !== "unsettled" && pick.choice).toBe(
      tidewell
    );
  });

  it("a worker's names the listing cannot tie to its rows: no pick on price", () => {
    expect(
      settle(
        priced([
          offerOf("Tidewell Goa", 3_256_000, 0),
          offerOf(kai, 5_169_000, 1),
        ])
      )
    ).toBe("unsettled");
  });

  it("a comparison they asked for, with no pick asked, is never turned into a pick by the prices", () => {
    expect(
      settleLead({
        report,
        stood,
        evidence,
        request:
          "What's the difference between these two? https://www.tidewell.example/en-us/hotels/gtw-goa-tidewell-resort-and-spa/overview/ and https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa",
        pickOwed: owed(),
      })?.pick
    ).toBeUndefined();
  });

  it("a ranking handed back where they asked for one, with no pick: sent back once for the pick, as the real worker hands it back", () => {
    const ranked: WorkerReport = {
      claims: report.claims,
      could_not_check: [],
      ranking: {
        items: [
          {
            option: kai,
            reason: "Its supplied page opens and it is on the beach.",
            rests_on: [1],
          },
        ],
      },
    };
    const room = {
      stepLimit: 16,
      stepsUsed: 6,
      budgetMicros: 400_000,
      spentMicros: 100_000,
    };
    const ask = (over: WorkerReport, request = message) =>
      pickOwedBack({ kind: "browser", evidence, report: over, request, room });
    expect(ask(ranked)).toBe(true);
    // A ranking with its pick named, or one for an ask that asked no pick, is taken as it is.
    expect(
      ask({
        ...ranked,
        pick: { choice: kai, reason: kaiFact, rests_on: [1] },
      })
    ).toBe(false);
    expect(
      ask(
        ranked,
        "Rank these two for me: https://www.tidewell.example/en-us/hotels/gtw-goa-tidewell-resort-and-spa/overview/ and https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa"
      )
    ).toBe(false);
  });

  it("a card of one brand's hotels: a row opens their link only where that link carries that row alone", () => {
    const quayhouse = "Quayhouse by Tidewell Goa Candolim";
    const titles = [tidewell, kai, quayhouse];
    // tidewell.example carries Quayhouse by its site's name too: it is the Goa Tidewell's link, not Quayhouse's.
    expect(theirLinkOf(quayhouse, message, titles)).toBeUndefined();
    expect(theirLinkOf(kai, message, titles)).toBe(
      "https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa"
    );
    // One of their links, one other hotel of that brand on the card: never their hotel's link on it.
    const one =
      "Is this good for two nights in March? https://www.tidewell.example/en-us/hotels/gtw-goa-tidewell-resort-and-spa/overview/ Find me others nearby.";
    expect(
      theirLinkOf(quayhouse, one, [quayhouse, "Palmora Goa Resort"])
    ).toBeUndefined();
    // A link whose words name two of the card's rows opens neither: which is theirs is not known.
    expect(
      theirLinkOf(tidewell, message, [
        tidewell,
        "Goa Tidewell Resort Villas",
        kai,
      ])
    ).toBeUndefined();
  });
});
