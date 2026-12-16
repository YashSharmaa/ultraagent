/**
 * Every main table-booking platform in the US, Australia and India, and every route we have to
 * each (round 2b, builder RS, decisions RSV1 to RSV9), and what the doctor names as missing for each. Best route first, as the research ranks
 * them (partner interfaces about 85% success, browser agents 55 to 70%, voice 31 to 51%): a
 * partner API or MCP server, then the person's own account through the browser with a recipe,
 * then a link that opens the right page on their phone. Pure data and two pure readers.
 *
 * Rows BK owns (round 2's booking builder) are listed so a market's coverage reads whole; their
 * routes are BK's to build and to describe.
 */

/** ISO 3166 alpha-2. */
type Country = "US" | "AU" | "IN";

export type RouteKind = "partner_api" | "mcp" | "site" | "link";

export type RouteState =
  /** Built and tested on a fake or a replica; off until the founders do what `needs` says. */
  | "built_off"
  /** Built and in a chain today: a link, which sends nothing. */
  | "built_on"
  /** The provider offers no such route to us. */
  | "not_offered"
  /** Another builder's, listed for completeness. */
  | "other_builder";

export interface ProviderRoute {
  readonly kind: RouteKind;
  readonly state: RouteState;
  /** The adapter or site-profile id, where one exists. */
  readonly id?: string | undefined;
  /** How it is signed in: our partner key, the person's own sign-in, or none. */
  readonly auth?: string | undefined;
  /** Where it can be tried with nothing real: a vendor sandbox, or our fake or replica. */
  readonly sandbox?: string | undefined;
  /** Environment variables it needs, by name only. */
  readonly env?: readonly string[] | undefined;
  /** What the founders must do to switch it on, each one short. */
  readonly needs?: readonly string[] | undefined;
}

export interface ProviderRow {
  readonly id: string;
  readonly name: string;
  readonly countries: readonly Country[];
  readonly vertical: "reservations";
  readonly owner: "RS" | "BK";
  readonly routes: readonly ProviderRoute[];
  /** What happens to a booking after it is made, where the provider allows it. */
  readonly followUps: {
    readonly change:
      | "in_place"
      | "rebook_then_cancel"
      | "in_their_app"
      | "unknown";
    readonly cancel: "here" | "in_their_app" | "unknown";
  };
  /** For counsel: whether its terms allow automated use of a person's own account. */
  readonly terms: string;
  /** What we read on the real site, one read, stopping well before any confirm. */
  readonly realSite: string;
  readonly status: "live_link" | "built_off" | "closed" | "other_builder";
}

const rsChecked = "2026-11-14";

export const reservationProviders: readonly ProviderRow[] = [
  // United States
  {
    id: "yelp",
    name: "Yelp Reservations (Yelp Guest Manager)",
    countries: ["US"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "partner_api",
        state: "built_off",
        id: "yelp-reservations",
        auth: "our partner API key (Bearer)",
        sandbox:
          "Yelp issues test businesses in production; ours is a fake of its documented API",
        env: ["YELP_API_KEY"],
        needs: [
          "apply through Yelp Fusion VIP and sign Yelp's Reservations partner agreement",
          "add YELP_API_KEY",
        ],
      },
      {
        kind: "site",
        state: "built_off",
        id: "yelp",
        auth: "the person's own Yelp session, or as a guest",
        sandbox: "made-up replica with faults",
        needs: ["counsel: Yelp's terms bar automated access (see terms)"],
      },
      { kind: "link", state: "built_on", id: "yelp-link", auth: "none" },
    ],
    followUps: { change: "rebook_then_cancel", cancel: "here" },
    terms:
      "Yelp's Terms of Service, section 7.2(10) (terms.yelp.com, version dated 2020-01-01, read 2026-11-14), forbid any robot or other automated means to access the service, and 4.4 forbids using a consumer account for anyone else; the API is the sanctioned route. The site route stays off unless counsel says otherwise.",
    realSite: `${rsChecked}: yelp.com answered 403 to one plain read, so the step before confirm was not reached; the site route stays replica-proved and off.`,
    status: "built_off",
  },
  {
    id: "toast",
    name: "Toast Tables (through Toast Local)",
    countries: ["US"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "partner_api",
        state: "not_offered",
        auth: "Toast has no reservation API",
      },
      {
        kind: "site",
        state: "built_off",
        id: "toast-local",
        auth: "the person's own Toast account, signed in by them",
        sandbox: "made-up replica with faults",
        needs: ["counsel: read Toast's guest terms on automated use"],
      },
      { kind: "link", state: "built_on", id: "toast-link", auth: "none" },
    ],
    followUps: { change: "in_place", cancel: "here" },
    terms:
      "Toast's developer docs say it has no reservation API. Its guest terms were not readable from here (403); counsel to read them before the site route runs.",
    realSite: `${rsChecked}: toast.app answered 403 to one plain read; not reached.`,
    status: "built_off",
  },
  {
    id: "doordash",
    name: "DoorDash Reservations (SevenRooms inventory)",
    countries: ["US", "AU"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "partner_api",
        state: "other_builder",
        auth: "SevenRooms partner API, BK's adapter",
        needs: [
          "BK's SevenRooms partner agreement covers the same restaurants",
        ],
      },
      {
        kind: "site",
        state: "built_off",
        id: "doordash",
        auth: "the person's own DoorDash account, signed in by them",
        sandbox: "made-up replica with faults",
        needs: ["counsel: DoorDash's terms on automated use"],
      },
      { kind: "link", state: "built_on", id: "doordash-link", auth: "none" },
    ],
    followUps: { change: "in_place", cancel: "here" },
    terms:
      "DoorDash's consumer terms were not readable from here (403). The sanctioned route to the same tables is SevenRooms' partner API (BK).",
    realSite: `${rsChecked}: doordash.com answered 403 to one plain read; not reached.`,
    status: "built_off",
  },
  {
    id: "uber-eats-dine-out",
    name: "Uber Eats Dine Out (OpenTable inventory)",
    countries: ["US", "AU"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "partner_api",
        state: "other_builder",
        auth: "OpenTable's partner API, BK's adapter: Dine Out bookings flow into OpenTable",
      },
      {
        kind: "site",
        state: "other_builder",
        id: "opentable",
        auth: "BK's OpenTable recipe",
      },
      {
        kind: "link",
        state: "not_offered",
        auth: "no documented web address for Dine Out; the Uber ride after a booking is uber-link",
      },
    ],
    followUps: { change: "in_place", cancel: "here" },
    terms:
      "Same restaurants and bookings as OpenTable; OpenTable's routes apply.",
    realSite: `${rsChecked}: covered by OpenTable's routes, not read separately.`,
    status: "other_builder",
  },
  // Australia
  {
    id: "nowbookit",
    name: "NowBookIt",
    countries: ["AU"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "partner_api",
        state: "built_off",
        id: "nowbookit",
        auth: "our integration API key (Bearer)",
        sandbox:
          "NowBookIt's own UAT host (NOWBOOKIT_UAT=1), and our fake of its documented API",
        env: ["NOWBOOKIT_API_KEY"],
        needs: [
          "join NowBookIt's integration programme (platform.integrations@nowbookit.com)",
          "add NOWBOOKIT_API_KEY, first for UAT",
        ],
      },
      {
        kind: "site",
        state: "built_off",
        id: "nowbookit",
        auth: "as a guest on the venue's booking page",
        sandbox: "made-up replica with faults",
        needs: [
          "counsel: NowBookIt's terms page was not found from here (404)",
        ],
      },
      { kind: "link", state: "built_on", id: "nowbookit-link", auth: "none" },
    ],
    followUps: { change: "in_place", cancel: "here" },
    terms:
      "The API is the sanctioned route. A paid booking is never taken through it (501) and is the venue's own page.",
    realSite: `${rsChecked}: bookings.nowbookit.com answered 200 ("Book a table") with its form drawn by script after a venue is chosen; no venue was opened, so the step before confirm was not reached.`,
    status: "built_off",
  },
  {
    id: "resdiary",
    name: "ResDiary (and Dish Cult, its diner site)",
    countries: ["AU"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "partner_api",
        state: "not_offered",
        auth: "its Consumer API is behind a paid developer hub with no public reference",
        needs: [
          "request ResDiary Consumer API access (listed at 150 GBP a month), then RS builds it",
        ],
      },
      {
        kind: "site",
        state: "built_off",
        id: "resdiary",
        auth: "as a guest on the venue's ResDiary or Dish Cult page",
        sandbox: "made-up replica with faults",
        needs: ["counsel: Dish Cult's terms on automated use"],
      },
      { kind: "link", state: "built_on", id: "dishcult-link", auth: "none" },
    ],
    followUps: { change: "in_place", cancel: "here" },
    terms: "Dish Cult's terms at dishcult.com/terms, to be read by counsel.",
    realSite: `${rsChecked}: booking.resdiary.com sends people to dishcult.com, which answered 200 with times listed; no venue was opened.`,
    status: "built_off",
  },
  {
    id: "quandoo",
    name: "Quandoo",
    countries: ["AU"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      { kind: "partner_api", state: "not_offered", auth: "closed" },
      { kind: "site", state: "not_offered", auth: "closed" },
      { kind: "link", state: "not_offered", auth: "closed" },
    ],
    followUps: { change: "unknown", cancel: "unknown" },
    terms: "Not applicable: the platform has closed.",
    realSite: `${rsChecked}: quandoo.com.au redirects to a notice that Quandoo has completed its closure and is no longer available.`,
    status: "closed",
  },
  {
    id: "thefork-au",
    name: "TheFork in Australia",
    countries: ["AU"],
    vertical: "reservations",
    owner: "BK",
    routes: [
      {
        kind: "link",
        state: "not_offered",
        auth: "left Australia on 31 March 2024",
      },
    ],
    followUps: { change: "unknown", cancel: "unknown" },
    terms: "Not applicable in Australia.",
    realSite: `${rsChecked}: thefork.com.au redirects to thefork.com. Request RS-5 takes AU off BK's TheFork profile.`,
    status: "closed",
  },
  // India
  {
    id: "district",
    name: "District by Zomato",
    countries: ["IN"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "partner_api",
        state: "not_offered",
        auth: "no public or partner booking API found",
      },
      {
        kind: "site",
        state: "built_off",
        id: "district",
        auth: "the person's own District account, signed in by them with a one-time code",
        sandbox: "made-up replica with faults",
        needs: [
          "India's market allows official rails only for account automation: the site route runs only as the person's own hand-back",
          "counsel: District's terms on automated use",
        ],
      },
      { kind: "link", state: "built_on", id: "district-link", auth: "none" },
    ],
    followUps: { change: "rebook_then_cancel", cancel: "here" },
    terms:
      "District's policy: no change to a booking with a fee; cancel 24 hours ahead for a refund. Its terms page is drawn by script and was not read; counsel to read it.",
    realSite: `${rsChecked}: district.in/dining answered with its own search address (/search?tab=dining); booking needs a phone sign-in with a one-time code, so the step before confirm was not reached.`,
    status: "built_off",
  },
  {
    id: "swiggy-dineout",
    name: "Swiggy Dineout",
    countries: ["IN"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "mcp",
        state: "built_off",
        id: "swiggy-dineout",
        auth: "the person's own Swiggy sign-in, OAuth 2.1 with PKCE and dynamic client registration",
        sandbox:
          "Swiggy grants staging access first; ours is a fake of its documented tools",
        // The same Swiggy client and connector as food delivery's Swiggy route (FD-2).
        env: ["SWIGGY_MCP_CLIENT_ID"],
        needs: [
          "apply at mcp.swiggy.com/builders for production access, with a demo video",
          "register our HTTPS redirect address with Swiggy",
          "wire the connector that holds each person's Swiggy token (request RS-3)",
        ],
      },
      {
        kind: "site",
        state: "other_builder",
        id: "swiggy-dineout",
        auth: "BK's recipe",
      },
      { kind: "link", state: "built_on", id: "swiggy-dineout", auth: "none" },
    ],
    followUps: { change: "in_their_app", cancel: "in_their_app" },
    terms:
      "Swiggy opens its MCP servers to outside builders under its builder guidelines; a paid deal goes through UPI, which is the payments builder's rail.",
    realSite: `${rsChecked}: swiggy.com/dineout answered 202 to one plain read; the MCP server was not called.`,
    status: "built_off",
  },
  {
    id: "magicpin",
    name: "magicpin",
    countries: ["IN"],
    vertical: "reservations",
    owner: "RS",
    routes: [
      {
        kind: "partner_api",
        state: "not_offered",
        auth: "no public booking API found",
      },
      {
        kind: "site",
        state: "built_off",
        id: "magicpin",
        auth: "the person's own magicpin account, signed in by them",
        sandbox: "made-up replica with faults",
        needs: [
          "India's market allows official rails only for account automation: hand-back only",
          "counsel: magicpin's terms on automated use",
        ],
      },
      { kind: "link", state: "built_on", id: "magicpin-link", auth: "none" },
    ],
    followUps: { change: "unknown", cancel: "unknown" },
    terms: "magicpin's terms were not read from here; counsel to read them.",
    realSite: `${rsChecked}: magicpin.in answered 200; its booking form is in the app and on Google, so the step before confirm was not reached.`,
    status: "built_off",
  },
  // BK's, listed so each market reads whole.
  ...(
    [
      ["opentable", "OpenTable", ["US", "AU"]],
      ["resy", "Resy", ["US", "AU"]],
      ["sevenrooms", "SevenRooms", ["US", "AU"]],
      ["tock", "Tock", ["US"]],
      ["reserve-with-google", "Reserve with Google", ["US", "AU", "IN"]],
      ["zomato", "Zomato", ["IN"]],
      ["eazydiner", "EazyDiner", ["IN"]],
    ] as const
  ).map(([id, name, countries]): ProviderRow => ({
    id,
    name,
    countries,
    vertical: "reservations",
    owner: "BK",
    routes: [{ kind: "partner_api", state: "other_builder", auth: "BK's" }],
    followUps: { change: "unknown", cancel: "unknown" },
    terms: "BK's matrix.",
    realSite: "BK's matrix.",
    status: "other_builder",
  })),
];

/** A doctor's line for one provider: what is still missing before each route can run. */
export interface CoverageGap {
  readonly provider: string;
  readonly route: RouteKind;
  readonly missing: readonly string[];
}

/**
 * What is missing for each of our providers' routes that are built and off, given which
 * variables are set (names only; a value is never read here).
 */
export function reservationCoverageGaps(
  setVariables: ReadonlySet<string>
): readonly CoverageGap[] {
  return reservationProviders.flatMap((row) =>
    row.owner !== "RS"
      ? []
      : row.routes.flatMap((route): CoverageGap[] => {
          if (route.state !== "built_off") return [];
          const unset = (route.env ?? [])
            .filter((name) => !setVariables.has(name))
            .map((name) => `${name} is not set`);
          const keyed = (route.env ?? []).length > 0 && unset.length === 0;
          // Once its key is set, the agreement it needed is taken as done; the rest still stand.
          const needs = (route.needs ?? []).filter(
            (need) => !(keyed && /agreement|programme|add [A-Z_]+/u.test(need))
          );
          const missing = [
            ...unset,
            ...needs.filter((need) => !/^add [A-Z_]+/u.test(need)),
          ];
          return missing.length === 0
            ? []
            : [{ provider: row.id, route: route.kind, missing }];
        })
  );
}

/** The providers that serve a market, ours and BK's, best route first. */
export function providersFor(country: Country) {
  return reservationProviders.filter(
    (row) => row.countries.includes(country) && row.status !== "closed"
  );
}
