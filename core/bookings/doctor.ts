/**
 * What each booking route still needs before it books for real (decision BKR11): per partner, the
 * agreement, the keys by name, and what its interface can do; per site, the switches the
 * founders hold. `pnpm bookings:doctor` prints it from which key names are set, never their
 * values. Pure.
 */
import { siteProfiles } from "./sites/profiles";

export interface PartnerNeeds {
  readonly adapterId: string;
  readonly partner: string;
  /** What has to be signed, and with whom. */
  readonly agreement: string;
  /** Where to ask. */
  readonly contact: string;
  readonly keys: readonly string[];
  /** What its interface does once on. */
  readonly does: string;
  /** A limit worth knowing before signing. */
  readonly limits?: string | undefined;
  /**
   * What is not built here yet, whatever is signed or set: the route is never ready until it is
   * (cold audit 23).
   */
  readonly notBuilt?: string | undefined;
}

export const partnerNeeds: readonly PartnerNeeds[] = [
  {
    adapterId: "opentable-api",
    partner: "OpenTable",
    agreement:
      "OpenTable API partner agreement, then OpenTable's QA sign-off of the integration",
    contact:
      "OpenTable partner portal (opentable.com/restaurant-solutions/api-partners)",
    keys: ["OPENTABLE_CLIENT_ID", "OPENTABLE_CLIENT_SECRET"],
    does: "availability, slot lock, book, read back, move, cancel",
    limits:
      "No idempotency key: a lost answer is read back by its number, never sent again",
  },
  {
    adapterId: "reserve-with-google",
    partner: "Reserve with Google (a booking provider's server)",
    agreement:
      "An agreement with a booking provider on Google's Actions Center to call its Booking Server v3; Google itself offers no booking interface to assistants",
    contact:
      "The provider's partnerships team (each restaurant's booking system on Reserve with Google)",
    keys: [
      "BOOKING_SERVER_URL",
      "BOOKING_SERVER_USER",
      "BOOKING_SERVER_PASSWORD",
    ],
    does: "availability, book (idempotent), status, move, cancel",
  },
  {
    adapterId: "resy-api",
    partner: "Resy",
    agreement:
      "A Resy partner agreement (Global Restaurant Network demand partner)",
    contact: "api@resy.com, resy.com/join/integrations",
    keys: ["RESY_API_KEY", "RESY_AUTH_TOKEN"],
    does: "availability, book (read back before it counts), cancel; a change books the new time, then cancels the old",
    limits:
      "Never with a key read off Resy's site (decision 14); the browser stays off resy.com",
  },
  {
    adapterId: "sevenrooms-api",
    partner: "SevenRooms",
    agreement:
      "A SevenRooms integration partner agreement; its reference opens only then",
    contact: "SevenRooms partnerships form",
    keys: ["SEVENROOMS_CLIENT_ID", "SEVENROOMS_CLIENT_SECRET"],
    does: "availability, book, read back, move, cancel",
    limits: "Paths confirmed at onboarding, from its gated reference",
  },
  {
    adapterId: "tock-api",
    partner: "Tock",
    agreement:
      "Tock Premium partner access, for its reservation webhook once that route is built (R2X10)",
    contact: "A Tock dashboard account owner requests the key",
    keys: ["TOCK_WEBHOOK_SECRET"],
    does: "a link to Tock's page; its webhook reading is not built yet (R2X10)",
    notBuilt:
      "the route that reads Tock's webhook (R2X10); nothing reads TOCK_WEBHOOK_SECRET yet",
    limits: "Tock's interface cannot book, change or cancel",
  },
  {
    adapterId: "thefork-api",
    partner: "TheFork",
    agreement: "TheFork partner API licence (B2B API)",
    contact: "TheFork integrations team (docs.thefork.io)",
    keys: ["THEFORK_CLIENT_ID", "THEFORK_CLIENT_SECRET"],
    does: "time slots, book, read back, move, cancel; a card guarantee is asked about first",
  },
  // The travel partners, which write the same record (BT item 8, R2X3).
  {
    adapterId: "duffel-orders",
    partner: "Duffel",
    agreement:
      "A Duffel account; it is not offered to the founders' Indian entity (wanted-features row 925)",
    contact: "duffel.com sign-up, then a duffel_test_ token for its test mode",
    keys: ["DUFFEL_API_TOKEN"],
    does: "search, hold, pay a hold, change, cancel, each read back from the order",
    limits:
      "A live token is refused until the live switch in config/settings.ts is on",
  },
  {
    adapterId: "amadeus",
    partner: "Amadeus",
    agreement:
      "An Amadeus Enterprise sales contract; Self-Service and its test host closed on 2026-07-17",
    contact: "Amadeus for Developers, Enterprise sales",
    keys: ["AMADEUS_CLIENT_ID", "AMADEUS_CLIENT_SECRET"],
    does: "search, reserve, cancel",
    limits:
      "It cannot pay a hold or change a flight: ticketing needs a consolidator",
  },
  {
    adapterId: "expedia-rapid",
    partner: "Expedia Rapid",
    agreement: "An Expedia Group partner account and its site review",
    contact: "Expedia Group Rapid partner onboarding",
    keys: ["EXPEDIA_RAPID_API_KEY", "EXPEDIA_RAPID_SHARED_SECRET"],
    does: "search, book, change, cancel",
    limits:
      "Its affiliate collect model makes us the merchant: counsel first (BK4); no Customer-Ip header yet",
  },
  {
    adapterId: "booking-demand",
    partner: "Booking.com",
    agreement: "A Booking.com Managed Affiliate Partner account",
    contact: "Booking.com affiliate partner programme",
    keys: ["BOOKING_DEMAND_API_KEY", "BOOKING_DEMAND_AFFILIATE_ID"],
    does: "search, book paid at the hotel, change dates, cancel",
    limits:
      "Its privacy statement says it may train on personal data: a counsel item",
  },
];

export interface DoctorLine {
  readonly name: string;
  readonly ready: boolean;
  readonly missing: readonly string[];
}

/** Each partner and each site, and what it still needs, from the key names that are set. */
export function bookingDoctor(
  setKeys: ReadonlySet<string>,
  sites: {
    /** Sites the domain table lets the browser book on (`allow`). */
    readonly allowed: ReadonlySet<string>;
    readonly realSiteBrowsing: boolean;
  }
): readonly DoctorLine[] {
  const partners = partnerNeeds.map((needs) => {
    const keys = needs.keys.filter((key) => !setKeys.has(key));
    const missing = [
      ...(keys.length === 0
        ? []
        : [`signed: ${needs.agreement}`, ...keys.map((key) => `key: ${key}`)]),
      ...(needs.notBuilt === undefined ? [] : [`not built: ${needs.notBuilt}`]),
    ];
    return {
      name: `${needs.partner} (${needs.adapterId})`,
      ready: missing.length === 0,
      missing,
    };
  });
  const browsing = siteProfiles.map((profile) => {
    const missing: string[] = [];
    // Every one of its sites, so a country's own address is never a way round a row.
    const held = profile.sites.filter((site) => !sites.allowed.has(site));
    if (held.length > 0) {
      missing.push(
        `domain table: ${held.join(", ")} set to allow (an operator's change)`
      );
    }
    if (!sites.realSiteBrowsing)
      missing.push("features.realSiteBrowsing on, at internal");
    missing.push(
      "the real-site rule lifted for the final confirm (RV1), with a sign-off for the market"
    );
    if (profile.id === "resy")
      missing.push("Resy's terms forbid automated access (decision 14)");
    return {
      name: `${profile.name} site (${profile.id})`,
      ready: false,
      missing,
    };
  });
  return [...partners, ...browsing];
}
