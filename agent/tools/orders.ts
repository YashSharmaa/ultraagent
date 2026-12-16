/**
 * Food, grocery and ride orders from chat (field round 2, C1; decisions ORT1 to ORT9). The
 * definitions are `agent/lib/orders/tools.ts`; a routine run offers `order_track` only, so a
 * follow-up look reads and tells but never orders. A turn of someone with no order carries the
 * tools that find and price one; placing it (a quote is kept on the ledger first), tracking, a
 * cancel, an issue and "the usual" come once one exists, and a ride's options only where the
 * market lists a ride partner (F2X3).
 */

/**
 * Whether the market this turn is in lists any adapter for a port; a worker's call has them all.
 * Before the plane is read nothing is listed, never the file's list (control-plane-10).
 */
function listedHere(market: string | undefined, port: PortId) {
  if (market === undefined) return true;
  const plane = planeNow();
  return plane !== undefined && chainCandidates(plane, market, port).length > 0;
}
import { defineDynamic } from "eve/tools";
import { isOrderVertical } from "@core/bookings/model";
import { chainCandidates } from "@core/control-plane/decide";
import type { PortId } from "@core/control-plane/types";
import { db } from "@db";
import { DbBookingLedger } from "@db/services/bookings";
import { planeNow } from "@agent/lib/commerce/buyer";
import { orderTools } from "@agent/lib/orders/tools";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { holdsAnyOf } from "@agent/lib/tool-scope";
import { resolveModeTools } from "@agent/lib/turn-tools";

export default defineDynamic(async (context) => {
  const any = await holdsAnyOf(
    context,
    "orders",
    async (userId) =>
      (await new DbBookingLedger(db).recordsOf(userId)).some((record) =>
        isOrderVertical(record.vertical)
      ),
    // A quote is kept on the ledger, so its place is offered on the next step.
    ["order_quote"]
  );
  const market = turnAttributes(context.session.auth)?.market;
  const { ride_options: rides, ...orders } = orderTools.interactive;
  const offered = listedHere(market, "ride-orders")
    ? { ...orders, ride_options: rides }
    : orders;
  const {
    order_place: _place,
    order_track: _track,
    order_cancel: _cancel,
    order_issue: _issue,
    order_usual: _usual,
    ...starts
  } = offered;
  return resolveModeTools(context, {
    ...orderTools,
    interactive: any ? offered : starts,
  });
});
