/**
 * What a call has to keep, market by market (decision VOX9). Readings, written down so each can
 * be checked, and never a statement that a law is met or legal advice. A country not listed
 * here gets no calls at all (fail closed), and each listed one is off until the market turns the
 * calls feature on.
 *
 * What every market shares, and so every call does:
 * - The first sentence says it is an AI assistant and for whom (`callOpening`), and the agent says
 *   so again whenever asked.
 * - Businesses only, never a private person's phone, never an emergency number (`callRefusal`).
 * - Nothing is recorded as audio. A written note (the transcript) is kept only after the other side
 *   agrees at the start; if they decline, the agent says it keeps no note and ends the call, and
 *   the conversation is deleted unread except for that answer.
 * - Within the hours below where the business is, Monday to Saturday, never on a Sunday where the
 *   market's rules for automated calls leave Sundays out.
 * Pure.
 */
export interface CallMarketRule {
  readonly country: string;
  /** Hours where the business is, [from, to) on the 24-hour clock, per kind of day; null is never. */
  readonly hours: {
    readonly weekday: readonly [number, number];
    readonly saturday: readonly [number, number] | null;
    readonly sunday: readonly [number, number] | null;
  };
  /**
   * Said right after the opening, asking leave to keep a written note: the prompt registry's seed
   * for its words (registry batch 6, decision PRG194), so a market can be given words of its own by
   * a reviewed seed and never by a string here.
   */
  readonly noteConsent: string;
  /** What counsel is asked to confirm before the market's calls come on. */
  readonly counselQuestions: readonly string[];
  readonly readings: readonly {
    readonly law: string;
    readonly reading: string;
  }[];
}

/** "Is it alright if I keep a written note of this call for them?", as the registry words it. */
const askNote = "system/call.note-consent";

const usRule = {
  country: "US",
  hours: { weekday: [8, 21], saturday: [8, 21], sunday: [12, 18] },
  noteConsent: askNote,
  counselQuestions: [
    "Is a non-marketing call to a business's listed landline or mobile, with an artificial voice and the caller identified first, outside the TCPA's prior-consent rule for calls to wireless numbers, or does a business's mobile need prior express consent?",
    "Does 47 CFR 64.1200(b) require a callback number in the call, and is the agent's own number enough?",
    "Is asking for leave to keep a written transcript at the start enough in all-party-consent states (California, Florida, Illinois, Maryland, Massachusetts, Montana, New Hampshire, Pennsylvania, Washington)?",
  ],
  readings: [
    {
      law: "TCPA, 47 U.S.C. 227, and the FCC's February 2024 declaratory ruling",
      reading:
        "An AI-generated voice is an artificial voice under the TCPA, so the TCPA's rules on artificial-voice calls apply to every call.",
    },
    {
      law: "47 CFR 64.1200(b)",
      reading:
        "An artificial-voice message states at its beginning who is responsible for the call, and a telephone number for them.",
    },
    {
      law: "State all-party consent laws (e.g. California Penal Code 632)",
      reading:
        "Recording a confidential call needs every party's consent in some states, so the strictest reading is applied everywhere: leave is asked first.",
    },
    {
      law: "California Business and Professions Code 17941 (bot disclosure)",
      reading:
        "A bot must not mislead about being a bot; the opening says it is an AI.",
    },
  ],
} as const satisfies CallMarketRule;

const inRule = {
  country: "IN",
  hours: { weekday: [10, 19], saturday: [10, 19], sunday: null },
  noteConsent: askNote,
  counselQuestions: [
    "Is a call on a consumer's behalf to a business, about that consumer's own booking or refund, a transactional or service call and not a commercial communication under TRAI's TCCCPR 2018 and its 2024 and 2025 amendments, and can it be placed from an ordinary 10-digit number rather than a 140 or 160 series?",
    "Do TRAI's 2024 directions on unregistered callers using SIP and PRI lines reach an AI agent's calls on a consumer's behalf?",
    "Does asking leave to keep a written note at the start meet the DPDP Act 2023's notice and consent for the business staff's words, and the privacy reading of Article 21 (Puttaswamy)?",
  ],
  readings: [
    {
      law: "TRAI Telecom Commercial Communications Customer Preference Regulations, 2018",
      reading:
        "Rules for commercial calls, including the hours they may be made; a service call on someone's own booking is read as outside them, and kept to business hours anyway.",
    },
    {
      law: "Digital Personal Data Protection Act, 2023",
      reading:
        "The business staff's words are personal data; notice is given and leave asked before a note is kept, and it is deleted on the vendor's side once read.",
    },
  ],
} as const satisfies CallMarketRule;

const gbRule = {
  country: "GB",
  hours: { weekday: [9, 20], saturday: [9, 17], sunday: null },
  noteConsent: askNote,
  counselQuestions: [
    "Is a non-marketing automated call to a business outside PECR regulation 19's consent rule for automated calling systems?",
    "Is asking leave at the start, with the note deleted at the vendor once read, transparent enough under UK GDPR Articles 13 and 14 for the staff member's words?",
  ],
  readings: [
    {
      law: "Privacy and Electronic Communications Regulations 2003, regulation 19",
      reading:
        "Automated calls for direct marketing need prior consent; ours are not marketing.",
    },
    {
      law: "UK GDPR, Article 13",
      reading:
        "The other side is told who is calling, why, and that a note is kept, at the start.",
    },
  ],
} as const satisfies CallMarketRule;

const auRule = {
  country: "AU",
  hours: { weekday: [9, 20], saturday: [9, 17], sunday: null },
  noteConsent: askNote,
  counselQuestions: [
    "Is a call on a consumer's own booking a telemarketing call under the Telemarketing and Research Calls Industry Standard 2017? Its hours are applied regardless.",
    "Do the state surveillance devices acts (several need all-party consent) treat a transcript kept with leave asked at the start as consented?",
  ],
  readings: [
    {
      law: "Telecommunications (Telemarketing and Research Calls) Industry Standard 2017",
      reading:
        "Calls 9 am to 8 pm on weekdays and 9 am to 5 pm on Saturdays, none on Sundays or national public holidays; adopted as our hours.",
    },
    {
      law: "Surveillance Devices Act 2007 (NSW) and other states' acts",
      reading:
        "Recording a private conversation can need every party's consent, so leave is asked first.",
    },
  ],
} as const satisfies CallMarketRule;

const caRule = {
  country: "CA",
  hours: { weekday: [9, 21], saturday: [10, 18], sunday: [10, 18] },
  noteConsent: askNote,
  counselQuestions: [
    "Are the CRTC's automatic dialing-announcing device rules met by a call that is not a solicitation, identifies the caller first and keeps these hours?",
  ],
  readings: [
    {
      law: "CRTC Unsolicited Telecommunications Rules, Part IV (ADAD)",
      reading:
        "An automated call identifies the caller at the start, and keeps 9 am to 9:30 pm on weekdays and 10 am to 6 pm at weekends; we stop at 9 pm.",
    },
  ],
} as const satisfies CallMarketRule;

/** The EU's shared reading, per member state, with Sunday left out as many states do. */
function euRule(country: string): CallMarketRule {
  return {
    country,
    hours: { weekday: [9, 20], saturday: [9, 16], sunday: null },
    noteConsent: askNote,
    counselQuestions: [
      `Does ${country}'s implementation of the ePrivacy Directive's Article 13 (automated calling systems) or its national calling-hour rules reach a non-marketing call to a business?`,
      "Does the opening meet Article 50(1) of the AI Act on telling people they are dealing with an AI, which applies from 2 August 2026?",
    ],
    readings: [
      {
        law: "Regulation (EU) 2024/1689 (AI Act), Article 50(1)",
        reading:
          "People are told they are interacting with an AI system, unless obvious; the opening says so first.",
      },
      {
        law: "GDPR, Article 13",
        reading:
          "The other side is told who is calling, why, and that a note is kept, at the start.",
      },
    ],
  };
}

const euCountries = [
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
] as const;

const rules: ReadonlyMap<string, CallMarketRule> = new Map([
  ["US", usRule],
  ["IN", inRule],
  ["GB", gbRule],
  ["AU", auRule],
  ["CA", caRule],
  ...euCountries.map((country) => [country, euRule(country)] as const),
]);

/** The rule for the business's country, or nothing, which means no call. */
export function callRuleFor(country: string): CallMarketRule | undefined {
  return rules.get(country.toUpperCase());
}

export function listedCallCountries(): readonly string[] {
  return [...rules.keys()];
}

/**
 * Whether now, where the business is, is inside the market's hours. `weekday` is 0 for Sunday as
 * `Date.getDay` gives it, `hour` the local hour.
 */
export function withinCallingHours(
  rule: CallMarketRule,
  weekday: number,
  hour: number
) {
  const window =
    weekday === 0
      ? rule.hours.sunday
      : weekday === 6
        ? rule.hours.saturday
        : rule.hours.weekday;
  return window !== null && hour >= window[0] && hour < window[1];
}
