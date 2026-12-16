/**
 * Where a booking got to, read by code off the page (decision VC2): the stage, the site, the total
 * and its currency as the page shows them, and what is left, with no stand-in in any of it.
 */
import { describe, expect, it } from "vitest";
import type { PageElement } from "@core/ports/browser";
import {
  bookingShownIn,
  currencyOf,
  furthestStage,
  pageSaysOf,
  shownTotal,
  stageAfterPress,
  stageOfPage,
  stageOutcomeSchema,
  stageWords,
} from "../stage";
import {
  bookingShownOfEvidence,
  bookingShownWords,
} from "../../orchestration/recovery";
import { heldBackNotice } from "../../content-screen/screen";
import { mintScreened } from "../../content-screen/outside";
import { seedPrompts } from "@tests/helpers/prompts";
import { lastStage } from "../../orchestration/report";
import { commitsByName, sameSlot, slotLine, slotOf } from "../commit";

const element = (
  ref: string,
  role: string,
  name: string,
  extra: Partial<PageElement> = {}
): PageElement => ({ ref, role, name, ...extra });

const at = (stage: "search" | "details" | "review") => ({
  stage,
  merchant: "trip.com",
  total: null,
  currency: null,
  what_is_left: "x",
});

const flagged = (line: string) => /not successful|pending/iu.test(line);

const item = (id: string, text: string) => ({
  id,
  kind: "stage" as const,
  source: "browser_stage",
  text,
});

describe("the stage a page puts a booking at", () => {
  // The live flight run of 2026-11-09: trip.com's front page, with a deal's price and "Find
  // bookings" on it, was read as a review page with a total of $139 (BR10).
  it("never reads a front page with a price and a link to their bookings as a review page", () => {
    expect(
      stageOfPage({
        url: "https://www.trip.com/flights/",
        text: "Cheap Flights, Airline Tickets & Flight Deals | Trip.com\nOther $258 $139",
        elements: [
          element("e1", "link", "Find bookings"),
          element("e2", "link", "My orders"),
          element("e3", "button", "Search"),
        ],
      })
    ).toMatchObject({ stage: "search", merchant: "trip.com" });
  });

  it("reads the made-up fare site's three pages as search, details and review", () => {
    expect(
      stageOfPage({
        url: "https://www.trip.com/flights",
        text: "Delhi to Sydney, Fridays\nOne-way fares per adult, in US dollars.\nFri 13 Nov: Air India AI 300, 1 stop, $612.00",
        elements: [element("e1", "link", "Select AI300 on Fri 13 Nov")],
      })
    ).toMatchObject({ stage: "search", merchant: "trip.com" });
    expect(
      stageOfPage({
        url: "https://www.trip.com/flights/passengers?flight=AI300",
        text: "Passenger details\nFare $612.00 per adult.",
        elements: [
          element("e1", "textbox", "Full name as on passport", {
            fieldKind: "name",
          }),
          element("e2", "textbox", "Email", { fieldKind: "email" }),
          element("e3", "button", "Continue to review"),
        ],
      })
    ).toMatchObject({ stage: "details", merchant: "trip.com" });
    const review = stageOfPage({
      url: "https://www.trip.com/flights/review?flight=AI300&name=Standin+Placeholder",
      text: "Review your trip\nPassenger: [name not entered]\nTotal to pay now: $612.00 (taxes included).",
      elements: [element("e1", "button", "Pay now")],
    });
    expect(review).toEqual({
      stage: "review",
      merchant: "trip.com",
      total: "$612.00",
      currency: null,
      what_is_left:
        'only the final step, "Pay now", which needs their yes; nothing booked',
    });
    expect(stageOutcomeSchema.parse(review)).toEqual(review);
    expect(JSON.stringify(review)).not.toMatch(
      /standin|placeholder|not entered/iu
    );
  });

  it("names a currency only where the page makes it plain", () => {
    expect(currencyOf("US$612.00", "")).toBe("USD");
    expect(currencyOf("₹61,240", "")).toBe("INR");
    expect(currencyOf("89,00 €", "")).toBe("EUR");
    expect(currencyOf("$612.00", "Fares in US dollars")).toBe("USD");
    expect(currencyOf("$612.00", "Prices in USD and AUD")).toBeNull();
    expect(currencyOf("$612.00", "")).toBeNull();
    expect(shownTotal({ total: "$612.00", currency: "USD" })).toBe("US$612.00");
    expect(shownTotal({ total: "€89.00", currency: "EUR" })).toBe("€89.00");
  });

  it("keeps a press's outcome for the run, and otherwise the furthest stage", () => {
    expect(furthestStage(at("review"), at("search"))?.stage).toBe("review");
    expect(furthestStage(at("details"), at("review"))?.stage).toBe("review");
    const pressed = stageAfterPress({
      url: "https://www.trip.com/flights/payment",
      button: "Pay now",
      total: "$612.00",
      pageText: "Payment pending",
      confirmed: false,
      quote: "Payment pending",
    });
    expect(pressed).toMatchObject({
      stage: "unconfirmed",
      pressed: "Pay now",
      page_says: "Payment pending",
    });
    expect(furthestStage(pressed, at("review"))).toBe(pressed);
  });

  it("quotes what the page newly says failed, or failing that its first new line, and never a stand-in", () => {
    expect(
      pageSaysOf({
        added: "Order 40412\nYour payment was not successful.",
        title: "Checkout",
        flagged,
      })
    ).toBe("Your payment was not successful.");
    expect(pageSaysOf({ added: "Thank you", title: "Checkout", flagged })).toBe(
      "Thank you"
    );
    expect(pageSaysOf({ added: "", title: "Checkout", flagged })).toBe(
      "Checkout"
    );
    expect(
      pageSaysOf({
        added: "Booked for Standin Placeholder",
        title: "x",
        flagged,
      })
    ).toBeUndefined();
    expect(
      pageSaysOf({ added: "a ".repeat(200), title: "x", flagged })?.length
    ).toBeLessThanOrEqual(140);
  });

  // The integrator's valisetta run: after ADD TO CART the line quoted was the store's menu.
  it("says what the cart shows after a press that fills it, and never the page's skip link (BR6)", () => {
    const added =
      "Skip to content Luggage Backpacks Duffles Accessories Gifting\nFree shipping on all orders\nCabin Pro has been added to your cart\nSubtotal ₹14,999";
    expect(
      pageSaysOf({ added, title: "Valisetta", flagged, button: "ADD TO CART" })
    ).toBe("Cabin Pro has been added to your cart");
    expect(
      pageSaysOf({
        added: "Skip to content\nYour cart\nSubtotal ₹14,999",
        title: "Valisetta",
        flagged,
        button: "Add to bag",
      })
    ).toBe("Your cart");
    // Any other press: the first new line that is not the skip link.
    expect(
      pageSaysOf({
        added: "Skip to main content\nTable for 2 at 7:30 pm",
        title: "x",
        flagged,
        button: "Reserve",
      })
    ).toBe("Table for 2 at 7:30 pm");
  });

  it("is read back from the evidence, the latest that parses", () => {
    const review = {
      stage: "review",
      merchant: "trip.com",
      total: "$612.00",
      currency: null,
      what_is_left: "x",
    };
    expect(
      lastStage([
        item("s1", JSON.stringify({ ...review, stage: "search" })),
        item("s2", JSON.stringify(review)),
        item("s3", "not json"),
      ])
    ).toEqual(review);
    expect(lastStage([])).toBeUndefined();
  });
});

describe("an Australian review page, as the browser reads it (FS7)", () => {
  // As real Chromium read e2e-money's fixture: the flat text one line, the tree a line a block.
  const page = {
    url: "http://shop.test/au-checkout",
    text: "Review your order Order summary Cabin Pro suitcase A$249.00 Packing cubes A$39.00 Shipping A$12.00 Total A$300.00 Pay now",
    tree: "[Start of page]\nReview your order\nOrder summary\nCabin Pro suitcase A$249.00\nPacking cubes A$39.00\nShipping A$12.00\nTotal A$300.00\n[e1]<button>Pay now\n[End of page]",
    elements: [element("e1", "button", "Pay now")],
  };

  it("reads its lines from the tree, where the flat text runs them into one", () => {
    expect(stageOfPage(page)).toMatchObject({
      stage: "review",
      currency: "AUD",
      lines: [
        "Cabin Pro suitcase A$249.00",
        "Packing cubes A$39.00",
        "Shipping A$12.00",
      ],
    });
    // The flat text alone, as before, gives no lines rather than wrong ones.
    expect(stageOfPage({ ...page, tree: undefined })?.lines).toBeUndefined();
  });

  it("says its total with the page's own marks, never the bound form", () => {
    const stage = stageOfPage(page);
    expect(stage?.total).toBe("a$300.00");
    expect(stage === undefined ? undefined : shownTotal(stage)).toBe(
      "A$300.00"
    );
    expect(shownTotal({ total: "rs.1,299.00", currency: "INR" })).toBe(
      "Rs.1,299.00"
    );
    expect(shownTotal({ total: "aud300.00", currency: "AUD" })).toBe(
      "AUD 300.00"
    );
    expect(shownTotal({ total: "$84.00", currency: "AUD" })).toBe("A$84.00");
  });
});

describe("a review page at a neutral address, as real Chromium reads it (XJ5)", () => {
  // e2e-browser's table booking: POST /hold, titled for the restaurant. The flat text is one line,
  // so its heading is a line of its own only in the tree.
  const page = {
    url: "http://book.example/hold",
    title: "Corner Table",
    text: "Review your booking Table for 2 at 7:30 pm. Deposit $20.00 Total $84.00 Confirm booking",
    tree: "[Start of page]\nReview your booking\nTable for 2 at 7:30 pm.\nDeposit $20.00\nTotal $84.00\n[e1]<button>Confirm booking\n[End of page]",
    elements: [element("e1", "button", "Confirm booking")],
  };

  it("reads the review stage off its heading in the tree", () => {
    expect(stageOfPage(page)).toMatchObject({
      stage: "review",
      total: "$84.00",
    });
    // The flat text alone has no heading line, so nothing says it is a review page.
    expect(stageOfPage({ ...page, tree: undefined })?.stage).toBe("search");
  });

  it("never takes a control's words for a heading", () => {
    // A header's "Checkout" link above a price and a press that commits.
    const header = {
      url: "http://book.example/item",
      title: "Corner Table",
      text: "Checkout Garden table Total $84.00 Place order",
      tree: "[Start of page]\n[e1]<a>Checkout\nGarden table\nTotal $84.00\n[e2]<button>Place order\n[End of page]",
      elements: [
        element("e1", "link", "Checkout"),
        element("e2", "button", "Place order"),
      ],
    };
    expect(stageOfPage(header)?.stage).toBe("search");
    // The same words as a heading of the page's own make it one.
    expect(
      stageOfPage({
        ...header,
        tree: header.tree.replace("[e1]<a>Checkout", "Checkout"),
      })?.stage
    ).toBe("review");
  });
});

describe("what a page said after a press, never its script (FS11)", () => {
  it("passes over a frame's script source and quotes the page's own words", () => {
    expect(
      pageSaysOf({
        added:
          "(function () { if (location.hash === '#no-network') { const policy = document.createElement('meta'); policy.httpEquiv = 'x'; } })();\nEnter your delivery details",
        title: "Checkout",
        flagged: () => false,
      })
    ).toBe("Enter your delivery details");
    expect(
      pageSaysOf({
        added: "window.dataLayer = window.dataLayer || [];",
        title: "Checkout - Acme Audio India Online Store",
        flagged: () => false,
      })
    ).toBe("Checkout - Acme Audio India Online Store");
  });
});

describe("an offer's fee is never a page's total (FS12)", () => {
  it("reads a restaurant's offers page as the options, not a review page at its booking fee", () => {
    // Swiggy Dineout's page for one restaurant, as the live table ask of 2026-11-10 read it.
    const offers =
      "Bologna In Indiranagar, Bangalore | Reserve Your Table Now Home/ Bangalore/ Bologna Order Online Dineout Bologna Indiranagar, Bangalore 4.4 4K ratings Italian | ₹1200 for two Closed, Opens at 12PM Directions Call Book a table Offers for you Pre-booking offers Walk-in offers Flat 20% off on Total Bill Available on Mon-Sun with booking fee: ₹25 Flat 15% Off on Total Bill Available on Mon-Sun with booking fee: ₹25 Cashback use PAYTMNEW ₹125";
    expect(
      stageOfPage({
        url: "https://www.swiggy.com/restaurants/bangalore/indiranagar/bologna-176866/dineout",
        text: offers,
        elements: [element("e1", "button", "Book a table")],
      })
    ).toMatchObject({ stage: "search", total: null });
    // A booking's own fee, on a page that is not listing offers, still stands as what is due.
    expect(
      stageOfPage({
        url: "https://book.example/review",
        text: "Review your booking\nTable for 2, Sat 8:00 pm\nBooking fee ₹25",
        elements: [element("e1", "button", "Confirm booking")],
      })
    ).toMatchObject({ stage: "review", total: "₹25" });
  });
});

describe("a hotel's list of sellers on Google Hotels (FS13)", () => {
  it("is the options, never a review page at a seller's price", () => {
    // One hotel's prices, as the live Marina Bay run of 2026-11-10 read them.
    expect(
      stageOfPage({
        url: "https://www.google.com/travel/hotels/entity/ChoIx?q=hotels%20near%20Marina%20Bay",
        text: "Hotel Traveltine Downtown Singapore Prices View prices for your dates Booking.com SGD 157 Visit site Agoda SGD 161 Visit site Official site SGD 170",
        elements: [
          element(
            "e1",
            "link",
            "Booking.com SGD 157 Visit site Read Real Guest Reviews"
          ),
          element("e2", "link", "Agoda SGD 161 Visit site"),
          element("e3", "link", "Hotel Traveltine Official Site SGD 170 Get…"),
        ],
      })
    ).toMatchObject({ stage: "search" });
    // Baga's, as the last audit run read them: each seller's row says "Get price".
    expect(
      stageOfPage({
        url: "https://www.google.com/travel/search?q=hotels%20near%20Baga",
        text: "Seafront Baga Prices Booking.com ₹4,429 Get price Read Real Guest Reviews Expedia.co.in ₹4,512 Get price",
        elements: [
          element(
            "e1",
            "link",
            "Booking.com ₹4,429 Get price Read Real Guest Reviews ·…"
          ),
          element("e2", "link", "Expedia.co.in ₹4,512 Get price"),
        ],
      })
    ).toMatchObject({ stage: "search" });
  });
});

describe("agoda.com's room list (F28)", () => {
  const url =
    "https://www.agoda.com/the-baga-hotel/hotel/goa-in.html?checkIn=2026-11-20&los=1&adults=2";
  const title = "The Baga Hotel, Goa - Updated 2026 Prices";

  it("is the options, never the review page at its cheapest room's price", () => {
    // The live Baga run of 2026-11-10 read this kind of page as "the review page, total Rs.578".
    expect(
      stageOfPage({
        url,
        title,
        text: "The Baga Hotel\nOverview\nRooms\nReview\nLocation\nChoose your room\nDeluxe Double Room\nFree cancellation\nRs. 578\nper night\nReserve\nSuperior Room\nRs. 812\nper night\nReserve\nPrice per night as low as Rs. 578",
        elements: [
          element("e1", "button", "Reserve"),
          element("e2", "button", "Reserve"),
        ],
      })
    ).toMatchObject({ stage: "search", total: null });
    // One room left, under its "Review score" line: a hotel's score is no checkout's heading.
    expect(
      stageOfPage({
        url,
        title,
        text: "The Baga Hotel\nReview score 8.4\nDeluxe Double Room\nRs. 578\nBook now",
        elements: [element("e1", "button", "Book now")],
      })
    ).toMatchObject({ stage: "search", total: null });
  });

  it("still reads a real review page, a repeated final button included, where its address says so", () => {
    expect(
      stageOfPage({
        url: "https://www.agoda.com/book/checkout?rooms=1",
        title: "Secure checkout",
        text: "Review your booking\nDeluxe Double Room, 20 Nov\nTotal Rs. 578\nBook now",
        elements: [
          element("e1", "button", "Book now"),
          element("e2", "button", "Book now"),
        ],
      })
    ).toMatchObject({ stage: "review", total: "rs.578" });
  });
});

describe("a reservation page's open times (F28)", () => {
  const copy = {
    stageSearch: "Stopped at the options on {{merchant}}, nothing booked.",
    stageCart: "x",
    stageCartNoTotal: "x",
    stageDetails: "x",
    stageReview: "x",
    stageReviewNoTotal: "x",
    pressUnconfirmed: "x",
    pressUnconfirmedNoQuote: "x",
    stageSlots: "Open times there: {{slots}}.",
  };

  it("reads the times it offers as buttons, once each and in order, and says them", () => {
    const stage = stageOfPage({
      url: "https://www.table.example/r/bologna-indiranagar",
      text: "Bologna\nSaturday, 2 guests\n7:30 PM 8:00 PM 8:30 PM 9:00 PM\nSelect a time",
      elements: [
        element("e1", "button", "7:30 PM"),
        element("e2", "button", "8:00 pm"),
        element("e3", "button", "8:00 PM"),
        element("e4", "button", "8:30 PM", { disabled: true }),
        element("e5", "button", "9:00 PM"),
        element("e6", "button", "Find a table"),
      ],
    });
    expect(stage).toMatchObject({
      stage: "search",
      slots: ["7:30 PM", "8:00 PM", "9:00 PM"],
    });
    const words = stage ? stageWords(copy, stage) : undefined;
    expect(words?.template).toBe(
      "Stopped at the options on {{merchant}}, nothing booked. Open times there: {{slots}}."
    );
    expect(words?.values.get("slots")).toBe("7:30 PM, 8:00 PM, 9:00 PM");
  });

  it("reads none from one time, a clock in the page's words, or past the options", () => {
    expect(
      stageOfPage({
        url: "https://www.table.example/r/bologna",
        text: "Opens 12:00 PM",
        elements: [element("e1", "button", "8:00 PM")],
      })?.slots
    ).toBeUndefined();
    expect(
      stageOfPage({
        url: "https://www.table.example/checkout",
        text: "Review your booking\nSat 8:00 PM, 2 guests\nBooking fee ₹25",
        elements: [
          element("e1", "button", "Confirm booking"),
          element("e2", "button", "7:30 PM"),
          element("e3", "button", "8:30 PM"),
        ],
      })?.slots
    ).toBeUndefined();
  });
});

/** A made-up reservation page's summary at one time, with the button that reserves it. */
function booking(time: string) {
  return [
    "Complete your reservation",
    "Bologna, Indiranagar",
    `Sat 21 Nov, ${time}`,
    "2 guests",
    "Complete reservation",
  ].join("\n");
}

describe("a reservation site's slot, offered behind RR3's one bound yes (F28)", () => {
  // A table site's two pages, as one reads them: the times for Saturday, then the one picked.
  const times = {
    url: "https://www.table.example/r/bologna-indiranagar?date=2026-11-21&party=2",
    text: "Bologna, Indiranagar\nSat 21 Nov · 2 guests\n7:30 PM 8:00 PM 9:00 PM\nSelect a time",
    elements: [
      element("e1", "button", "7:30 PM"),
      element("e2", "button", "8:00 PM"),
      element("e3", "button", "9:00 PM"),
    ],
  };

  it("reads the open times, and pressing one only goes on to its booking page", () => {
    expect(stageOfPage(times)?.slots).toEqual([
      "7:30 PM",
      "8:00 PM",
      "9:00 PM",
    ]);
    // A time is navigation: it books nothing, so it is neither asked nor refused.
    expect(
      commitsByName({
        role: "button",
        name: "8:00 PM",
        path: "/r/bologna-indiranagar",
      })
    ).toBe(false);
  });

  it("asks the reservation once, bound to the slot the page shows, and a changed slot is not that yes", () => {
    const press = {
      role: "button",
      name: "Complete reservation",
      path: "/r/bologna-indiranagar/book",
    };
    // The press that reserves commits them: on a real site it is asked as RR3's bound yes.
    expect(commitsByName(press)).toBe(true);
    const asked = slotOf(booking("8:00 PM"), press.name);
    expect(asked).toEqual(["Sat 21 Nov, 8:00 PM", "2 guests"]);
    expect(slotLine(asked, press.name)).toBe(
      " It's for Sat 21 Nov, 8:00 PM · 2 guests."
    );
    // Read again at the press: the slot that was asked, or no press under that yes.
    expect(sameSlot(asked, slotOf(booking("8:00 PM"), press.name))).toBe(true);
    expect(sameSlot(asked, slotOf(booking("9:00 PM"), press.name))).toBe(false);
  });
});

describe("what a booking's details page shows of it (RSA110)", () => {
  // A restaurant ask reached a checkout page and said neither the place,
  // the date, the time nor the party size. A made-up booking site.
  const checkout = {
    url: "https://tables.example/checkout/pepperleaf-indiranagar",
    text: [
      "Complete your reservation",
      "Reservation at Pepperleaf Indiranagar",
      "Sat, 13 Dec · 8:00 PM · 2 guests",
      "Mobile number",
      "Continue",
    ].join("\n"),
    elements: [
      element("e1", "textbox", "Mobile number", { fieldKind: "tel" }),
      element("e2", "button", "Continue"),
    ],
  };
  // The worker's own record of that page, as the screen handed its words on: its title, then its
  // text (`evidenceOf(view, "page")`), beside the stage row it kept.
  const pageRow = (text: string, extra: { steers?: number } = {}) => ({
    id: "ev-page",
    kind: "page" as const,
    source: "browser_snapshot",
    url: checkout.url,
    text: `Checkout\n${text}`,
    ...extra,
  });
  const stageRow = (stage = stageOfPage(checkout)) => ({
    id: "ev-stage",
    kind: "stage" as const,
    source: "browser_stage",
    url: checkout.url,
    text: JSON.stringify(stage),
  });
  const unread = "This text could not be checked for instructions.";

  it("reads the place and its summary's day, time and party, as the yes question reads them", () => {
    expect(bookingShownIn(`Checkout\n${checkout.text}`)).toEqual({
      place: "Pepperleaf Indiranagar",
      slot: ["Sat, 13 Dec · 8:00 PM · 2 guests"],
    });
    expect(
      bookingShownOfEvidence([stageRow(), pageRow(checkout.text)], [unread])
    ).toMatchObject({
      stage: { stage: "details" },
      shown: {
        place: "Pepperleaf Indiranagar",
        slot: ["Sat, 13 Dec · 8:00 PM · 2 guests"],
      },
    });
  });

  it("reads the day, time and party off a page's flat text, as the browser writes a live page's text", () => {
    // `PageSnapshot.text` is one line for the page, every run of white space one space.
    const flat = checkout.text.replaceAll("\n", " ");
    expect(bookingShownIn(`Checkout\n${flat}`)).toEqual({
      slot: ["Sat · 13 Dec · 8:00 PM · 2 guests"],
    });
    expect(
      bookingShownIn(
        "Book a table\nYour table. Saturday 13 December at 8:00 PM for 2 people. First name Phone Complete reservation"
      )
    ).toEqual({ slot: ["Saturday 13 December at 8:00 PM for 2 people."] });
  });

  it("leaves the stage row as it was: none of it goes in the row (SCV-PV14, SCV-PV16)", () => {
    const stage = stageOfPage(checkout);
    expect(stage?.stage).toBe("details");
    expect(stage).not.toHaveProperty("shown");
    expect(
      stageOutcomeSchema.parse({ ...stage, shown: { place: "X" } })
    ).toEqual(stage);
  });

  it("reads only a record the screen read clean, never one it held, did not read or let through", () => {
    const rows = (
      page: ReturnType<typeof pageRow>,
      stage = stageOfPage(checkout)
    ) => bookingShownOfEvidence([stageRow(stage), page], [unread]);
    expect(
      rows(pageRow(`${heldBackNotice}\n${checkout.text}`))
    ).toBeUndefined();
    expect(rows(pageRow(`${unread}\n${checkout.text}`))).toBeUndefined();
    expect(rows(pageRow(checkout.text, { steers: 1 }))).toBeUndefined();
    const stage = stageOfPage(checkout);
    expect(
      stage === undefined
        ? undefined
        : rows(pageRow(checkout.text), { ...stage, screen: "unscreened" })
    ).toBeUndefined();
    // Another address's page is not the one it stopped at.
    expect(
      bookingShownOfEvidence(
        [
          stageRow(),
          { ...pageRow(checkout.text), url: "https://tables.example/" },
        ],
        [unread]
      )
    ).toBeUndefined();
  });

  it("words it as the answer's first line", () => {
    expect(
      bookingShownWords(
        seedPrompts,
        mintScreened({
          value: "Pepperleaf Indiranagar, Sat, 13 Dec · 8:00 PM · 2 guests",
          verdict: "clean",
          source: "tool_result",
          note: undefined,
        })
      ).text
    ).toBe(
      "Here's what the page I stopped at shows: Pepperleaf Indiranagar, Sat, 13 Dec · 8:00 PM · 2 guests."
    );
  });

  it("says nothing where the page shows none of it", () => {
    const text = [
      "Complete your reservation",
      "Mobile number",
      "Continue",
    ].join("\n");
    expect(bookingShownIn(`Checkout\n${text}`)).toBeUndefined();
    expect(
      bookingShownOfEvidence([stageRow(), pageRow(text)], [unread])
    ).toBeUndefined();
  });

  it("is a details or review page's alone: a search page holds no booking", () => {
    const search = {
      url: checkout.url,
      text: "South Indian in Indiranagar\nPepperleaf · Sat, 13 Dec · 8:00 PM · 2 guests",
      elements: [element("e1", "link", "Pepperleaf Indiranagar")],
    };
    expect(stageOfPage(search)?.stage).toBe("search");
    expect(
      bookingShownOfEvidence(
        [stageRow(stageOfPage(search)), pageRow(search.text)],
        [unread]
      )
    ).toBeUndefined();
  });
});
