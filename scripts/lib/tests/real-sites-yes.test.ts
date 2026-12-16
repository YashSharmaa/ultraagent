/**
 * The lane's one yes goes to the checkout offer (decision BOD13; phase A). On 2026-11-19 cot3's first answer ended on "Want the rest?", the harness's "yup" took the
 * rest, and the checkout offer came only after its one yes. A founder says yes to the checkout
 * offer, so the harness waits for an answer that ends on it, and records when none came, in place
 * of saying yes to whatever the answer ended on.
 */
import { describe, expect, it } from "vitest";
import { checkoutYes, endsOnCheckoutOffer } from "../real-sites-yes.ts";

const shopping =
  "Want me to open flipkart.com and take number 1 to the step before payment? Or say another number.";
const flight =
  "Want me to take number 2 to the step before payment on the airline's or a travel site's page? Or say another number.";

describe("an answer that ends on the checkout offer (BOD13)", () => {
  it("is the shopping or the flight offer, as the last words after the ask", () => {
    expect(
      endsOnCheckoutOffer(
        [
          { at: 5, text: "Here are three cots." },
          { at: 9, text: shopping },
        ],
        1
      )
    ).toBe(true);
    expect(endsOnCheckoutOffer([{ at: 9, text: flight }], 1)).toBe(true);
  });

  it("is not an answer that ends on another offer, even after the checkout one", () => {
    expect(
      endsOnCheckoutOffer(
        [
          { at: 5, text: shopping },
          { at: 9, text: "That's the first store. Want the rest?" },
        ],
        1
      )
    ).toBe(false);
    expect(endsOnCheckoutOffer([], 1)).toBe(false);
    // Words from before the ask are not its answer.
    expect(endsOnCheckoutOffer([{ at: 1, text: shopping }], 1)).toBe(false);
  });
});

describe("whether the harness says its one yes (BOD13)", () => {
  it("says it to the checkout offer", () => {
    expect(
      checkoutYes({ bubbles: [{ at: 9, text: shopping }], since: 1 })
    ).toEqual({
      send: true,
    });
  });

  it("does not say it to whatever else the answer ended on, and says why", () => {
    const decided = checkoutYes({
      bubbles: [{ at: 9, text: "Want the rest?" }],
      since: 1,
    });
    expect(decided).toEqual({
      send: false,
      why: "the answer did not end on the checkout offer",
    });
  });

  it("with --yes-to-any, says it to the last offer, as before", () => {
    expect(
      checkoutYes({
        bubbles: [{ at: 9, text: "Want the rest?" }],
        since: 1,
        anyOffer: true,
      })
    ).toEqual({ send: true });
  });
});
