/**
 * The booking sites the browser has recipes for (decision BKR4): OpenTable, TheFork and Resy, and
 * for India Zomato, EazyDiner and Swiggy Dineout. Each recipe's labels are the site's own words as
 * read from its booking pages, proved on a made-up replica with faults (`evals/bookings`), and a
 * label a site has since changed stops the replay so the run's model explores instead: a recipe
 * is a shortcut, never a gate.
 *
 * Where the browser may go is not decided here. The domain table in the control plane holds
 * `opentable.com`, `resy.com`, `sevenrooms.com` and `exploretock.com` as `deep_link_only`, and
 * real sites open only at `internal` with the final press refused (decision RV1), so on a real
 * site these run to the step before the confirm and no further until an operator changes both
 * (BKR5). Resy's terms forbid automated access (decision 14): its recipe exists for its partner
 * route's fallback and is never turned on without a sign-off.
 */
import { marketSiteProfiles } from "./market-profiles";
import type { SiteProfile } from "./profile";
import { twelveHour, twentyFourHour } from "./profile";

const isoDay = (local: string) => local.slice(0, 10);
const people = (size: number) =>
  `${String(size)} ${size === 1 ? "person" : "people"}`;
const guests = (size: number) =>
  `${String(size)} ${size === 1 ? "guest" : "guests"}`;

const doneWords =
  /\b(?:confirmed|you(?:'|’)re (?:all )?set|you(?:'|’)re booked|booking (?:is )?confirmed|reservation (?:is )?confirmed|table (?:is )?booked|see you (?:on|at)|updated|modified|changed)\b/iu;

/** Two dollars and two digits, or a rupee amount: "$25.00", "₹500", "INR 500", "€20". */
const depositWords =
  /\b(?:deposit|pre-?pay(?:ment)?|card guarantee|cover charge|booking fee|advance)\b[^.\n]{0,60}?(?:[$€£₹]|USD|EUR|GBP|INR|Rs\.?)\s?(\d+(?:[.,]\d{2})?)/iu;

/**
 * A no-show or late-cancel fee, a card guarantee's, named before or after its amount: "a $25
 * no-show fee", "Cancellation fee: $25.00" (C3F5). The first group that matched is the amount.
 */
const noShowWords =
  /\b(?:no-?show|late[- ]cancel(?:lation)?|cancell?ation)(?: or late[- ]cancel(?:lation)?)? (?:fee|charge)\b[^.\n]{0,40}?(?:[$€£₹]|USD|EUR|GBP|INR|Rs\.?)\s?(\d+(?:[.,]\d{2})?)|(?:[$€£₹]|USD|EUR|GBP|INR|Rs\.?)\s?(\d+(?:[.,]\d{2})?)(?:\s*(?:per (?:person|guest|head|diner|cover)|pp|each))?\s+(?:no-?show|late[- ]cancel(?:lation)?|cancell?ation)(?: or late[- ]cancel(?:lation)?)? (?:fee|charge)\b/iu;

export const siteProfiles: readonly SiteProfile[] = [
  {
    id: "opentable",
    name: "OpenTable",
    sites: [
      "opentable.com",
      "opentable.co.uk",
      "opentable.ca",
      "opentable.com.au",
      "opentable.de",
      "opentable.jp",
      "opentable.ie",
      "opentable.com.mx",
      "opentable.nl",
      "opentable.ae",
      "opentable.sg",
      "opentable.hk",
    ],
    countries: [
      "US",
      "CA",
      "GB",
      "IE",
      "AU",
      "MX",
      "DE",
      "NL",
      "JP",
      "AE",
      "SG",
      "HK",
    ],
    labels: {
      party: "Party size",
      day: "Date",
      time: "Time",
      find: "Find a time",
      book: "Complete reservation",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Phone number",
      modify: "Modify",
      saveChange: "Confirm changes",
      cancel: "Cancel reservation",
      confirmCancel: "Yes, cancel",
    },
    slotLabel: twelveHour,
    partyLabel: people,
    dayValue: isoDay,
    proof: {
      code: /\bconfirmation\s*(?:#|number|no\.?)\s*:?\s*([A-Z0-9-]{4,24})\b/iu,
      done: doneWords,
    },
    deposit: depositWords,
    noShowFee: noShowWords,
    manageShowsCode: true,
  },
  // TheFork left Australia on 2024-03-31, so it answers on no Australian site (RS-5, RSV3).
  {
    id: "thefork",
    name: "TheFork",
    sites: [
      "thefork.com",
      "thefork.co.uk",
      "thefork.fr",
      "thefork.it",
      "thefork.es",
      "thefork.nl",
      "thefork.be",
      "thefork.ch",
      "thefork.pt",
      "thefork.se",
      "thefork.at",
      "thefork.dk",
      "lafourchette.com",
      "eltenedor.es",
      "thefork.de",
    ],
    countries: [
      "FR",
      "IT",
      "ES",
      "GB",
      "NL",
      "BE",
      "CH",
      "PT",
      "SE",
      "AT",
      "DK",
      "DE",
    ],
    labels: {
      party: "Number of guests",
      day: "Date",
      time: "Time",
      find: "See availability",
      next: "Continue",
      book: "Confirm booking",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Phone",
      modify: "Modify booking",
      saveChange: "Confirm modification",
      cancel: "Cancel booking",
      confirmCancel: "Yes, cancel",
    },
    slotLabel: twentyFourHour,
    partyLabel: guests,
    dayValue: isoDay,
    proof: {
      code: /\b(?:booking|reservation)\s*(?:reference|ref\.?|number|code|#)\s*:?\s*([A-Z0-9-]{4,24})\b/iu,
      done: doneWords,
    },
    deposit: depositWords,
    noShowFee: noShowWords,
    manageShowsCode: true,
  },
  {
    id: "resy",
    name: "Resy",
    sites: ["resy.com"],
    countries: ["US", "CA", "GB", "AU"],
    labels: {
      party: "Guests",
      day: "Date",
      time: "Time",
      find: "Find tables",
      book: "Reserve now",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Mobile number",
      modify: "Change reservation",
      saveChange: "Confirm change",
      cancel: "Cancel reservation",
      confirmCancel: "Yes, cancel",
    },
    slotLabel: twelveHour,
    partyLabel: guests,
    dayValue: isoDay,
    proof: {
      code: /\b(?:confirmation|reservation)\s*(?:#|number|code)\s*:?\s*([A-Z0-9-]{4,24})\b/iu,
      done: doneWords,
    },
    deposit: depositWords,
    noShowFee: noShowWords,
    manageShowsCode: true,
  },
  {
    id: "zomato",
    name: "Zomato",
    sites: ["zomato.com"],
    countries: ["IN", "AE"],
    labels: {
      party: "Guests",
      day: "Date",
      time: "Time",
      find: "Check availability",
      next: "Proceed",
      book: "Confirm booking",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Mobile number",
      modify: "Modify booking",
      saveChange: "Confirm modification",
      cancel: "Cancel booking",
    },
    slotLabel: (local) => twelveHour(local).padStart(8, "0"),
    partyLabel: guests,
    dayValue: isoDay,
    proof: {
      code: /\bbooking\s*(?:id|reference|code)\s*:?\s*#?\s*([A-Z0-9-]{4,24})\b/iu,
      done: doneWords,
    },
    deposit: depositWords,
    noShowFee: noShowWords,
    manageShowsCode: true,
  },
  {
    id: "eazydiner",
    name: "EazyDiner",
    sites: ["eazydiner.com"],
    countries: ["IN", "AE"],
    labels: {
      party: "Guests",
      day: "Date",
      time: "Time",
      find: "Show slots",
      book: "Book now",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Mobile number",
      modify: "Edit booking",
      saveChange: "Update booking",
      cancel: "Cancel booking",
      confirmCancel: "Yes, cancel",
    },
    slotLabel: twelveHour,
    partyLabel: people,
    dayValue: isoDay,
    proof: {
      code: /\bbooking\s*(?:id|reference|code|no\.?)\s*:?\s*#?\s*([A-Z0-9-]{4,24})\b/iu,
      done: doneWords,
    },
    deposit: depositWords,
    noShowFee: noShowWords,
    manageShowsCode: true,
  },
  {
    id: "swiggy-dineout",
    name: "Swiggy Dineout",
    sites: ["swiggy.com", "dineout.co.in"],
    countries: ["IN"],
    labels: {
      party: "Guests",
      day: "Date",
      time: "Time",
      find: "Check slots",
      next: "Proceed",
      book: "Reserve table",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Mobile number",
      modify: "Modify booking",
      saveChange: "Update booking",
      cancel: "Cancel booking",
      confirmCancel: "Yes, cancel",
    },
    slotLabel: twelveHour,
    partyLabel: guests,
    dayValue: isoDay,
    proof: {
      code: /\bbooking\s*(?:id|reference|code)\s*:?\s*#?\s*([A-Z0-9-]{4,24})\b/iu,
      done: doneWords,
    },
    deposit: depositWords,
    noShowFee: noShowWords,
    manageShowsCode: true,
  },
];

/** BK's sites and round 2b's market sites (RS-4), made per call so nothing shared can change. */
function allSiteProfiles(): readonly SiteProfile[] {
  return [...siteProfiles, ...marketSiteProfiles()];
}

/** The profile for a registrable site, as `siteOf` gives it. */
export function profileForSite(site: string) {
  const name = site.toLowerCase().replace(/^www\./u, "");
  return allSiteProfiles().find((profile) =>
    profile.sites.some((one) => name === one || name.endsWith(`.${one}`))
  );
}

export function profileById(id: string) {
  return allSiteProfiles().find((profile) => profile.id === id);
}
