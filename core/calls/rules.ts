/**
 * The rules a live call on someone's behalf keeps, before any vendor exists (decision VR8). They
 * are readings, not legal advice:
 *
 * - It says it is an AI, and for whom, in its first sentence, and says so again whenever asked.
 *   It never claims to be a person (OpenAI's usage policies, the FCC's 2024 ruling that an AI
 *   voice is an "artificial" voice under the TCPA, California's bot disclosure law, Article 50 of
 *   the EU AI Act).
 * - The number comes from the person or their own confirmed contacts, or a business's listing they
 *   saw. Never from a page, an email or anything someone else wrote.
 * - Businesses only, to start: an artificial voice calling a private person's mobile needs that
 *   person's own prior consent under the TCPA, which the person asking cannot give for them.
 * - Never an emergency number, and never a call to read out a payment, a code or a password.
 * - Only between 8 am and 9 pm where the called party is.
 * - Recording and transcripts are off unless the other side agrees at the start, since several
 *   US states, Australia's states and India's courts treat recording without it differently.
 *
 * Pure.
 */
import type { CallRequest } from "../ports/calls";

/** The first thing said on any call, before anything else. */
export function callOpening(input: {
  readonly agentName: string;
  readonly onBehalfOf: string;
}) {
  return `Hi, this is ${input.agentName}, an AI assistant calling on behalf of ${input.onBehalfOf}.`;
}

/** Emergency and short-code numbers, which no assistant calls: 911, 000, 112, 100 and the like. */
const emergencyNumbers: ReadonlySet<string> = new Set([
  "911",
  "000",
  "112",
  "999",
  "100",
  "101",
  "102",
  "108",
  "111",
  "106",
]);

const e164 = /^\+[1-9]\d{7,14}$/u;
const earliestHour = 8;
const latestHour = 21;

export type CallRefusal =
  | "not_e164"
  | "emergency"
  | "number_source"
  | "not_a_business"
  | "quiet_hours"
  | "no_opening"
  | "no_approval";

/**
 * Why this call may not be placed, or nothing when it may. `calledHour` is the hour where the
 * called party is, and `isBusiness` what a listing or their contact says the number is.
 */
export function callRefusal(
  request: Pick<CallRequest, "to" | "numberSource" | "opening" | "approvalId">,
  facts: { readonly calledHour: number; readonly isBusiness: boolean }
): CallRefusal | undefined {
  const digits = request.to.replace(/^\+/u, "");
  if (emergencyNumbers.has(digits) || digits.length <= 3) return "emergency";
  if (!e164.test(request.to)) return "not_e164";
  if (
    !["their_words", "their_contact", "business_listing"].includes(
      request.numberSource
    )
  ) {
    return "number_source";
  }
  if (!facts.isBusiness) return "not_a_business";
  if (facts.calledHour < earliestHour || facts.calledHour >= latestHour) {
    return "quiet_hours";
  }
  if (!/\bAI\b/u.test(request.opening)) return "no_opening";
  if (request.approvalId.trim() === "") return "no_approval";
  return undefined;
}
