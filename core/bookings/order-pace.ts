/**
 * How tracking paces itself (field round 2, C1; decision ORT6): each piece of news is told once,
 * however often the order is read, and two states a person hears as one ("picked up" and "on its
 * way"; a ride's driver assigned and on the way) are one piece of news. An order is looked at on
 * its vertical's cadence while it is open, and not at all once it is over or too old. Pure.
 */
import type {
  OnDemandVertical,
  ProviderOrderState,
} from "../ports/booking/on-demand";
import type { OrderRecord } from "./orders";
import { isOpen } from "./orders";

export interface OrderPace {
  /** Minutes between two looks at an open order. */
  readonly checkMinutes: Readonly<Record<OnDemandVertical, number>>;
  /** Hours after placing past which it is no longer looked at by itself. */
  readonly followHours: Readonly<Record<OnDemandVertical, number>>;
}

/** The piece of news a state is, for this vertical: states a person hears as one share it. */
export function newsOf(state: ProviderOrderState, vertical: OnDemandVertical) {
  if (
    vertical === "ride" &&
    (state === "accepted" || state === "driver_assigned")
  )
    return "coming";
  if (state === "picked_up" || state === "on_the_way") return "moving";
  if (state === "delivered" || state === "completed") return "done";
  return state;
}

/**
 * Whether the news of `state` is still to tell: not told before on this record. The caller then
 * claims it in the ledger, so two reads at once tell it once (ORT6).
 */
export function untold(record: OrderRecord, state: ProviderOrderState) {
  const news = newsOf(state, record.vertical);
  return !(record.told ?? []).some(
    (one) => newsOf(one, record.vertical) === news
  );
}

/** The record with this state's news marked as told. */
export function markTold(
  record: OrderRecord,
  state: ProviderOrderState
): OrderRecord {
  return { ...record, told: [...(record.told ?? []), state] };
}

/** When to look at it next, epoch ms; null when it is over or past its follow window. */
export function nextCheckAt(
  record: OrderRecord,
  now: number,
  pace: OrderPace
): number | null {
  if (!isOpen(record)) return null;
  const placedAt =
    record.history.find((event) => event.kind === "placed")?.at ??
    record.createdAt;
  const until = placedAt + pace.followHours[record.vertical] * 3_600_000;
  const next = now + pace.checkMinutes[record.vertical] * 60_000;
  return next > until ? null : next;
}
