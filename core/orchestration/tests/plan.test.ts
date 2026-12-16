/**
 * One plan's total (decision SXS2-P3b-1), worked out by code from the row each part kept and what
 * its price is for (SXS2-P3b-2), or why there is none. The acceptance run's 19: flights and a stay for
 * two, Bengaluru to Goa, 18 to 21 December, "and give me the total". Made-up rows only.
 */
import { describe, expect, it } from "vitest";
import { isPlanKind, partsAsPlan, planSum } from "../plan";
import type { PlanPart } from "../plan";
import type { KeptOptions } from "../report";
import { priceBasisOf } from "../../browser/price-basis";

const flights: KeptOptions = {
  heading: "Bengaluru to Goa, 18 to 21 December",
  vertical: "flight",
  offers: [
    {
      id: "e1:1",
      title: "IndiGo",
      supplier: "IndiGo",
      price: { amountMinor: 1_917_600, currency: "INR" },
      startsAt: "2026-12-18T15:30",
      endsAt: "2026-12-18T16:50",
      priceBasis: { shown: "round trip for 2 adults", people: 2 },
    },
    {
      id: "e1:2",
      title: "Akasa Air",
      supplier: "Akasa Air",
      price: { amountMinor: 2_082_000, currency: "INR" },
      priceBasis: { shown: "round trip for 2 adults", people: 2 },
    },
  ],
};

const stays: KeptOptions = {
  heading: "North Goa stays, 18 to 21 December",
  vertical: "stay",
  offers: [
    {
      id: "e2:1",
      title: "La Baga Beach Hotel",
      supplier: "La Baga Beach Hotel",
      price: { amountMinor: 504_000, currency: "INR" },
      startsAt: "2026-12-18",
      endsAt: "2026-12-21",
      priceBasis: { shown: "per night", per: "night" },
    },
    {
      id: "e2:2",
      title: "Lotus Sutra",
      supplier: "Lotus Sutra",
      price: { amountMinor: 448_300, currency: "INR" },
      startsAt: "2026-12-18",
      endsAt: "2026-12-21",
      priceBasis: { shown: "per night", per: "night" },
      overBudget: true,
    },
  ],
};

const part = (
  label: string,
  options: KeptOptions | undefined,
  extra: Partial<PlanPart> = {}
): PlanPart => ({
  label,
  kind: options?.vertical === "flight" ? "flight" : "browser",
  finished: true,
  options,
  ...extra,
});

/** Their own words, as the acceptance run's 19 put them. */
const forTwo = { people: 2 };

describe("one plan's total (19)", () => {
  it("adds the flights for two and three nights of the stay, each from what its page said it is for", () => {
    const parts = [part("Flights", flights), part("North Goa stay", stays)];
    const sum = planSum(parts, forTwo);
    expect(sum).toMatchObject({
      outcome: "total",
      total: { amountMinor: 1_917_600 + 3 * 504_000, currency: "INR" },
    });
    expect(sum.picks).toEqual([
      expect.objectContaining({
        label: "Flights",
        title: "IndiGo",
        number: 1,
        factors: [],
      }),
      expect.objectContaining({
        label: "North Goa stay",
        title: "La Baga Beach Hotel",
        whole: { amountMinor: 1_512_000, currency: "INR" },
        factors: [{ count: 3, unit: "night" }],
      }),
    ]);
  });

  it("takes the option a part's answer settled as its pick, by its name, over its card's first", () => {
    const sum = planSum(
      [
        part("Flights", flights),
        part("North Goa stay", stays, { pickName: "Lotus Sutra" }),
      ],
      forTwo
    );
    expect(sum.outcome).toBe("total");
    expect(sum.picks[1]).toMatchObject({
      title: "Lotus Sutra",
      number: 2,
      picked: true,
      overBudget: true,
    });
    // The flights had no pick: their card's first is counted, and said as that.
    expect(sum.picks[0]).toMatchObject({ title: "IndiGo", picked: false });
  });

  it("names a part still open at the deadline, and gives no total without it", () => {
    const sum = planSum(
      [
        part("Flights", flights),
        part("North Goa stay", undefined, { finished: false }),
      ],
      forTwo
    );
    expect(sum).toMatchObject({
      outcome: "none",
      why: "open",
      parts: ["North Goa stay"],
    });
    // What the finished part found is still there to say.
    expect(sum.picks.map(({ title }) => title)).toEqual(["IndiGo"]);
  });

  it("never adds a price whose basis it cannot read, across currencies, or past a part with no price", () => {
    const bare: KeptOptions = {
      ...stays,
      offers: stays.offers.map(({ priceBasis: _basis, ...offer }) => offer),
    };
    expect(
      planSum([part("Flights", flights), part("North Goa stay", bare)], forTwo)
    ).toMatchObject({
      outcome: "none",
      why: "unread",
      parts: ["North Goa stay"],
    });
    const dollars: KeptOptions = {
      ...stays,
      offers: stays.offers.map((offer) => ({
        ...offer,
        price: { amountMinor: 6_000, currency: "USD" },
      })),
    };
    expect(
      planSum(
        [part("Flights", flights), part("North Goa stay", dollars)],
        forTwo
      )
    ).toMatchObject({ outcome: "none", why: "currency" });
    // A flight search that came back with no fare is one the total needed.
    expect(
      planSum(
        [part("Flights", undefined, { kind: "flight" }), part("Stay", stays)],
        forTwo
      )
    ).toMatchObject({
      outcome: "none",
      why: "unpriced",
      parts: ["Flights"],
    });
  });

  it("counts a stay's nights from its own dates alone, never a flight's that lands after midnight", () => {
    const redEye: KeptOptions = {
      ...flights,
      offers: [
        {
          ...flights.offers[0],
          id: "e1:9",
          title: "IndiGo late",
          supplier: "IndiGo",
          startsAt: "2026-12-18T23:10",
          endsAt: "2026-12-19T00:30",
        },
      ],
    };
    expect(
      planSum([part("Flights", redEye), part("North Goa stay", stays)], forTwo)
        .picks[1]
    ).toMatchObject({ factors: [{ count: 3, unit: "night" }] });
  });
});

/** A card of one option, for the cold checks' probes. */
function one(
  vertical: KeptOptions["vertical"],
  title: string,
  amountMinor: number,
  basis: string,
  dates: { readonly startsAt?: string; readonly endsAt?: string } = {}
): KeptOptions {
  return {
    heading: title,
    vertical,
    offers: [
      {
        id: `${title}:1`,
        title,
        supplier: title,
        price: { amountMinor, currency: "INR" },
        ...dates,
        priceBasis: priceBasisOf(basis),
      },
    ],
  };
}

describe("a plan's total says only what is so (the step's cold checks)", () => {
  it("names the taxes a page said are extra, never a total that leaves them out unsaid", () => {
    const taxed = one(
      "stay",
      "La Baga Beach Hotel",
      504_000,
      "per night, taxes extra",
      {
        startsAt: "2026-12-18",
        endsAt: "2026-12-21",
      }
    );
    const sum = planSum(
      [part("Flights", flights), part("North Goa stay", taxed)],
      forTwo
    );
    expect(sum).toMatchObject({
      outcome: "total",
      total: { amountMinor: 1_917_600 + 1_512_000 },
    });
    expect(sum.picks.map(({ taxesExtra }) => taxesExtra)).toEqual([
      false,
      true,
    ]);
  });

  it("counts a hostel's bed per person per night, and a party from their own words, never another part's basis", () => {
    const train = one("event", "Hampi Express", 124_000, "for 2 adults", {
      startsAt: "2027-01-09",
    });
    const hostel = one("stay", "Banyan Bunks", 69_900, "per bed per night", {
      startsAt: "2027-01-10",
      endsAt: "2027-01-11",
    });
    const sum = planSum(
      [part("Train", train, { kind: "research" }), part("Hostel", hostel)],
      forTwo
    );
    expect(sum).toMatchObject({
      outcome: "total",
      total: { amountMinor: 124_000 + 139_800 },
    });
    // A fare per person for four, where the room's words name two: the four are theirs, not the room's.
    const perHead = one("flight", "IndiGo", 958_800, "per person");
    const room = one("stay", "La Baga", 504_000, "per night for 2 adults", {
      startsAt: "2026-12-18",
      endsAt: "2026-12-21",
    });
    const four = planSum([part("Flights", perHead), part("Stay", room)], {
      people: 4,
    });
    expect(four.picks[0]).toMatchObject({
      whole: { amountMinor: 4 * 958_800 },
    });
    expect(four).toMatchObject({
      outcome: "none",
      why: "counts",
      parts: ["Stay"],
    });
    // With no count in their words, a fare per person has none either.
    expect(
      planSum([part("Flights", perHead), part("Stay", room)], {})
    ).toMatchObject({ outcome: "none", why: "people", parts: ["Flights"] });
  });

  it("counts each stay's nights from its own dates, and says when a night's price has none", () => {
    const goa = one("stay", "La Baga", 504_000, "per night", {
      startsAt: "2026-12-18",
      endsAt: "2026-12-21",
    });
    const gokarna = one(
      "stay",
      "Driftwood Hostel Gokarna",
      200_000,
      "per night",
      {
        startsAt: "2026-12-21",
        endsAt: "2026-12-23",
      }
    );
    expect(
      planSum([part("Goa", goa), part("Gokarna", gokarna)], forTwo)
    ).toMatchObject({
      outcome: "total",
      total: { amountMinor: 3 * 504_000 + 2 * 200_000 },
    });
    const undated = one("stay", "La Baga", 504_000, "per night");
    expect(
      planSum([part("Flights", flights), part("Stay", undated)], forTwo)
    ).toMatchObject({ outcome: "none", why: "nights", parts: ["Stay"] });
    // Their own words name the nights where the one stay's dates do not.
    expect(
      planSum([part("Flights", flights), part("Stay", undated)], {
        people: 2,
        nights: 3,
      })
    ).toMatchObject({
      outcome: "total",
      total: { amountMinor: 1_917_600 + 3 * 504_000 },
    });
  });

  it("takes the pick a part's own words lead with by its number on the card, and says a card's first as that", () => {
    const sum = planSum(
      [
        part("Flights", flights, { pickNumber: 2 }),
        part("North Goa stay", stays),
      ],
      forTwo
    );
    expect(sum.picks.map(({ title, picked }) => ({ title, picked }))).toEqual([
      { title: "Akasa Air", picked: true },
      { title: "La Baga Beach Hotel", picked: false },
    ]);
  });

  it("never lets a part that prices nothing block the others' total, and says nothing where there is no total to give", () => {
    const things = part("Things to do", undefined, { kind: "research" });
    expect(
      planSum(
        [part("Flights", flights), part("North Goa stay", stays), things],
        forTwo
      )
    ).toMatchObject({ outcome: "total" });
    // One priced part is no total, and a part of places to eat is not one a trip's total counts.
    const seafood = one("place", "Fisherman's Wharf", 150_000, "for two");
    expect(
      planSum([part("North Goa stay", stays), part("Seafood", seafood)], forTwo)
    ).toMatchObject({ outcome: "nothing" });
    // A research part still running holds no total back; a stay still running does.
    expect(
      planSum(
        [
          part("Flights", flights),
          part("North Goa stay", stays),
          part("Things to do", undefined, {
            kind: "research",
            finished: false,
          }),
        ],
        forTwo
      )
    ).toMatchObject({ outcome: "total" });
  });
});

describe("a plan given as parts that each open with their kind (decision SXS2-P3b-6)", () => {
  it("reads each part's kind and label, and refuses a plan only some parts open so", () => {
    expect(
      partsAsPlan(
        [
          "[flight] Flights: Best value direct flights for 2 adults.",
          "[Browser] North Goa stay: A beachside stay, under ₹9,000 a night.",
        ],
        "Goa trip for two"
      )
    ).toEqual({
      outcome: "plan",
      parts: [
        {
          kind: "flight",
          label: "Flights",
          assignment: "Best value direct flights for 2 adults.",
        },
        {
          kind: "browser",
          label: "North Goa stay",
          assignment: "A beachside stay, under ₹9,000 a night.",
        },
      ],
    });
    expect(partsAsPlan(["Bank one.", "Bank two."], "Banks")).toEqual({
      outcome: "none",
    });
    expect(
      partsAsPlan(["[flight] Flights: to Goa.", "A stay."], "Goa")
    ).toEqual({ outcome: "partly" });
    // A kind no plan's part may be, and a plan of one part, are refused the same way.
    expect(
      partsAsPlan(["[code] Sums: the file.", "[flight] Flights: to Goa."], "x")
    ).toEqual({ outcome: "partly" });
    expect(partsAsPlan(["[flight] Flights: to Goa."], "x")).toEqual({
      outcome: "partly",
    });
  });
});

describe("a plan with a part that reads their own records (decision OWN6)", () => {
  it("reads '[connector] People: ...' beside '[research] Company: ...' as one plan of two kinds", () => {
    expect(
      partsAsPlan(
        [
          "[connector] People: who they have not written to since June, ranked.",
          "[research] Company: what their company does, from its own site.",
        ],
        "People and company"
      )
    ).toEqual({
      outcome: "plan",
      parts: [
        {
          kind: "connector",
          label: "People",
          assignment: "who they have not written to since June, ranked.",
        },
        {
          kind: "research",
          label: "Company",
          assignment: "what their company does, from its own site.",
        },
      ],
    });
    expect(isPlanKind("connector")).toBe(true);
    expect(isPlanKind("code")).toBe(false);
  });
});
