/**
 * The trip copilot's config (wave 9, 9C; decisions TR1 to TR9), kept beside the tools table so
 * `config/control-plane.ts` stays under its cap: each airline's own site, where check-in is done and
 * a booking is changed, and the tools' rows.
 *
 * `statusPage` is an airline's flight status page by address, read on the day with no model (TR5),
 * with `{carrier}`, `{number}` and `{date}` (YYYY-MM-DD) filled in. None is listed until a person
 * has opened that airline's page at its address and seen it name the flight and its state: most
 * airlines' pages are a search form, and a wrong address only fails quietly six times. Until then
 * a person gives a flight's page in chat (`trips-watch`), and that page is the one read.
 *
 * Earned escalation's data sits here too (er-r56, decisions ES7 to ES9; esc-windows, ESW1 to ESW14),
 * beside the airlines' own sites, as the stores' ladders sit beside `stores.ts` (`escalationBook`):
 * each organisation by its own domains in one market (Booking.com is a row for India and a row for
 * Australia, ESW4), with its own complaints or contacts page; each ladder per sector and market,
 * every step and rule with the page that says so, which of the sector's organisations a step is for
 * (the Airline Customer Advocate's members, ATIA's, ESW5), a portal step's page for each state or
 * territory that has one (ESW8), and whose word counts when parties differ. A market or a sector
 * with no rows has no ladder, so nothing is offered there (deny by default);
 * `tests/docs/escalation-sources.test.ts` fails a row with no https source.
 *
 * A step is offered only once its window (`after`) has passed with nothing but automatic receipts in
 * the watch's log and a read since (esc, EX1, EX3, EX12): so many working or calendar days after the
 * person's last send that asked it, or the previous step's mail or lodging (ESW6). Every window says
 * whose number it is (ESW2): `sourced`, a page states it; `inferred`, it follows from guidance, and
 * `why` says how; or `pacing`, our own, chosen in decision ESW3, with the page that sets no time,
 * never a deadline and never cited to anyone. The windows are the draft's of 2026-11-27, which the
 * founder approved. An errand watch
 * lives 30 days after the person's last send (`errandMail.days`), so no window is 30 days or more
 * (ESW13): the longer numbers the pages give (the rule's month, the Helpline's 30 days, the ACA's 20
 * working days, ATIA's 45) are left out, and those steps have none. A step given only on the
 * person's choice (`choice`: e-Jagriti, a tribunal) has no window and no look offers it (ESW7).
 * Working days are the person's own, with each market's public holidays as its government lists
 * them (`workingDays`, ESW9 to ESW11).
 */

import type {
  EscalationBook,
  EscalationRule,
} from "@core/control-plane/escalation";
import type { WorkingDaysBook } from "@core/control-plane/working-days";

interface AirlineSite {
  readonly name: string;
  /** The airline's own home page, https: check-in and changing a booking start there. */
  readonly site: string;
  /** Hours before a flight that online check-in opens, where it is not the usual 24. */
  readonly checkInHours?: number;
  readonly statusPage?: string;
}

/** By IATA designator. An airline not listed is still flown: it just gets no link of its own. */
export const airlineSites = new Map<string, AirlineSite>([
  ["QF", { name: "Qantas", site: "https://www.qantas.com/" }],
  [
    "VA",
    { name: "Virgin Australia", site: "https://www.virginaustralia.com/" },
  ],
  ["JQ", { name: "Jetstar", site: "https://www.jetstar.com/" }],
  ["6E", { name: "IndiGo", site: "https://www.goindigo.in/" }],
  ["AI", { name: "Air India", site: "https://www.airindia.com/" }],
  [
    "IX",
    { name: "Air India Express", site: "https://www.airindiaexpress.com/" },
  ],
  ["SG", { name: "SpiceJet", site: "https://www.spicejet.com/" }],
  ["QP", { name: "Akasa Air", site: "https://www.akasaair.com/" }],
  ["SQ", { name: "Singapore Airlines", site: "https://www.singaporeair.com/" }],
  ["TR", { name: "Scoot", site: "https://www.flyscoot.com/" }],
  ["EK", { name: "Emirates", site: "https://www.emirates.com/" }],
  ["QR", { name: "Qatar Airways", site: "https://www.qatarairways.com/" }],
  ["EY", { name: "Etihad", site: "https://www.etihad.com/" }],
  ["CX", { name: "Cathay Pacific", site: "https://www.cathaypacific.com/" }],
  [
    "MH",
    { name: "Malaysia Airlines", site: "https://www.malaysiaairlines.com/" },
  ],
  ["TG", { name: "Thai Airways", site: "https://www.thaiairways.com/" }],
  ["NZ", { name: "Air New Zealand", site: "https://www.airnewzealand.com/" }],
  ["BA", { name: "British Airways", site: "https://www.britishairways.com/" }],
  ["LH", { name: "Lufthansa", site: "https://www.lufthansa.com/" }],
  ["AF", { name: "Air France", site: "https://www.airfrance.com/" }],
  ["KL", { name: "KLM", site: "https://www.klm.com/" }],
  ["UA", { name: "United", site: "https://www.united.com/" }],
  ["AA", { name: "American Airlines", site: "https://www.aa.com/" }],
  ["DL", { name: "Delta", site: "https://www.delta.com/" }],
  ["AS", { name: "Alaska Airlines", site: "https://www.alaskaair.com/" }],
  ["B6", { name: "JetBlue", site: "https://www.jetblue.com/" }],
  ["WN", { name: "Southwest", site: "https://www.southwest.com/" }],
  ["AC", { name: "Air Canada", site: "https://www.aircanada.com/" }],
]);

/**
 * The trip tools' rows in the tools table. Each is behind `features.tripCopilot`, off where a market
 * opens and on for the founders at `internal` (FD1). Every one only ever tells the person, or posts
 * to a group of theirs after a yes that names it; a status page faster than hourly asks first (MN2);
 * the workbook is a code job's; and stopping a trip is theirs to say wherever the feature is off.
 */
export const tripTools = {
  // A forward or a file of theirs in this chat, read by our code from our own rows, never a value
  // a model passes: it pins a trip and tells them.
  "trips-add": {
    effectClass: "reversible",
    reads: "own",
    feature: "tripCopilot",
    slots: {},
  },
  // Each trip's airline as its ticket mail wrote it (`airlineName` in `core/trips/ticket.ts`: the
  // name as written there, the title being ours), so it reads as mail (SCZ10, by SCZ2's rule).
  "trips-list": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    feature: "tripCopilot",
  },
  // A page of theirs to read for a flight's status, and how often: faster than hourly asks.
  "trips-watch": {
    effectClass: "reversible",
    reads: "own",
    feature: "tripCopilot",
    slots: { trip: "id", status_page: "url" },
  },
  "trips-leave-by": {
    effectClass: "read",
    reads: "own",
    feature: "tripCopilot",
  },
  // Their receipts as an album, or a workbook made by a code job over the whole pictures.
  "trips-expenses": {
    effectClass: "reversible",
    reads: "own",
    feature: "tripCopilot",
    slots: { trip: "id" },
  },
  // The itinerary, pinned in one of their groups, after a yes that names the group. Its result
  // names their groups by the titles the groups gave themselves, as `my_groups` does (SCX1's rule,
  // SCV-PV12).
  "trips-share": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "person_message",
    feature: "tripCopilot",
    slots: { trip: "id", group: "recipient" },
  },
  // Pause, resume or stop a trip. A market that turns the copilot off can still stop one.
  "trips-update": {
    effectClass: "reversible",
    reads: "own",
    slots: { trip: "id" },
  },
} as const;

// Earned escalation (er-r56; esc-windows) ------------------------------------------------------

const dgcaGrievance: EscalationRule = Object.freeze({
  name: "DGCA's Civil Aviation Requirements (Section 3, Series M)",
  asks: "airlines in India to name a nodal officer and an appellate authority for passengers' grievances and to publish how to reach them",
  source: "https://www.dgca.gov.in/digigov-portal/",
});

// Rule 4(4) and 4(5) of G.S.R. 462(E), 23 July 2020, read on the Gazette's own copy (the draft,
// section 4). Its 48 hours and one month run once the officer has the complaint, which is not
// settled, so the mail says what the rule asks and never a time.
const eCommerceGrievance: EscalationRule = Object.freeze({
  name: "Rule 4 of the Consumer Protection (E-Commerce) Rules, 2020",
  asks: "e-commerce sites in India to name a grievance officer, publish how to reach them, and acknowledge and redress consumers' complaints",
  source: "https://egazette.gov.in/WriteReadData/2020/220661.pdf",
});

const organisations: EscalationBook["organisations"] = [
  {
    id: "indigo",
    name: "IndiGo",
    sector: "airline",
    market: "in",
    domains: ["goindigo.in"],
    contactsPage: "https://www.goindigo.in/contact-us/feedback.html",
  },
  {
    id: "air_india",
    name: "Air India",
    sector: "airline",
    market: "in",
    domains: ["airindia.com", "airindia.in"],
    contactsPage:
      "https://www.airindia.com/in/en/contact-us/grievance-resolution.html",
  },
  {
    id: "booking_com",
    name: "Booking.com",
    sector: "booking_site",
    market: "in",
    domains: ["booking.com"],
    contactsPage: "https://www.booking.com/customer-service.html",
  },
  // Australia (ESW4): each its own row for this market, with its own complaints page from the
  // draft's section 7, on its own domain. Rex is not here: it left the Airline Customer Advocate,
  // and the state agency, its first step, has no window yet (the draft's section 5).
  {
    id: "qantas",
    name: "Qantas",
    sector: "airline",
    market: "au",
    domains: ["qantas.com", "qantas.com.au"],
    contactsPage:
      "https://www.qantas.com/en-au/help/contact-us/complaints-process",
  },
  {
    id: "jetstar",
    name: "Jetstar",
    sector: "airline",
    market: "au",
    domains: ["jetstar.com"],
    contactsPage:
      "https://www.jetstar.com/au/en/help/complaints-and-compliments",
  },
  {
    id: "virgin_australia",
    name: "Virgin Australia",
    sector: "airline",
    market: "au",
    domains: ["virginaustralia.com"],
    contactsPage:
      "https://www.virginaustralia.com/au/en/about-us/policies/legal/customer-service-plan/",
  },
  {
    id: "webjet",
    name: "Webjet",
    sector: "booking_site",
    market: "au",
    domains: ["webjet.com.au"],
    contactsPage: "https://media.webjet.com.au/files/complaints_guide.pdf",
  },
  {
    id: "flight_centre",
    name: "Flight Centre",
    sector: "booking_site",
    market: "au",
    domains: ["flightcentre.com.au"],
    contactsPage: "https://www.flightcentre.com.au/",
  },
  {
    id: "expedia_au",
    name: "Expedia",
    sector: "booking_site",
    market: "au",
    domains: ["expedia.com.au", "expedia.com"],
    contactsPage: "https://www.expedia.com.au/legal/terms",
  },
  {
    id: "wotif",
    name: "Wotif",
    sector: "booking_site",
    market: "au",
    // wotif.com.au redirects to wotif.com. Its terms' "Contact us and complaints", read through the
    // search index's copy, as the site refuses automated reads.
    domains: ["wotif.com", "wotif.com.au"],
    contactsPage: "https://www.wotif.com/lp/b/terms-of-service",
  },
  {
    id: "booking_com_au",
    name: "Booking.com",
    sector: "booking_site",
    market: "au",
    domains: ["booking.com"],
    contactsPage: "https://www.booking.com/content/terms.en-gb.html",
  },
  {
    id: "trip_com",
    name: "Trip.com",
    sector: "booking_site",
    market: "au",
    domains: ["trip.com"],
    contactsPage: "https://au.trip.com/contents/service-guideline/terms.html",
  },
  {
    id: "agoda_au",
    name: "Agoda",
    sector: "booking_site",
    market: "au",
    domains: ["agoda.com"],
    contactsPage: "https://www.agoda.com/info/termsofuse.html",
  },
];

/**
 * India's pacing (ESW3): seven calendar days for each step, where no page sets a time. Calendar
 * days, so no weekend or holiday can end one early; the page named is the one that sets no time.
 */
function indiaPacing(source: string) {
  return {
    days: 7,
    count: "calendar",
    basis: "pacing",
    decision: "ESW3",
    source,
  } as const;
}

// Each state's and territory's own consumer agency page (the draft's section 7), where the person's
// own zone tells their state (ESW8, ESW11); anywhere else the national page that lists them all.
const agencyPages = [
  {
    region: "nsw",
    who: "NSW Fair Trading",
    url: "https://www.nsw.gov.au/departments-and-agencies/fair-trading/complaints-and-enquiries/how-nsw-fair-trading-handles-general-complaints",
    source:
      "https://www.nsw.gov.au/departments-and-agencies/fair-trading/complaints-and-enquiries/how-nsw-fair-trading-handles-general-complaints",
  },
  {
    region: "vic",
    who: "Consumer Affairs Victoria",
    url: "https://www.consumer.vic.gov.au/contact-us/resolve-your-problem",
    source: "https://www.consumer.vic.gov.au/contact-us/resolve-your-problem",
  },
  {
    region: "qld",
    who: "the Queensland Office of Fair Trading",
    url: "https://www.qld.gov.au/community/fair-trading/consumer-rights-complaints-and-scams/make-a-consumer-complaint/talk-to-business-first",
    source:
      "https://www.qld.gov.au/community/fair-trading/consumer-rights-complaints-and-scams/make-a-consumer-complaint/talk-to-business-first",
  },
  {
    region: "wa",
    who: "WA Consumer Protection",
    url: "https://www.consumerprotection.wa.gov.au/how-make-consumer-complaint",
    source:
      "https://www.consumerprotection.wa.gov.au/how-make-consumer-complaint",
  },
  {
    region: "sa",
    who: "South Australia's Consumer and Business Services",
    url: "https://www.sa.gov.au/topics/rights-and-law/consumer-rights/disputes/how-to-complain",
    source:
      "https://www.sa.gov.au/topics/rights-and-law/consumer-rights/disputes/how-to-complain",
  },
  {
    region: "act",
    who: "Access Canberra",
    url: "https://www.accesscanberra.act.gov.au/consumer-rights/get-help-with-a-consumer-issue",
    source:
      "https://www.accesscanberra.act.gov.au/consumer-rights/get-help-with-a-consumer-issue",
  },
  {
    region: "tas",
    who: "Tasmania's Consumer, Building and Occupational Services",
    url: "https://www.cbos.tas.gov.au/contact-us/lodge-an-enquiry",
    source: "https://www.cbos.tas.gov.au/contact-us/lodge-an-enquiry",
  },
  {
    region: "nt",
    who: "NT Consumer Affairs",
    url: "https://consumeraffairs.nt.gov.au/for-consumers/consumer-conciliation-request",
    source:
      "https://consumeraffairs.nt.gov.au/for-consumers/consumer-conciliation-request",
  },
] as const;

/**
 * The Airline Customer Advocate, for its three members, each with its own window (ESW5, ESW18): it
 * takes a complaint once the airline's own published time has passed (its eligibility page).
 */
const advocate = {
  id: "airline_customer_advocate",
  kind: "portal",
  who: "the Airline Customer Advocate",
  url: "https://www.airlinecustomeradvocate.com.au/",
  source: "https://www.airlinecustomeradvocate.com.au/General/Eligibility.aspx",
} as const;

/** The state or territory consumer agency, by the person's state where known (ESW8). */
const consumerAgency = {
  id: "consumer_agency",
  kind: "portal",
  who: "your state or territory's consumer protection agency",
  url: "https://www.accc.gov.au/consumers/problem-with-a-product-or-service-you-bought/where-to-go-for-consumer-help",
  source:
    "https://www.accc.gov.au/consumers/problem-with-a-product-or-service-you-bought/where-to-go-for-consumer-help",
  regions: agencyPages,
} as const;

const ladders: EscalationBook["ladders"] = [
  {
    sector: "airline",
    market: "in",
    rungs: [
      {
        id: "nodal_officer",
        kind: "mail",
        who: "{{name}}'s nodal officer",
        near: ["nodal"],
        rule: dgcaGrievance,
        source: dgcaGrievance.source,
        // DGCA's rule names no time frame (CAR S3 M IV, 3.10.4): our pacing (ESW3).
        after: indiaPacing(dgcaGrievance.source),
      },
      {
        id: "appellate_authority",
        kind: "mail",
        who: "{{name}}'s appellate authority",
        near: ["appellate"],
        rule: dgcaGrievance,
        source: dgcaGrievance.source,
        after: indiaPacing(dgcaGrievance.source),
      },
      {
        id: "airsewa",
        kind: "portal",
        who: "AirSewa, the Ministry of Civil Aviation's grievance portal",
        url: "https://airsewa.gov.in/",
        source: "https://airsewa.gov.in/",
        // AirSewa's own limits are set per category and not published: our pacing (ESW3).
        after: indiaPacing("https://www.civilaviation.gov.in/grivance"),
      },
    ],
  },
  {
    sector: "booking_site",
    market: "in",
    rungs: [
      {
        id: "grievance_officer",
        kind: "mail",
        who: "{{name}}'s grievance officer",
        near: ["grievance officer"],
        rule: eCommerceGrievance,
        source: eCommerceGrievance.source,
        // The rule's 48 hours and month run once the officer has it, not from customer care's mail
        // (counsel's to read): our pacing to the officer (ESW3).
        after: indiaPacing(eCommerceGrievance.source),
        // Booking.com's officer in India takes a form on its own platform and gives no address,
        // so a mail step would never find one: Booking.com goes to the Helpline (ESW5).
        applies: {
          except: ["booking_com"],
          why: "Booking.com reaches its grievance officer in India only through a form on its own platform, with no address to write to",
          source: "https://secure.booking.com/dispute_resolution.hi.html",
        },
      },
      {
        id: "national_consumer_helpline",
        kind: "portal",
        who: "the National Consumer Helpline (1915)",
        url: "https://consumerhelpline.gov.in/",
        source: "https://consumerhelpline.gov.in/",
        // The Helpline asks for no earlier step and no wait: our pacing (ESW3). The rule's month
        // to redress is about 31 days, past the watch's life (ESW13).
        after: indiaPacing("https://consumerhelpline.gov.in/public/about"),
      },
      {
        // e-Daakhil's work has been e-Jagriti's since 1 January 2025 (PIB, 7 June 2026), and its
        // old host no longer resolves. A commission filing is the person's own choice (ESW7).
        id: "e_jagriti",
        kind: "portal",
        who: "e-Jagriti, the consumer commissions' filing portal",
        url: "https://e-jagriti.gov.in/",
        source: "https://www.pib.gov.in/PressReleasePage.aspx?PRID=2269994",
        choice: true,
      },
    ],
  },
  {
    // A tribunal step is left out until counsel says which forum hears an airline's claims, if any
    // (NCAT cannot hear carriage by air; the draft's section 10, item 6; ESW13).
    sector: "airline",
    market: "au",
    rungs: [
      // The ACA waits for the airline's own published time, so each member's window is its own and
      // says whose number it is (ESW18): Qantas's and Jetstar's own pages state 15 business days;
      // Virgin's states 10 "where possible", which sits inside 15, so its 15 is inferred.
      {
        ...advocate,
        after: {
          days: 15,
          count: "business",
          basis: "sourced",
          source:
            "https://www.qantas.com/en-au/help/contact-us/complaints-process",
        },
        applies: { only: ["qantas"] },
      },
      {
        ...advocate,
        after: {
          days: 15,
          count: "business",
          basis: "sourced",
          source:
            "https://www.jetstar.com/au/en/help/complaints-and-compliments",
        },
        applies: { only: ["jetstar"] },
      },
      {
        ...advocate,
        after: {
          days: 15,
          count: "business",
          basis: "inferred",
          why: "Virgin Australia's own plan promises a detailed response within 10 business days where possible, and the Advocate waits for an airline's own time, so the 15 business days Qantas and Jetstar state never comes early for Virgin",
          source:
            "https://www.virginaustralia.com/au/en/about-us/policies/legal/customer-service-plan/",
        },
        applies: { only: ["virgin_australia"] },
      },
      // After the ACA: its own 20 working days run about 28 calendar days, at the watch's edge, so
      // no window (ESW13).
      consumerAgency,
    ],
  },
  {
    sector: "booking_site",
    market: "au",
    rungs: [
      {
        id: "atia",
        kind: "portal",
        who: "ATIA's complaints scheme, through TravelTick",
        url: "https://traveltick.com.au/complaint/",
        source: "https://atia.travel/travellers/traveller-complaints/",
        // TravelTick's form refuses a complaint lodged sooner; the ATAS Code's day is a calendar day.
        after: {
          days: 21,
          count: "calendar",
          basis: "sourced",
          source: "https://traveltick.com.au/complaint/",
        },
        applies: { only: ["webjet", "flight_centre"] },
      },
      // After ATIA for its members: ATIA aims to decide within 45 days, past the watch (ESW13), so
      // no window. TravelTick turns away a complaint already before a consumer agency, so ATIA comes
      // first for them.
      { ...consumerAgency, applies: { only: ["webjet", "flight_centre"] } },
      {
        ...consumerAgency,
        after: {
          days: 10,
          count: "business",
          basis: "inferred",
          why: "no law sets a wait: the state agencies' own guidance says about 10 working days (Queensland, WA, and Consumer Affairs Victoria's letter), and the ACCC's letter tool 5, 10 or 15",
          source:
            "https://www.qld.gov.au/community/fair-trading/consumer-rights-complaints-and-scams/make-a-consumer-complaint/talk-to-business-first",
        },
        applies: {
          only: [
            "expedia_au",
            "wotif",
            "booking_com_au",
            "trip_com",
            "agoda_au",
          ],
        },
      },
      {
        // No tribunal asks for a wait, only outer limits; counsel first on anything drafted for
        // one, so its link and plain words only, on their choice (ESW7).
        id: "tribunal",
        kind: "portal",
        who: "your state or territory's tribunal or court for small consumer claims",
        // The ACCC's own list of each state's and territory's small-claims tribunal or court.
        url: "https://www.accc.gov.au/contact-us/other-helpful-agencies/small-claims-tribunals",
        source:
          "https://ncat.nsw.gov.au/case-types/consumers-and-businesses/consumer-claims.html",
        choice: true,
        regions: [
          {
            region: "nsw",
            who: "the NSW Civil and Administrative Tribunal (NCAT)",
            url: "https://ncat.nsw.gov.au/case-types/consumers-and-businesses/consumer-claims.html",
            source:
              "https://ncat.nsw.gov.au/case-types/consumers-and-businesses/consumer-claims.html",
          },
          {
            region: "vic",
            who: "the Victorian Civil and Administrative Tribunal (VCAT)",
            url: "https://www.vcat.vic.gov.au/case-types/goods-and-services/apply-goods-and-services",
            source:
              "https://www.vcat.vic.gov.au/case-types/goods-and-services/apply-goods-and-services",
          },
          {
            region: "qld",
            who: "the Queensland Civil and Administrative Tribunal (QCAT)",
            url: "https://www.qcat.qld.gov.au/case-types/consumers-traders-and-businesses/consumer-and-trader-dispute-process/consumer-and-trader-disputes",
            source:
              "https://www.qcat.qld.gov.au/case-types/consumers-traders-and-businesses/consumer-and-trader-dispute-process/consumer-and-trader-disputes",
          },
        ],
      },
    ],
  },
];

const governs: EscalationBook["governs"] = [
  {
    over: "airline",
    under: "booking_site",
    about:
      /\b(?:bag|bags|baggage|luggage|check[- ]?in|checked[- ]?in|through[- ]?check|recollect|transfer)\b/iu,
    why: "the airline flying you handles your bags and check-in, and the booking site only sold the ticket",
    source: "https://www.goindigo.in/baggage/baggage-transfer.html",
  },
];

// Working days (ESW9 to ESW11) ------------------------------------------------------------------

/**
 * The states and territories, and every zone each keeps (ESW11, ESW15). A zone one state alone keeps
 * tells where the person is. Sydney's zone is New South Wales's and the ACT's, so it tells neither:
 * a count there reads both their holidays, the latest end kept, and a portal step gives the national
 * page. An unknown zone, or one no state lists (Eucla's, or a link such as Australia/Canberra), could
 * be any state's: a count reads every state's, the latest end kept.
 */
const regions: WorkingDaysBook["regions"] = [
  {
    market: "au",
    region: "nsw",
    name: "New South Wales",
    zones: ["Australia/Sydney", "Australia/Broken_Hill", "Australia/Lord_Howe"],
  },
  {
    market: "au",
    region: "vic",
    name: "Victoria",
    zones: ["Australia/Melbourne"],
  },
  {
    market: "au",
    region: "qld",
    name: "Queensland",
    zones: ["Australia/Brisbane", "Australia/Lindeman"],
  },
  {
    market: "au",
    region: "wa",
    name: "Western Australia",
    zones: ["Australia/Perth"],
  },
  {
    market: "au",
    region: "sa",
    name: "South Australia",
    zones: ["Australia/Adelaide"],
  },
  {
    market: "au",
    region: "tas",
    name: "Tasmania",
    zones: ["Australia/Hobart"],
  },
  {
    market: "au",
    region: "act",
    name: "Australian Capital Territory",
    zones: ["Australia/Sydney"],
  },
  {
    market: "au",
    region: "nt",
    name: "Northern Territory",
    zones: ["Australia/Darwin"],
  },
];

/**
 * Full-day public holidays, each market's and state's as its own government lists them (ESW10):
 * no part-day, regional or bank-only holiday, and no date a page has not set. Australia's rows run
 * for 2026 and 2027, the years every state's page holds; outside a row's years only the weekend and
 * its yearly dates are left out of a count. So no window that would end past 31 December 2027 is
 * offered (ESW17): from early December 2027 Qantas's fifteen business days would, so extend every
 * row with 2028's dates before then. `pnpm ctl doctor` warns from 3 September 2027, and
 * `tests/docs/escalation-sources.test.ts` fails from early November.
 */
const holidays: WorkingDaysBook["holidays"] = [
  // India's three national holidays, every year: Republic Day, Independence Day and Mahatma
  // Gandhi's Birthday, which DoPT's order for 2027 names as the national holidays (paragraph 7) and
  // keeps with no substitute when one falls on a weekly off. State and festival holidays are not
  // counted (ESW10).
  {
    market: "in",
    dates: [],
    yearly: ["01-26", "08-15", "10-02"],
    years: [],
    source:
      "https://dopt.gov.in/static/uploads/2026/08/2ffd159748162a48c025f7e6ca5807d5.pdf",
  },
  // Australia's national days: those every state's and territory's own list below holds, the days
  // of section 115 of the Fair Work Act 2009 as each state keeps them (a state's substitute day
  // stands in for the day itself there).
  {
    market: "au",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-04-03",
      "2026-04-06",
      "2026-04-25",
      "2026-12-25",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-26",
      "2027-03-28",
      "2027-03-29",
      "2027-12-25",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source: "https://www.legislation.gov.au/C2009A00028/latest/text",
  },
  // NSW: read on the page.
  {
    market: "au",
    region: "nsw",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-04-03",
      "2026-04-04",
      "2026-04-05",
      "2026-04-06",
      "2026-04-25",
      "2026-04-27",
      "2026-06-08",
      "2026-10-05",
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-26",
      "2027-03-27",
      "2027-03-28",
      "2027-03-29",
      "2027-04-25",
      "2027-04-26",
      "2027-06-14",
      "2027-10-04",
      "2027-12-25",
      "2027-12-26",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source: "https://www.nsw.gov.au/about-nsw/public-holidays",
  },
  // VIC: the search index's copy, checked against the Public Holidays Act 1993; the Friday before the 2027 AFL Grand Final is not yet set, so it is not here.
  {
    market: "au",
    region: "vic",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-03-09",
      "2026-04-03",
      "2026-04-04",
      "2026-04-05",
      "2026-04-06",
      "2026-04-25",
      "2026-06-08",
      "2026-09-25",
      "2026-11-03",
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-08",
      "2027-03-26",
      "2027-03-27",
      "2027-03-28",
      "2027-03-29",
      "2027-04-25",
      "2027-06-14",
      "2027-11-02",
      "2027-12-25",
      "2027-12-26",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source:
      "https://business.vic.gov.au/business-information/public-holidays/victorian-public-holidays-2026",
  },
  // QLD: read on the page; the Royal Queensland Show, Brisbane's alone, is not here.
  {
    market: "au",
    region: "qld",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-04-03",
      "2026-04-04",
      "2026-04-05",
      "2026-04-06",
      "2026-04-25",
      "2026-05-04",
      "2026-10-05",
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-26",
      "2027-03-27",
      "2027-03-28",
      "2027-03-29",
      "2027-04-26",
      "2027-05-03",
      "2027-10-04",
      "2027-12-25",
      "2027-12-26",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source: "https://www.qld.gov.au/recreation/travel/holidays/public",
  },
  // WA: read on the page.
  {
    market: "au",
    region: "wa",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-03-02",
      "2026-04-03",
      "2026-04-05",
      "2026-04-06",
      "2026-04-25",
      "2026-04-27",
      "2026-06-01",
      "2026-09-28",
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-01",
      "2027-03-26",
      "2027-03-28",
      "2027-03-29",
      "2027-04-25",
      "2027-04-26",
      "2027-06-07",
      "2027-09-27",
      "2027-12-25",
      "2027-12-26",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source:
      "https://www.wa.gov.au/service/employment/workplace-arrangements/public-holidays-western-australia",
  },
  // SA: read on the page; the evening part-days are not here.
  {
    market: "au",
    region: "sa",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-03-09",
      "2026-04-03",
      "2026-04-04",
      "2026-04-05",
      "2026-04-06",
      "2026-04-25",
      "2026-06-08",
      "2026-10-05",
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-08",
      "2027-03-26",
      "2027-03-27",
      "2027-03-28",
      "2027-03-29",
      "2027-04-25",
      "2027-06-14",
      "2027-10-04",
      "2027-12-25",
      "2027-12-26",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source: "https://www.safework.sa.gov.au/resources/public-holidays",
  },
  // TAS: the search index's copy, checked against the Statutory Holidays Act 2000; Easter Tuesday, for the state's own service alone, and the regional days are not here.
  {
    market: "au",
    region: "tas",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-03-09",
      "2026-04-03",
      "2026-04-06",
      "2026-04-25",
      "2026-06-08",
      "2026-12-25",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-08",
      "2027-03-26",
      "2027-03-28",
      "2027-03-29",
      "2027-04-25",
      "2027-06-14",
      "2027-12-25",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source:
      "https://worksafe.tas.gov.au/topics/laws-and-compliance/public-holidays",
  },
  // ACT: the search index's copy, checked against the Holidays Act 1958 and its 2026 declarations.
  {
    market: "au",
    region: "act",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-03-09",
      "2026-04-03",
      "2026-04-04",
      "2026-04-05",
      "2026-04-06",
      "2026-04-25",
      "2026-04-27",
      "2026-06-01",
      "2026-06-08",
      "2026-10-05",
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-08",
      "2027-03-26",
      "2027-03-27",
      "2027-03-28",
      "2027-03-29",
      "2027-04-25",
      "2027-04-26",
      "2027-05-31",
      "2027-06-14",
      "2027-10-04",
      "2027-12-25",
      "2027-12-26",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source:
      "https://www.act.gov.au/living-in-the-act/public-holidays-school-terms-and-daylight-saving",
  },
  // NT: the search index's copy, checked against the Public Holidays Act 1981.
  {
    market: "au",
    region: "nt",
    dates: [
      "2026-01-01",
      "2026-01-26",
      "2026-04-03",
      "2026-04-04",
      "2026-04-05",
      "2026-04-06",
      "2026-04-25",
      "2026-05-04",
      "2026-06-08",
      "2026-08-03",
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
      "2027-01-01",
      "2027-01-26",
      "2027-03-26",
      "2027-03-27",
      "2027-03-28",
      "2027-03-29",
      "2027-04-26",
      "2027-05-03",
      "2027-06-14",
      "2027-08-02",
      "2027-12-25",
      "2027-12-26",
      "2027-12-27",
      "2027-12-28",
    ],
    years: [2026, 2027],
    source: "https://nt.gov.au/nt-public-holidays",
  },
];

/** The public holidays and states a count of working days reads (ESW9 to ESW11). */
export const workingDays: WorkingDaysBook = Object.freeze({
  holidays,
  regions,
});

export const escalationBook: EscalationBook = Object.freeze({
  organisations,
  ladders,
  governs,
  workingDays,
});
