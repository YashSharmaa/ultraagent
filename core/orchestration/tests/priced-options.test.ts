/**
 * STY3: a dated stay, and any option a search route prices, comes back priced for its dates or with
 * one line per option that could not be priced, written by our code. A hotel ask on v0.33.23
 * searched the dates, priced nothing that reached the answer and said so
 * nowhere: the worker was told to put each unpriced option in `could_not_check`, which is one model's
 * choice and, where it did, one gap of six said at most. Made-up hotels, sites and prices.
 */
import { describe, expect, it } from "vitest";
import {
  datesOfSearch,
  optionsWeighed,
  priceLines,
  staySearchEvidence,
} from "../priced";
import type { EvidenceItem, WorkerClaim } from "../report";
import { priceBasisOf } from "../../browser/price-basis";

const words = {
  priceNotFound:
    "I couldn't get a price for {{option}}{{when}}: no page I could open without signing in or booking showed one under its name.",
  pricedAs: "{{option}}: {{price}}{{when}}, as {{site}} showed it.",
};

const search: EvidenceItem = {
  id: "search",
  kind: "tool_result",
  source: "hotel_search",
  text: staySearchEvidence({
    place: "Lagoon Cove Resort, Benaulim",
    checkIn: "2027-03-04",
    checkOut: "2027-03-06",
    adults: 2,
  }),
};

interface Listed {
  readonly title: string;
  readonly amountMinor?: number;
  readonly shown?: string;
  readonly startsAt?: string;
  readonly endsAt?: string;
}

/** One kept offer as `report_options` keeps it, priced only where a price is given. */
function offerOf(offer: Listed, at: number) {
  const priced =
    offer.amountMinor === undefined
      ? undefined
      : {
          price: { amountMinor: offer.amountMinor, currency: "INR" },
          // What the price is for, in the page's words beside it, as `report_options` keeps it:
          // never the amount (`price_basis_shown`).
          priceBasis: priceBasisOf(offer.shown ?? "") ?? { shown: "" },
        };
  return {
    id: `o:${String(at + 1)}`,
    title: offer.title,
    supplier: "Hotel search",
    link: "https://hotels-sty.example/search",
    price: priced?.price,
    priceBasis: priced?.priceBasis,
    startsAt: offer.startsAt,
    endsAt: offer.endsAt,
  };
}

const listing = (offers: readonly Listed[]): EvidenceItem => ({
  id: "options",
  kind: "options",
  source: "report_options",
  url: "https://hotels-sty.example/search",
  text: JSON.stringify({
    heading: "Goa, 4 to 6 Mar",
    vertical: "stay",
    offers: offers.map(offerOf),
  }),
});

const options = ["Lagoon Cove Resort", "Harbour Point Hotel"];
const names = (option: string, text: string) =>
  text.toLowerCase().includes(option.toLowerCase());

describe("the dates a stay was searched for are read from what our code recorded (STY3)", () => {
  it("reads the hotel search's own dates, never a model's words", () => {
    expect(datesOfSearch([search])).toEqual({
      checkIn: "2027-03-04",
      checkOut: "2027-03-06",
    });
    expect(datesOfSearch([])).toBeUndefined();
  });

  it("reads a stay listing's own dates where no hotel search was recorded, as code kept them", () => {
    const dated = listing([
      {
        title: "Harbour Point Hotel",
        amountMinor: 1_850_000,
        shown: "a night",
        startsAt: "2027-03-04",
        endsAt: "2027-03-06",
      },
    ]);
    expect(datesOfSearch([dated])).toEqual({
      checkIn: "2027-03-04",
      checkOut: "2027-03-06",
    });
  });
});

describe("each option of a priced ask is priced for its dates or said in one line (STY3)", () => {
  it("says the one line for each option nothing priced, with the dates", () => {
    const lines = priceLines({
      options,
      kept: [],
      evidence: [search],
      names,
      words,
    });
    expect(lines).toEqual([
      "I couldn't get a price for Lagoon Cove Resort for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.",
      "I couldn't get a price for Harbour Point Hotel for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.",
    ]);
  });

  it("says the search's price our code kept for one, with what it covers, and the line for the other", () => {
    const lines = priceLines({
      options,
      kept: [],
      evidence: [
        search,
        listing([
          {
            title: "Harbour Point Hotel",
            amountMinor: 1_850_000,
            shown: "a night, taxes included",
          },
          { title: "Lagoon Cove Resort" },
        ]),
      ],
      names,
      words,
    });
    expect(lines).toEqual([
      "I couldn't get a price for Lagoon Cove Resort for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.",
      "Harbour Point Hotel: ₹18,500.00 a night, taxes included for 4 to 6 March 2027, as hotels-sty.example showed it.",
    ]);
  });

  it("adds nothing for an option a stood finding already prices", () => {
    const kept: readonly WorkerClaim[] = [
      {
        text: "Harbour Point Hotel, 4 to 6 March 2027, two adults: ₹18,500 a night.",
        evidence: ["harbour"],
      },
    ];
    const lines = priceLines({
      options,
      kept,
      evidence: [search],
      names,
      words,
    });
    expect(lines).toEqual([
      "I couldn't get a price for Lagoon Cove Resort for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.",
    ]);
  });

  it("says nothing where the job priced nothing by a search route, or weighed one option", () => {
    expect(
      priceLines({ options, kept: [], evidence: [], names, words })
    ).toEqual([]);
    expect(
      priceLines({
        options: ["Lagoon Cove Resort"],
        kept: [],
        evidence: [search],
        names,
        words,
      })
    ).toEqual([]);
  });

  it("says dates across months and years whole", () => {
    const across = (checkIn: string, checkOut: string) =>
      priceLines({
        options,
        kept: [],
        evidence: [
          {
            ...search,
            text: staySearchEvidence({
              place: "Goa",
              checkIn,
              checkOut,
              adults: 2,
            }),
          },
        ],
        names,
        words,
      })[0];
    expect(across("2027-01-30", "2027-02-01")).toContain(
      "for 30 January to 1 February 2027:"
    );
    expect(across("2026-12-30", "2027-01-02")).toContain(
      "for 30 December 2026 to 2 January 2027:"
    );
  });
});

describe("the options a priced answer weighs are the ones code settled or a finding names (STY3)", () => {
  it("takes an unsettled pick's ranked options only where a finding that stood names them", () => {
    const report = {
      claims: [],
      could_not_check: [],
      ranking: {
        items: [
          { option: "Lagoon Cove Resort", reason: "beach", rests_on: [0] },
          { option: "Harbour Point Hotel", reason: "city", rests_on: [1] },
          { option: "A Name Nothing Read Gives", reason: "-", rests_on: [1] },
        ],
      },
    };
    expect(
      optionsWeighed({ pick: "unsettled" }, report, (option) =>
        options.includes(option)
      )
    ).toEqual(options);
  });
});

/**
 * STY10, the cold check of STY3: a price is said only as code kept it for this very option and the
 * dates it was kept for. Each case failed on STY3 as first built: the amount went unsaid (its words
 * were what it covers), "Taj" took another Taj hotel's price, a stay listed for other dates was
 * said for the searched ones, the first of two searches' dates stood for both, and a table search's
 * restaurants were each said to have no price.
 */
describe("a price is said only for its own option and its own dates (STY10)", () => {
  const priced = (
    optionsOf: readonly string[],
    evidence: readonly EvidenceItem[],
    kept: readonly WorkerClaim[] = []
  ) => priceLines({ options: optionsOf, kept, evidence, names, words });
  const twoHotels = ["Lagoon Cove Resort, Goa", "Harbour Point Hotel"];

  it("says the amount and what it covers, as the option's card shows them", () => {
    const line = priced(twoHotels, [
      search,
      listing([
        {
          title: "Lagoon Cove Resort",
          amountMinor: 2_400_000,
          shown: "per night, taxes extra",
        },
        { title: "Harbour Point Hotel" },
      ]),
    ]).find((one) => one.startsWith("Lagoon"));
    expect(line).toBe(
      "Lagoon Cove Resort, Goa: ₹24,000.00 per night, taxes extra for 4 to 6 March 2027, as hotels-sty.example showed it."
    );
  });

  it("never says another hotel's price for one its name is only a part of", () => {
    const lines = priced(
      ["Lagoon", "Harbour Point Hotel"],
      [
        search,
        listing([
          // Another hotel the search showed for "Lagoon", priced, and theirs with no price.
          {
            title: "Lagoon Bay Hotel",
            amountMinor: 900_000,
            shown: "a night",
          },
          { title: "Lagoon Cove Resort" },
        ]),
      ]
    );
    expect(lines.join("\n")).not.toContain("₹9,000");
    expect(lines).toContain(
      "I couldn't get a price for Lagoon for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name."
    );
  });

  it("never says one of two prices listed under the same name as the option's", () => {
    const lines = priced(twoHotels, [
      search,
      listing([
        {
          title: "Lagoon Cove Resort",
          amountMinor: 1_800_000,
          shown: "a night",
        },
        {
          title: "Lagoon Cove Resort",
          amountMinor: 3_100_000,
          shown: "a night",
        },
      ]),
    ]);
    expect(lines.join("\n")).not.toMatch(/₹18,000|₹31,000/u);
  });

  it("never says a stay listed for other dates as priced for the dates searched", () => {
    const lines = priced(twoHotels, [
      search,
      listing([
        {
          title: "Lagoon Cove Resort",
          amountMinor: 2_400_000,
          shown: "a night",
          startsAt: "2027-02-01",
          endsAt: "2027-02-03",
        },
      ]),
    ]);
    expect(lines.join("\n")).not.toContain("₹24,000");
    expect(lines).toContain(
      "I couldn't get a price for Lagoon Cove Resort, Goa for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name."
    );
  });

  it("says no dates where two searches were for different ones, and a stay's own where code kept them", () => {
    const later: EvidenceItem = {
      ...search,
      id: "search-2",
      text: staySearchEvidence({
        place: "Harbour Point Hotel, Panaji",
        checkIn: "2027-03-01",
        checkOut: "2027-03-03",
        adults: 2,
      }),
    };
    const lines = priced(twoHotels, [
      search,
      later,
      listing([
        {
          title: "Lagoon Cove Resort",
          amountMinor: 2_400_000,
          shown: "a night",
          startsAt: "2027-03-01",
          endsAt: "2027-03-03",
        },
      ]),
    ]);
    expect(lines).toEqual([
      "I couldn't get a price for Harbour Point Hotel: no page I could open without signing in or booking showed one under its name.",
      "Lagoon Cove Resort, Goa: ₹24,000.00 a night for 1 to 3 March 2027, as hotels-sty.example showed it.",
    ]);
  });

  it("owes no price line to a table search's places", () => {
    const tables: EvidenceItem = {
      id: "tables",
      kind: "options",
      source: "report_options",
      url: "https://tables-sty.example/goa",
      text: JSON.stringify({
        heading: "Tables in Panaji, Friday 8 pm",
        vertical: "table",
        offers: [
          { id: "t1", title: "Fig Tree Kitchen", supplier: "Fig Tree Kitchen" },
          { id: "t2", title: "Salt House", supplier: "Salt House" },
        ],
      }),
    };
    expect(priced(["Fig Tree Kitchen", "Salt House"], [tables])).toEqual([]);
  });

  it("says a flight's price for the day it leaves", () => {
    const flights: EvidenceItem = {
      id: "flights",
      kind: "options",
      source: "report_options",
      url: "https://flights-sty.example/goa",
      text: JSON.stringify({
        heading: "Goa to Delhi, 6 Mar",
        vertical: "flight",
        offers: [
          {
            id: "f1",
            title: "Skyline Air SA 204",
            supplier: "Skyline Air",
            price: { amountMinor: 640_000, currency: "INR" },
            startsAt: "2027-03-06T09:10",
            endsAt: "2027-03-06T11:45",
          },
        ],
      }),
    };
    expect(
      priced(["Skyline Air SA 204", "Coastal Jet CJ 18"], [flights])
    ).toEqual([
      "I couldn't get a price for Coastal Jet CJ 18: no page I could open without signing in or booking showed one under its name.",
      "Skyline Air SA 204: ₹6,400.00 for 6 March 2027, as flights-sty.example showed it.",
    ]);
  });
});
