/**
 * A one-time link to one of our pages, for the person a turn is about. Anyone holding it can use
 * it, so it goes straight to them. A model that had read it could be talked into repeating it by
 * something it read, so this never gives it one. The vault and the memory page both open this way.
 * The page is the web app's, so the link goes only where a phone can open it (`publicWebOrigin`,
 * decisions LK1 and LK6); anywhere else they are told so in fixed words, and no link is made.
 */
import type { SessionContext } from "eve/context";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { mintWebGrant } from "@db/services/web-grants";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { answerInTurn, personFromTurn } from "@agent/lib/rights/desk";
import { publicVaultOrigin, publicWebOrigin } from "@shared/environment/origin";

interface ToolAnswer {
  readonly said: boolean;
  readonly note: string;
}

const notHere: ToolAnswer = {
  said: false,
  note: "This only works in a conversation with the person themselves.",
};

const sent: ToolAnswer = {
  said: true,
  note: "The link is with them, in their chat. You never see it. Add nothing, and never ask for what it collects here.",
};

const didNotLand: ToolAnswer = {
  said: false,
  note: "That did not reach them, and they will be told it went wrong. Add nothing about it.",
};

const toldNoAddress: ToolAnswer = {
  said: true,
  note: "They have been told, in fixed words, that this page needs a web address their phone can open, which this deployment does not have right now. No link was made. Add nothing.",
};

/** Once they have the link, the model has no more to say in this turn. */
export const whenLinkSaid = ({ said }: ToolAnswer) => said;

export async function sendWebLink(
  auth: SessionContext["session"]["auth"],
  label: string,
  wording: string,
  target: string
): Promise<ToolAnswer> {
  const turn = turnAttributes(auth);
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  if (!turn || !principal) return notHere;
  const person = personFromTurn(turn, principal);
  // The vault takes typed secrets, so its link goes only where our own TLS ends (decision RH3).
  const origin = target.startsWith("/vault")
    ? publicVaultOrigin()
    : publicWebOrigin();
  if (origin === undefined) {
    const said = fillName(controlPlane, controlPlane.copy.webLink.noAddress);
    return (await answerInTurn(turn, person, label, said))
      ? toldNoAddress
      : didNotLand;
  }
  const { token, minutes } = await mintWebGrant(db, {
    userId: person.userId,
    target,
    now: Date.now(),
  });
  const url = `${origin}/grant/${token}`;
  const text = fillName(controlPlane, wording)
    .replaceAll("{{url}}", url)
    .replaceAll("{{minutes}}", String(minutes));
  return (await answerInTurn(turn, person, label, text)) ? sent : didNotLand;
}
