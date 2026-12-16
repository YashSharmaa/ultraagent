/**
 * What a price is for, read off the page's own words (decision SXS2-P3b-2), and a cap of theirs
 * compared in its own unit. The acceptance run's 18 drew "₹2,000" against "around ₹2,000 a head"
 * where the listing's price was for two, and its 19 gave hotels' prices with no word on whether
 * each was a night's. Made-up prices and places only.
 */
import { describe, expect, it } from "vitest";
import {
  nightsBetween,
  nightsIn,
  partyIn,
  perUnitMinor,
  priceBasisOf,
  sameBasis,
  wholeMinor,
  wholeOf,
} from "../price-basis";
import {
  overCapInItsUnit,
  partCapsIn,
  planCapIn,
  spendCapIn,
  spendCapsIn,
} from "../spend-cap";

describe("what a price is for, as the page writes it", () => {
  it("reads a unit, the counts, the taxes and a total, and nothing it cannot read for certain", () => {
    expect(priceBasisOf("for two")).toMatchObject({ people: 2 });
    expect(priceBasisOf("Cost for two")).toMatchObject({ people: 2 });
    expect(priceBasisOf("per night")).toMatchObject({ per: "night" });
    expect(priceBasisOf("₹5,040 a night")).toMatchObject({ per: "night" });
    expect(priceBasisOf("/night, taxes extra")).toMatchObject({
      per: "night",
      taxes: "excluded",
    });
    expect(priceBasisOf("total for 3 nights, taxes included")).toMatchObject({
      nights: 3,
      taxes: "included",
      total: true,
    });
    expect(priceBasisOf("round trip for 2 adults")).toMatchObject({
      people: 2,
    });
    expect(priceBasisOf("per person")).toMatchObject({ per: "person" });
    expect(priceBasisOf("₹1,500 pp")).toMatchObject({ per: "person" });
    expect(priceBasisOf("+ ₹1,240 taxes and fees")).toMatchObject({
      taxes: "excluded",
    });
    // A count of something else is no count of people: rooms, nights.
    expect(priceBasisOf("for 1 room")?.people).toBeUndefined();
    expect(priceBasisOf("for 3 nights")?.people).toBeUndefined();
    // Two units at once is a basis code works nothing out from.
    expect(priceBasisOf("per person per night")).toMatchObject({
      mixed: true,
    });
    expect(priceBasisOf("per person per night")?.per).toBeUndefined();
    // Words that say none of it are kept as written and read as nothing.
    expect(priceBasisOf("best price")).toEqual({ shown: "best price" });
    expect(priceBasisOf("  ")).toBeUndefined();
  });

  it("works a price out in one unit only where the words say so", () => {
    expect(perUnitMinor(200_000, priceBasisOf("for two"), "person")).toBe(
      100_000
    );
    expect(perUnitMinor(1_512_000, priceBasisOf("for 3 nights"), "night")).toBe(
      504_000
    );
    expect(perUnitMinor(504_000, priceBasisOf("per night"), "night")).toBe(
      504_000
    );
    // No basis, another unit, or a mix: nothing.
    expect(perUnitMinor(200_000, undefined, "person")).toBeUndefined();
    expect(
      perUnitMinor(504_000, priceBasisOf("per night"), "person")
    ).toBeUndefined();
    expect(
      perUnitMinor(504_000, priceBasisOf("per person per night"), "night")
    ).toBeUndefined();
  });

  it("works out a whole only where every part of it is known, and never takes a bare price as a total", () => {
    expect(wholeMinor(504_000, priceBasisOf("per night"), { nights: 3 })).toBe(
      1_512_000
    );
    expect(
      wholeMinor(1_917_600, priceBasisOf("round trip for 2 adults"), {
        people: 2,
      })
    ).toBe(1_917_600);
    expect(wholeMinor(958_800, priceBasisOf("per person"), { people: 2 })).toBe(
      1_917_600
    );
    expect(
      wholeMinor(1_512_000, priceBasisOf("total for 3 nights"), { nights: 3 })
    ).toBe(1_512_000);
    // Unknown nights, a stay of other nights, other people, or a bare price: no whole.
    expect(wholeMinor(504_000, priceBasisOf("per night"), {})).toBeUndefined();
    expect(
      wholeMinor(1_512_000, priceBasisOf("total for 3 nights"), { nights: 4 })
    ).toBeUndefined();
    expect(
      wholeMinor(200_000, priceBasisOf("for two"), { people: 4 })
    ).toBeUndefined();
    expect(wholeMinor(504_000, undefined, { nights: 3 })).toBeUndefined();
    expect(
      wholeMinor(504_000, priceBasisOf("best price"), { nights: 3 })
    ).toBeUndefined();
  });

  it("counts a stay's nights from its dates, and calls only like prices cheaper", () => {
    expect(nightsBetween("2026-12-18", "2026-12-21")).toBe(3);
    expect(nightsBetween("2026-12-21", "2026-12-18")).toBeUndefined();
    expect(nightsBetween("2026-12-18", undefined)).toBeUndefined();
    expect(sameBasis(priceBasisOf("per night"), priceBasisOf("/night"))).toBe(
      true
    );
    expect(sameBasis(priceBasisOf("per night"), priceBasisOf("for two"))).toBe(
      false
    );
    expect(sameBasis(undefined, priceBasisOf("per night"))).toBe(false);
    expect(sameBasis(undefined, undefined)).toBe(true);
  });
});

describe("a cap of theirs in its own unit", () => {
  it("reads the unit their words put a cap on, and keeps a cap on one unit off whole totals", () => {
    expect(spendCapsIn("a beachside stay under ₹9,000 a night")).toEqual([
      expect.objectContaining({
        minor: 900_000,
        currency: "INR",
        per: "night",
      }),
    ]);
    expect(spendCapsIn("dinner for 4, under ₹2,000 a head")).toEqual([
      expect.objectContaining({ minor: 200_000, per: "person" }),
    ]);
    // A cap on one night is no cap on a whole stay's total (it was, before).
    expect(spendCapIn("a stay under ₹9,000 a night")).toBeUndefined();
    // For one job of its own, a flight search, the cap with no unit is that job's whole. A plan's
    // total never takes it (`planCapIn`, below): "flights under" is the flights' cap alone.
    expect(
      spendCapIn("flights under ₹40,000, a stay under ₹9,000 a night")
    ).toMatchObject({ minor: 4_000_000 });
    expect(
      planCapIn("flights under ₹40,000, a stay under ₹9,000 a night")
    ).toBeUndefined();
  });

  it("compares a for-two price against a per-head budget a head at a time (18)", () => {
    const [cap] = spendCapsIn("a table for 4, under ₹2,000 a head");
    if (cap === undefined) throw new Error("no cap");
    const price = { amountMinor: 250_000, currency: "INR" };
    // ₹2,500 for two is ₹1,250 a head: under, where the bare figures said over.
    expect(overCapInItsUnit(price, priceBasisOf("for two"), cap)).toBe(false);
    expect(
      overCapInItsUnit(
        { amountMinor: 450_000, currency: "INR" },
        priceBasisOf("for two"),
        cap
      )
    ).toBe(true);
    // No basis, or another currency: never called over on a guess.
    expect(overCapInItsUnit(price, undefined, cap)).toBeUndefined();
    expect(
      overCapInItsUnit(
        { amountMinor: 250_000, currency: "USD" },
        priceBasisOf("for two"),
        cap
      )
    ).toBeUndefined();
  });

  it("compares a stay's price against a cap a night at a time (19)", () => {
    const [cap] = spendCapsIn("North Goa under ₹9,000 a night");
    if (cap === undefined) throw new Error("no cap");
    expect(
      overCapInItsUnit(
        { amountMinor: 2_520_000, currency: "INR" },
        priceBasisOf("total for 3 nights"),
        cap
      )
    ).toBe(false);
    expect(
      overCapInItsUnit(
        { amountMinor: 950_000, currency: "INR" },
        priceBasisOf("per night"),
        cap
      )
    ).toBe(true);
    // A cap on the whole is compared only with a price that is the whole by its own words.
    const [whole] = spendCapsIn("the whole stay under ₹20,000");
    if (whole === undefined) throw new Error("no cap");
    expect(
      overCapInItsUnit(
        { amountMinor: 504_000, currency: "INR" },
        priceBasisOf("per night"),
        whole
      )
    ).toBeUndefined();
    expect(
      overCapInItsUnit(
        { amountMinor: 2_520_000, currency: "INR" },
        priceBasisOf("total for 3 nights"),
        whole
      )
    ).toBe(true);
  });
});

describe("what a price is for, read so that every total said is true (the step's cold checks)", () => {
  it("reads a bed a price is per as one person's, and a price per person per night as both", () => {
    // A hostel's dorm bed is one person's: two of them for two people (the train-and-hostel variant).
    expect(priceBasisOf("per bed per night")).toMatchObject({ mixed: true });
    expect(
      wholeMinor(69_900, priceBasisOf("per bed per night"), {
        stay: true,
        nights: 1,
        people: 2,
      })
    ).toBe(139_800);
    expect(priceBasisOf("₹699 per bed")).toMatchObject({ per: "person" });
    // "2 beds" names no people: a room may have two beds for one.
    expect(priceBasisOf("2 beds")?.people).toBeUndefined();
    // Per person per night is the price for one person for one night, so both counts are needed.
    expect(
      wholeMinor(150_000, priceBasisOf("per person per night"), {
        stay: true,
        nights: 3,
        people: 2,
      })
    ).toBe(900_000);
    expect(
      wholeOf(150_000, priceBasisOf("per person per night"), {
        stay: true,
        nights: 3,
      })
    ).toEqual({ missing: "people" });
    expect(
      wholeOf(150_000, priceBasisOf("per person per night"), {
        stay: true,
        people: 2,
      })
    ).toEqual({ missing: "nights" });
  });

  it("never takes a stay's price per person, or for its people, as the whole stay's unless its words say so", () => {
    // ₹650 per person over three nights: a night's or the whole stay's is not said (it gave ₹1,300).
    expect(
      wholeOf(65_000, priceBasisOf("per person"), {
        stay: true,
        nights: 3,
        people: 2,
      })
    ).toEqual({ missing: "nightOrStay" });
    expect(
      wholeMinor(65_000, priceBasisOf("per person for 3 nights"), {
        stay: true,
        nights: 3,
        people: 2,
      })
    ).toBe(130_000);
    expect(
      wholeMinor(65_000, priceBasisOf("per person"), {
        stay: true,
        nights: 1,
        people: 2,
      })
    ).toBe(130_000);
    // A stay "for 2 adults" with no word on its nights, whatever nights the stay has.
    expect(
      wholeOf(1_512_000, priceBasisOf("for 2 adults"), {
        stay: true,
        people: 2,
      })
    ).toEqual({ missing: "nightOrStay" });
    // A flight's fare for two is the whole for two.
    expect(
      wholeMinor(1_917_600, priceBasisOf("round trip for 2 adults"), {
        people: 2,
      })
    ).toBe(1_917_600);
  });

  it("says why there is no whole: no basis, no nights, no people, or counts that are not the whole's", () => {
    expect(wholeOf(504_000, undefined, { stay: true, nights: 3 })).toEqual({
      missing: "unread",
    });
    expect(
      wholeOf(504_000, priceBasisOf("best price"), { stay: true, nights: 3 })
    ).toEqual({ missing: "unread" });
    expect(wholeOf(504_000, priceBasisOf("per night"), { stay: true })).toEqual(
      { missing: "nights" }
    );
    expect(wholeOf(958_800, priceBasisOf("per person"), {})).toEqual({
      missing: "people",
    });
    expect(
      wholeOf(1_917_600, priceBasisOf("for 2 adults"), { people: 4 })
    ).toEqual({ missing: "counts" });
    expect(
      wholeOf(1_512_000, priceBasisOf("total for 3 nights"), {
        stay: true,
        nights: 4,
      })
    ).toEqual({ missing: "counts" });
  });

  it("reads how many people and nights their own words name, only where every count agrees", () => {
    expect(
      partyIn(
        "Plan a short trip for two: Bengaluru to Goa, and give me the total."
      )
    ).toBe(2);
    expect(partyIn("flights for 4 adults and a table for 4")).toBe(4);
    expect(partyIn("there are 3 of us")).toBe(3);
    // Two counts that differ, or children counted apart, are no one count.
    expect(partyIn("flights for 4 and dinner for two")).toBeUndefined();
    expect(partyIn("a trip for 2 adults and 2 kids")).toBeUndefined();
    expect(partyIn("a weekend in Goa")).toBeUndefined();
    expect(nightsIn("a 3-night stay in Goa")).toBe(3);
    expect(nightsIn("2 nights in Hampi, then 3 nights in Goa")).toBeUndefined();
  });
});

describe("a cap of theirs read in the unit their words give it, wherever they give it (the step's cold checks)", () => {
  it("reads a unit written before the amount, a room's night, and a night written as a count", () => {
    for (const asked of [
      "a stay with a nightly budget of ₹9,000",
      "a stay under ₹9,000 per room per night",
      "a stay under ₹9,000 for a night",
      "a stay with a per-night budget of ₹9,000",
    ]) {
      expect(spendCapsIn(asked)).toEqual([
        expect.objectContaining({ minor: 900_000, per: "night" }),
      ]);
      // A cap on one night is no cap on a whole: a flight for two at ₹19,176 is under nothing here.
      expect(spendCapIn(asked)).toBeUndefined();
    }
    expect(spendCapsIn("dinner with a per-head budget of ₹1,500")).toEqual([
      expect.objectContaining({ minor: 150_000, per: "person" }),
    ]);
  });

  it("reads a unit it cannot compare as one, and never as a cap on the whole", () => {
    // "per room" says not whether it is a night's or the stay's.
    const [room] = spendCapsIn("a stay under ₹9,000 per room");
    expect(room).toMatchObject({ minor: 900_000, per: "other" });
    expect(spendCapIn("a stay under ₹9,000 per room")).toBeUndefined();
    if (room === undefined) throw new Error("no cap");
    expect(
      overCapInItsUnit(
        { amountMinor: 1_917_600, currency: "INR" },
        priceBasisOf("round trip for 2 adults"),
        room
      )
    ).toBeUndefined();
    // A beachside stay is no unit: the cap before it is the job's whole as before.
    const [stay] = spendCapsIn("under ₹20,000 a beachside stay");
    expect(stay).toMatchObject({ minor: 2_000_000 });
    expect(stay?.per).toBeUndefined();
  });

  it("gives each part of a plan only the caps its own words name, and the plan's total only a cap their words put on the whole", () => {
    const asked =
      "Flights under ₹20,000 and a beachside stay under ₹9,000 a night, give me the total.";
    const flights = "Best value direct flights for 2 adults, under ₹20,000.";
    const stay = "A beachside stay for 2 adults, under ₹9,000 a night.";
    expect(partCapsIn(asked, flights, [flights, stay])).toEqual([
      expect.objectContaining({ minor: 2_000_000 }),
    ]);
    expect(partCapsIn(asked, stay, [flights, stay])).toEqual([
      expect.objectContaining({ minor: 900_000, per: "night" }),
    ]);
    // Neither cap is on the whole: the total is compared with neither.
    expect(planCapIn(asked)).toBeUndefined();
    // A cap both parts' words name is neither's, unless their words say each.
    const both = "Flights under ₹20,000, for 2 adults. A stay under ₹20,000.";
    expect(
      partCapsIn("a flight and a stay under ₹20,000", both, [both, both])
    ).toEqual([]);
    expect(
      partCapsIn("a flight and a stay, each under ₹20,000", both, [both, both])
    ).toEqual([expect.objectContaining({ minor: 2_000_000, each: true })]);
    // A cap their words put on the whole is the plan's, and over for any one option over it.
    const whole = "Goa for two, flights and a stay, a total under ₹50,000.";
    expect(planCapIn(whole)).toMatchObject({ minor: 5_000_000 });
    expect(planCapIn("flights and a stay under ₹50,000 all in")).toMatchObject({
      minor: 5_000_000,
    });
    expect(partCapsIn(whole, flights, [flights, stay])).toEqual([
      expect.objectContaining({ minor: 5_000_000, whole: true }),
    ]);
  });
});
