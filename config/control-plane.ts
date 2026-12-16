/**
 * One file decides what runs where. See docs/architecture.md sections 4 and 5.
 *
 * Common edits, each a single line:
 * - Rename the product: `product.name`.
 * - Switch a market's vendor: its `stack`.
 * - Switch one model in one market: `overrides: { llm: { routes: { openai: { reply: { model: "..." } } } } }`.
 * - The models every route runs on, per vendor and region: `config/models.ts`; the stacks:
 *   `config/stacks.ts`; the feature switches every market starts from: `config/features.ts`.
 * - Toggle without a deploy: `pnpm ctl set markets.au.channels.imessage.enabled false --reason "..."`.
 * - See why something is allowed: `pnpm ctl explain --market au --port llm`.
 *
 * Launch data policies are honest on purpose. Processing on direct OpenAI is
 * GLOBAL, so each launch market allows GLOBAL outright and no in-country claim
 * is made anywhere. Data at rest sits in this cell, so a market outside the US
 * states that it accepts the US.
 *
 * Every market starts at `waitlist` or below, and moves up with `pnpm ctl set` once
 * `pnpm ctl compliance --market <id>` says nothing stands in its way. `pnpm ctl doctor` fails
 * a market set above what its obligations allow, and the gate holds it down either way.
 */
import { defineControlPlane } from "@core/control-plane/define";
import type { ControlPlaneInput, DataPolicy } from "@core/control-plane/types";
import { copy } from "./copy";
import {
  crmConnectorFeatures,
  launchFeatures,
  speakUpFeatures,
  workConnectorFeatures,
} from "./features";
import { buildMarkets, placeReading, unreviewedRegimes } from "./markets";
import { closedBeta, costLimits } from "./settings";
import {
  coverageDomains,
  coverageTableListings,
  withMarketChains,
} from "./market-coverage";
import { regimeLadder } from "./regimes";
import { routeEvals } from "./route-evals";
import { stacks } from "./stacks";
import { tools } from "./tools";

const allExceptions: DataPolicy["namedExceptions"] = [
  "channel-platform",
  "public-web",
  "user-connector",
  "abuse-carveout",
  // It only ever applies at status `internal`, whatever is listed: see the policy engine.
  "open-retention",
  // A place, booking or payment service someone is dealing with. Decision BK3.
  "chosen-seller",
  // It only ever applies at status `internal`, whatever is listed: see the policy engine (CML10).
  "founders-test",
];

/** Direct OpenAI from a US cell. It promises no region, because it has none. */
const launchDataPolicy: DataPolicy = {
  allowProcessingIn: ["US", "GLOBAL"],
  allowAtRestIn: ["US"],
  allowMetadataIn: ["US", "GLOBAL"],
  requireNoTraining: true,
  requireZdrFor: [],
  minEnforcement: "none",
  namedExceptions: allExceptions,
};

const launchChannels = {
  telegram: { enabled: true },
  // `rcs` lets a sender on RCS through on this market. It is the first channel after
  // launch and stays off until Linq's documentation says how its lines are provisioned.
  imessage: { enabled: true, rcs: false },
  whatsapp: { enabled: false },
  // The framework's own channel, for an evaluation on a development server. Nobody is served there.
  web: { enabled: false },
};

/**
 * What one person may cost a day in Australia, the US and Canada, the same shape as India's.
 * $1.00, degrading to the small model at 80 cents. A judgement: India's 34-message conversation
 * cost about $0.09 to $0.11 (H12), a 15-step browser task about $0.085 and a warm turn under a
 * cent, so a heavy day of 200 messages and three tasks is about $0.86. To be read against real
 * use before a public launch. Decision AB2. A founder at `internal` gets $30 a day (SC7; $10 by
 * the founders' ruling N11 of 2026-11-10, raised on 2026-11-21 when the top model went on the
 * strongest route, decision LL10).
 *
 * Past the line chat stays on `reply`, tools off, capped and hedged, and only the routes with tools
 * step down: `memory` has none of those guards, left 19 of 200 replies empty where words were due,
 * and saves about $0.0006 a chat reply (DEGRADE-ROUTE, decision SS4, amending AB2 and H12).
 */
const fullPriceSpend = {
  ceilingMicros: 1_000_000,
  window: "day",
  degradeAt: 0.8,
  degradeRoutes: { coordinator: "memory", deep: "memory" },
  unknownCallMicros: costLimits.unknownCallMicros,
  internalCeilingMicros: 30_000_000,
} as const;

/**
 * The live view where logged-in steps may follow under a recorded sign-off: every reason
 * (plan 3.15). Keeping a sign-in waits on that sign-off too, since it is account automation.
 */
const liveViewEveryPurpose = {
  purposes: {
    captcha: true,
    two_factor: true,
    three_ds: true,
    login: true,
    details: true,
    person_asked: true,
  },
  agentContinuesSignedIn: true,
  keepSignedIn: false,
};

/** Where no logged-in step may follow: a check, or details they would rather type, only. */
const liveViewChecksOnly = {
  purposes: { captcha: true, details: true },
};

/** What every market serves with once it opens, until `specifics` says otherwise. */
const marketBase = {
  stack: "openai-direct",
  channels: launchChannels,
  features: launchFeatures,
  dataPolicy: launchDataPolicy,
  // A partner rail and the person paying on their own device work everywhere. A market adds more.
  payments: { modes: ["partner", "handoff"], railsAt: [] },
  disclosure: "Hey, I'm {{name}}, an AI agent, not a person.",
  // 90 days from when the regimes were read. Past it a market falls back to waitlist.
  reviewBy: "2027-02-02",
};

type MarketInput = ControlPlaneInput["markets"][string];

/** A US cell cannot keep this: its at-rest location is only ever the country itself. */
function inCountryStorage(country: string): Partial<MarketInput> {
  return {
    dataPolicy: {
      ...launchDataPolicy,
      allowAtRestIn: [`country:${country}`],
    },
    holds: [
      {
        id: "in-country-storage",
        ceiling: "waitlist",
        reason:
          "Its law may require data about its citizens to be stored in the country, so it stays off a US deployment.",
        source: `https://www.dlapiperdataprotection.com/index.html?t=transfer&c=${country}`,
      },
    ],
  };
}

const strictWhereHeld: DataPolicy = {
  allowProcessingIn: ["EEA+CH"],
  allowAtRestIn: ["EEA+CH"],
  allowMetadataIn: ["EEA+CH", "GLOBAL"],
  requireNoTraining: true,
  requireZdrFor: ["llm"],
  minEnforcement: "endpoint-bound",
  namedExceptions: ["channel-platform", "public-web", "user-connector"],
};

function inCountryPolicy(country: "BR" | "TR"): DataPolicy {
  return {
    allowProcessingIn: [`country:${country}`],
    allowAtRestIn: [`country:${country}`],
    allowMetadataIn: [`country:${country}`],
    requireNoTraining: true,
    requireZdrFor: [],
    minEnforcement: "endpoint-bound",
    namedExceptions: ["channel-platform", "public-web", "user-connector"],
  };
}

/** Opting out within 10 business days is what the US and Canada ask. A stop acts at once. */
const northAmericanMessages: MarketInput["proactive"] = {
  consent: "express_onboarding",
  promotional: "off",
  // The TCPA's solicitation hours, 8 a.m. to 9 p.m. where they are, for everything we start.
  quietHours: { start: "21:00", end: "08:00" },
  optOutBusinessDays: 10,
};

/** What differs about each market, by its id: what a person edits (`buildMarkets`). */
const marketSpecifics = withMarketChains({
  // Hosted login is built and gated behind a recorded sign-off (decision 27).
  us: {
    // The founders' stack at `internal` (ORV11). `"openrouter-best"` would move replies to Opus (BM10).
    internalStack: "openrouter-fallback",
    accountAutomation: "allowed_with_signoff",
    accountAutomationSignoff: "us-cfaa/counsel-signs-hosted-login",
    // Buying and booking in hand-back mode: they pay on their own device (BK10).
    features: {
      ...launchFeatures,
      ...speakUpFeatures,
      ...workConnectorFeatures,
      ...crmConnectorFeatures,
      liveView: true,
      payments: true,
      browserRecipes: true,
      // Only while this market stands at `internal` (decision RV1).
      realSiteBrowsing: true,
    },
    browser: {
      liveView: liveViewEveryPurpose,
    },
    payments: { modes: ["partner", "link_token", "handoff"], railsAt: [] },
    spend: fullPriceSpend,
    safety: {
      crisisResource: "988",
      // Washington and Oregon ask for referral counts and have no market of their own.
      // Read against public summaries of the North American plan on 2026-11-05, and not
      // NANPA's own assignments. An area code says where a number was issued, no more.
      reportingStates: {
        WA: ["206", "253", "360", "425", "509", "564"],
        OR: ["458", "503", "541", "971"],
      },
    },
    proactive: northAmericanMessages,
  },
  // The area codes below were checked on 2026-11-05 against the public lists of the North
  // American plan. A new overlay lands on the country until it is added here, and the
  // regulator is still deciding on one for California's 626.
  // New York runs without personal memory or persona until a certified method is live or its
  // later date is confirmed. A sign-off cannot change this: its age block can.
  "us-ny": {
    subdivision: {
      of: "us",
      code: "US-NY",
      areaCodes: [
        "212",
        "315",
        "329",
        "332",
        "347",
        "363",
        "465",
        "516",
        "518",
        "585",
        "607",
        "624",
        "631",
        "646",
        "680",
        "716",
        "718",
        "838",
        "845",
        "914",
        "917",
        "929",
        "934",
      ],
    },
    age: {
      legal: 18,
      assurance: "verify_two_methods",
      unverifiedMode: "no_personal_memory_no_persona",
    },
    // Part 700.7(b) keeps the outcome of an age check for 5 years, and nothing else of it.
    retention: {
      mode: "abuse_logs_30d",
      messagesDays: 90,
      tracesDays: 35,
      infrastructureLogsDays: 180,
      auditMonths: [13, 24, 60],
      attachmentHours: 24,
      screenshotDays: 7,
      memoryIdleMonths: 12,
      consentKeptMonths: 60,
      floors: [
        {
          class: "age",
          days: 1826,
          obligation: "us-ny-art48/certified-age-method",
          basis:
            "New York's Part 700.7(b) keeps an age check's outcome for 5 years, even after a deletion, and everything else about it is deleted at once. This is our reading of it.",
        },
      ],
    },
  },
  // An estimate or verification is due in California and Colorado by 2027-01-01.
  "us-ca": {
    subdivision: {
      of: "us",
      code: "US-CA",
      areaCodes: [
        "209",
        "213",
        "279",
        "310",
        "323",
        "341",
        "350",
        "357",
        "369",
        "408",
        "415",
        "424",
        "442",
        "510",
        "530",
        "559",
        "562",
        "619",
        "626",
        "628",
        "650",
        "657",
        "661",
        "669",
        "707",
        "714",
        "738",
        "747",
        "760",
        "805",
        "818",
        "820",
        "831",
        "837",
        "840",
        "858",
        "909",
        "916",
        "925",
        "949",
        "951",
      ],
    },
    age: {
      legal: 18,
      assurance: "estimate",
      effectiveFrom: "2027-01-01",
      unverifiedMode: "blocked",
    },
  },
  "us-co": {
    subdivision: {
      of: "us",
      code: "US-CO",
      areaCodes: ["303", "719", "720", "748", "970", "983"],
    },
    age: {
      legal: 18,
      assurance: "estimate",
      effectiveFrom: "2027-01-01",
      unverifiedMode: "blocked",
    },
  },
  ca: {
    accountAutomation: "allowed_with_signoff",
    accountAutomationSignoff:
      "ca-criminal-code-342-1/keep-colour-of-right-evidence",
    // Buying and booking in hand-back mode: they pay on their own device (BK10).
    features: {
      ...launchFeatures,
      ...speakUpFeatures,
      ...workConnectorFeatures,
      liveView: true,
      payments: true,
      browserRecipes: true,
      realSiteBrowsing: true,
    },
    browser: { liveView: liveViewEveryPurpose },
    payments: { modes: ["partner", "link_token", "handoff"], railsAt: [] },
    spend: fullPriceSpend,
    safety: { crisisResource: "988" },
    proactive: northAmericanMessages,
  },
  // Waitlist until the French version and its privacy impact assessment exist.
  "ca-qc": {
    wave: 2,
    target: undefined,
    subdivision: {
      of: "ca",
      code: "CA-QC",
      areaCodes: [
        "263",
        // Not in service until 2027-02-27.
        "273",
        "354",
        "367",
        "418",
        "438",
        "450",
        "468",
        "514",
        "579",
        "581",
        "819",
        "873",
      ],
    },
    holds: [
      {
        id: "quebec-french-and-pia",
        ceiling: "waitlist",
        reason:
          "Québec stays on waitlist until the French version and a privacy impact assessment exist.",
        source: "https://www.legisquebec.gouv.qc.ca/en/document/cs/p-39.1",
      },
    ],
  },
  // Each service's own site gives its number, read on 2026-11-05: lifeline.org.au, 1737.org.nz
  // and sos.org.sg. India's own site would not open, so Tele-MANAS rests on other listings.
  au: {
    // The founders' stack at `internal` (ORV11). `"openrouter-best"` would move replies to Opus (BM10).
    internalStack: "openrouter-fallback",
    safety: { crisisResource: "Lifeline, 13 11 14" },
    features: {
      ...launchFeatures,
      ...speakUpFeatures,
      ...workConnectorFeatures,
      ...crmConnectorFeatures,
      liveView: true,
      browserRecipes: true,
      realSiteBrowsing: true,
      // The beta set (N15, decision SS6): pictures, each marked as made by AI (VS3); groups,
      // for the person who added the agent and only when they talk to it (GR1 to GR7); and
      // buying and booking with the person paying on their own device, and nothing else.
      imageGeneration: true,
      imageEdits: true,
      groupChats: true,
      payments: true,
    },
    payments: { modes: ["handoff"], railsAt: [] },
    browser: { liveView: liveViewChecksOnly },
    // Short retention for what third parties say in a group.
    groups: { contextHours: 6 },
    // First launch, wave 1, closed beta first (founder decision 2026-11-06). Testers come in
    // only through `pnpm ctl beta invite` or `/invite`, and no more than this. Decision LB2.
    // Testers pass on no places themselves since the closed beta: the founders pick every
    // tester from the waitlist (the founders, 2026-11-24, CBT11; was 3, decision OB2).
    beta: {
      allowlist: [],
      inviteCap: 25,
      invitesEach: closedBeta.testerInvitesEach,
    },
    spend: fullPriceSpend,
    // The draft children's privacy code is read here as stop on any minor signal, and an
    // operator gets a case to decide about deleting, because a sentence alone deletes nobody.
    age: {
      legal: 18,
      assurance: "neutral_self_declare",
      unverifiedMode: "full",
      deleteBelow: 18,
    },
  },
  nz: { safety: { crisisResource: "Need to talk, 1737" } },
  sg: { safety: { crisisResource: "Samaritans of Singapore, 1767" } },
  // A market the file opens to a few invited testers (decision ETP1): it stands at `internal` by a
  // control-plane row, as the founders' own markets do, and takes invited testers only through
  // `pnpm ctl beta accept`, a handful at most.
  et: {
    beta: {
      allowlist: [],
      inviteCap: 5,
      invitesEach: closedBeta.testerInvitesEach,
    },
  },
  // The closed beta's one market of places alone (decisions CBA1 to CBA7, CBA14): no number resolves
  // here, and `pnpm ctl beta accept` seats one named number in it from every market the file reads
  // as a seat (`seatsFrom`, computed by `buildMarkets`): the seatable countries, every held market, a
  // stricter reading of residency and every country the vendor's list does not confirm, never a
  // sanctioned or vendor-refused one (the founder's ruling of 2026-12-07).
  // It names no crisis line, since nobody has confirmed one for every country it seats from, and
  // keeps Australia's group and live-view limits, since this host keeps its data there.
  "closed-beta": {
    placesOnly: true,
    countries: [],
    regimes: unreviewedRegimes,
    // No internal stack of its own: like et (ETP1) it answers on the default one, since the
    // founders' three alone name theirs (ORF3, ORV11, BM1).
    safety: { crisisResource: null },
    age: {
      legal: 18,
      assurance: "neutral_self_declare",
      unverifiedMode: "full",
      deleteBelow: 18,
    },
    spend: fullPriceSpend,
    // The person pays on their own device, and no rail that moves money is ever on (FD1, CBT2).
    payments: { modes: ["handoff"], railsAt: [] },
    features: {
      ...launchFeatures,
      ...speakUpFeatures,
      ...workConnectorFeatures,
      ...crmConnectorFeatures,
      liveView: true,
      browserRecipes: true,
      realSiteBrowsing: true,
      imageGeneration: true,
      imageEdits: true,
      groupChats: true,
      payments: true,
    },
    groups: { contextHours: 6 },
    browser: { liveView: liveViewChecksOnly },
    // It keeps no waitlist of its own: a number from elsewhere is on its own market's.
    decline: { mode: "no_capture" },
    // Ten places: at a tester's day of $3 (`closedBeta.testerDailyCeilingMicros`) at most $30 a
    // day, one founder's day, and inside Google's 100 lifetime places beside the other caps.
    beta: {
      allowlist: [],
      inviteCap: 10,
      invitesEach: closedBeta.testerInvitesEach,
    },
  },
  // Closed and capped, Telegram first, no OTP or PIN relay, UPI only as a user-approved link.
  in: {
    // The founders' stack at `internal` (ORV11). `"openrouter-best"` would move replies to Opus (BM10).
    internalStack: "openrouter-fallback",
    accountAutomation: "official_rails_only",
    // The page's tap attests 18 or older until DPDP rule 10 binds (FI5), not Telegram-first.
    age: {
      legal: 18,
      assurance: "neutral_self_declare",
      unverifiedMode: "full",
      signupAttestation: { until: "2027-05-13" },
    },
    // The closed beta's cap on people, beside its cap on spend below. Decision LB2.
    // The founders pick every tester from the waitlist (CBT11; was 3, decision OB2).
    beta: {
      allowlist: [],
      inviteCap: 25,
      invitesEach: closedBeta.testerInvitesEach,
    },
    // Checkout hand-back and UPI links, which their own app opens (BK10).
    features: {
      ...launchFeatures,
      ...speakUpFeatures,
      loginCodes: false,
      liveView: true,
      payments: true,
      browserRecipes: true,
      realSiteBrowsing: true,
      // Groups at beta, owner-only (N15, SS6). Pictures wait on the synthetic-media labelling
      // rule, so `imageGeneration` stays off here.
      groupChats: true,
    },
    // A login or a code is theirs to finish, and the agent does not carry on signed in.
    browser: { liveView: liveViewChecksOnly },
    payments: { modes: ["partner", "handoff", "upi_link"], railsAt: [] },
    safety: { crisisResource: "Tele-MANAS, 14416" },
    // A guess left alone goes wrong here: on poor audio Hindi and Hinglish came out as
    // made-up English. A hint left clean Tamil, Bengali and Spanish as they were.
    speechLanguages: ["hi", "en"],
    // The closed beta's cap, per person per day, a judgement from what a subscription here
    // could net. A 34-message conversation cost about
    // $0.09 to $0.11, so $0.10 cut off ordinary use. Decision H12; founders at internal SC7.
    // $0.60 since N11 (decision SS6): at $0.25 a job was let have $0.225 after chat's tenth,
    // under a research job's measured $0.18 to $0.31 and a shopping job's $0.20, so an
    // Indian tester's first such ask stopped on its budget; $0.54 pays for any one of them.
    spend: { ...fullPriceSpend, ceilingMicros: 600_000 },
    // Research 5.2: live data goes when asked or at 90 days, and from that date what the
    // rule reaches moves somewhere nothing here can read, until a year from processing.
    retention: {
      mode: "abuse_logs_30d",
      messagesDays: 90,
      tracesDays: 35,
      infrastructureLogsDays: 180,
      auditMonths: [13, 24, 60],
      attachmentHours: 24,
      screenshotDays: 7,
      memoryIdleMonths: 12,
      consentKeptMonths: 12,
      floors: [
        {
          class: "messages",
          days: 365,
          from: "2027-05-13",
          obligation: "in-dpdp/one-year-retention-floor",
          basis:
            "India's DPDP rules, r8(3), read literally: kept for a year from processing even after someone deletes their account, and then erased. Whether message bodies are in scope is not settled.",
        },
        {
          class: "traces",
          days: 365,
          from: "2027-05-13",
          obligation: "in-dpdp/one-year-retention-floor",
          basis:
            "India's DPDP rules, r8(3): logs of the processing are kept a year, and then erased. This is our reading of it.",
        },
        {
          class: "infrastructure_logs",
          days: 365,
          from: "2027-05-13",
          obligation: "in-dpdp/one-year-retention-floor",
          basis:
            "India's DPDP rules, r6(1)(e) and r8(3). CERT-In's 180 days binds until then. This is our reading of it.",
        },
        {
          class: "audit",
          days: 365,
          from: "2027-05-13",
          obligation: "in-dpdp/one-year-retention-floor",
          basis:
            "India's DPDP rules, r8(3), read as a ceiling too: ledger rows here end at a year, and a consent that still stands stays on the consent ledger. This is our reading of it.",
        },
      ],
      basis:
        "India's DPDP rules set a one-year hold from about 2027-05-13, and CERT-In asks for 180 days of logs now. This is our reading of it.",
      zeroClaimNeeds: "in-dpdp/one-year-retention-floor",
    },
  },
  jp: { accountAutomation: "user_approved_per_site" },
  // What leaves the service to someone else says so in Korean (Art 31, Decree Art 23). A config
  // edit changes the wording.
  kr: {
    accountAutomation: "official_rails_only",
    notices: {
      thirdParty: "저는 {{user}}님의 AI 어시스턴트입니다.",
      thirdPartyNoName:
        "저는 요청하신 분을 대신해 글을 쓰는 AI 어시스턴트입니다.",
      outputLabel: "AI가 작성한 내용입니다.",
    },
  },
  // Held like the EEA. Their policies state what serving them honestly needs, so flipping
  // `status` alone cannot turn on a route that breaks the promise.
  eu: {
    channels: { ...launchChannels, whatsapp: { enabled: true } },
    dataPolicy: strictWhereHeld,
    // A flight and a hotel sold together can make us the organiser of a package.
    travel: { oneServicePerTrip: true, flightsBy: "any" },
  },
  ch: { dataPolicy: strictWhereHeld },
  // Crown dependencies share +44. Some UK mobile ranges resolve to them. OpenAI's list does
  // not name them, and that is no hold here, because this policy already refuses OpenAI.
  uk: {
    holds: [],
    // The same package rule, and flights by link only, because of ATOL.
    travel: { oneServicePerTrip: true, flightsBy: "deep_link" },
    dataPolicy: {
      ...strictWhereHeld,
      allowProcessingIn: ["UK", "EEA+CH"],
      allowAtRestIn: ["UK"],
      allowMetadataIn: ["UK", "EEA+CH", "GLOBAL"],
    },
  },
  br: {
    channels: { ...launchChannels, whatsapp: { enabled: true } },
    dataPolicy: inCountryPolicy("BR"),
    age: {
      legal: 18,
      assurance: "verify_two_methods",
      unverifiedMode: "blocked",
    },
    // Six calendar months can run to 184 days, which is past the 180 everyone else has.
    retention: {
      mode: "abuse_logs_30d",
      messagesDays: 90,
      tracesDays: 35,
      infrastructureLogsDays: 184,
      auditMonths: [13, 24, 60],
      attachmentHours: 24,
      screenshotDays: 7,
      memoryIdleMonths: 12,
      consentKeptMonths: 60,
      floors: [
        {
          class: "traces",
          days: 184,
          obligation: "br-marco-civil/application-logs-6-months",
          basis:
            "Brazil's Marco Civil keeps application access logs for 6 months, with no content, and a deletion request does not shorten that. This is our reading of it.",
        },
        {
          class: "infrastructure_logs",
          days: 184,
          obligation: "br-marco-civil/application-logs-6-months",
          basis:
            "Brazil's Marco Civil keeps application access logs for 6 months. These sit with the host, so its log settings have to say this. This is our reading of it.",
        },
      ],
      basis:
        "Brazil's Marco Civil sets a 6-month floor on access logs, and a deletion receipt has to say so. This is our reading of it.",
    },
  },
  tr: {
    channels: { ...launchChannels, whatsapp: { enabled: true } },
    dataPolicy: inCountryPolicy("TR"),
  },
  // Off a US deployment because of in-country storage rules (decision 33).
  uz: inCountryStorage("UZ"),
  kz: inCountryStorage("KZ"),
  tm: inCountryStorage("TM"),
  sa: {
    holds: [
      {
        id: "final-rule-pending",
        ceiling: "waitlist",
        reason:
          "Saudi Arabia waits for the final text of its draft PDPL amendments, which would require in-Kingdom storage.",
        source:
          "https://www.clydeco.com/en/insights/2026/10/sdaia-publishes-draft-amendments-to-the-pdpl",
      },
    ],
  },

  // Local development only. It has no countries, so no phone number reaches it, and
  // production refuses it outright. Its data policy is global because all it carries
  // is synthetic text.
  dev: {
    status: "live",
    devOnly: true,
    countries: [],
    regimes: [],
    reviewBy: undefined,
    channels: { simulator: { enabled: true }, web: { enabled: true } },
    // A browser that opens nothing, so the worker's path runs with no vendor.
    // And a folder for attachments, because it carries nothing that needs a bucket.
    overrides: { browser: ["simulated-browser"], blob: ["local-fs"] },
    // Our own testing, as at status `internal`: the end-to-end runs send the same message
    // again and again on purpose. `tests/abuse/pipeline.test.ts` runs them on (decision AB7).
    // Its browser opens nothing, so real sites are as at `internal` (RV1).
    features: {
      ...launchFeatures,
      ...workConnectorFeatures,
      ...crmConnectorFeatures,
      rateLimit: false,
      abuseGuard: false,
      realSiteBrowsing: true,
      // Made-up files and fixture pages only, as everything here is (AC3, AC4).
      videoUnderstanding: true,
      videoLinks: true,
      actionCards: true,
      voiceChecklist: true,
      // Made-up money rows, invoices and payouts only (9B, MO1, MO13).
      moneyDesk: true,
      stripeConnector: true,
    },
    dataPolicy: {
      ...launchDataPolicy,
      allowProcessingIn: ["GLOBAL"],
      allowAtRestIn: ["GLOBAL"],
      allowMetadataIn: ["GLOBAL"],
    },
  },
});

/** Every country a market, and what differs about each (`buildMarkets`). */
const fileMarkets = buildMarkets({
  base: marketBase,
  held: { decline: { mode: "no_capture" } },
  // It serves nobody and lists no channel, so a door never counts it as somewhere to serve.
  denied: { channels: {}, decline: { mode: "refuse" } },
  specifics: marketSpecifics,
});

/**
 * What `pnpm ctl beta accept` may do with a number from this market, as the file reads it (CBA8,
 * CBA14): seat it, place it in its own market, or refuse it with the plain reason (`placeReading`).
 */
export function filePlaceReading(id: string) {
  return placeReading(
    { markets: fileMarkets, specifics: marketSpecifics, base: marketBase },
    id
  );
}

export default defineControlPlane({
  // agentHandle is reserved: nothing reads it at run time (FCS29).
  product: { name: "UltraAgent", agentHandle: "ultraagent" },
  copy,
  // Telegram's consent and number in one tap, "Agree and share my number" (FI4, PO1).
  door: { mergedConsent: true },
  // Public, and each says only what the code does. See `core/control-plane/copy-defaults.ts`.
  pages: {
    crisisProtocol: "/trust/crisis",
    healthPolicy: "/trust/health",
    terms: "/trust/terms",
  },
  // Where a hosted page's contact block points: a map by address, and a WhatsApp order with its
  // message filled in (HX186). Each opens the app on a phone, or its page.
  hostedPages: {
    contactLinks: {
      map: "https://maps.google.com/",
      whatsapp: "https://wa.me/",
    },
  },
  cell: { id: "us-1", atRest: "US", metadata: "US" },
  requiredPorts: ["llm", "channel"],
  stacks,
  regimes: regimeLadder,
  // Every country is a market, from `config/regimes/countries.json`. This is what differs.
  markets: fileMarkets,
  // What a person confirmed in an account the code cannot read: the operator of this deployment,
  // in their own vendor accounts. None ships: whoever runs the code records each one here after
  // checking their own account, and until then every adapter that rests on one is denied wherever
  // a market requires no training (the development market is exempt). Each one lapses after 90
  // days, and a lapse denies the adapters that rest on it. `pnpm ctl doctor` names each one
  // missing and exactly what to check. See docs/architecture.md section 5.
  attestations: {},
  // What `pnpm eval:route` measured: `config/route-evals.ts`.
  routeEvals,
  // Anything with an effect needs a rule that says so. No match means deny.
  gated: [{ effectClass: ["reversible", "irreversible"] }],
  rules: [
    {
      id: "allow-reversible",
      when: { effectClass: "reversible" },
      effect: "allow",
    },
    {
      id: "approve-irreversible",
      when: { effectClass: "irreversible" },
      effect: "require_approval",
    },
    {
      id: "wa-general-purpose",
      when: { channel: "whatsapp", notMarket: ["eu", "br", "tr"] },
      effect: "deny",
      reason: "Meta allows general-purpose agents only where legally required",
    },
    // Off until the lane closes, as a court or Meta could close it at any time. Then
    // `pnpm ctl set rules.wa-lane-kill.enabled true` turns every market on WhatsApp to
    // the one narrow reply at once. The door stays open, so people still hear it.
    {
      id: "wa-lane-kill",
      when: { channel: "whatsapp" },
      effect: "deny",
      enabled: false,
      reason: "The general-purpose lane on WhatsApp is closed by kill switch",
    },
  ],
  tools,
  // Where the browser does not go by itself, by site and everything under it, from readings of
  // each site's terms and the cases around them. A site that refuses the browser or
  // shows a legal notice is added to `stops` as `human_only` as it happens (decision BW5).
  browser: {
    // Our own sites, beyond the names reserved for testing, open in every market (RV1). None yet.
    testSites: [],
    // Where the flight kind's browser starts, and reads its results into a card (CC4, WY1).
    flightSearch: {
      name: "Google Flights",
      address: "https://www.google.com/travel/flights",
      // Its country, language and currency, set from the market on every page of its site (RR8).
      marketParams: { country: "gl", language: "hl", currency: "curr" },
      // No site is tried next in this release (decision JF2): `fallbacks` takes the ordered list
      // (W26, ruling R9) once phase B names a site after a measured run and a reading of its terms.
    },
    // Where a table search starts, per market, and only where the table lets the browser go (C3).
    tableListings: coverageTableListings,
    domains: {
      // Reservation platforms. The person gets the link and books it themselves.
      "resy.com": "deep_link_only",
      "opentable.com": "deep_link_only",
      // Each country address of a held site needs its own row (BK-7).
      ...Object.fromEntries(
        [
          "co.uk",
          "ca",
          "com.au",
          "de",
          "jp",
          "ie",
          "com.mx",
          "nl",
          "ae",
          "sg",
          "hk",
        ].map((end) => [`opentable.${end}`, "deep_link_only" as const])
      ),
      "sevenrooms.com": "deep_link_only",
      "exploretock.com": "deep_link_only",
      "booking.com": "deep_link_only",
      "ebay.com": "deep_link_only",
      "united.com": "deep_link_only",
      // Tickets: finding them is fine, buying them by machine is what the ticket laws are about.
      "ticketmaster.com": "deep_link_only",
      "livenation.com": "deep_link_only",
      "stubhub.com": "deep_link_only",
      "axs.com": "deep_link_only",
      ...coverageDomains,
      // Banks that have said no to agents holding a login, and rail bookings that ban them.
      "chase.com": "blocked",
      "bankofamerica.com": "blocked",
      "irctc.co.in": "blocked",
      // LinkedIn's terms bar bots, and N21 is not confirmed: never opened by automation (8G).
      "linkedin.com": "blocked",
      "lnkd.in": "blocked",
    },
    stops: [],
  },
});
