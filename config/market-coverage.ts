/**
 * Round 2b's part of the control plane (market coverage, decisions MKI1, MKI5, MKI6 and MKI8): each
 * launch market's chains for the new verticals, round 2b's processors on the mandate chain, and
 * the domain-table rows for the platforms whose recipes wait on counsel. Only
 * `config/control-plane.ts` imports this, as it does `config/markets.ts` and `config/tools.ts`, so
 * the control plane stays the one place that decides what runs where; it lives beside it only so
 * that file stays readable (`tests/compliance/markets.test.ts` holds it under 60,000 characters).
 */
import type { ControlPlaneInput } from "@core/control-plane/types";
import { afterSale } from "./settings";

type MarketInput = ControlPlaneInput["markets"][string];

/** The follow-up adapters a market has switched on in `config/settings.ts`, in chain order (PU-2). */
function afterSaleOn(
  market: keyof typeof afterSale.on,
  ids: readonly string[]
): string[] {
  const on: readonly string[] = afterSale.on[market];
  return ids.filter((id) => on.includes(id));
}

/** Each courier's own API, then AfterShip, then the courier's own page (PUX2, PUX15). */
const parcelOrder = [
  "usps-tracking",
  "ups-tracking",
  "fedex-tracking",
  "dhl-tracking",
  "aftership-tracking",
  "courier-link",
] as const;

/**
 * Round 2b's chains per market (decision MKI1): every main provider of the US, Australia and India,
 * best route first. A partner or API is off until its agreement and key, so with no keys each
 * chain answers with a link that sends nothing. A ride partner is listed only once the founders
 * add it (RD-2), and telephony stays empty until a number exists (TL-2).
 */
const marketChains = {
  us: {
    // BK's partners first, then Yelp's, then a link per platform, in the stack's order (RS-2).
    reservations: [
      "opentable-api",
      "sevenrooms-api",
      "resy-api",
      "reserve-with-google",
      "yelp-reservations",
      "opentable-link",
      "yelp-link",
      "doordash-link",
      "toast-link",
      // Tock's interface gives a link and reads back, after the links as in the stack's own chain.
      "tock-api",
      "google-maps-link",
    ],
    // Ticket sellers by use (TX-2, TKX1). Event tickets are found by API and bought by the person.
    tickets: [
      "ticketmaster",
      "seatgeek",
      "eventbrite",
      "ticketmaster-link",
      "fandango-link",
      "amc-link",
      "seatgeek-link",
      "stubhub-link",
      "eventbrite-link",
      "cinemark-link",
      "regal-link",
      "axs-link",
    ],
    rides: ["uber-link", "lyft-link"],
    food: ["doordash-food-link", "ubereats-food-link", "grubhub-food-link"],
    groceries: ["instacart-idp", "walmart-link", "amazon-fresh-link"],
    appointments: [
      "zocdoc",
      "square-appointments",
      "mindbody",
      "zocdoc-link",
      "fresha-link",
      "booksy-link",
      "vagaro-link",
      "mindbody-link",
      "square-appointments-link",
      "thumbtack-link",
      "taskrabbit-link",
      "angi-link",
      "reserve-with-google-link",
    ],
    parcels: afterSaleOn("us", parcelOrder),
    "store-orders": afterSaleOn("us", ["ebay-post-order"]),
  },
  au: {
    // TheFork left Australia on 2024-03-31 (RS-5), so neither of its adapters is listed here.
    reservations: [
      "opentable-api",
      "sevenrooms-api",
      "resy-api",
      "reserve-with-google",
      "nowbookit",
      "opentable-link",
      "nowbookit-link",
      "dishcult-link",
      "doordash-link",
      "tock-api",
      "google-maps-link",
    ],
    tickets: [
      "ticketek",
      "ticketmaster",
      "eventbrite",
      "ticketek-link",
      "ticketmaster-link",
      "moshtix-link",
      "oztix-link",
      "event-cinemas-link",
      "hoyts-link",
      "village-cinemas-link",
      "eventbrite-link",
      "axs-link",
    ],
    // Ola left Australia on 2024-04-12, so it is not offered here (RDE3).
    rides: ["uber-link", "didi-link", "13cabs-link"],
    // Menulog closed on 2025-11-26; a request for it is answered with Uber Eats (FDL6).
    food: ["ubereats-food-link", "doordash-food-link"],
    groceries: ["woolworths-link", "coles-link"],
    appointments: [
      "square-appointments",
      "mindbody",
      "hotdoc-link",
      "healthengine-link",
      "fresha-link",
      "vagaro-link",
      "mindbody-link",
      "square-appointments-link",
      "timely-link",
      "airtasker-link",
      "hipages-link",
      "reserve-with-google-link",
    ],
    parcels: afterSaleOn("au", [
      "dhl-tracking",
      "ups-tracking",
      "fedex-tracking",
      "aftership-tracking",
      "courier-link",
    ]),
    "store-orders": afterSaleOn("au", ["ebay-post-order"]),
  },
  in: {
    // Swiggy's Dineout MCP as the person first, then Google, then a link per platform (RS-2).
    reservations: [
      "swiggy-dineout",
      "reserve-with-google",
      "district-link",
      "magicpin-link",
      "google-maps-link",
    ],
    tickets: [
      "bookmyshow-link",
      "district-tickets-link",
      "pvr-inox-link",
      "eventbrite-link",
    ],
    rides: ["uber-link", "ola-link", "rapido-link", "namma-yatri-link"],
    food: ["swiggy-food", "zomato-food-link", "magicpin-food-link"],
    groceries: [
      "swiggy-instamart",
      "ondc",
      "blinkit-link",
      "zepto-link",
      "bigbasket-link",
      "swiggy-instamart-link",
    ],
    appointments: [
      "practo-link",
      "apollo247-link",
      "fresha-link",
      "urban-company-link",
      "reserve-with-google-link",
    ],
    parcels: afterSaleOn("in", [
      "dhl-tracking",
      "ups-tracking",
      "fedex-tracking",
      "aftership-tracking",
      "courier-link",
    ]),
  },
};

/**
 * Each new port starts empty in every stack, so nothing serves until a market lists it. The chains
 * of a person's own connections moved here too (field round 2), so `config/control-plane.ts` stays
 * under its cap: a call on one still goes only to the adapter of whoever issued its grant, and every
 * provider after Google is off unless the market turns its feature on (wave 4, B).
 */
export const coveragePorts = {
  connector: [
    "google-oauth",
    "microsoft-oauth",
    "slack-oauth",
    "notion-oauth",
    "hubspot-oauth",
    "attio-oauth",
    "affinity-key",
    "linkedin-oauth",
    "granola-key",
    // Field round 2 (B10, CDT2): Fathom and Fireflies by a key on our own page.
    "fathom-key",
    "fireflies-key",
    "linear-key",
    "github-key",
    "stripe-key",
    // B2B round (B2SF1): Salesforce, each org at its own address.
    "salesforce-oauth",
  ],
  // Google's files on drive.file, on the consent screen (WA2, AF1), then a Microsoft grant's
  // OneDrive or SharePoint behind Files.ReadWrite and `fileStores.microsoftFiles` (B6, GRF8; B5,
  // DFO6).
  files: ["google-drive", "microsoft-graph"],
  // Granola, Fathom and Fireflies by a key (WA5, CDT2), then Granola's MCP route, which no grant
  // reaches until the founders add its redirect URI (CDT5).
  "meeting-notes": ["granola", "fathom", "fireflies", "granola-mcp"],
  food: [],
  groceries: [],
  "ride-orders": [],
  appointments: [],
  parcels: [],
  "store-orders": [],
  // The files-and-media round's two vendors, each on a port of its own on every stack's chain,
  // declared global, so a regional market's data policy refuses them (MFI2). Reaction GIFs are off until GIPHY_API_KEY is
  // set and the founders have read GIPHY's terms (MCH6, MCH7); made sound and cleaned recordings
  // go to ElevenLabs, which keeps data in the US with no zero retention, so internal only (MNS1).
  gifs: ["giphy"],
  sound: ["elevenlabs-sound"],
  // The apps plan: a person's other apps through Composio's catalogue, off unless a market turns
  // `appCatalogue` on, which only the founders' `internal` does (CMB5, FD1).
  apps: ["composio"],
};

/**
 * Round 2b's processors under a mandate (PZ-1): PhonePe's and Paytm's UPI AutoPay, Cashfree's
 * Reserve Pay, Azupay's PayTo, Square and Adyen, each in its sandbox only until its live switch.
 */
export const coverageMandateRails = [
  "phonepe-mandates",
  "paytm-mandates",
  "cashfree-reserve-pay",
  "azupay-payto",
  "square-mandates",
  "adyen-mandates",
];

/**
 * Field round 2's switches, each off where a launch market opens (deny by default). The founders'
 * overlay turns a declared switch on at `internal` (FD1), so the teams and the two key connectors
 * reach them there, call digests too (AF2); Granola's MCP route is declared and kept off for them
 * (`notForTheOverlay`) until its redirect URI exists.
 * A market that never declares one has it off as well: a missing switch reads as off.
 */
export const coverageFeatures = {
  // Teams and shared brand kits (B9, TMK1); team consent was decided on 2026-11-15.
  teamsConnector: false,
  // Fathom and Fireflies by a key on our own page, read only, never the transcript (B10, CDT2).
  fathomConnector: false,
  firefliesConnector: false,
  // Granola's MCP route: no redirect URI yet, and its answer's shape is assumed (CDT5).
  granolaMcpConnector: false,
  // A call's digest in the team folder and a row on its tracker (CDT1). drive.file is on the
  // consent screen; the only blocker left is each member's Picker (AF1, AF2).
  callDigests: false,
  // The files-and-media round (MFI1), each off where a market opens and on for the founders at
  // `internal` (FD1). Every one but `officeExtras` rests on a US vendor with no zero retention,
  // which stays at internal this round. reactionGifs gates the GIF library's port alone (MCH6).
  reactionGifs: false,
  // A reaction GIF made in the code machine, with no vendor: the made path, which answers first
  // (PXG4, AF3).
  madeGifs: false,
  // A long recording as a timed transcript with speakers (MTH1).
  timedTranscripts: false,
  // A sheet's formula column, total row and shading, contact cards, a deck they send changed on
  // its text, and a Keynote, Pages or Numbers file read through its PDF preview (MOF1 to MOF6).
  officeExtras: false,
  // Narration as an MP3, made sound and instrumental music, and a cleaned recording (MNS1 to MNS4).
  narration: false,
  soundMaking: false,
  audioCleanup: false,
  // A slideshow video of their photos with a narration, labelled as made with AI (MMV3).
  videoMaking: false,
  // The content screen's second reading of a browser page (SRH25, SRH26): the decision layer's
  // three-part reading may let held words through (a page no part of which held alone, a lone short
  // label, or the rest once the guard's placed parts are cut), the session escalated after. Off, every
  // such hold is whole, as on v0.33.28. Off where a market opens, on for the founders and testers at
  // `internal` (FD1); a row turns it off (`pnpm ctl set markets.<id>.features.screenSecondReading
  // false`), no deploy.
  screenSecondReading: false,
  // People messaging (PX1): connect by name, message, send things and groups, between people on
  // the product. Off where a market opens, on for the founders at `internal` (FD1).
  peopleMessaging: false,
  // A pair whose two markets differ (India and Australia): counsel's reading first (PX11).
  peopleCrossMarket: false,
  // Gmail's push (GPU5): a new message in a connected inbox makes what waits on it look within
  // seconds, with polling kept beneath. Off where a market opens, on for the founders at
  // `internal` (FD1); a row turns it off (`pnpm ctl set markets.<id>.features.mailPush false`).
  mailPush: false,
  // The agent protocols (AGP2): a vetted MCP server's tools through Eve's catalog (HX87, P1). Off
  // where a market opens, as no server is vetted for its data policy to pass; on for the founders
  // and testers at `internal` (FD1). `config/mcp.ts` lists the servers.
  mcpConnections: false,
  // Our signed agent card, its key set and the two OAuth metadata documents (P2): public, and
  // about nobody, so every launch market's data policy passes and it is on there.
  agentDiscovery: true,
  // Our MCP server at `/mcp` and its sign-in (P3; AGP3, AGP4): a person's own MCP client hands us
  // an errand and reads how it is going. Off where a market opens, since it runs at `internal`
  // first and then for the closed beta (the design's build order); on for the founders and
  // testers at `internal` (FD1).
  mcpServer: false,
  // Dynamic Client Registration beside the client metadata documents (RFC 7591; agents round 2,
  // AGR-s1-6), for a client that registers instead, such as Gemini's: off where a market opens,
  // since it lets any program name itself, and on for the founders and testers at `internal`
  // first (FD1). A registered client still signs a person in only through `/account/signin` and
  // their yes from their own chat.
  mcpClientRegistration: false,
  // A2A (P4, P5; AGP2, AGP5, AGP6): another agent reaches a person only at a handle they turned on,
  // and its request becomes one message in their chat that does nothing by itself; our agent finds
  // and messages another agent only with their yes, every time. On in each launch market, whose data
  // policy passes for the `a2a` adapter (a card read with nothing of the person, and words they
  // said yes to sent to the domain they named), and through FD1 at `internal`. Each person's handle
  // stays off until they turn it on (AGP5).
  a2aInbound: true,
  a2aOutbound: true,
  // Errands with businesses through their own AI agents (agents round 2, s2; AGR-s2-5): quotes
  // from at least three, refunds, cancellations and orders chased, and a table asked of the
  // place's own agent first. Off where a market opens, since a turn there has no room for one more
  // tool under requirement 26 while deferred loading is off outside `internal` (AGR-s2-5); on for
  // the founders and testers at `internal` (FD1), where it waits in the catalog. Every message
  // still goes only with their yes, through `a2aOutbound` or `agentEmail`.
  businessAgents: false,
  // Bots on the chat channel as peers (agents round 2, s3, "P4b"; AGR-s3-1): a bot reaches a person
  // only at the handle they turned on, once they allowed it by username, rate limited, screened,
  // and never acting. Off where a market opens: the bot-to-bot switch on our own bot is a
  // founders' step at BotFather, the beta's spam limits are unmeasured, and a turn there has no
  // room for `agent-bots` (AGR-s2-5); on for the founders and testers at `internal` (FD1).
  telegramBotPeers: false,
  // Agent payments in test mode (P6; AGP8, AGP9). Each stands behind `paymentRails`, which stays
  // off everywhere, the founders too, until `pnpm ctl payment-rails on` with test keys (BK13), so
  // none of these moves money by itself. AP2's own page and export (AGB-p6-p7-2, AGB-p6-p7-3) use
  // no vendor, so every launch market's data policy passes and it is on there.
  ap2Mandates: true,
  // Stripe's shared payment tokens (AGB-p6-p7-4): off where a market opens, since Stripe's preview
  // terms are not signed (AGP10); on for the founders at `internal` (FD1), in test mode, and only
  // in a country its declaration names.
  agentCheckout: false,
  // x402 and A2A's x402 extension (AGB-p6-p7-5): plumbing only, off everywhere and for the founders
  // too (FD1's `notForTheOverlay`), until they give the product a wallet.
  x402Payments: false,
  // Web Bot Auth (P7; AGP12, AGB-p6-p7-6): our browser says it is our agent on every request, with
  // our own key and no vendor, so every launch market's data policy passes and it is on there.
  webBotAuth: true,
  // Their own records, every one in a window, counted by our code (OWN2): who they went quiet
  // with, who they meet and when they last wrote, on Gmail, Outlook (theirs, or held through the
  // connection they made) and either calendar, and their contacts and deals where connected. Reads
  // only, each through its account's own gated door. Here, not in `config/features.ts`, which is at
  // its cap (HKA1). Off where a market opens; on for the founders and testers at `internal` (FD1).
  ownRecords: false,
};

/** The development market's own: made-up workbooks, decks and contacts only (MOF6). */
const devCoverageFeatures = { officeExtras: true };

/** A market's own block with field round 2's switches beneath its own, where it lists any. */
function withCoverage(
  market: Partial<MarketInput> | undefined,
  chains: Partial<MarketInput>["overrides"]
): Partial<MarketInput> {
  const withChains = {
    ...market,
    overrides: { ...market?.overrides, ...chains },
  };
  if (market?.features === undefined) return withChains;
  return {
    ...withChains,
    features: { ...coverageFeatures, ...market.features },
  };
}

/** Each launch market with its own chains (MKI1); every other market keeps the stack's. */
export function withMarketChains<
  T extends Readonly<Record<string, Partial<MarketInput>>>,
>(specifics: T): T {
  const { us, au, in: india, dev } = specifics;
  const chained = {
    ...specifics,
    us: withCoverage(us, marketChains.us),
    au: withCoverage(au, marketChains.au),
    in: withCoverage(india, marketChains.in),
  };
  if (dev?.features === undefined) return chained;
  return {
    ...chained,
    dev: { ...dev, features: { ...dev.features, ...devCoverageFeatures } },
  };
}

/**
 * The sites whose own area listing a table search starts on, per market (C3): each lists places
 * for an area with their price for two. A browser job is told only those the domain table lets
 * the browser open (`tableListingsFor` in `core/browser/domains.ts`): Zomato's listing, which its
 * robots.txt bars (FD-7), and District's and magicpin's, held for counsel (RS-8), are links, and
 * the browser was told to start on Zomato's all the same. A market with none here reads each
 * place's own site or its Google Maps page, as the browser's instructions say.
 */
export const coverageTableListings = {
  in: ["eazydiner.com"],
};

/** The domain table's rows for round 2b's platforms (MKI6). */
export const coverageDomains = {
  // Round 2b (MKI6): the market platforms whose recipes wait on counsel's reading of their
  // terms on acting in a person's own account. The person gets the link until then.
  // Reservations (RS-8).
  ...Object.fromEntries(
    [
      "yelp.com",
      "toast.app",
      "toasttab.com",
      "doordash.com",
      "nowbookit.com",
      "resdiary.com",
      "dishcult.com",
      "district.in",
      // District's recipe also runs on its UAE address: a held platform is held at each (MKV5).
      "district.ae",
      "magicpin.in",
    ].map((site) => [site, "deep_link_only" as const])
  ),
  // eBay is held at ebay.com in the main table; its Australian address, where PU's recipe and
  // eBay's AU marketplace run, needs its own row (BK-7, MKV5).
  "ebay.com.au": "deep_link_only" as const,
  // Tickets (TX-4): link only where a seller walls our browser or the ticket laws apply, and
  // the cinemas that blocked an honest browser on 2026-11-14 are the person's own to use.
  "seatgeek.com": "deep_link_only" as const,
  "ticketmaster.com.au": "deep_link_only" as const,
  ...Object.fromEntries(
    [
      "bookmyshow.com",
      "amctheatres.com",
      "cinemark.com",
      "regmovies.com",
      "eventcinemas.com.au",
      "hoyts.com.au",
      "villagecinemas.com.au",
    ].map((site) => [site, "human_only" as const])
  ),
  // Food delivery (FD-7). zomato.com's robots.txt bars every agent but Google's.
  ...Object.fromEntries(
    ["ubereats.com", "grubhub.com", "zomato.com", "swiggy.com"].map((site) => [
      site,
      "deep_link_only" as const,
    ])
  ),
  // Groceries (GR-9): the stores' own grocery sites. Walmart's and Amazon's general stores are
  // left as they were, so shopping there works as before, and wait on counsel (MKI6).
  ...Object.fromEntries(
    [
      "instacart.com",
      "woolworths.com.au",
      "coles.com.au",
      "blinkit.com",
      "zeptonow.com",
      "zepto.com",
      "bigbasket.com",
    ].map((site) => [site, "deep_link_only" as const])
  ),
  // Appointments (AP-8). Square's hosts are left as they were: its shops check out there.
  ...Object.fromEntries(
    [
      "zocdoc.com",
      "hotdoc.com.au",
      "healthengine.com.au",
      "practo.com",
      "apollo247.com",
      "fresha.com",
      "booksy.com",
      "vagaro.com",
      "mindbodyonline.com",
      "gettimely.com",
      "urbancompany.com",
      "airtasker.com",
      "hipages.com.au",
      "thumbtack.com",
      "taskrabbit.com",
      "angi.com",
    ].map((site) => [site, "deep_link_only" as const])
  ),
  // Rides (RD-8): Uber's Agent Terms keep its web route off until Uber approves us, Lyft's
  // terms bar automated use, and 13cabs' recipe waits on counsel.
  ...Object.fromEntries(
    ["uber.com", "lyft.com", "13cabs.com.au"].map((site) => [
      site,
      "deep_link_only" as const,
    ])
  ),
};
