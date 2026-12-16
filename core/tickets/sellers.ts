/**
 * The ticket sellers people use in the US, Australia and India, and what each lets them do once
 * the tickets are bought (round 2b, builder TX, decisions TKX1 to TKX9). It is said before the yes
 * (TKX4): most sellers take no change of mind, so "can I move it later" is answered then, not after.
 *
 * Each seller's route, best first (TKX2): a partner or open interface (an adapter under
 * `adapters/tickets/<seller>/`, off until the founders add its key), the person's own account
 * through the browser with a site recipe (`./sites/profiles.ts`), and always a link that opens the
 * seller's own page. `human_only` is a seller whose site turns the browser away (BookMyShow's bot
 * wall, seen live) and `link_only` one we never buy on by machine (the ticket laws, decision TKX3):
 * both are handed to the person with the link, and why.
 *
 * Readings of each seller's own help pages on 2026-11-14, kept brief. The seller's own words on its checkout page win over these, and the
 * hold reads them there. No hosts live here. Pure data.
 */

export type SellerMarket = "us" | "au" | "in";

/** What a seller allows after the sale, as its own terms put it. */
export type Allowance =
  /** Self-service, on its site or app. */
  | "yes"
  /** Not at all, beyond what the law gives when the show itself is cancelled. */
  | "no"
  /** It depends on the cinema, the organiser or the event, and the order page says. */
  | "varies";

export interface AfterSale {
  readonly cancel: Allowance;
  /** Swapping to another session or date in place. */
  readonly change: Allowance;
  /** Sending the tickets to someone else. */
  readonly transfer: Allowance;
  /** How long before the start a cancel or a swap must be in, where the seller says one time. */
  readonly cutoffMinutes?: number | undefined;
  /** The booking or convenience fee is kept on a refund. */
  readonly feeKept: boolean;
  /** Where it is done: the seller's site, its app, or only through its support. */
  readonly where: "site" | "app" | "support";
  /** One line in plain words, for before the yes. */
  readonly words: string;
}

export type SellerRoute = "recipe" | "link_only" | "human_only";

export interface TicketSeller {
  readonly id: string;
  /** As the seller names itself. */
  readonly name: string;
  readonly markets: readonly SellerMarket[];
  readonly kind: "cinema" | "live" | "both";
  /** How far the browser goes on it (TKX2, TKX3). */
  readonly route: SellerRoute;
  /** Why it is `human_only` or `link_only`, in words the person can be told. */
  readonly why?: string | undefined;
  /** The adapter that searches it on an interface, where one is built. */
  readonly api?: string | undefined;
  /** The adapter that builds its link. Every seller has one. */
  readonly link: string;
  /** How the tickets arrive. */
  readonly delivery: "qr" | "app" | "email";
  readonly afterSale: AfterSale;
}

const ticketLaws =
  "Ticket laws are strict about buying event tickets by machine, so I find them and you tap buy.";

export const ticketSellers: readonly TicketSeller[] = [
  // India.
  {
    id: "bookmyshow",
    name: "BookMyShow",
    markets: ["in"],
    kind: "both",
    route: "human_only",
    why: "BookMyShow blocks automated browsers, so I can't book there for you. Here's the page to finish it in one tap.",
    link: "bookmyshow-link",
    delivery: "qr",
    afterSale: {
      cancel: "varies",
      change: "no",
      transfer: "no",
      cutoffMinutes: 120,
      feeKept: true,
      where: "app",
      words:
        "BookMyShow: cancelling is up to the cinema, usually up to 2 hours before for part of the ticket price, and the convenience fee is kept. No swaps.",
    },
  },
  {
    id: "district",
    name: "District",
    markets: ["in"],
    kind: "both",
    route: "recipe",
    link: "district-tickets-link",
    delivery: "qr",
    afterSale: {
      cancel: "varies",
      change: "no",
      transfer: "no",
      feeKept: true,
      where: "app",
      words:
        "District: cancelling follows the cinema's or organiser's own policy, and the booking fee is kept. No swaps.",
    },
  },
  {
    id: "pvr-inox",
    name: "PVR INOX",
    markets: ["in"],
    kind: "cinema",
    route: "recipe",
    link: "pvr-inox-link",
    delivery: "qr",
    afterSale: {
      cancel: "varies",
      change: "no",
      transfer: "no",
      feeKept: true,
      where: "app",
      words:
        "PVR INOX: cancelling, where the show allows it, is in the app before the show for a fee, and the convenience fee is kept. No swaps.",
    },
  },
  // United States.
  {
    id: "ticketmaster",
    name: "Ticketmaster",
    markets: ["us", "au"],
    kind: "live",
    route: "link_only",
    why: ticketLaws,
    api: "ticketmaster",
    link: "ticketmaster-link",
    delivery: "app",
    afterSale: {
      cancel: "no",
      change: "no",
      transfer: "varies",
      feeKept: true,
      where: "app",
      words:
        "Ticketmaster: no refunds unless the event is cancelled or the organiser allows it. Many events let you transfer the tickets in the app.",
    },
  },
  {
    id: "fandango",
    name: "Fandango",
    markets: ["us"],
    kind: "cinema",
    route: "recipe",
    link: "fandango-link",
    delivery: "qr",
    afterSale: {
      cancel: "yes",
      change: "yes",
      transfer: "no",
      feeKept: true,
      where: "site",
      words:
        "Fandango: refund or exchange in your account before the showtime, by the theater's own cutoff; the convenience fee may be kept.",
    },
  },
  {
    id: "amc",
    name: "AMC Theatres",
    markets: ["us"],
    kind: "cinema",
    route: "human_only",
    // Its site answered our honest browser with a bot-check block on 2026-11-14 (TKX8). The recipe
    // stays proved on its replica and comes back the day the site serves the browser.
    why: "AMC Theatres blocks automated browsers, so I can't book there for you. Here's the page to finish it in one tap.",
    link: "amc-link",
    delivery: "qr",
    afterSale: {
      cancel: "yes",
      change: "no",
      transfer: "no",
      cutoffMinutes: 0,
      feeKept: true,
      where: "site",
      words:
        "AMC: refundable in your order until the showtime, and the convenience fee is kept. To change, refund and book again.",
    },
  },
  {
    id: "eventbrite",
    name: "Eventbrite",
    markets: ["us", "au", "in"],
    kind: "live",
    route: "recipe",
    api: "eventbrite",
    link: "eventbrite-link",
    delivery: "email",
    afterSale: {
      cancel: "varies",
      change: "no",
      transfer: "varies",
      feeKept: true,
      where: "site",
      words:
        "Eventbrite: refunds and name changes are up to the organiser, and the event page says which.",
    },
  },
  {
    id: "seatgeek",
    name: "SeatGeek",
    markets: ["us"],
    kind: "live",
    route: "link_only",
    why: ticketLaws,
    api: "seatgeek",
    link: "seatgeek-link",
    delivery: "app",
    afterSale: {
      cancel: "no",
      change: "no",
      transfer: "varies",
      feeKept: true,
      where: "app",
      words:
        "SeatGeek: all sales are final unless you add its paid refund option. Most events let you transfer the tickets in the app.",
    },
  },
  {
    id: "stubhub",
    name: "StubHub",
    markets: ["us"],
    kind: "live",
    route: "link_only",
    why: ticketLaws,
    link: "stubhub-link",
    delivery: "app",
    afterSale: {
      cancel: "no",
      change: "no",
      transfer: "varies",
      feeKept: true,
      where: "site",
      words:
        "StubHub: resale tickets, sales are final; the event is covered if it is cancelled.",
    },
  },
  {
    id: "axs",
    name: "AXS",
    markets: ["us", "au"],
    kind: "live",
    route: "link_only",
    why: ticketLaws,
    link: "axs-link",
    delivery: "app",
    afterSale: {
      cancel: "no",
      change: "no",
      transfer: "varies",
      feeKept: true,
      where: "app",
      words:
        "AXS: no refunds unless the event is cancelled; transfer in the app where the event allows.",
    },
  },
  {
    id: "cinemark",
    name: "Cinemark",
    markets: ["us"],
    kind: "cinema",
    route: "human_only",
    // Its site answered our honest browser with a bot-check block on 2026-11-14 (TKX8). The recipe
    // stays proved on its replica and comes back the day the site serves the browser.
    why: "Cinemark blocks automated browsers, so I can't book there for you. Here's the page to finish it in one tap.",
    link: "cinemark-link",
    delivery: "qr",
    afterSale: {
      cancel: "yes",
      change: "no",
      transfer: "no",
      feeKept: true,
      where: "site",
      words:
        "Cinemark: refund through its online request before the showtime; the convenience fee may be kept.",
    },
  },
  {
    id: "regal",
    name: "Regal",
    markets: ["us"],
    kind: "cinema",
    route: "human_only",
    // Its site answered our honest browser with a bot-check block on 2026-11-14 (TKX8). The recipe
    // stays proved on its replica and comes back the day the site serves the browser.
    why: "Regal blocks automated browsers, so I can't book there for you. Here's the page to finish it in one tap.",
    link: "regal-link",
    delivery: "qr",
    afterSale: {
      cancel: "varies",
      change: "no",
      transfer: "no",
      feeKept: true,
      where: "site",
      words: "Regal: refunds before the showtime where the theater allows.",
    },
  },
  // Australia.
  {
    id: "ticketek",
    name: "Ticketek",
    markets: ["au"],
    kind: "live",
    route: "recipe",
    api: "ticketek",
    link: "ticketek-link",
    delivery: "app",
    afterSale: {
      cancel: "no",
      change: "no",
      transfer: "varies",
      feeKept: true,
      where: "site",
      words:
        "Ticketek: no refunds for change of mind unless you add its paid Refundable Tickets; refunds only if the event is cancelled or moved.",
    },
  },
  {
    id: "moshtix",
    name: "Moshtix",
    markets: ["au"],
    kind: "live",
    route: "recipe",
    link: "moshtix-link",
    delivery: "email",
    afterSale: {
      cancel: "no",
      change: "no",
      transfer: "varies",
      feeKept: true,
      where: "support",
      words:
        "Moshtix: no refunds by default, only if the event is cancelled or moved; fees usually kept.",
    },
  },
  {
    id: "oztix",
    name: "Oztix",
    markets: ["au"],
    kind: "live",
    route: "recipe",
    link: "oztix-link",
    delivery: "email",
    afterSale: {
      cancel: "no",
      change: "no",
      transfer: "varies",
      feeKept: true,
      where: "support",
      words:
        "Oztix: refunds are the organiser's call, usually only if the event is cancelled; some events allow resale through Tixel.",
    },
  },
  {
    id: "event-cinemas",
    name: "Event Cinemas",
    markets: ["au"],
    kind: "cinema",
    route: "human_only",
    // Its site answered our honest browser with a bot-check block on 2026-11-14 (TKX8). The recipe
    // stays proved on its replica and comes back the day the site serves the browser.
    why: "Event Cinemas blocks automated browsers, so I can't book there for you. Here's the page to finish it in one tap.",
    link: "event-cinemas-link",
    delivery: "qr",
    afterSale: {
      cancel: "varies",
      change: "varies",
      transfer: "no",
      feeKept: true,
      where: "support",
      words:
        "Event Cinemas: no change-of-mind refunds by policy; ask before the session and they may exchange.",
    },
  },
  {
    id: "hoyts",
    name: "HOYTS",
    markets: ["au"],
    kind: "cinema",
    route: "human_only",
    // Its site answered our honest browser with a bot-check block on 2026-11-14 (TKX8). The recipe
    // stays proved on its replica and comes back the day the site serves the browser.
    why: "HOYTS blocks automated browsers, so I can't book there for you. Here's the page to finish it in one tap.",
    link: "hoyts-link",
    delivery: "qr",
    afterSale: {
      cancel: "yes",
      change: "yes",
      transfer: "no",
      cutoffMinutes: 30,
      feeKept: true,
      where: "site",
      words:
        "HOYTS: refund or swap session yourself up to 30 minutes before; the booking fee is kept.",
    },
  },
  {
    id: "village-cinemas",
    name: "Village Cinemas",
    markets: ["au"],
    kind: "cinema",
    route: "human_only",
    // Its site answered our honest browser with a bot-check block on 2026-11-14 (TKX8). The recipe
    // stays proved on its replica and comes back the day the site serves the browser.
    why: "Village Cinemas blocks automated browsers, so I can't book there for you. Here's the page to finish it in one tap.",
    link: "village-cinemas-link",
    delivery: "qr",
    afterSale: {
      cancel: "varies",
      change: "no",
      transfer: "no",
      feeKept: true,
      where: "support",
      words:
        "Village Cinemas: no change-of-mind refunds by default; ask the cinema before the session.",
    },
  },
];

export function sellerById(id: string) {
  return ticketSellers.find((seller) => seller.id === id);
}

/** A market's sellers, cinemas or live events, in the order people use them most (TKX1). */
export function sellersFor(market: SellerMarket, kind?: "cinema" | "live") {
  return ticketSellers.filter(
    (seller) =>
      seller.markets.includes(market) &&
      (kind === undefined || seller.kind === kind || seller.kind === "both")
  );
}

/**
 * Whether the browser may buy on this seller's site for them, or the seller is handed to them with
 * its link, and why (TKX3, TKX8). Only a `recipe` seller is driven at all.
 */
export function browserMay(
  seller: TicketSeller
): { readonly may: true } | { readonly may: false; readonly why: string } {
  return seller.route === "recipe"
    ? { may: true }
    : { may: false, why: seller.why ?? "I can't buy on this site for you." };
}

/** What the person is told before the yes: what they can do afterwards, and how. */
export function afterSaleLines(seller: TicketSeller): readonly string[] {
  const { afterSale } = seller;
  const lines = [afterSale.words];
  const none = [
    afterSale.cancel === "no" ? "cancel" : undefined,
    afterSale.change === "no" ? "change" : undefined,
    afterSale.transfer === "no" ? "transfer" : undefined,
  ].filter((word) => word !== undefined);
  if (none.length === 3) {
    lines.push(
      "Once bought, these can't be cancelled, changed or transferred."
    );
  } else if (afterSale.cancel === "no") {
    lines.push("Once bought, no refund for a change of plans.");
  }
  return lines;
}
