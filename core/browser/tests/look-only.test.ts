/**
 * A look-only ask stays out of a booking flow (FRS3, the cofounder's test of 2026-11-15: "good
 * spots for a meeting" walked the browser into a café's details form). The words that open the way
 * in, and the steps that would go in, read by code. Made-up asks and pages.
 */
import { describe, expect, it } from "vitest";
import { asksForSiteWork } from "@core/browser/loop";
import {
  addressStepsIntoBooking,
  asksToTransact,
  destinationStepsIntoBooking,
  pressStepsIntoBooking,
} from "@core/browser/look-only";

const lookOnly = [
  "good spots for a meeting in the city centre",
  "find me good spots for a meeting in the city centre tomorrow",
  "recommend a quiet cafe near Flinders St to work from",
  "compare the best hotels in Sydney for next weekend",
  "what are the best cafés in Indiranagar",
  "find flights from Delhi to Sydney on a Friday",
  "any good gyms near me? in order to pick one",
  "where should we meet for lunch near the station",
];

const transact = [
  "book a table at Brew Lab for 7 tonight",
  "reserve the Reading Room booth for four on Friday",
  "get me a table for two at Hearth Café",
  "order a flat white for pickup from Brew Lab",
  "buy the Nimbus 14 laptop",
  "take the hotel as far as the step before payment",
  "sign me up for the gym trial",
  "table for 4 at 8pm somewhere quiet",
];

describe("their words asking for a booking, an order or a form (FRS3)", () => {
  it("reads none of the look-only asks as one", () => {
    for (const ask of lookOnly)
      expect({ ask, yes: asksToTransact(ask) }).toEqual({ ask, yes: false });
  });

  it("reads every booking, order and sign-up as one", () => {
    for (const ask of transact)
      expect({ ask, yes: asksToTransact(ask) }).toEqual({ ask, yes: true });
  });

  it("is narrower than RC3's site work, which counts a hotel or a flight named alone", () => {
    for (const ask of [
      "find flights from Delhi to Sydney on a Friday",
      "which hotel near the harbour is best value",
    ]) {
      expect(asksForSiteWork(ask)).toBe(true);
      expect(asksToTransact(ask)).toBe(false);
    }
  });
});

describe("a step into a booking flow, read from the page (FRS3)", () => {
  it("reads the presses that go in", () => {
    for (const name of [
      "Book a table",
      "Reserve",
      "Add to cart",
      // Amazon's own cart button, by its accessible name (CO-6, amazon-checkout-screens screen 3).
      "Add to Shopping Cart",
      "Add to shopping bag",
      "Order now",
      "Check out",
      "Continue to details",
      "Buy it now",
    ]) {
      expect({ name, into: pressStepsIntoBooking(name) }).toEqual({
        name,
        into: true,
      });
    }
  });

  it("leaves the presses that only look", () => {
    for (const name of [
      "Menu",
      "See reviews",
      "Next page",
      "Sort order",
      "Show on map",
      "Opening hours",
    ]) {
      expect({ name, into: pressStepsIntoBooking(name) }).toEqual({
        name,
        into: false,
      });
    }
  });

  it("reads a booking, an order or a checkout by its address", () => {
    expect(
      addressStepsIntoBooking("https://brewlab.example/book?party=2")
    ).toBe(true);
    expect(
      addressStepsIntoBooking("https://brewlab.example/order-online")
    ).toBe(true);
    expect(
      addressStepsIntoBooking("https://brewlab.example/checkout/details")
    ).toBe(true);
    expect(addressStepsIntoBooking("https://brewlab.example/menu")).toBe(false);
    expect(addressStepsIntoBooking("https://brewlab.example/")).toBe(false);
    expect(
      addressStepsIntoBooking("https://brewlab.example/booklets/autumn")
    ).toBe(false);
    expect(addressStepsIntoBooking("not an address")).toBe(false);
  });
});

describe("the holes a QA pass found (F3Y7)", () => {
  it("reads a book to read as no booking, and still reads booking as one", () => {
    for (const ask of [
      "good book cafes in the city centre",
      "best cafes to read a book in",
      "a quiet book shop near Flinders St",
      "book club venues near Collins St",
    ]) {
      expect({ ask, yes: asksToTransact(ask) }).toEqual({ ask, yes: false });
    }
    for (const ask of [
      "can you book it",
      "book the Reading Room for 4",
      "book tickets for Friday",
    ]) {
      expect({ ask, yes: asksToTransact(ask) }).toEqual({ ask, yes: true });
    }
  });

  it("reads a booking press in other languages", () => {
    for (const name of [
      "Reservar mesa",
      "R\u00e9server",
      "Jetzt buchen",
      "Prenota",
    ]) {
      expect({ name, into: pressStepsIntoBooking(name) }).toEqual({
        name,
        into: true,
      });
    }
  });

  it("reads a booking step after a hyphen in a path, and a link's own destination", () => {
    expect(
      addressStepsIntoBooking("https://venue.example/en/table-booking")
    ).toBe(true);
    expect(addressStepsIntoBooking("https://venue.example/book-a-table")).toBe(
      true
    );
    expect(
      addressStepsIntoBooking("https://venue.example/menu/product-details")
    ).toBe(false);
    expect(destinationStepsIntoBooking("/book?time=19:00")).toBe(true);
    expect(destinationStepsIntoBooking("/r/brew-lab/reservations")).toBe(true);
    expect(destinationStepsIntoBooking("/menu")).toBe(false);
    expect(destinationStepsIntoBooking(undefined)).toBe(false);
  });
});
