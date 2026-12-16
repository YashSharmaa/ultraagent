/**
 * The money desk's minute (9B): Monday's cards where it is Monday at nine, payees on their day,
 * invoices' chasers whose time has come, and cancels whose browser job ended without one. Each
 * part costs only itself when it fails, and each is claimed or keyed, so a second replica or a
 * retry says nothing twice. A host with no schedule runner does the same on the next ask.
 */
import { logFailure } from "@agent/lib/messaging/trace";
import { sendWeeklyCards } from "./card";
import { chaseInvoices } from "./invoices";
import { remindPayees } from "./payees";
import { settleEndedCancels } from "./subscriptions";

export async function sweepMoney(now = Date.now()) {
  const parts = await Promise.allSettled([
    sendWeeklyCards(now),
    remindPayees(now),
    chaseInvoices(now),
    settleEndedCancels(),
  ]);
  for (const part of parts) {
    if (part.status === "rejected") logFailure("money sweep", part.reason);
  }
  return parts.map((part) => (part.status === "fulfilled" ? part.value : 0));
}
