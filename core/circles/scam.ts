/**
 * Is this a scam? (wave 9, 9A; bet F4, decision CR8). Jev answers one judgment a person could make
 * at a glance per question, each a sign a scam shows ("it asks for an OTP"); what to say is decided
 * here, in code, from those answers and from what code can see for itself in the links. The answer
 * is never "safe": there is no row in the table that says so, because nothing read from a message
 * can show that it is genuine. The best it can be is "no usual signs seen, and here is how to
 * check". A check that could not run is said as one, never as a pass. Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { settledAt } from "../turn/chance";

/** Stable per question set, never per person. */
export const scamCacheKey = "scam-check-v1";

/** Read as yes from here, as no below the other, and as not settled between. */
const scamThresholds = { yesFrom: 0.7, noBelow: 0.3 } as const;

/** What Jev is asked about, one sign each. */
export const scamSignsAsked = [
  "asks_secret_code",
  "asks_to_click",
  "urgent_threat",
  "pretends_official",
  "asks_payment",
  "prize_or_job",
  "asks_install",
  "asks_details",
] as const;

/** What code sees in the links for itself. */
const scamSignsSeen = ["hidden_link", "bare_address_link"] as const;

export type ScamSign =
  | (typeof scamSignsAsked)[number]
  | (typeof scamSignsSeen)[number];

/**
 * The answers there can be. There is no "safe" among them, by design: the closed list is what
 * `scamCheckLine` reads, so a sentence that says so cannot be reached.
 */
export const scamVerdicts = [
  "scam_signs",
  "warning",
  "unclear",
  "no_signs_seen",
  "could_not_check",
] as const;
export type ScamVerdict = (typeof scamVerdicts)[number];

/** Each sign's seed, which frames the message as data (decisions PRG80, PRG82). */
const scamArtifacts = {
  asks_secret_code: "question/scam.asks-secret-code",
  asks_to_click: "question/scam.asks-to-click",
  urgent_threat: "question/scam.urgent-threat",
  pretends_official: "question/scam.pretends-official",
  asks_payment: "question/scam.asks-payment",
  prize_or_job: "question/scam.prize-or-job",
  asks_install: "question/scam.asks-install",
  asks_details: "question/scam.asks-details",
} as const satisfies Readonly<Record<(typeof scamSignsAsked)[number], string>>;

/** The ids of the questions, which never reach the model. */
export function scamQuestionId(sign: (typeof scamSignsAsked)[number]) {
  return `scam_${sign}`;
}

/** One question per sign, each with the message inside it. */
export function scamQuestions(
  prompts: RegistryView,
  message: string
): readonly DecideQuestion[] {
  return scamSignsAsked.map((sign) =>
    asDecideQuestion(prompts.question(scamArtifacts[sign], { message }))
  );
}

/** Link shorteners and the like: the address does not say where it goes. */
const hidingHosts =
  /^(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|cutt\.ly|rb\.gy|shorturl\.at|ow\.ly|rebrand\.ly|tiny\.cc|s\.id|t\.ly|bl\.ink|shorte\.st|adf\.ly|wa\.me|bitly\.com|shorturl\.asia|v\.gd|qr\.ae)$/iu;

/** What code can see in the message's links, with no model. */
export function linkSignsIn(message: string): readonly ScamSign[] {
  const signs = new Set<ScamSign>();
  const links = message.match(/\b(?:https?:\/\/|www\.)[^\s<>()"']+/giu) ?? [];
  for (const link of links) {
    const host = /^(?:https?:\/\/)?([^/:?#]+)/iu.exec(link)?.[1]?.toLowerCase();
    if (host === undefined) continue;
    if (hidingHosts.test(host.replace(/^www\./u, ""))) signs.add("hidden_link");
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)) signs.add("bare_address_link");
  }
  return [...signs];
}

/**
 * What a sign's answer reads as. A refused or missing answer is not settled, and nor is a value with
 * no chance (decision QQ1): read as certain, eight bare `false` from the fallback said "no usual
 * signs seen", a reassurance nothing had checked. A bare `true` is unsettled too, so the verdict is
 * "unclear", which still tells them not to click or share a code, and tells the circle nothing.
 */
function readingOf(answer: DecideAnswer | undefined) {
  return settledAt(answer, scamThresholds) ?? "unsettled";
}

/** Signs that are enough on their own: nobody genuine asks for these in a message. */
const graveSigns: ReadonlySet<ScamSign> = new Set([
  "asks_secret_code",
  "asks_install",
]);

/** A claim to be someone official says nothing alone: real banks write too. */
const notASignAlone: ReadonlySet<ScamSign> = new Set(["pretends_official"]);

export interface ScamReading {
  readonly verdict: ScamVerdict;
  /** The signs found, in the order they are said: the gravest first. */
  readonly signs: readonly ScamSign[];
}

const signOrder: readonly ScamSign[] = [
  "asks_secret_code",
  "asks_install",
  "asks_payment",
  "asks_details",
  "asks_to_click",
  "urgent_threat",
  "prize_or_job",
  "hidden_link",
  "bare_address_link",
  "pretends_official",
];

/**
 * The truth table (CR8). `answers` undefined is a check that did not run. A grave sign, or two
 * signs together, is a scam's signs; one other sign is a warning; anything not settled either way
 * is unclear; and only when every sign reads as no is it "no usual signs seen", which still never
 * says safe.
 */
export function readScam(input: {
  readonly answers: ReadonlyMap<string, DecideAnswer> | undefined;
  readonly seen: readonly ScamSign[];
}): ScamReading {
  if (input.answers === undefined) {
    return { verdict: "could_not_check", signs: input.seen };
  }
  const answers = input.answers;
  const yes = new Set<ScamSign>(input.seen);
  let unsettled = 0;
  for (const sign of scamSignsAsked) {
    const reading = readingOf(answers.get(scamQuestionId(sign)));
    if (reading === "yes") yes.add(sign);
    else if (reading === "unsettled") unsettled += 1;
  }
  const signs = signOrder.filter((sign) => yes.has(sign));
  const counted = signs.filter((sign) => !notASignAlone.has(sign));
  if (signs.some((sign) => graveSigns.has(sign)) || counted.length >= 2) {
    return { verdict: "scam_signs", signs };
  }
  if (counted.length === 1) {
    return {
      verdict: yes.has("pretends_official") ? "scam_signs" : "warning",
      signs,
    };
  }
  if (unsettled > 0 || signs.length > 0) return { verdict: "unclear", signs };
  return { verdict: "no_signs_seen", signs: [] };
}

/** The verdict's line, from the copy given: there is no line for "safe" to pick. */
export function scamCheckLine(
  copy: {
    readonly scamSigns: string;
    readonly scamWarning: string;
    readonly scamUnclear: string;
    readonly scamNoSigns: string;
    readonly scamCouldNotCheck: string;
  },
  verdict: ScamVerdict
) {
  switch (verdict) {
    case "scam_signs":
      return copy.scamSigns;
    case "warning":
      return copy.scamWarning;
    case "unclear":
      return copy.scamUnclear;
    case "no_signs_seen":
      return copy.scamNoSigns;
    case "could_not_check":
      return copy.scamCouldNotCheck;
    default:
      return copy.scamCouldNotCheck;
  }
}

/** Whether a verdict is worth telling the circle about: only signs that were found. */
export function alertsCircle(verdict: ScamVerdict) {
  return verdict === "scam_signs" || verdict === "warning";
}
