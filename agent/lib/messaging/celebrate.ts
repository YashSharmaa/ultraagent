/**
 * One celebration on good news only (decision BD8, bet G5, NT-04): the result of a job that booked
 * something, which the browser's own pages confirmed after a press bound to their yes (VC1, VC2), goes
 * with Telegram's confetti or iMessage's. Never on anything else: a cart, a review page, a refusal, a
 * failure or a press the page did not confirm. Read by the one send path from the result's own key.
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { db } from "@db";
import { readTask } from "@db/services/tasks";

/** A job's result, as the one send path keys it: `proactive:result:<root>` (or bare, before that). */
const resultKey =
  /^(?:proactive:)?result:(?<task>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;

/** Whether the words going under this key are a confirmed booking's, where the market has it on. */
export async function celebratesBooking(input: {
  readonly key: string;
  readonly market: string;
  readonly conversationId: string;
}) {
  const task = resultKey.exec(input.key)?.groups?.task;
  if (task === undefined) return false;
  const { plane } = await productionComposition.source.effective();
  if (ownEntry(plane.markets, input.market)?.features.celebrations !== true) {
    return false;
  }
  const root = await readTask(db, task);
  return (
    root?.conversationId === input.conversationId &&
    root.status === "done" &&
    root.judged?.stage?.stage === "confirmed"
  );
}
