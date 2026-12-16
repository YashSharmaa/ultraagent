/**
 * The press question for a press that names a seller (decisions QB1, QZ1): it says where pressing
 * should go and still that it may commit them, with the line about a total or a day it cannot
 * read, since a press's words never show the seller's site will not book or charge on it. Every
 * other press's question is as it was. Made-up sellers, places and amounts.
 */
import { describe, expect, it } from "vitest";
import {
  bindingOf,
  commitQuestion,
  pressEnding,
  sellerChosenBy,
  sellerHandedTo,
  slotLine,
} from "../commit";

describe("the seller a press hands a booking on to (QB1)", () => {
  it.each([
    ["Book with Bluewave Ferries", "Bluewave Ferries"],
    ["Continue to book with Lindenhof Hotel for 238 euros", "Lindenhof Hotel"],
    ["Buy via SeatSwap", "SeatSwap"],
    [
      "Continue to book with Costa Drive for 155 euros (about 13,900 rupees)",
      "Costa Drive",
    ],
    ["Book through Mundo Asistencia", "Mundo Asistencia"],
  ])("reads %s as handing on to %s", (button, seller) => {
    expect(sellerHandedTo(button)).toBe(seller);
    expect(pressEnding(button)).toBe(
      ` That should take you on to ${seller}, but it may commit you, so I'll press it once.`
    );
  });

  it.each([
    "Book on Friday",
    "Reserve at 8 pm",
    "Book with free cancellation",
    "Book with 2 guests",
    "Place order",
    "Pay now",
    "Confirm booking",
    "Book now",
    "Book now with us",
    "Reserve with me",
  ])("reads %s as no hand-on, so its question ends as before", (button) => {
    expect(sellerHandedTo(button)).toBeUndefined();
    expect(pressEnding(button)).toBe(
      " That commits you, and I'll press it once."
    );
  });

  it("keeps a cart add's own ending", () => {
    expect(pressEnding("Add to cart")).toBe(
      " That only adds it to your cart: nothing is bought, and I'll press it once."
    );
  });

  it("finds the seller beside a bare onward label, and never one that pays", () => {
    expect(
      sellerChosenBy({
        name: "Continue",
        nearText: "Book with Gull Lines\n€52",
      })
    ).toBe("gull lines");
    expect(
      sellerChosenBy({ name: "View deal", nearText: "Buy from Rentola\n€161" })
    ).toBe("rentola");
    expect(sellerChosenBy({ name: "Continue", nearText: "Total €52" })).toBe(
      undefined
    );
    expect(sellerChosenBy({ name: "Book with Pay Now" })).toBeUndefined();
  });
});

describe("a hand-on's question still says what it cannot read (QZ1)", () => {
  const page = "Ferry, Harbourtown to Isle Point\nBook with Bluewave Ferries";

  it.each([
    ["Continue to book with Bluewave Ferries for 48 euros", "Bluewave Ferries"],
    ["Buy now with Klarna", "Klarna"],
  ])(
    "keeps the unread total and that it may commit for %s",
    (button, seller) => {
      const asked = commitQuestion(
        bindingOf({ origin: "https://compare.example", name: button }, page),
        {
          site: "compare.example",
          name: button,
        }
      );
      expect(asked).toContain("I can't read a total on the page");
      expect(asked).toContain(
        `That should take you on to ${seller}, but it may commit you`
      );
    }
  );

  it("keeps the unread day for a booking press that names a seller", () => {
    expect(
      slotLine([], "Continue to book with Bluewave Ferries for 48 euros")
    ).toContain("I can't read the day, time or party");
  });

  it("still says so for a press that books on the page itself", () => {
    const asked = commitQuestion(
      bindingOf(
        { origin: "https://tables.example", name: "Confirm booking" },
        "Review your table"
      ),
      { site: "tables.example", name: "Confirm booking" }
    );
    expect(asked).toContain("I can't read a total on the page");
    expect(asked).toContain("That commits you");
    expect(slotLine([], "Confirm booking")).toContain(
      "I can't read the day, time or party"
    );
  });
});
