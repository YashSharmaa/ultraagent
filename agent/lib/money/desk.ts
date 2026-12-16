/**
 * Their money desk, on or off (decision MO1): turned on in their own chat by their ask ("keep track
 * of my money", "send me a money card every Monday"), which is their yes to what it does, said
 * back in one line: their forwarded bank alerts, bills and price notices kept for the card, and the
 * card every Monday at nine their time. Off by the same words; what it kept stays theirs until they
 * forget it or its time is up. A desk made by an invoice starts off: making one starts no card.
 */
import { ensureMoneyDesk, moneyDeskOf } from "@db/services/money";

export async function ensureDesk(owner: {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
}) {
  const desk =
    (await moneyDeskOf(owner.userId)) ??
    (await ensureMoneyDesk({
      userId: owner.userId,
      conversationId: owner.conversationId,
      market: owner.market,
      subjectHash: owner.subjectHash,
    }));
  if (!desk) throw new Error("The money desk could not be read.");
  return desk;
}
