/**
 * More booking sites for the browser (round 2b, builder RS, decision RSV5), beside BK's six in
 * `profiles.ts`: so that every main table-booking platform in the US, Australia and India has its
 * site route. US: Yelp, Toast Local and DoorDash. Australia: NowBookIt's booking page, ResDiary's
 * booking page and Dish Cult, and DoorDash. India: District and magicpin.
 *
 * None of these labels could be read on the live site from here: Yelp, Toast Local and DoorDash
 * refuse a scripted read (403), and District, magicpin, NowBookIt and Dish Cult draw their booking
 * forms with script after sign-in or a venue is chosen (checked 2026-11-14, one read each). So each
 * recipe is proved on a made-up replica with faults (`tests/helpers/booking-replica.ts`), and its
 * first real run is the check: a label a site writes differently stops the replay before any
 * press, and the run's model explores from a fresh reading. A recipe is a shortcut, never a gate.
 *
 * Where the browser may go is not decided here: the domain table and the real-site rule decide
 * that, and every final press is the commit gate's (BK-1). District, magicpin, DoorDash and
 * Toast Local sign people in by phone and a one-time code, which only the person can do; the
 * browser hands that page to them (`handoverFor`), and nothing here logs in.
 */
import type { SiteLabels, SiteProfile } from "./profile";
import { twelveHour } from "./profile";

const isoDay = (local: string) => local.slice(0, 10);
const people = (size: number) =>
  `${String(size)} ${size === 1 ? "person" : "people"}`;
const guests = (size: number) =>
  `${String(size)} ${size === 1 ? "guest" : "guests"}`;

const doneWords =
  /\b(?:confirmed|you(?:'|’)re (?:all )?set|you(?:'|’)re booked|booking (?:is )?confirmed|reservation (?:is )?confirmed|table (?:is )?(?:booked|reserved)|see you (?:on|at)|updated|modified|changed|amended)\b/iu;

/** Money asked to hold a table: "$25.00", "A$25", "AU$25", "₹500", "Rs. 500", "INR 500". */
const depositWords =
  /\b(?:deposit|pre-?pay(?:ment)?|card guarantee|credit card hold|cover charge|booking fee|prebook(?:ing)? (?:fee|amount)|advance)\b[^.\n]{0,60}?(?:A\$|AU\$|NZ\$|[$€£₹]|USD|AUD|NZD|INR|Rs\.?)\s?(\d+(?:[.,]\d{2})?)/iu;

/**
 * A no-show or late-cancel fee, a card guarantee's, named before or after its amount: "a $25
 * no-show fee", "Cancellation fee: $25.00" (C3F5). The first group that matched is the amount.
 */
const noShowWords =
  /\b(?:no-?show|late[- ]cancel(?:lation)?|cancell?ation)(?: or late[- ]cancel(?:lation)?)? (?:fee|charge)\b[^.\n]{0,40}?(?:A\$|AU\$|NZ\$|[$€£₹]|USD|AUD|NZD|INR|Rs\.?)\s?(\d+(?:[.,]\d{2})?)|(?:A\$|AU\$|NZ\$|[$€£₹]|USD|AUD|NZD|INR|Rs\.?)\s?(\d+(?:[.,]\d{2})?)(?:\s*(?:per (?:person|guest|head|diner|cover)|pp|each))?\s+(?:no-?show|late[- ]cancel(?:lation)?|cancell?ation)(?: or late[- ]cancel(?:lation)?)? (?:fee|charge)\b/iu;

/** A code after "confirmation" or "reservation", as US sites print one. */
const confirmationCode =
  /\b(?:confirmation|reservation)\s*(?:#|number|no\.?|id|code)?\s*:?\s*#?\s*([A-Z0-9][A-Z0-9-]{2,22}[A-Z0-9])\b/iu;
/** A code after "booking" or "reference", as Indian and Australian sites print one. */
const bookingCode =
  /\b(?:booking|reference)\s*(?:#|number|no\.?|id|code|reference|ref\.?)?\s*:?\s*#?\s*([A-Z0-9][A-Z0-9-]{2,22}[A-Z0-9])\b/iu;

export const marketSiteLabels = {
  yelp: {
    party: "Party size",
    day: "Date",
    time: "Time",
    find: "Find a table",
    book: "Confirm reservation",
    firstName: "First name",
    lastName: "Last name",
    email: "Email",
    phone: "Phone",
    modify: "Modify reservation",
    saveChange: "Confirm changes",
    cancel: "Cancel reservation",
    confirmCancel: "Yes, cancel",
  },
  "toast-local": {
    party: "Party size",
    day: "Date",
    time: "Time",
    find: "Find a table",
    next: "Continue",
    book: "Reserve",
    firstName: "First name",
    lastName: "Last name",
    email: "Email",
    phone: "Phone number",
    // Toast's own help names this button (support.toasttab.com, 2026-11-14).
    modify: "Modify Reservation",
    saveChange: "Update reservation",
    cancel: "Cancel reservation",
    confirmCancel: "Yes, cancel",
  },
  doordash: {
    party: "Party size",
    day: "Date",
    time: "Time",
    find: "Find a table",
    book: "Reserve",
    firstName: "First name",
    lastName: "Last name",
    email: "Email",
    phone: "Phone number",
    modify: "Modify",
    saveChange: "Confirm changes",
    cancel: "Cancel reservation",
    confirmCancel: "Yes, cancel",
  },
  district: {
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
    confirmCancel: "Yes, cancel",
  },
  magicpin: {
    party: "Guests",
    day: "Date",
    time: "Time",
    find: "Check availability",
    book: "Book table",
    firstName: "First name",
    lastName: "Last name",
    email: "Email",
    phone: "Mobile number",
    modify: "Modify booking",
    saveChange: "Update booking",
    cancel: "Cancel booking",
    confirmCancel: "Yes, cancel",
  },
  nowbookit: {
    party: "Guests",
    day: "Date",
    time: "Time",
    find: "Search",
    next: "Next",
    book: "Confirm booking",
    firstName: "First name",
    lastName: "Last name",
    email: "Email",
    phone: "Mobile",
    modify: "Change booking",
    saveChange: "Confirm changes",
    cancel: "Cancel booking",
    confirmCancel: "Yes, cancel booking",
  },
  resdiary: {
    party: "Guests",
    day: "Date",
    time: "Time",
    find: "Search",
    next: "Next",
    book: "Complete booking",
    firstName: "First name",
    lastName: "Last name",
    email: "Email",
    phone: "Mobile",
    modify: "Amend booking",
    saveChange: "Confirm amendment",
    cancel: "Cancel booking",
    confirmCancel: "Yes, cancel",
  },
} as const satisfies Readonly<Record<string, SiteLabels>>;

export type MarketSiteId = keyof typeof marketSiteLabels;

/** The profiles, made fresh for each caller, so nothing at module scope can be changed. */
export function marketSiteProfiles(): readonly SiteProfile[] {
  return [
    {
      id: "yelp",
      name: "Yelp",
      sites: ["yelp.com"],
      countries: ["US"],
      labels: marketSiteLabels.yelp,
      slotLabel: twelveHour,
      partyLabel: people,
      dayValue: isoDay,
      proof: { code: confirmationCode, done: doneWords },
      deposit: depositWords,
      noShowFee: noShowWords,
      manageShowsCode: true,
    },
    {
      id: "toast-local",
      name: "Toast Local",
      sites: ["toast.app", "toasttab.com"],
      countries: ["US"],
      labels: marketSiteLabels["toast-local"],
      slotLabel: twelveHour,
      partyLabel: people,
      dayValue: isoDay,
      proof: { code: confirmationCode, done: doneWords },
      deposit: depositWords,
      noShowFee: noShowWords,
      manageShowsCode: true,
    },
    {
      id: "doordash",
      name: "DoorDash",
      sites: ["doordash.com"],
      countries: ["US", "AU"],
      labels: marketSiteLabels.doordash,
      slotLabel: twelveHour,
      partyLabel: guests,
      dayValue: isoDay,
      proof: { code: confirmationCode, done: doneWords },
      deposit: depositWords,
      noShowFee: noShowWords,
      manageShowsCode: true,
    },
    {
      id: "district",
      name: "District",
      sites: ["district.in", "district.ae"],
      countries: ["IN", "AE"],
      labels: marketSiteLabels.district,
      slotLabel: twelveHour,
      partyLabel: guests,
      dayValue: isoDay,
      proof: { code: bookingCode, done: doneWords },
      deposit: depositWords,
      noShowFee: noShowWords,
      manageShowsCode: true,
    },
    {
      id: "magicpin",
      name: "magicpin",
      sites: ["magicpin.in"],
      countries: ["IN"],
      labels: marketSiteLabels.magicpin,
      slotLabel: twelveHour,
      partyLabel: guests,
      dayValue: isoDay,
      proof: { code: bookingCode, done: doneWords },
      deposit: depositWords,
      noShowFee: noShowWords,
      manageShowsCode: true,
    },
    {
      id: "nowbookit",
      name: "NowBookIt",
      sites: ["nowbookit.com"],
      countries: ["AU", "NZ"],
      labels: marketSiteLabels.nowbookit,
      slotLabel: twelveHour,
      partyLabel: guests,
      dayValue: isoDay,
      proof: { code: bookingCode, done: doneWords },
      deposit: depositWords,
      noShowFee: noShowWords,
      manageShowsCode: true,
    },
    {
      id: "resdiary",
      name: "ResDiary",
      sites: ["resdiary.com", "dishcult.com"],
      countries: ["AU", "NZ", "GB", "IE", "SG", "HK", "ID"],
      labels: marketSiteLabels.resdiary,
      slotLabel: twelveHour,
      partyLabel: guests,
      dayValue: isoDay,
      proof: { code: bookingCode, done: doneWords },
      deposit: depositWords,
      noShowFee: noShowWords,
      manageShowsCode: true,
    },
  ];
}

/** The profile for a registrable site, as `siteOf` gives it, among these. */
export function marketProfileForSite(site: string) {
  const name = site.toLowerCase().replace(/^www\./u, "");
  return marketSiteProfiles().find((profile) =>
    profile.sites.some((one) => name === one || name.endsWith(`.${one}`))
  );
}
