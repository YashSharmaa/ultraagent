/**
 * A UPI payment handed to the person's own UPI app (decisions FN5 and FN6): from a store's own
 * payment page, or to a payee they named. Nothing is paid from here: their app asks for their PIN.
 * A chat button carries only https, so the button opens `/pay/<token>`, which sends their phone on
 * to their UPI app; with no address a phone can open (LK6), the words carry the app's link itself,
 * written by the market's own rail (`handOffLink`).
 * Every word is config copy, filled by code: the payee, the address, the amount and where they
 * came from are never a model's.
 */
import controlPlane from "@config/control-plane";
import { productionComposition } from "@compose/production";
import { rupees } from "@core/commerce/last-mile";
import type { HandOffPayment } from "@core/ports/payments";
import type { ConversationRef } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { mintPayLink } from "@db/services/pay-links";
import { publicOrigin } from "@shared/environment/origin";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { logFailure } from "@agent/lib/messaging/trace";

/** Where the payment's details came from, said on the page and in the words. */
export type PaymentSource =
  | { readonly kind: "store_page"; readonly site: string }
  | { readonly kind: "their_words" };

/** The fixed words for a payment, its parts filled by code. */
function paymentWords(payment: HandOffPayment, source: PaymentSource) {
  const copy = controlPlane.copy.commerce;
  const filled = (text: string) =>
    fillName(controlPlane, text)
      .replaceAll("{{amount}}", rupees(payment.amountMinor))
      .replaceAll("{{payee}}", payment.payeeName)
      .replaceAll("{{address}}", payment.payeeAddress)
      .replaceAll("{{site}}", source.kind === "store_page" ? source.site : "")
      .replaceAll("{{note}}", payment.note ? ` for "${payment.note}"` : "");
  return {
    words: filled(
      source.kind === "store_page" ? copy.upiFromStore : copy.upiToPerson
    ),
    button: filled(copy.upiButton),
  };
}

/**
 * Sends the payment to their chat: the words and a button to our page where a phone can open it,
 * or the words and the `upi://` link where none can. True when it reached them.
 */
export async function handUpiPayment(input: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly userId: string;
  readonly subjectHash: string;
  readonly key: string;
  readonly turnKey?: string | undefined;
  readonly payment: HandOffPayment;
  readonly source: PaymentSource;
}) {
  const { words, button } = paymentWords(input.payment, input.source);
  const origin = publicOrigin();
  try {
    if (origin === undefined) {
      const link = await productionComposition
        .stackFor(input.market)
        .payments.handOffLink(input.payment, {
          market: input.market,
          signal: AbortSignal.timeout(5000),
        });
      if (link === undefined) return { sent: false, via: "none" as const };
      const text = `${words}\n${fillName(controlPlane, controlPlane.copy.commerce.upiNoAddress).replaceAll("{{link}}", link)}`;
      const sent = await sendOwed({
        conversationId: input.conversationId,
        conversation: input.conversation,
        market: input.market,
        subjectHash: input.subjectHash,
        key: input.key,
        turnKey: input.turnKey,
        body: "[upi payment]",
        bubbles: [text],
      });
      return { sent: sent === "landed", via: "words" as const };
    }
    const { token } = await mintPayLink(db, {
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      payeeAddress: input.payment.payeeAddress,
      payeeName: input.payment.payeeName,
      amountMinor: input.payment.amountMinor,
      currency: input.payment.currency,
      note: input.payment.note,
      reference: input.payment.reference,
      source: input.source.kind,
      site: input.source.kind === "store_page" ? input.source.site : undefined,
      now: Date.now(),
    });
    const sent = await sendOwed({
      conversationId: input.conversationId,
      conversation: input.conversation,
      market: input.market,
      subjectHash: input.subjectHash,
      key: input.key,
      turnKey: input.turnKey,
      body: "[upi payment]",
      bubbles: [words],
      buttons: [
        [
          {
            kind: "url",
            label: button,
            value: `${origin}/pay/${token}`,
            ownLink: true,
          },
        ],
      ],
    });
    return { sent: sent === "landed", via: "button" as const };
  } catch (cause) {
    logFailure("upi hand-off", cause);
    return { sent: false, via: "none" as const };
  }
}
