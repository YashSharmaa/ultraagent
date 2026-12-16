/**
 * Their own cap, said beside a total over it (decision PO2): "under ₹70k" read from their words,
 * compared only in the same currency, and the stage line saying it in the config's copy.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { overSpendCap, spendCapIn, spendCapOf } from "@core/browser/spend-cap";
import { stageWords } from "@core/browser/stage";
import type { KeptOptions } from "@core/orchestration/report";
import { cardOfferOf, offerFromKept } from "@core/turn/offer";

const fill = (template: string, values: ReadonlyMap<string, string>) =>
  template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values.get(name) ?? whole
  );

describe("the cap they named", () => {
  it("reads a ceiling with its currency from their own words, the lowest when they name two", () => {
    expect(
      spendCapIn(
        "Find a Delhi to Sydney flight on a Friday in the next 6 weeks, at most one stop, under ₹70,000."
      )
    ).toMatchObject({ minor: 7_000_000, currency: "INR", written: "₹70,000" });
    expect(spendCapIn("a baby cot under ₹15k please")?.minor).toBe(1_500_000);
    expect(spendCapIn("headphones below A$300")?.currency).toBe("AUD");
    expect(spendCapIn("max Rs. 2,500 for the cake")?.minor).toBe(250_000);
    expect(spendCapIn("budget of $500, no more than $450 ideally")?.minor).toBe(
      45_000
    );
    expect(spendCapIn("hotel in Goa ke andar ₹8,000")?.minor).toBe(800_000);
  });

  it("is no cap without a ceiling word or a currency: nothing is said rather than something wrong", () => {
    expect(spendCapIn("under 70k")).toBeUndefined();
    expect(spendCapIn("it was ₹70,000 last time")).toBeUndefined();
    expect(spendCapIn("the ₹999 one, delivered by Friday")).toBeUndefined();
    expect(spendCapOf(undefined)).toBeUndefined();
    expect(spendCapOf("₹70k")?.minor).toBe(7_000_000);
  });

  it("compares a total only in the cap's own currency", () => {
    const cap = spendCapIn("under ₹70,000");
    if (!cap) throw new Error("No cap read.");
    expect(overSpendCap("₹72,400", cap)).toBe(true);
    expect(overSpendCap("₹65,300", cap)).toBe(false);
    expect(overSpendCap("₹70,000", cap)).toBe(false);
    expect(overSpendCap("US$900.00", cap)).toBe(false);
    expect(overSpendCap("SGD 157", cap)).toBe(false);
    expect(overSpendCap("72,400", cap)).toBe(false);
  });
});

describe("the stage line with their cap", () => {
  const copy = controlPlane.copy.tasks;
  const review = {
    stage: "review" as const,
    merchant: "google.com",
    total: "₹72,400",
    currency: "INR",
    what_is_left: "x",
  };

  it("says a review page's total over their cap in the config's copy", () => {
    const words = stageWords(copy, review, undefined, spendCapIn("under ₹70k"));
    expect(words && fill(words.template, words.values)).toBe(
      "Reached the review page on google.com, total ₹72,400, nothing booked. That's over your ₹70k."
    );
  });

  it("says nothing more for a total within it, in another currency, or with no cap named", () => {
    const within = stageWords(
      copy,
      { ...review, total: "₹65,300" },
      undefined,
      spendCapIn("under ₹70,000")
    );
    expect(within && fill(within.template, within.values)).toBe(
      "Reached the review page on google.com, total ₹65,300, nothing booked."
    );
    const dollars = stageWords(
      copy,
      { ...review, total: "$900.00", currency: "USD" },
      undefined,
      spendCapIn("under ₹70,000")
    );
    expect(dollars && fill(dollars.template, dollars.values)).not.toContain(
      "over your"
    );
    const none = stageWords(copy, review);
    expect(none && fill(none.template, none.values)).not.toContain("over your");
  });

  it("says a cart's total over the cap kept with the offer they took up", () => {
    const cart = stageWords(
      copy,
      {
        ...review,
        stage: "cart",
        merchant: "cradleworks.example",
        total: "₹16,497",
      },
      "₹9,298",
      spendCapOf("₹15k")
    );
    expect(cart && fill(cart.template, cart.values)).toBe(
      "Got it into the cart on cradleworks.example, total ₹16,497, nothing bought. The card showed ₹9,298 for it. That's over your ₹15k."
    );
  });
});

describe("the cap kept with a card's offer", () => {
  it("goes from the job's words into the offer, its row's slots and back", () => {
    const cots: KeptOptions = {
      heading: "Cradles",
      vertical: "product",
      offers: [
        {
          id: "a:1",
          title: "Grey cradle",
          supplier: "cradleworks-store.example",
          price: { amountMinor: 929_800, currency: "INR" },
          link: "https://cradleworks-store.example/p/cradle",
        },
      ],
    };
    const offer = offerFromKept(cots, "a baby cot", "₹15k");
    expect(offer?.cap).toBe("₹15k");
    const back = cardOfferOf({
      action: "checkout",
      label: "a baby cot",
      picks: offer?.picks,
      pick: 1,
      slots: { cap: "₹15k" },
    });
    expect(back?.cap).toBe("₹15k");
    expect(
      cardOfferOf({
        action: "checkout",
        label: "a baby cot",
        picks: offer?.picks,
        pick: 1,
      })?.cap
    ).toBeUndefined();
  });
});
