/**
 * What a booking is for, read by code off its own summary (BA-SLOT-BIND; the browser-agent
 * review's improvement 5; decisions PJ): the day and time, the party and the item, within twelve
 * lines of the total's line or the button's, and never a strip far from them. Made-up pages.
 */
import { describe, expect, it } from "vitest";
import { sameSlot, slotLine, slotOf, slotWindowLines } from "../commit";

/** An itinerary whose slot sits `gap` lines above its total's line, and one more. */
const itinerary = (gap: number) =>
  [
    "Your itinerary",
    "Sat 14 Nov, 8:00 PM · 2 guests",
    ...Array.from(
      { length: gap },
      (_unused, index) => `Stop ${String(index + 1)}: a walk`
    ),
    "Total $84.00",
    "Confirm booking",
  ].join("\n");

describe("the slot a booking's summary shows", () => {
  it("reads a summary's own labels, as the test site's review page writes them", () => {
    const page = [
      "Review your booking",
      "place: Saffron House",
      "slot: 1930",
      "party: 2",
      "who: Asha Rao",
      "mail: asha@example.com",
      "Total $84.00",
      "Confirm booking",
    ].join("\n");
    expect(slotOf(page, "Confirm booking")).toEqual([
      "place: Saffron House",
      "slot: 1930",
      "party: 2",
    ]);
  });

  it("reads a restaurant's one line, and a hotel's days, party and room", () => {
    expect(
      slotOf(
        "Harbour Room\nSat 14 Nov, 8:00 PM · 2 guests\nTotal $120.00\nReserve",
        "Reserve"
      )
    ).toEqual(["Harbour Room", "Sat 14 Nov, 8:00 PM · 2 guests"]);
    expect(
      slotOf(
        [
          "Your stay",
          "Check-in",
          "Sat, Nov 14, 2026",
          "From 3:00 PM",
          "Check-out",
          "Mon, Nov 16, 2026",
          "2 nights, 1 room for 2 adults",
          "Deluxe King Room",
          "Total US$420.00",
          "Book now",
        ].join("\n"),
        "Book now"
      )
    ).toEqual([
      "Sat, Nov 14, 2026",
      "2 nights, 1 room for 2 adults",
      "Deluxe King Room",
    ]);
  });

  it("reads a free table by the button, with no total on the page", () => {
    expect(
      slotOf(
        "The Larder\nTable for 2\nThursday 7:30 pm\nNo deposit needed\nReserve table",
        "Reserve table"
      )
    ).toEqual(["Table for 2", "Thursday 7:30 pm"]);
  });

  it("never reads a recently viewed strip far from the total", () => {
    const page = [
      "Review your booking",
      "Total $84.00",
      "Confirm booking",
      ...Array.from(
        { length: 14 },
        (_unused, index) => `Footer link ${String(index)}`
      ),
      "Recently viewed",
      "Sun 15 Nov, 7:00 PM · 4 guests",
    ].join("\n");
    expect(slotOf(page, "Confirm booking")).toEqual([]);
  });

  it("does not read a slot set more than twelve lines above its total, as a long itinerary can", () => {
    // Twelve lines above the total is read; thirteen is not, and the question says so (measured).
    expect(slotOf(itinerary(slotWindowLines - 1), "Confirm booking")).toEqual([
      "Sat 14 Nov, 8:00 PM · 2 guests",
    ]);
    expect(slotOf(itinerary(slotWindowLines), "Confirm booking")).toEqual([]);
  });

  it("is never a price, a phone number, a countdown or a word like may", () => {
    expect(
      slotOf(
        [
          "Your table is held for 09:59",
          "You may cancel at any time",
          "Call +1 202-555-0147",
          "Subtotal $12.50",
          "Total $12.50",
          "Reserve",
        ].join("\n"),
        "Reserve"
      )
    ).toEqual([]);
  });

  it("says only the page's own words of a long line", () => {
    const long = `Your booking at Harbour Room is for Sat 14 Nov at 8:00 PM for 2 guests, and ${"more words ".repeat(10)}`;
    expect(slotOf(`${long}\nTotal $84.00\nBook`, "Book")).toEqual([
      "Sat · 14 Nov · 8:00 PM · 2 guests",
    ]);
  });

  it("compares slots as a person reads them, and names them or says it cannot", () => {
    expect(sameSlot(["Sat 14 Nov,  8:00 PM"], ["sat 14 nov, 8:00 pm"])).toBe(
      true
    );
    expect(sameSlot(["Sat 14 Nov, 8:00 PM"], ["Sat 14 Nov, 9:00 PM"])).toBe(
      false
    );
    expect(sameSlot(undefined, [])).toBe(true);
    expect(sameSlot([], ["Table for 4"])).toBe(false);
    expect(slotLine(["Sat 14 Nov, 8:00 PM", "2 guests"], "Book")).toBe(
      " It's for Sat 14 Nov, 8:00 PM · 2 guests."
    );
    expect(slotLine([], "Confirm booking")).toBe(
      " I can't read the day, time or party on the page, so check them before you say yes."
    );
    expect(slotLine([], "Place order")).toBe("");
  });
});
