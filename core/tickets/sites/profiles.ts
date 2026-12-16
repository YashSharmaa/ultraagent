/**
 * The ticket sites the browser has recipes for (decision TKX2): in India District and PVR INOX; in
 * the US Fandango, AMC, Cinemark, Regal and Eventbrite; in Australia Ticketek, Moshtix, Oztix,
 * Event Cinemas, HOYTS and Village Cinemas. Each is proved on a made-up replica with faults
 * (`tests/helpers/ticket-replica.ts`) and its public page is checked read-only on the real site by a
 * script with no model in it (`scripts/ticket-sites-check.ts`).
 *
 * BookMyShow is not here: it turns automated browsers away (seen live, a bot-check page), so it is
 * handed to the person with its link (`human_only`). Ticketmaster, SeatGeek, StubHub and AXS are
 * not here either: buying event tickets by machine is what the ticket laws are about, so they are
 * found by their interfaces and handed over with a link (`link_only`, decision TKX3).
 *
 * Where the browser may go is not decided here. Real sites open only at `internal` with the final
 * press refused (decision RV1), so on a real site these run to the step before payment and no
 * further. The labels beyond each public page are what the replica holds; one a site has since
 * changed stops the replay, so the run's model explores instead.
 */
import type { RecipeStep } from "../../browser/recipes/recipe";
import type { SiteFlow } from "../../bookings/sites/profile";
import type { Anchor, TicketSiteProfile } from "./profile";
import {
  buyerSlots,
  by,
  bySlot,
  moves,
  pickSlots,
  seatFromLabel,
  stay,
  twelveHour,
  twelveHourLower,
} from "./profile";

interface Labels {
  /** A showtime is a button or a link. */
  readonly showtimeRole: "button" | "link";
  /** The ticket count's select, where the site asks it before the map. */
  readonly quantity?: string | undefined;
  /** What opens the seat map, or the checkout for a general-admission event. */
  readonly toSeats: string;
  /** What is pressed once seats are chosen. */
  readonly afterSeats: string;
  /** Guest details asked at checkout, where the site asks them of a signed-in person too. */
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
  /** Pressed between the details and the final press, where the site has one. */
  readonly review?: string | undefined;
  /** The final press that pays. */
  readonly pay: string;
  /** On the order's page, where the seller lets a person cancel. */
  readonly cancel?: string | undefined;
  readonly confirmCancel?: string | undefined;
}

function pickFlow(labels: Labels): SiteFlow {
  const steps: RecipeStep[] = [
    {
      kind: "click",
      at: bySlot(labels.showtimeRole, "showtime"),
      commit: false,
      expect: moves,
    },
  ];
  if (labels.quantity !== undefined) {
    steps.push({
      kind: "select",
      at: by("combobox", labels.quantity),
      slot: "quantity",
      expect: stay,
    });
  }
  steps.push({
    kind: "click",
    at: by("button", labels.toSeats),
    commit: false,
    expect: moves,
  });
  return { steps, slots: pickSlots };
}

function checkoutFlow(labels: Labels): SiteFlow {
  const steps: RecipeStep[] = [
    {
      kind: "click",
      at: by("button", labels.afterSeats),
      commit: false,
      expect: moves,
    },
  ];
  if (labels.email !== undefined) {
    steps.push({
      kind: "fill",
      at: by("textbox", labels.email),
      slot: "email",
      expect: stay,
    });
  }
  if (labels.phone !== undefined) {
    steps.push({
      kind: "fill",
      at: by("textbox", labels.phone),
      slot: "phone",
      expect: stay,
    });
  }
  if (labels.review !== undefined) {
    steps.push({
      kind: "click",
      at: by("button", labels.review),
      commit: false,
      expect: moves,
    });
  }
  steps.push({
    kind: "click",
    at: by("button", labels.pay),
    commit: true,
    expect: moves,
  });
  return {
    steps,
    slots: buyerSlots.filter(
      (slot) =>
        (slot.name === "email" && labels.email !== undefined) ||
        (slot.name === "phone" && labels.phone !== undefined)
    ),
  };
}

function cancelFlow(labels: Labels): SiteFlow | undefined {
  if (labels.cancel === undefined) return undefined;
  const steps: RecipeStep[] = [
    {
      kind: "click",
      at: by("button", labels.cancel),
      commit: true,
      expect: moves,
    },
  ];
  if (labels.confirmCancel !== undefined) {
    steps.push({
      kind: "click",
      at: by("button", labels.confirmCancel),
      commit: true,
      expect: moves,
    });
  }
  return { steps, slots: [] };
}

const orderCode =
  /\b(?:booking (?:id|reference|code)|order (?:number|no\.?|#|id)|confirmation (?:number|code|#)|reference)[:\s#]*([A-Z0-9-]{5,20})\b/iu;
const orderDone =
  /\b(?:booking confirmed|order confirmed|you(?:'|’)re going|your tickets are (?:confirmed|booked)|thank you for your (?:order|purchase|booking)|purchase complete|enjoy the (?:show|movie))\b/iu;

function profile(input: {
  readonly id: string;
  readonly seller: string;
  readonly name: string;
  readonly sites: readonly string[];
  readonly countries: readonly string[];
  readonly currency: string;
  readonly labels: Labels;
  readonly showtimeLabel: (local: string) => string;
  readonly publicPage: {
    readonly address: string;
    readonly anchors: readonly Anchor[];
  };
}): TicketSiteProfile {
  return {
    id: input.id,
    seller: input.seller,
    name: input.name,
    sites: input.sites,
    countries: input.countries,
    currency: input.currency,
    flows: {
      pick: pickFlow(input.labels),
      checkout: checkoutFlow(input.labels),
      cancel: cancelFlow(input.labels),
    },
    seatRole: "button",
    seatOf: (name) => seatFromLabel(name, input.currency),
    takenWords: /\b(?:sold|taken|unavailable|occupied|booked|blocked)\b/iu,
    showtimeLabel: input.showtimeLabel,
    proof: { code: orderCode, done: orderDone },
    publicPage: input.publicPage,
  };
}

const anchor = (role: string, name: RegExp): Anchor => ({ role, name });

/** Every ticket site the browser has recipes for, made fresh per call: no state at module scope. */
export function ticketSiteProfiles(): readonly TicketSiteProfile[] {
  return [
    profile({
      id: "district",
      seller: "district",
      name: "District",
      sites: ["district.in"],
      countries: ["IN"],
      currency: "INR",
      showtimeLabel: twelveHour,
      labels: {
        showtimeRole: "button",
        toSeats: "Select seats",
        afterSeats: "Proceed",
        pay: "Proceed to pay",
        cancel: "Cancel booking",
        confirmCancel: "Yes, cancel",
      },
      publicPage: {
        address: "www.district.in/movies/",
        anchors: [
          anchor("link", /^movies$/iu),
          anchor("button", /^book now$/iu),
        ],
      },
    }),
    profile({
      id: "pvr-inox",
      seller: "pvr-inox",
      name: "PVR INOX",
      sites: ["pvrcinemas.com", "inoxmovies.com"],
      countries: ["IN"],
      currency: "INR",
      showtimeLabel: twelveHour,
      labels: {
        showtimeRole: "button",
        quantity: "Number of seats",
        toSeats: "Select seats",
        afterSeats: "Proceed",
        pay: "Pay now",
        cancel: "Cancel booking",
        confirmCancel: "Confirm cancellation",
      },
      publicPage: {
        address: "www.pvrcinemas.com/",
        anchors: [
          anchor("button", /^select movie$/iu),
          anchor("button", /^select timing$/iu),
        ],
      },
    }),
    profile({
      id: "fandango",
      seller: "fandango",
      name: "Fandango",
      sites: ["fandango.com"],
      countries: ["US"],
      currency: "USD",
      showtimeLabel: twelveHour,
      labels: {
        showtimeRole: "link",
        quantity: "Adult",
        toSeats: "Select seats",
        afterSeats: "Continue",
        email: "Email address",
        pay: "Complete purchase",
        cancel: "Refund tickets",
        confirmCancel: "Yes, cancel my tickets",
      },
      publicPage: {
        address: "www.fandango.com/",
        anchors: [
          anchor("link", /^movies$/iu),
          anchor("link", /^see all movies$/iu),
        ],
      },
    }),
    profile({
      id: "amc",
      seller: "amc",
      name: "AMC Theatres",
      sites: ["amctheatres.com"],
      countries: ["US"],
      currency: "USD",
      showtimeLabel: twelveHour,
      labels: {
        showtimeRole: "link",
        toSeats: "Select seats",
        afterSeats: "Continue",
        review: "Review order",
        pay: "Purchase",
        cancel: "Cancel order",
        confirmCancel: "Yes, cancel order",
      },
      publicPage: {
        address: "www.amctheatres.com/movies",
        anchors: [anchor("link", /movies|showtimes/iu)],
      },
    }),
    profile({
      id: "cinemark",
      seller: "cinemark",
      name: "Cinemark",
      sites: ["cinemark.com"],
      countries: ["US"],
      currency: "USD",
      showtimeLabel: twelveHour,
      labels: {
        showtimeRole: "link",
        quantity: "Adult",
        toSeats: "Select seats",
        afterSeats: "Continue",
        pay: "Complete purchase",
        cancel: "Request refund",
        confirmCancel: "Yes, cancel my tickets",
      },
      publicPage: {
        address: "www.cinemark.com/",
        anchors: [anchor("link", /movies|theatres|theaters/iu)],
      },
    }),
    profile({
      id: "regal",
      seller: "regal",
      name: "Regal",
      sites: ["regmovies.com"],
      countries: ["US"],
      currency: "USD",
      showtimeLabel: twelveHour,
      labels: {
        showtimeRole: "button",
        toSeats: "Select seats",
        afterSeats: "Continue",
        pay: "Pay now",
      },
      publicPage: {
        address: "www.regmovies.com/",
        anchors: [anchor("link", /movies|theatres/iu)],
      },
    }),
    profile({
      id: "eventbrite",
      seller: "eventbrite",
      name: "Eventbrite",
      sites: ["eventbrite.com", "eventbrite.com.au", "eventbrite.co.in"],
      countries: ["US", "AU", "IN"],
      currency: "USD",
      showtimeLabel: twelveHour,
      labels: {
        showtimeRole: "button",
        quantity: "Ticket quantity",
        toSeats: "Get tickets",
        afterSeats: "Check out",
        email: "Email address",
        pay: "Place order",
      },
      publicPage: {
        address: "www.eventbrite.com/",
        anchors: [
          anchor("searchbox", /^search events$/iu),
          anchor("link", /^find my tickets$/iu),
        ],
      },
    }),
    profile({
      id: "ticketek",
      seller: "ticketek",
      name: "Ticketek",
      sites: ["ticketek.com.au"],
      countries: ["AU"],
      currency: "AUD",
      showtimeLabel: twelveHourLower,
      labels: {
        showtimeRole: "button",
        quantity: "Number of tickets",
        toSeats: "Find tickets",
        afterSeats: "Continue",
        pay: "Pay now",
      },
      publicPage: {
        address: "premier.ticketek.com.au/",
        anchors: [anchor("link", /music|sport|comedy|shows/iu)],
      },
    }),
    profile({
      id: "moshtix",
      seller: "moshtix",
      name: "Moshtix",
      sites: ["moshtix.com.au"],
      countries: ["AU"],
      currency: "AUD",
      showtimeLabel: twelveHourLower,
      labels: {
        showtimeRole: "button",
        quantity: "Quantity",
        toSeats: "Get tickets",
        afterSeats: "Checkout",
        email: "Email",
        pay: "Pay now",
      },
      publicPage: {
        address: "www.moshtix.com.au/v2/",
        anchors: [
          anchor("textbox", /^artist, event or venue$/iu),
          anchor("link", /^my account$/iu),
        ],
      },
    }),
    profile({
      id: "oztix",
      seller: "oztix",
      name: "Oztix",
      sites: ["oztix.com.au"],
      countries: ["AU"],
      currency: "AUD",
      showtimeLabel: twelveHourLower,
      labels: {
        showtimeRole: "button",
        quantity: "Quantity",
        toSeats: "Get tickets",
        afterSeats: "Checkout",
        email: "Email",
        pay: "Pay now",
      },
      publicPage: {
        address: "www.oztix.com.au/",
        anchors: [
          anchor("combobox", /^search events/iu),
          anchor("link", /^buy now$/iu),
        ],
      },
    }),
    profile({
      id: "event-cinemas",
      seller: "event-cinemas",
      name: "Event Cinemas",
      sites: ["eventcinemas.com.au"],
      countries: ["AU"],
      currency: "AUD",
      showtimeLabel: twelveHourLower,
      labels: {
        showtimeRole: "link",
        quantity: "Adult",
        toSeats: "Select seats",
        afterSeats: "Next",
        pay: "Pay now",
      },
      publicPage: {
        address: "www.eventcinemas.com.au/",
        anchors: [anchor("link", /movies|cinemas|sessions/iu)],
      },
    }),
    profile({
      id: "hoyts",
      seller: "hoyts",
      name: "HOYTS",
      sites: ["hoyts.com.au"],
      countries: ["AU"],
      currency: "AUD",
      showtimeLabel: twelveHourLower,
      labels: {
        showtimeRole: "link",
        quantity: "Adult",
        toSeats: "Select seats",
        afterSeats: "Continue",
        pay: "Pay now",
        cancel: "Refund booking",
        confirmCancel: "Confirm refund",
      },
      publicPage: {
        address: "www.hoyts.com.au/",
        anchors: [anchor("link", /movies|cinemas|sessions/iu)],
      },
    }),
    profile({
      id: "village-cinemas",
      seller: "village-cinemas",
      name: "Village Cinemas",
      sites: ["villagecinemas.com.au"],
      countries: ["AU"],
      currency: "AUD",
      showtimeLabel: twelveHourLower,
      labels: {
        showtimeRole: "link",
        quantity: "Adult",
        toSeats: "Select seats",
        afterSeats: "Continue",
        pay: "Pay now",
      },
      publicPage: {
        address: "villagecinemas.com.au/",
        anchors: [anchor("link", /movies|cinemas|sessions/iu)],
      },
    }),
  ];
}

export function ticketProfileFor(seller: string) {
  return ticketSiteProfiles().find((one) => one.seller === seller);
}
