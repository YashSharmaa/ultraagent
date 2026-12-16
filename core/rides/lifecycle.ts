/**
 * A ride's own steps on the on-demand lifecycle (round 2b, builder RD, decisions RDE3, RDE5 and
 * RDE6). The core's `core/bookings/orders.ts` keeps the record; this adds what a ride needs:
 * - a range fare's yes is its top, so a provider's estimate at or under it is not an overcharge,
 *   and a final fare above it is chased at once;
 * - driver and ETA updates in a ride's words, few of them: a driver is coming (name, vehicle,
 *   plate, the pick-up code), the driver is here, you're on your way, you've arrived;
 * - a cancel whose fee is worked out from the stage the ride is at, shown before the yes to it,
 *   whether or not the provider can quote one itself.
 */
import {
  applyPlaced,
  applyTracked,
  formatMoney,
  openIssue,
  planCancel,
} from "../bookings/orders";
import type { CancelPlan, OrderRecord } from "../bookings/orders";
import type {
  CancelQuote,
  OnDemandAbilities,
  ProviderOrder,
  ProviderOrderState,
} from "../ports/booking/on-demand";
import {
  fareCeiling,
  rideOrderState,
  rideStagesInOrder,
} from "../ports/booking/rides";
import type {
  RideFare,
  RideOption,
  RideStage,
  RideStatus,
} from "../ports/booking/rides";
import { cancelFeeAt } from "./fares";

/** The core's order state back to a ride's stage, for a record that keeps only the former. */
export function stageOf(state: ProviderOrderState | undefined): RideStage {
  return (
    everyStage.find((stage) => rideOrderState[stage] === state) ?? "requested"
  );
}

const everyStage: readonly RideStage[] = [
  ...rideStagesInOrder,
  "completed",
  "cancelled",
  "no_driver",
];

/** Assigned and on the way are one piece of news to the rider. */
const coming = (stage: RideStage) =>
  stage === "driver_assigned" || stage === "driver_en_route";

/**
 * The provider's answer to a ride request. For a range fare, an amount at or under the top the
 * person agreed to stands for that top: the ride is not charged yet, and the yes covers it.
 */
export function applyRidePlaced(
  record: OrderRecord,
  order: ProviderOrder,
  fare: RideFare,
  now: number
): OrderRecord {
  const agreed = record.approved ?? fareCeiling(fare);
  const within =
    fare.kind === "range" &&
    order.total.currency === agreed.currency &&
    order.total.amountMinor <= agreed.amountMinor;
  return applyPlaced(record, within ? { ...order, total: agreed } : order, now);
}

/**
 * A request whose answer was lost, read back from the rides open on the account (RDE5): the one
 * open ride of this type is the request, at the price agreed, since nothing is charged until the
 * end. None open means it was never made. More than one is not guessed at: it is handed back.
 */
export function applyRideReadBack(
  record: OrderRecord,
  open: readonly RideStatus[],
  now: number
): OrderRecord {
  if (record.status !== "unclear") return record;
  const live = open.filter(
    (one) =>
      one.stage !== "completed" &&
      one.stage !== "cancelled" &&
      one.stage !== "no_driver"
  );
  if (live.length === 0) return applyTracked(record, null, now).record;
  const [only] = live;
  if (live.length > 1 || !only) {
    return {
      ...record,
      status: "handed_back",
      updatedAt: now,
      history: [
        ...record.history,
        { kind: "handed_back", at: now, reason: "several_open" },
      ],
    };
  }
  const agreed = record.approved ?? record.quote.total;
  return applyPlaced(
    record,
    { ...only.order, total: only.finalFare ?? agreed },
    now
  );
}

/** The ride's status as the core's order, the vehicle and plate kept together for the record. */
export function rideAsOrder(status: RideStatus): ProviderOrder {
  const vehicle = [status.driver?.vehicle, status.driver?.plate]
    .filter(Boolean)
    .join(", ");
  return {
    ...status.order,
    state: rideOrderState[status.stage],
    etaMinutes: status.etaMinutes ?? status.order.etaMinutes,
    courier: status.driver
      ? { name: status.driver.name, vehicle: vehicle || undefined }
      : status.order.courier,
    trackLink: status.shareLink ?? status.order.trackLink,
  };
}

/** One short line for a change of stage, in a ride's words. */
export function rideUpdateLine(
  status: RideStatus,
  supplier: string
): string | null {
  const who = status.driver?.name ?? "Your driver";
  const car = [status.driver?.vehicle, status.driver?.plate]
    .filter(Boolean)
    .join(", ");
  const eta =
    status.etaMinutes === undefined
      ? ""
      : `, about ${String(status.etaMinutes)} min`;
  const code = status.pickupCode
    ? `. Your code for the driver is ${status.pickupCode}`
    : "";
  const { stage } = status;
  if (stage === "requested") return null;
  if (coming(stage))
    return `${who} is coming${car ? ` in a ${car}` : ""}${eta}${code}`;
  if (stage === "driver_arrived")
    return `${who} is here${car ? `: ${car}` : ""}${code}`;
  if (stage === "started") return `You're on your way${eta}`;
  if (stage === "completed") {
    return status.finalFare
      ? `You've arrived. Fare ${formatMoney(status.finalFare)}`
      : "You've arrived";
  }
  if (stage === "no_driver")
    return "No driver took it. Want me to try again or another app?";
  if (status.cancelledBy === "driver")
    return "Your driver cancelled. Want me to find another?";
  if (status.cancelledBy === "rider") return "Ride cancelled";
  return `${supplier} cancelled the ride`;
}

export interface RideRead {
  readonly record: OrderRecord;
  readonly update: string | null;
}

/**
 * A read of the ride: the record moves on through the core, the person hears one line when the
 * stage changed, and a final fare above what they agreed to opens an issue at once.
 */
export function applyRideStatus(
  record: OrderRecord,
  status: RideStatus | null,
  now: number
): RideRead {
  if (status === null) {
    const read = applyTracked(record, null, now);
    return { record: read.record, update: null };
  }
  const before = stageOf(record.providerState);
  const read = applyTracked(record, rideAsOrder(status), now);
  // Assigned and on the way are one piece of news to the rider: said once.
  const changed =
    (before !== status.stage && !(coming(before) && coming(status.stage))) ||
    record.providerState === undefined;
  const update = changed ? rideUpdateLine(status, record.supplier) : null;
  const agreed = record.approved ?? record.quote.total;
  const over =
    status.finalFare !== undefined &&
    status.finalFare.currency === agreed.currency &&
    status.finalFare.amountMinor > agreed.amountMinor;
  if (over && read.record.status !== "issue") {
    return {
      record: openIssue(read.record, "overcharged", now),
      update: `${update ? `${update}. ` : ""}That's more than the ${formatMoney(agreed)} you agreed to, so I'm taking it up with ${record.supplier}`,
    };
  }
  return { record: read.record, update };
}

/**
 * What a cancel would take now, the fee first: the provider's own quote when it has one, else the
 * fee its terms set for the stage the ride is at. A ride already over is too late.
 */
export function planRideCancel(input: {
  readonly record: OrderRecord;
  readonly can: OnDemandAbilities;
  readonly stage: RideStage;
  readonly option: Pick<RideOption, "cancelSteps" | "fare">;
  readonly quoted: CancelQuote | null;
  readonly link?: string | undefined;
}): CancelPlan {
  const { record, can, stage, option, quoted, link } = input;
  const byTerms = cancelFeeAt(option.cancelSteps, stage, option.fare);
  if (!byTerms.possible) return { kind: "too_late", why: stage };
  const quote: CancelQuote = quoted ?? { possible: true, fee: byTerms.fee };
  // Never cancel for less than the terms say: the larger of the two is shown.
  const fee =
    quote.fee &&
    quote.fee.currency === byTerms.fee.currency &&
    quote.fee.amountMinor < byTerms.fee.amountMinor
      ? byTerms.fee
      : (quote.fee ?? byTerms.fee);
  return planCancel(record, can, { ...quote, fee }, link);
}

/** The cancel plan as one line for the person, before they say yes to it. */
export function cancelPlanLine(plan: CancelPlan, supplier: string): string {
  if (plan.kind === "free") return "Free to cancel now. Cancel it?";
  if (plan.kind === "fee")
    return `Cancelling now costs ${formatMoney(plan.fee)}. Cancel anyway?`;
  if (plan.kind === "too_late") return "It can't be cancelled now";
  return plan.link
    ? `Cancel it in ${supplier}: ${plan.link}`
    : `Cancel it in the ${supplier} app`;
}
