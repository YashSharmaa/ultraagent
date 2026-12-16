/**
 * An order the browser placed or cancelled on a store's own site, on the purchases ledger
 * (decision FN7, GAP-10's "a ledger receipt", M-10, M-12). Only a press that was asked about,
 * bound, pressed once and then shown done on the page reaches here (VC1's receipt), so "what did I
 * buy" and "cancel that order" read from the record, never from a model's account. Nothing here is
 * paid by a rail: a placed order is paid on the store's own site, on delivery, or on their phone.
 */
import { randomUUID } from "node:crypto";
import { moneyOfTotal } from "@core/browser/commit";
import { db } from "@db";
import {
  latestOrderOn,
  recordPurchase,
  updatePurchase,
} from "@db/services/purchases";
import { readTask } from "@db/services/tasks";
import { logFailure } from "@agent/lib/messaging/trace";
import { noteCancelPressed } from "@agent/lib/money/subscriptions";
import type { TaskWorkerIdentity } from "@agent/lib/orchestration/identity";

const marketCurrency = new Map([
  ["in", "INR"],
  ["au", "AUD"],
  ["us", "USD"],
  ["ca", "CAD"],
]);

/**
 * Keeps what a confirmed press did: an order or a booking placed is a new row, and a cancel marks
 * their newest open order on that site cancelled. Never throws: the press has happened, and the
 * ledger missing a row is said by its absence, not by failing the job.
 */
export async function ledgerOfPress(
  worker: TaskWorkerIdentity,
  input: {
    readonly done: "paid" | "booked" | "cancelled" | "sent";
    readonly site: string;
    readonly origin: string;
    readonly button: string;
    readonly total: string;
    readonly url: string;
    readonly hash: string;
    readonly paidBy?: string | undefined;
  }
) {
  try {
    const task = await readTask(db, worker.taskId);
    if (!task) return undefined;
    if (input.done === "cancelled") {
      // A job cancelling one of their subscriptions marks it on their money desk (9B, MO10).
      await noteCancelPressed(worker.taskId).catch((cause: unknown) => {
        logFailure("money cancel pressed", cause);
      });
      const order = await latestOrderOn(db, task.userId, input.site);
      if (!order) return undefined;
      return await updatePurchase(db, task.userId, order.id, {
        status: "cancelled",
      });
    }
    if (input.done === "sent") return undefined;
    // Read as the commit gate reads it, so "₹1500" is ₹1,500 (finding 35). A total with no mark
    // is in the market's currency.
    const fallback = marketCurrency.get(task.market) ?? "USD";
    const money =
      moneyOfTotal(input.total, fallback) ??
      moneyOfTotal(
        `${fallback} ${/\d[\d.,]*/u.exec(input.total)?.[0] ?? ""}`,
        fallback
      );
    if (money === undefined) return undefined;
    const amountMinor = money.minor;
    return await recordPurchase(db, {
      id: randomUUID(),
      userId: task.userId,
      market: task.market,
      kind: input.done === "booked" ? "booking" : "purchase",
      rail: "browser",
      mode: input.paidBy ?? "on_the_site",
      merchantOrigin: input.origin,
      merchantName: input.site,
      items: [
        {
          name: `"${input.button.slice(0, 80)}" on ${input.site}`,
          quantity: 1,
          unitMinor: amountMinor,
        },
      ],
      amountMinor,
      currency: money.currency,
      approvalHash: input.hash,
      status: input.done === "booked" ? "booked" : "placed",
      orderUrl: input.url,
    });
  } catch (cause) {
    logFailure("browser order ledger", cause);
    return undefined;
  }
}
