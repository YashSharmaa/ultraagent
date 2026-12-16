/**
 * A fare's or a room's rules in words a person can act on, and in the one canonical form a yes is
 * bound to. Both the change and the cancel terms are always stated, and a partner that says
 * nothing is shown as saying nothing, to be treated as the strictest case (decision TV2-3). Pure.
 */
import { momentText } from "../commerce/confirmation";
import type { FeeLine, Money } from "../ports/booking/offers";
import { currencyDigits } from "../ports/travel-partner";
import type {
  PenaltyStep,
  RuleSide,
  TravelRules,
} from "../ports/travel-partner";
import { wordsFor } from "./words";

/** An amount as a person reads it: "$120.50", "₹4,200". */
export function moneyText(amount: Money) {
  const digits = currencyDigits(amount.currency);
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: amount.currency,
    }).format(amount.amountMinor / 10 ** digits);
  } catch {
    return `${amount.currency} ${(amount.amountMinor / 10 ** digits).toFixed(digits)}`;
  }
}

export function feesText(fees: readonly FeeLine[] | undefined) {
  return (fees ?? [])
    .map((fee) => `${fee.label.trim()} ${moneyText(fee.amount)}`)
    .join(", ");
}

/** What cancelling costs at a moment, from a schedule. Undefined before its first step. */
export function feeAt(
  penalties: readonly PenaltyStep[] | undefined,
  now: number
): Money | undefined {
  let due: Money | undefined;
  for (const step of penalties ?? []) {
    const from = Date.parse(step.from);
    if (Number.isNaN(from) || from <= now) {
      if (due === undefined || step.fee.amountMinor >= due.amountMinor) {
        due = step.fee;
      }
    }
  }
  return due;
}

function isFree(side: RuleSide) {
  return side.allowed === true && side.fee?.amountMinor === 0;
}

function cancelLine(rules: TravelRules, supplier: string) {
  const { refund } = rules;
  if (refund.allowed === "unknown") {
    return wordsFor("cancelUnknown", { supplier });
  }
  if (!refund.allowed) return wordsFor("cancelNever");
  const freeUntil =
    rules.freeCancelUntil ?? (isFree(refund) ? refund.until : undefined);
  if (freeUntil !== undefined) {
    const later = (rules.penalties ?? []).find(
      (step) => step.fee.amountMinor > 0
    );
    return `${wordsFor("cancelFreeUntil", { when: momentText(freeUntil) })}${
      later === undefined
        ? ""
        : wordsFor("cancelFreeThen", { fee: moneyText(later.fee) })
    }`;
  }
  if (refund.fee !== undefined) {
    return wordsFor("cancelForFee", { fee: moneyText(refund.fee) });
  }
  return wordsFor("cancelAllowedFeeUnknown", { supplier });
}

function changeLine(rules: TravelRules, supplier: string) {
  const { change } = rules;
  if (change.allowed === "unknown") {
    return wordsFor("changeUnknown", { supplier });
  }
  if (!change.allowed) return wordsFor("changeNever");
  const base =
    change.fee === undefined
      ? wordsFor("changeAllowedFeeUnknown", { supplier })
      : wordsFor("changeForFee", { fee: moneyText(change.fee) });
  return change.until === undefined
    ? base
    : `${base}${wordsFor("changeUntil", { when: momentText(change.until) })}`;
}

function paymentLine(rules: TravelRules) {
  if (rules.payment === "hold") {
    return wordsFor("payHold", {
      when: rules.holdUntil === undefined ? "?" : momentText(rules.holdUntil),
    });
  }
  return wordsFor(rules.payment === "now" ? "payNow" : "payAtProperty");
}

/**
 * The rules as lines, always in this order: cancel, change, payment, and the partner's own words
 * where it gave only words. Every line is shown before any yes.
 */
export function rulesLines(rules: TravelRules, supplier: string) {
  const words = rules.partnerWords?.replaceAll(/\s+/gu, " ").trim();
  return [
    cancelLine(rules, supplier),
    changeLine(rules, supplier),
    paymentLine(rules),
    ...(words
      ? [wordsFor("partnerWords", { words: words.slice(0, 280) })]
      : []),
  ];
}

/** The rules as one sentence run, for the `terms` an offer carries and a yes binds (BK14). */
export function rulesText(rules: TravelRules, supplier: string) {
  return `${rulesLines(rules, supplier).join(". ")}.`;
}

/** The latest moment a full refund is still possible, for `Offer.cancelBy`. */
export function cancelByOf(rules: TravelRules) {
  return rules.refund.allowed === true ? rules.freeCancelUntil : undefined;
}
