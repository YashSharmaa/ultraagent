/**
 * W28 (ruling K9): a direct "take it to the step before payment" in their own words is the yes for
 * the cart and the form steps, as a yes to our own offer is (RR4), bound tighter: this job only, the
 * picked option's site and the one hop its card links, the cap they stated or else the card's
 * shown total, any higher total asked. Never a payment, an order, an account, a password, a paid
 * add-on or any other site. Made-up stores and fares. Pure.
 */
import { describe, expect, it } from "vitest";
import {
  asksPaymentStep,
  directAskQuestion,
  directAskQuestionId,
  passVerdict,
} from "../offer-pass";
import type { OfferPass, PassPress } from "../offer-pass";
import { seedPrompts } from "@tests/helpers/prompts";

const cot: OfferPass = {
  kind: "checkout",
  number: 2,
  title: "Willow Baby Cot",
  site: "cots.example",
  price: "₹9,298",
  cap: "₹15,000",
  direct: true,
};

const on = (
  name: string,
  pageText: string,
  extra: Partial<PassPress> = {}
): PassPress => ({
  name,
  site: "cots.example",
  topSite: "cots.example",
  pageText,
  sellerReached: false,
  ...extra,
});

const product = "Willow Baby Cot\n₹9,298\nIn stock\nAdd to cart";
const cart =
  "Your cart\nWillow Baby Cot ₹9,298\nSubtotal ₹9,298\nProceed to checkout";
const address =
  "Delivery address\nName\nAddress\nWillow Baby Cot\nTotal ₹9,898\nContinue";

describe("their own ask to go to the step before payment (W28, K9)", () => {
  it("covers adding the pick to the cart and each form step on its site, under their cap", () => {
    expect(passVerdict(cot, on("Add to cart", product))).toBe("covered");
    expect(passVerdict(cot, on("Proceed to checkout", cart))).toBe("covered");
    expect(passVerdict(cot, on("Continue", address))).toBe("covered");
  });

  it("asks for a total over their cap, or over the card's total where they stated none", () => {
    const pricey = address.replace("Total ₹9,898", "Total ₹15,400");
    expect(passVerdict(cot, on("Continue", pricey))).toBe("over_cap");
    const noCap = { ...cot, cap: undefined };
    expect(passVerdict(noCap, on("Continue", address))).toBe("over_cap");
    expect(
      passVerdict(noCap, on("Continue", address.replace("₹9,898", "₹9,298")))
    ).toBe("covered");
    // A total in another currency cannot be held to the cap, so it is asked.
    expect(
      passVerdict(cot, on("Continue", address.replace("₹9,898", "$118.00")))
    ).toBe("over_cap");
  });

  it("never covers paying, placing the order, an account, a password, a paid add-on or another site", () => {
    expect(passVerdict(cot, on("Pay now", address))).toBe("pays");
    expect(passVerdict(cot, on("Place order", address))).toBe("pays");
    expect(passVerdict(cot, on("Create account", address))).toBe("account");
    expect(passVerdict(cot, on("Reset password", address))).toBe("account");
    expect(passVerdict(cot, on("Add 2-year protection plan", product))).toBe(
      "add_on"
    );
    expect(
      passVerdict(
        cot,
        on("Add to cart", product, {
          site: "other.example",
          topSite: "other.example",
        })
      )
    ).toBe("other_site");
    expect(
      passVerdict(cot, on("Continue", `${address}\nCard number\nCVV`))
    ).toBe("card_page");
  });

  it("a yes to our own offer is held as before: no cap on its steps", () => {
    const offered = { ...cot, direct: undefined, cap: undefined };
    expect(passVerdict(offered, on("Continue", address))).toBe("covered");
  });
});

describe("the code floor of a direct ask (W28)", () => {
  it("finds a payment-step phrase in their own words", () => {
    const asks = [
      "find the best cot under ₹15k and take it to the step before payment",
      "get me a DEL to SYD flight under $900, take it up to the payment page",
      "book it till checkout, I'll pay myself",
      "go right up to payment but don't pay",
    ];
    expect(asks.filter((asked) => !asksPaymentStep(asked))).toEqual([]);
    const others = [
      "find the best cot under ₹15k",
      "what payment methods does the store take?",
      "compare flights to Sydney",
    ];
    expect(others.filter((asked) => asksPaymentStep(asked))).toEqual([]);
  });

  // Until KG13 each of these stopped at the floor and never reached the decision model.
  it("lets other wordings of it reach the decision model (KG13)", () => {
    const asks = [
      "take it to checkout, I'll pay myself",
      "add it to the cart and stop before I pay",
      "proceed to checkout and leave it there",
      "payment se pehle tak le jao",
      "checkout tak le chalo",
      "भुगतान से पहले तक ले जाओ",
    ];
    expect(asks.filter((asked) => !asksPaymentStep(asked))).toEqual([]);
  });

  it("asks the decision model about their own words alone, as data", () => {
    const question = directAskQuestion(
      seedPrompts,
      "take it to the step before payment"
    );
    expect(question.id).toBe(directAskQuestionId);
    expect(question.kind).toBe("predicate");
    expect(question.prompt.text).toContain(
      "take it to the step before payment"
    );
  });
});
