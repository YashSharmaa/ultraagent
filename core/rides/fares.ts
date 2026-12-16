/**
 * A ride's price before the yes (round 2b, builder RD, decisions RDE2 and RDE3): the fare, any
 * surge on its own line, the wait for a driver, and what a cancel costs at each stage, all shown
 * before anything is requested. A ride option becomes the on-demand core's `Quote`, one line for
 * the ride, so the core's own checks (it adds up, surge is priced, the yes is the exact total)
 * hold for rides as for food.
 *
 * A range fare (an estimate, as ONDC sellers and Uber's non-upfront products give) is put to the
 * yes at its top: the person agrees to "up to" that, and a final fare above it is chased.
 */
import { formatMoney } from "../bookings/orders";
import type { Money } from "../ports/booking/offers";
import {
  fareCeiling,
  stageIndex,
  stageWords,
  stepFee,
} from "../ports/booking/rides";
import type {
  CancelStep,
  RideFare,
  RideOption,
  RideStage,
} from "../ports/booking/rides";

export { fareCeiling, rideQuote } from "../ports/booking/rides";

/**
 * What a cancel costs once the ride has reached this stage: the fee of the latest step it has
 * passed, or nothing when no step applies yet. A ride that has ended cannot be cancelled.
 */
/** Whether a cancel is possible at a stage, and what it costs then. */
export interface CancelFeeNow {
  readonly possible: boolean;
  readonly fee: Money;
}

export function cancelFeeAt(
  steps: readonly CancelStep[],
  stage: RideStage,
  fare: RideFare
): CancelFeeNow {
  const zero: Money = { amountMinor: 0, currency: fareCeiling(fare).currency };
  if (stage === "completed" || stage === "cancelled" || stage === "no_driver") {
    return { possible: false, fee: zero };
  }
  const at = stageIndex(stage);
  let fee = zero;
  for (const step of steps) {
    if (stageIndex(step.from) <= at) fee = stepFee(step, fare);
  }
  return { possible: true, fee };
}

/** Every cancel fee in plain words, cheapest first, before the yes. */
export function cancelLines(
  option: Pick<RideOption, "cancelSteps" | "fare" | "freeCancelSeconds">
) {
  const steps = option.cancelSteps.toSorted(
    (a, b) => stageIndex(a.from) - stageIndex(b.from)
  );
  const charged = steps.filter(
    (step) => stepFee(step, option.fare).amountMinor > 0
  );
  if (charged.length === 0) {
    return steps.length === 0
      ? ["Cancel fees: the app shows them; none promised here"]
      : ["Free to cancel"];
  }
  const lines: string[] = [];
  const first = charged[0];
  if (first) {
    const grace = option.freeCancelSeconds
      ? ` (and for ${String(Math.round(option.freeCancelSeconds / 60))} min after a driver is assigned)`
      : "";
    lines.push(`Free to cancel until ${stageWords[first.from]}${grace}`);
  }
  for (const step of charged) {
    const fee = step.fee;
    const amount =
      "percent" in fee
        ? `${String(fee.percent)}% of the fare (up to ${formatMoney(stepFee(step, option.fare))})`
        : formatMoney(fee.amount);
    lines.push(`Cancelling once ${stageWords[step.from]}: ${amount}`);
  }
  return lines;
}

/** The option in short lines for the yes: fare, surge, wait, cancel fees. */
export function rideOptionLines(option: RideOption): readonly string[] {
  const lines: string[] = [];
  const name = `${option.supplier} ${option.product.name}`;
  if (option.noCars) return [`${name}: no cars near right now`];
  if (option.fare.kind === "upfront") {
    lines.push(`${name}: ${formatMoney(option.fare.total)}`);
  } else {
    lines.push(
      `${name}: about ${formatMoney(option.fare.low)} to ${formatMoney(option.fare.high)}, you agree to up to ${formatMoney(option.fare.high)}`
    );
  }
  const surge = option.surge;
  if (surge && ((surge.multiplier ?? 0) > 1 || surge.amount || surge.note)) {
    const times =
      surge.multiplier && surge.multiplier > 1
        ? ` ×${String(surge.multiplier)}`
        : "";
    const extra = surge.amount ? `, ${formatMoney(surge.amount)} of it` : "";
    lines.push(`Busy-time price${times}${extra}, already in the fare`);
  }
  if (option.pickupEtaMinutes !== undefined) {
    lines.push(`Driver about ${String(option.pickupEtaMinutes)} min away`);
  }
  if (option.tripMinutes !== undefined)
    lines.push(`Trip about ${String(option.tripMinutes)} min`);
  lines.push(...cancelLines(option));
  return lines;
}

export type RideRanking = "cheapest" | "soonest";

const price = (option: RideOption) => fareCeiling(option.fare).amountMinor;
const wait = (option: RideOption) =>
  option.pickupEtaMinutes ?? Number.POSITIVE_INFINITY;

/**
 * Options from every provider in the market, ranked: the cheapest by what the yes would bind to,
 * or the soonest pick-up. One with no cars is left out; currencies are never compared across.
 */
export function rankRideOptions(
  options: readonly RideOption[],
  by: RideRanking
): readonly RideOption[] {
  const usable = options.filter((option) => !option.noCars);
  const currency = usable[0] ? fareCeiling(usable[0].fare).currency : undefined;
  const same = usable.filter(
    (option) => fareCeiling(option.fare).currency === currency
  );
  return same.toSorted((a, b) =>
    by === "cheapest"
      ? price(a) - price(b) || wait(a) - wait(b)
      : wait(a) - wait(b) || price(a) - price(b)
  );
}
