/**
 * The weekly money card in their chat (GAP-51, MY-01; decision MO1). Monday's goes at the desk's
 * minute on their clock, once a week, claimed for its week so no retry or replica sends it twice,
 * through the proactive gate like any report they set up (a stop, a crisis pause or a withdrawal
 * still holds it); a week with nothing in it sends nothing. Asked for in a turn, it goes as the
 * answer. Every tap on it changes it in place where the channel can edit a message, so the card
 * stays one message that ticks (chat-native rule 2), and its words are drawn again from the rows.
 */
import { productionComposition } from "@compose/production";
import { moneyDesk as moneyConfig } from "@config/money";
import { isoDayOf, momentOf, weekdayOf } from "@core/money/model";
import { cardWindow, mondayOf, moneyCard } from "@core/money/week";
import { allowedPayments } from "@core/pay-mandates/allowed";
import { DbPaymentBook } from "@db/services/pay-mandates";
import { railsOpenHere } from "@agent/lib/commerce/buyer";
import type { MoneyCard } from "@core/money/week";
import type { ConversationRef } from "@core/ports/channel";
import { db } from "@db";
import type { MoneyDeskRow } from "@db/services/money";
import {
  claimCardWeek,
  desksWithCardDue,
  invoiceView,
  invoicesOf,
  itemView,
  moneyDeskOf,
  moneyItemsOf,
  noteCardShown,
  releaseCardWeek,
} from "@db/services/money";
import { outboundByKey } from "@db/services/living";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { reachPerson } from "@agent/lib/messaging/proactive";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { moneyDeskOn, payButtonsOn, placeOf } from "./place";

/** The card for one person, drawn from their rows as they stand now. */
export async function drawMoneyCard(input: {
  readonly userId: string;
  readonly market: string;
  readonly zone: string;
  readonly today: string;
  readonly mode: "weekly" | "now";
  readonly buttons: boolean;
}): Promise<MoneyCard> {
  const [rows, bills, pay, allowed] = await Promise.all([
    moneyItemsOf(input.userId, Date.now(), cardWindow(input.today, input.mode)),
    invoicesOf(input.userId),
    input.buttons ? payButtonsOn(input.market) : Promise.resolve(false),
    allowedOf(input.userId, input.market),
  ]);
  const payeeSince = new Map(
    rows
      .filter((row) => row.kind === "payee")
      .map((row) => [row.id, isoDayOf(row.createdAt.getTime(), input.zone)])
  );
  return moneyCard({
    items: rows.map(itemView),
    invoices: bills.map(invoiceView),
    today: input.today,
    mode: input.mode,
    buttons: input.buttons,
    payButtons: pay,
    payeeSince,
    allowed,
  });
}

/**
 * "Payments you allowed" (PY-7): read from the payment book only where the market's payment rails
 * are on, since nowhere else can a mandate exist (BK13). A book that cannot be read leaves the card
 * as it was.
 */
async function allowedOf(userId: string, market: string) {
  if (!railsOpenHere(market)) return undefined;
  try {
    const book = new DbPaymentBook(db);
    const mandates = await book.mandatesOf(userId);
    const entries = new Map(
      await Promise.all(
        mandates.map(
          async (mandate) =>
            [mandate.id, await book.entriesUnder(mandate.id)] as const
        )
      )
    );
    return allowedPayments({
      mandates,
      entriesOf: (id) => entries.get(id) ?? [],
      now: Date.now(),
    });
  } catch (cause) {
    logFailure("money card payments", cause);
    return undefined;
  }
}

/** The card as the answer to their ask, in the turn: one message, keyed to the turn. */
export async function sendCardInTurn(input: {
  readonly desk: MoneyDeskRow;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subjectHash: string;
  readonly turnKey: string;
  readonly callId: string;
}) {
  const place = await placeOf(input.conversationId, input.market);
  const zone = place?.zone ?? "UTC";
  const today = isoDayOf(Date.now(), zone);
  const card = await drawMoneyCard({
    userId: input.desk.userId,
    market: input.market,
    zone,
    today,
    mode: "now",
    buttons: place?.buttons ?? false,
  });
  const key = `${input.turnKey}:money-card:${input.callId}`;
  const sent = await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subjectHash,
    key,
    turnKey: input.turnKey,
    body: card.text,
    bubbles: [card.text],
    buttons: card.buttons,
  });
  if (sent === "landed") {
    await noteCardShown(input.desk.userId, { key, mode: "now", today });
  }
  return { sent: sent === "landed", card };
}

/**
 * Monday's cards, for every desk whose week has turned where they are: each claimed for its week,
 * sent through the proactive gate, and given back if it could not go, so the next sweep tries again.
 */
export async function sendWeeklyCards(now = Date.now()) {
  const { weekday, minute } = moneyConfig.card;
  // Any desk whose Monday has come anywhere: the candidates are read by the earliest Monday.
  const candidates = await desksWithCardDue(
    mondayOf(isoDayOf(now, "Pacific/Kiritimati"))
  );
  let sent = 0;
  for (const desk of candidates) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A sweep's handful, one after another.
    const place = await placeOf(desk.conversationId, desk.market).catch(
      () => undefined
    );
    if (!place) continue;
    const today = isoDayOf(now, place.zone);
    const monday = mondayOf(today);
    // The card goes on its weekday, at its minute, on their clock; not before.
    if (
      weekdayOf(today) < weekday ||
      now < momentOf(monday, minute, place.zone)
    )
      continue;
    if (desk.cardWeek !== null && desk.cardWeek >= monday) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    if (!(await moneyDeskOn(desk.market))) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    if (!(await claimCardWeek(desk.userId, monday))) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const card = await drawMoneyCard({
      userId: desk.userId,
      market: desk.market,
      zone: place.zone,
      today,
      mode: "weekly",
      buttons: place.buttons,
    });
    // A week with nothing in it says nothing: the claim stands, and next Monday tries again.
    if (card.empty) continue;
    const key = `money:week:${desk.userId}:${monday}`;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const outcome = await reachPerson({
      kind: "report",
      conversationId: desk.conversationId,
      key,
      text: card.text,
      askedForThisTime: true,
      whole: true,
      buttons: card.buttons,
      dueAt: momentOf(monday, minute, place.zone),
    }).catch((cause: unknown) => {
      logFailure("money card", cause);
      return undefined;
    });
    if (
      outcome !== undefined &&
      "outcome" in outcome &&
      outcome.outcome === "sent"
    ) {
      sent += 1;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await noteCardShown(desk.userId, {
        key: `${proactiveKeyPrefix}${key}`,
        mode: "weekly",
        today,
      });
      traceMetric("money.card", 1, { market: desk.market, outcome: "sent" });
    } else if (
      outcome === undefined ||
      ("action" in outcome && outcome.action === "hold")
    ) {
      // Held (quiet hours, the channel's budget) or failed: the next sweep tries again.
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await releaseCardWeek(desk.userId, monday, desk.cardWeek);
    }
  }
  return sent;
}

/**
 * Draws their newest card again, as it was drawn (its day and mode), and changes its message in
 * place. False where the channel cannot edit, or nothing was shown: the caller then says the tick
 * in a line of its own.
 */
export async function refreshMoneyCard(userId: string) {
  const desk = await moneyDeskOf(userId);
  if (!desk?.card) return false;
  const place = await placeOf(desk.conversationId, desk.market);
  if (!place?.edits) return false;
  const sent = await outboundByKey(db, {
    conversationId: desk.conversationId,
    key: desk.card.key,
  });
  const messageId =
    sent?.laterProviderMessageIds?.at(-1) ?? sent?.providerMessageId;
  if (!messageId) return false;
  const card = await drawMoneyCard({
    userId,
    market: desk.market,
    zone: place.zone,
    today: desk.card.today,
    mode: desk.card.mode,
    buttons: place.buttons,
  });
  const outcome = await productionComposition
    .stackFor(desk.market)
    .channel.edit(
      { conversation: place.ref, messageId },
      card.text,
      { market: desk.market, signal: AbortSignal.timeout(8000) },
      { buttons: card.buttons ?? [] }
    )
    .catch((cause: unknown) => {
      logFailure("money card edit", cause);
      return undefined;
    });
  return outcome?.mode === "native" || outcome?.mode === "degraded";
}
