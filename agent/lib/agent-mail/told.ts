/**
 * The one proof that someone was told their own address (AMH19): words delivered to them that say
 * that exact address. The send hands over each message's words as it lands, and only then is the
 * address marked told, so the note that asks the model to mention it (`introduce.ts`) stays until
 * a reply that said it has reached them. A failed turn, an empty one, a reaction alone, a reply
 * held by the provider until it lands, or one that left the address out, proves nothing; a message
 * of a send that landed proves it, whatever came of the rest, and a caption cut to fit is read as
 * it went (AMH26). Whoever
 * said it, the model on the note's word or the address tool's answer, it is the same proof.
 */
import { productionComposition } from "@compose/production";
import { saysAddress } from "@core/agent-mail/address";
import { db } from "@db";
import {
  markAddressTold,
  untoldAddressInConversation,
} from "@db/services/agent-mail";
import { logFailure, traceMetric } from "../messaging/trace";

/**
 * Marks their address told where these delivered words say it. Read only for words with an @ in
 * them, and only while the chat's person has an address they were not told. Never throws.
 */
export async function heardTheirAddress(input: {
  readonly conversationId: string;
  readonly market: string;
  /** The words that landed, as they went. */
  readonly words: readonly string[];
}) {
  if (!input.words.some((words) => words.includes("@"))) return;
  try {
    const untold = await untoldAddressInConversation(db, input.conversationId);
    if (untold === undefined) return;
    const domain = (await productionComposition.openMailDoor())?.domain();
    if (domain === undefined) return;
    const said = saysAddress(
      input.words.join("\n"),
      `${untold.localPart}@${domain}`
    );
    if (said && (await markAddressTold(db, untold))) {
      traceMetric("agent_mail.address_told", 1, {
        market: input.market,
        outcome: "told",
      });
    }
  } catch (cause) {
    logFailure("address told", cause);
  }
}
