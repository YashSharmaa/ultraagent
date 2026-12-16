/**
 * The hourly settle of payments not final yet (PY-9; decision WTP9). Each row in `claimed`,
 * `scheduled`, `pending` or `requires_action` is asked of its processor again through the market's
 * own gated desk, so a debit that lands a day later, or one that needed the bank's own step, ends
 * as paid or failed, with its signed record. Only markets where `features.paymentRails` is on build
 * a desk (BK13, off everywhere), so as it ships this reads the ledger and does nothing more. The
 * processors' webhooks call the same settle once the founders have accounts.
 */
import { settleAtGate } from "@core/pay-mandates/gate";
import type { LedgerEntry } from "@core/pay-mandates/types";
import { db } from "@db";
import { unsettledPayments } from "@db/services/pay-mandates";
import { paymentDeskFor, productionComposition } from "@compose/production";
import { planeNow, railsOpenHere } from "@agent/lib/commerce/buyer";
import { logFailure } from "@agent/lib/messaging/trace";

/** A row waits this long after its last change before it is asked about again. */
const settleAfterMs = 10 * 60_000;

export async function settleOpenPayments(now = Date.now()) {
  const open = (await unsettledPayments(db)).filter(
    (entry) => now - Date.parse(entry.updatedAt) >= settleAfterMs
  );
  if (open.length === 0) return { asked: 0, settled: 0 };
  // Before this process has read the plane no market is known, so nothing is asked (control-plane-10).
  const plane = planeNow();
  const markets = Object.keys(plane?.markets ?? {}).filter((market) =>
    railsOpenHere(market)
  );
  let asked = 0;
  let settled = 0;
  const left = new Map<string, LedgerEntry>(
    open.map((entry) => [entry.idempotencyKey, entry])
  );
  /* oxlint-disable eslint/no-await-in-loop -- One market at a time, each with its own gated desk. */
  for (const market of markets) {
    if (left.size === 0) break;
    const ctl = { market, signal: AbortSignal.timeout(60_000) };
    const stack = productionComposition.stackFor(market);
    const providers = await stack.mandatePayments(ctl);
    const desk = await paymentDeskFor(stack, ctl);
    if (desk === undefined) continue;
    for (const entry of left.values()) {
      if (!providers.has(entry.provider)) continue;
      left.delete(entry.idempotencyKey);
      asked += 1;
      const outcome = await settleAtGate(
        desk,
        { personRef: entry.personRef, idempotencyKey: entry.idempotencyKey },
        ctl
      ).catch((cause: unknown) => {
        logFailure("payment settle", cause);
        return undefined;
      });
      if (outcome !== undefined && outcome.kind !== "settling") settled += 1;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { asked, settled };
}
