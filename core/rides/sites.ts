/**
 * Rides through the person's own account or a guest booking page, by our browser agent (round 2b,
 * builder RD, decision RDE10): the route for a provider with no partner API open to us. Each site
 * has recipes in the format `core/browser/recipes` replays with no model in the loop, the anchors
 * the read-only real-site check looks for, and the words its pages use for the ride's stage, so a
 * status is read off the page without a model.
 *
 * The final press of a request and of a cancel is a commit: the replay stops before it, the
 * person says yes to the fare (or the fee) the page shows, and only then is it pressed. A login,
 * a one-time code or a bot check is the person's to pass, never ours.
 *
 * Labels marked `seen` were read off the real page on 2026-11-14 by `scripts/ride-sites-check.ts`
 * (accessibility tree, nothing pressed). The rest sit behind a sign-in or a booking and are taken
 * from the replica; the first real run records the site's own words over them (REC2).
 */
import type { Money } from "../ports/booking/offers";
import type { RideStage } from "../ports/booking/rides";
import type { Recipe, RecipeSlot } from "../browser/recipes/recipe";

/** A page on a site, from its host: the host is data, never a literal address in core code. */
function pageAt(host: string, path = "/") {
  return `https://${host}${path}`;
}

export type RideFlow = "request_ride" | "cancel_ride";

export interface RideSiteAnchor {
  readonly role: string;
  readonly name: RegExp;
}

export interface RideSite {
  /** The provider, as the provider list names it. */
  readonly provider: string;
  readonly name: string;
  /** The registrable site, as `siteOf` gives it. */
  readonly site: string;
  readonly countries: readonly string[];
  /** A guest booking page anyone may use, or the person's own signed-in account. */
  readonly account: "guest" | "own";
  readonly locale: string;
  readonly recipes: Readonly<Record<RideFlow, Recipe>>;
  /** What the read-only check looks for on the request recipe's start page. */
  readonly anchors: readonly RideSiteAnchor[];
  /** The words on its pages for each stage, first match wins. */
  readonly stages: readonly {
    readonly stage: RideStage;
    readonly words: RegExp;
  }[];
  /** The booking's reference on its confirmation page, its first group the code. */
  readonly reference: RegExp;
  /** A cancel fee shown before the cancel, its first group the amount. */
  readonly cancelFee: RegExp;
  readonly currency: string;
}

const address = (name: string, hint: string): RecipeSlot => ({
  name,
  hint,
  personal: "address",
});
const choice = (name: string, hint: string): RecipeSlot => ({ name, hint });
const stay = () => ({ navigates: false });
const moves = () => ({ navigates: true });

/** 13cabs' web booking page: a guest booking, no account (seen 2026-11-14). */
const thirteenCabs = (): RideSite => ({
  provider: "13cabs",
  name: "13cabs",
  site: "13cabs.com.au",
  countries: ["AU"],
  account: "guest",
  locale: "en-AU",
  recipes: {
    request_ride: {
      version: 1,
      site: "13cabs.com.au",
      flow: "request_ride",
      start: pageAt("book.13cabs.com.au"),
      steps: [
        {
          kind: "fill",
          at: { role: "textbox", name: "Add pickup (required)", nth: 0 },
          slot: "pickup",
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "option", slot: "pickup_choice", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "fill",
          at: { role: "textbox", name: "Add destination (required)", nth: 0 },
          slot: "dropoff",
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "option", slot: "dropoff_choice", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "check",
          at: { role: "radio", name: "Book for now", nth: 0 },
          checked: true,
          expect: stay(),
        },
        {
          kind: "fill",
          at: { role: "textbox", name: "Passenger name", nth: 0 },
          slot: "rider_name",
          expect: stay(),
        },
        {
          kind: "fill",
          at: { role: "textbox", name: "Contact number", nth: 0 },
          slot: "rider_phone",
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "button", name: "Please select", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "option", slot: "payment_choice", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "button", name: "Request booking", nth: 0 },
          commit: true,
          expect: moves(),
        },
      ],
      slots: [
        address("pickup", "Pick-up address"),
        choice("pickup_choice", "The pick-up as the list shows it"),
        address("dropoff", "Destination address"),
        choice("dropoff_choice", "The destination as the list shows it"),
        { name: "rider_name", hint: "Passenger name", personal: "name" },
        { name: "rider_phone", hint: "Contact number", personal: "phone" },
        choice("payment_choice", "How they pay, like Pay the driver"),
      ],
    },
    cancel_ride: {
      version: 1,
      site: "13cabs.com.au",
      flow: "cancel_ride",
      start: pageAt("book.13cabs.com.au"),
      steps: [
        {
          kind: "click",
          at: { role: "button", name: "Cancel booking", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "button", name: "Yes, cancel", nth: 0 },
          commit: true,
          expect: stay(),
        },
      ],
      slots: [],
    },
  },
  anchors: [
    { role: "textbox", name: /^add pickup/iu },
    { role: "textbox", name: /^add destination/iu },
    { role: "radio", name: /^book for now$/iu },
    { role: "textbox", name: /^passenger name$/iu },
    { role: "textbox", name: /^contact number$/iu },
    { role: "button", name: /^request booking$/iu },
  ],
  stages: [
    { stage: "cancelled", words: /\bbooking (?:is |has been )?cancelled\b/iu },
    { stage: "completed", words: /\btrip (?:is )?complete\b/iu },
    { stage: "started", words: /\bon (?:your|the) way to\b/iu },
    { stage: "driver_arrived", words: /\bhas arrived\b|\bis outside\b/iu },
    {
      stage: "driver_en_route",
      words: /\bis on (?:the|their) way\b|\bdriver is coming\b/iu,
    },
    {
      stage: "requested",
      words:
        /\bfinding (?:you )?a (?:cab|taxi|driver)\b|\bbooking (?:is )?confirmed\b/iu,
    },
  ],
  reference: /\bbooking (?:number|id|reference)[:\s]+([A-Z0-9-]{4,20})\b/iu,
  cancelFee: /\bcancellation fee (?:of )?A?\$\s?(\d+(?:\.\d{2})?)/iu,
  currency: "AUD",
});

/** Uber on the web, on the person's own signed-in account (start page seen 2026-11-14). */
const uberWeb = (): RideSite => ({
  provider: "uber",
  name: "Uber",
  site: "uber.com",
  countries: ["US", "AU", "IN"],
  account: "own",
  locale: "en-US",
  recipes: {
    request_ride: {
      version: 1,
      site: "uber.com",
      flow: "request_ride",
      start: pageAt("m.uber.com", "/go/home"),
      steps: [
        {
          kind: "fill",
          at: { role: "combobox", name: "Search for a location", nth: 0 },
          slot: "pickup",
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "option", slot: "pickup_choice", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "fill",
          at: { role: "combobox", name: "Search for a location", nth: 1 },
          slot: "dropoff",
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "option", slot: "dropoff_choice", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "button", name: "Search", nth: 0 },
          commit: false,
          expect: moves(),
        },
        {
          kind: "click",
          at: { role: "button", slot: "product", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "button", slot: "request_button", nth: 0 },
          commit: true,
          expect: moves(),
        },
      ],
      slots: [
        address("pickup", "Pick-up address"),
        choice("pickup_choice", "The pick-up as the list shows it"),
        address("dropoff", "Destination address"),
        choice("dropoff_choice", "The destination as the list shows it"),
        choice("product", "The ride type, like UberX"),
        choice("request_button", "The request button, like Request UberX"),
      ],
    },
    cancel_ride: {
      version: 1,
      site: "uber.com",
      flow: "cancel_ride",
      start: pageAt("m.uber.com", "/go/home"),
      steps: [
        {
          kind: "click",
          at: { role: "button", name: "Cancel ride", nth: 0 },
          commit: false,
          expect: stay(),
        },
        {
          kind: "click",
          at: { role: "button", name: "Yes, cancel", nth: 0 },
          commit: true,
          expect: stay(),
        },
      ],
      slots: [],
    },
  },
  anchors: [
    { role: "heading", name: /^get a ride$/iu },
    { role: "combobox", name: /^search for a location$/iu },
    { role: "button", name: /^search$/iu },
  ],
  stages: [
    {
      stage: "cancelled",
      words: /\btrip (?:was |has been )?cancell?ed\b|\bride cancell?ed\b/iu,
    },
    {
      stage: "completed",
      words: /\byou(?:'|’)ve arrived\b|\btrip complete\b/iu,
    },
    {
      stage: "started",
      words:
        /\bheading to\b|\bon your way to\b|\bon the way to your destination\b/iu,
    },
    { stage: "driver_arrived", words: /\bis here\b|\bhas arrived\b/iu },
    { stage: "driver_en_route", words: /\bis on the way\b|\barriving in\b/iu },
    { stage: "requested", words: /\bfinding your ride\b|\bconnecting you\b/iu },
  ],
  reference: /\btrip (?:id|reference)[:\s]+([A-Za-z0-9-]{4,40})\b/iu,
  cancelFee: /\bcancellation fee (?:of )?(?:US|A)?\$\s?(\d+(?:\.\d{2})?)/iu,
  currency: "USD",
});

/** Every ride site with recipes, built per call so nothing here is shared between people. */
export function rideSites(): readonly RideSite[] {
  return [thirteenCabs(), uberWeb()];
}

/** What the read-only check opens: every recipe's start page and the anchors it needs. */
export function rideSiteChecks(): readonly {
  readonly provider: string;
  readonly start: string;
  readonly locale: string;
  readonly anchors: readonly RideSiteAnchor[];
}[] {
  return [
    ...rideSites().map((site) => ({
      provider: site.provider,
      start: site.recipes.request_ride.start,
      locale: site.locale,
      anchors: site.anchors,
    })),
    // No recipe yet: their web booking sits behind a sign-in or is not served to a reader.
    {
      provider: "lyft",
      start: pageAt("ride.lyft.com"),
      locale: "en-US",
      anchors: [{ role: "textbox", name: /pickup|where from/iu }],
    },
    {
      provider: "ola",
      start: pageAt("book.olacabs.com"),
      locale: "en-IN",
      anchors: [{ role: "textbox", name: /pickup|drop/iu }],
    },
    {
      provider: "rapido",
      start: pageAt("m.rapido.bike"),
      locale: "en-IN",
      anchors: [{ role: "textbox", name: /pickup|drop/iu }],
    },
  ];
}

export interface RidePageReading {
  readonly stage?: RideStage | undefined;
  readonly reference?: string | undefined;
  readonly cancelFee?: Money | undefined;
}

/** A ride page read by its own words, no model: the stage, the booking's reference, a cancel fee. */
export function readRidePage(site: RideSite, text: string): RidePageReading {
  const stage = site.stages.find((one) => one.words.test(text))?.stage;
  const reference = site.reference.exec(text)?.[1];
  const fee = site.cancelFee.exec(text)?.[1];
  return {
    stage,
    reference,
    cancelFee:
      fee === undefined
        ? undefined
        : {
            amountMinor: Math.round(Number(fee) * 100),
            currency: site.currency,
          },
  };
}

export function rideSiteFor(provider: string) {
  return rideSites().find((site) => site.provider === provider);
}
