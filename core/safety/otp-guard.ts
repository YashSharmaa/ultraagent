/**
 * One-time codes and PINs in chat, for a market that keeps them out of it
 * (`in-rbi-payments/never-relay-otp-pin`). A code is a run of four to eight digits beside a word
 * that names it, in either order, in English, Hinglish or Hindi, the way a bank's or a site's own
 * message words it. Where the market's `loginCodes` feature is off, a message holding one is
 * deleted before it is stored or read, as a card is, and the person is told why. Pure. Decision LB8.
 */
import { ownEntry } from "../control-plane/decide";
import type { ControlPlane } from "../control-plane/types";
import type { InboundTextVerdict } from "./card-guard";

const deletedCodeMessage = "[Message deleted: it held a one-time code or PIN.]";

const codeWord =
  "(?:otp|o\\.t\\.p|one[ -]?time (?:password|passcode|code|pin)|verification code|auth(?:entication)? code|login code|confirmation code|2fa code|passcode|m-?pin|upi pin|atm pin|pin(?!\\s?code)|ओटीपी|पिन|कोड)";
const digits = "(?<![\\d])\\d{4,8}(?![\\d])";
const wordThenCode = new RegExp(
  `${codeWord}(?![a-z])[^\\d\\n]{0,40}?${digits}`,
  "iu"
);
const codeThenWord = new RegExp(
  `${digits}[^\\d\\n]{0,24}?(?:is (?:your|the) |as (?:your|the) )${codeWord}(?![a-z])`,
  "iu"
);

/** Whether a message holds a code or PIN with the word that names it. */
export function holdsCode(text: string) {
  const flat = text.normalize("NFKC");
  return wordThenCode.test(flat) || codeThenWord.test(flat);
}

/** Whether a market keeps codes out of chat: where it says login codes are not for us to hold. */
export function codesKeptOutOfChat(
  plane: Pick<ControlPlane, "markets">,
  market: string
) {
  return ownEntry(plane.markets, market)?.features.loginCodes === false;
}

export function guardCodeText(
  text: string,
  plane: Pick<ControlPlane, "markets" | "copy" | "product">,
  market: string
): InboundTextVerdict {
  if (!codesKeptOutOfChat(plane, market) || !holdsCode(text)) {
    return { outcome: "pass", text };
  }
  return {
    outcome: "refuse",
    storedBody: deletedCodeMessage,
    reply: plane.copy.codeRefusal.replaceAll("{{name}}", plane.product.name),
    findings: [],
  };
}
