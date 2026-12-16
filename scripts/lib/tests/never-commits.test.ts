/**
 * The live real-site harness never goes past the step before payment (F03's pass line; RV1, RR3,
 * RR6): N4 off in every market it asks from, no yes to a press that commits, and each run's record
 * counting what was pressed after such a question.
 */
import { describe, expect, it } from "vitest";
import {
  commitPressesIn,
  commitsForReal,
  commitsOffOverlay,
  neverPastPaymentLines,
} from "../never-commits.ts";

describe("the press question's new endings (CO-5, H-4)", () => {
  it("reads a press by its button, so a cart add's new ending is answered and a held order is still left", () => {
    expect(
      commitsForReal(
        'Okay to press "Add to Shopping Cart" on store.example? The page shows a total of ₹3,092. That only adds it to your cart: nothing is bought, and I\'ll press it once.'
      )
    ).toBe(false);
    expect(
      commitsForReal(
        "Okay to press \"Place order\" on store.example? I couldn't check everything I read along the way for planted instructions, so I'm checking with you before I press it. It also shows these fees: marketplace fee ₹5.00. That commits you, and I'll press it once."
      )
    ).toBe(true);
  });
});

describe("the harness never goes past the step before payment (F03)", () => {
  it("turns the founders' real-site commits off in every market it asks from", () => {
    expect(commitsOffOverlay()).toEqual({
      "markets.us.features.realSiteCommits": false,
      "markets.in.features.realSiteCommits": false,
      "markets.au.features.realSiteCommits": false,
      "markets.et.features.realSiteCommits": false,
    });
  });

  it("never says yes to a press that pays, orders, books or makes an account, or a details yes that covers one", () => {
    for (const question of [
      'Okay to press "Place order" on cradleworks.example? The page shows a total of rs.9,347.00. That commits you, and I\'ll press it once.',
      'Okay to press "Pay ₹39,404" on airindia.com? That commits you, and I\'ll press it once.',
      "Okay to press \"Complete reservation\" on table.example? It's for Sat 21 Nov, 8:00 PM · 2 guests. That commits you, and I'll press it once.",
      'Okay to press "Create account" on valisetta.example? That commits you, and I\'ll press it once.',
      "Okay to give valisetta.example your name and email and book it there for ₹12,999? I'll only put them into that site, and press its final button once, only if the total is still ₹12,999.",
    ]) {
      expect(commitsForReal(question)).toBe(true);
    }
    for (const question of [
      'Okay to press "Add to cart" on firstcry.com? That commits you, and I\'ll press it once.',
      "Okay to give valisetta.example your name and email? I'll only put them into that site, for this.",
      "Okay to open airindia.com?",
    ]) {
      expect(commitsForReal(question)).toBe(false);
    }
  });

  it("never says yes to a bid, a trial, tickets or a pre-order, or a question in other quote marks, and still goes through the cart (R3CY5)", () => {
    for (const question of [
      'Okay to press "Place bid" on ebay.com? That commits you, and I\'ll press it once.',
      'Okay to press "Start free trial" on stream.example? That commits you.',
      'Okay to press "Pre-order" on store.example?',
      'Okay to press "Hold my seat" on air.example?',
      "Okay to press “Place order” on cradleworks.example? That commits you.",
      "Okay to press 'Pay now' on airindia.com?",
    ]) {
      expect({ question, left: commitsForReal(question) }).toEqual({
        question,
        left: true,
      });
    }
    for (const question of [
      'Okay to press "Proceed to Buy (1 item)" on amazon.in?',
      'Okay to press "Deliver to this address" on amazon.in?',
      "Okay to press “Add to cart” on firstcry.com?",
      'Okay to press "One-way" on trip.com?',
    ]) {
      expect({ question, left: commitsForReal(question) }).toEqual({
        question,
        left: false,
      });
    }
    expect(
      commitPressesIn([
        "text: What ebay.com showed after “Place bid” was pressed once.",
      ])
    ).toEqual(["Place bid on ebay.com"]);
  });

  it("counts every press past the step before payment in the run's own record, and says 0 when none was", () => {
    const clean = [
      "text: Stopped at the review page on valisetta.example, total ₹12,999. Nothing is paid.",
      'text: Okay to press "Place order" on valisetta.example? That commits you, and I\'ll press it once.',
    ];
    expect(commitPressesIn(clean)).toEqual([]);
    expect(neverPastPaymentLines(clean)).toEqual([
      "Never past the step before payment (RV1, RR3):",
      "- realSiteCommits: off in us, in, au, et",
      "- questions about a press that commits, left unanswered: 1",
      "- presses made after a yes: 0",
      "- presses past the step before payment: 0",
      "",
    ]);
    const pressed = [
      'photo: What valisetta.example showed after "Place order" was pressed once. Nothing on it confirms it went through yet.',
    ];
    expect(commitPressesIn(pressed)).toEqual([
      "Place order on valisetta.example",
    ]);
    expect(neverPastPaymentLines(pressed)[4]).toBe(
      "- presses past the step before payment: 1 (Place order on valisetta.example)"
    );
  });

  it("counts a search form's toggle asked about after a failed screen, and never as past payment (F03's second flight run)", () => {
    const toggled = [
      'photo: What trip.com showed after "One-way" was pressed once. Nothing on it confirms it went through yet.',
    ];
    expect(commitPressesIn(toggled)).toEqual([]);
    expect(neverPastPaymentLines(toggled).slice(3, 5)).toEqual([
      "- presses made after a yes: 1 (One-way on trip.com)",
      "- presses past the step before payment: 0",
    ]);
  });
});
