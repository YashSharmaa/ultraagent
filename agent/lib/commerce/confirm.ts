/**
 * After a purchase or a booking moves, its order confirmation goes into the chat from the record,
 * once per status, through the one delivery path. A model never writes it and cannot leave it
 * out, and it says nothing the record does not hold (legal review, 2026-11-06).
 */
import controlPlane from "@config/control-plane";
import { orderConfirmationText } from "@core/commerce/confirmation";
import { fillName } from "@core/turn/entry";
import type { PurchaseRow } from "@db/services/purchases";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { handUpiPayment } from "./pay-links";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed } from "@agent/lib/messaging/delivery";

type Auth = Parameters<typeof turnAttributes>[0];

function confirmationOf(row: PurchaseRow) {
  const text = orderConfirmationText(
    {
      items: row.items,
      merchantName: row.merchantName,
      merchantOrigin: row.merchantOrigin,
      merchantContact: row.merchantContact,
      total: { amountMinor: row.amountMinor, currency: row.currency },
      status: row.status,
      reference: row.reference ?? row.orderId,
      payBy: row.payBy?.toISOString(),
      refundTerms: row.refundTerms,
    },
    controlPlane.copy.commerce
  );
  return text === undefined ? undefined : fillName(controlPlane, text);
}

/** Sent once for each status the order reaches. True when it landed or had already. */
export async function sendOrderConfirmation(auth: Auth, row: PurchaseRow) {
  const turn = turnAttributes(auth);
  const text = confirmationOf(row);
  if (!turn || text === undefined) return false;
  const sent = await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    key: `${turn.turnKey}:order-${row.id}-${row.status}`,
    turnKey: turn.turnKey,
    inboundId: turn.inboundId,
    body: "[order confirmation]",
    bubbles: [text],
  });
  return sent === "landed";
}

/** A link for them to tap, sent straight to them, with the words that go with it. */
export async function handTo(
  auth: Auth,
  key: string,
  words: string,
  url: string
) {
  const turn = turnAttributes(auth);
  if (!turn) return false;
  // A payment app's link cannot be a button, so it goes through our own page where a phone can open
  // one, with its payee and amount in fixed words, and as words with the link where none can (FN6).
  const upi = url.startsWith("https://")
    ? undefined
    : await productionComposition
        .stackFor(turn.market)
        .payments.readHandOff(url, {
          market: turn.market,
          signal: AbortSignal.timeout(5000),
        });
  const userId = upi
    ? await conversationUserId(db, turn.conversationId)
    : undefined;
  if (upi && userId) {
    const handed = await handUpiPayment({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      userId,
      subjectHash: turn.subjectHash,
      key: `${turn.turnKey}:${key}`,
      turnKey: turn.turnKey,
      payment: upi,
      source: { kind: "their_words" },
    });
    return handed.sent;
  }
  const https = url.startsWith("https://");
  const sent = await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    key: `${turn.turnKey}:${key}`,
    turnKey: turn.turnKey,
    inboundId: turn.inboundId,
    body: `[${key}]`,
    // A link a channel cannot put on a button, such as a UPI one, goes in the words.
    bubbles: [https ? words : `${words}\n${url}`],
    handoff: https ? { purpose: "payment", url } : undefined,
  });
  return sent === "landed";
}
