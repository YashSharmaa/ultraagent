/**
 * The link to a payment permission's own page (agent protocols, P6; AP2's non-agentic trusted
 * surface, AGB-p6-p7-3), sent by code straight to the person a turn is about, in fixed words. The
 * model is never given it: a model that had read it could be talked into repeating it, and the page
 * is where the yes is said. The page lives on the agent's own origin (`agent/channels/pay-mandate.ts`),
 * so a deployment with no address a phone can open sends no link, and says so in fixed words.
 */
import type { SessionContext } from "eve/context";
import { payMandatePageCopy } from "@config/copy";
import controlPlane from "@config/control-plane";
import { agentProtocols } from "@config/settings";
import { mandatePageCrypto } from "@compose/production";
import { mandatePageToken } from "@core/pay-mandates/page";
import { fillName } from "@core/turn/entry";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { answerInTurn, personFromTurn } from "@agent/lib/rights/desk";
import { publicOrigin } from "@shared/environment/origin";

/** What the tool hears back: never the link, only whether it is with them. */
export type MandateLinkAnswer =
  | "sent"
  | "did_not_land"
  | "no_address"
  | "not_here";

export async function sendMandatePage(
  auth: SessionContext["session"]["auth"],
  mandate: { readonly id: string; readonly termsHash: string },
  /** Which of the turn's steps sent it, so a second step's link is a message of its own. */
  step: "drafted" | "again"
): Promise<MandateLinkAnswer> {
  const turn = turnAttributes(auth);
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  const crypto = mandatePageCrypto();
  if (!turn || !principal || turn.inGroup === true || crypto === undefined) {
    return "not_here";
  }
  const origin = publicOrigin();
  if (origin === undefined) return "no_address";
  const minutes = agentProtocols.payments.mandatePageMinutes;
  const token = mandatePageToken({
    crypto,
    mandate,
    market: turn.market,
    endsAt: Date.now() + minutes * 60_000,
  });
  const text = fillName(controlPlane, payMandatePageCopy.chatLink)
    .replaceAll("{{minutes}}", String(minutes))
    .replaceAll("{{link}}", `${origin}/pay/mandate/${token}`);
  const person = personFromTurn(turn, principal);
  return (await answerInTurn(turn, person, `mandate-page-${step}`, text))
    ? "sent"
    : "did_not_land";
}
