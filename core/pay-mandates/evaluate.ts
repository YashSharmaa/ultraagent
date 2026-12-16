/**
 * Whether a payment falls inside a mandate the person set. Inside, the agent pays and sends a
 * receipt. Outside, it asks, with the reasons, so the question can say what is different. Pure,
 * and fail closed: anything not shown to fit is outside (decision PM4).
 */
import { liveStatus } from "./mandate";
import type { Mandate, PaymentRequest } from "./types";

export type OutsideReason =
  | "no_mandate"
  | "not_active"
  | "expired"
  | "not_started"
  | "payee_not_covered"
  | "currency"
  | "over_per_payment"
  | "over_budget"
  | "occurrences_used"
  | "no_saved_method"
  | "needs_own_authentication";

export interface Spent {
  /** Minor units charged or still on the way under this mandate in the window, refunds not netted. */
  readonly amountMinor: number;
  readonly count: number;
}

export type Verdict =
  | { readonly verdict: "inside"; readonly mandate: Mandate }
  | {
      readonly verdict: "outside";
      /** The nearest mandate, when one covers this payee at all, so the question can name it. */
      readonly nearest?: Mandate | undefined;
      readonly reasons: readonly OutsideReason[];
    };

const dayMs = 24 * 60 * 60 * 1000;

function addMonths(at: Date, months: number) {
  const next = new Date(at);
  next.setUTCMonth(next.getUTCMonth() + months);
  return next;
}

/** The start of the window a recurring mandate's budget renews in, counted from its start. */
export function windowStart(mandate: Mandate, now: number): number {
  const anchor = Date.parse(mandate.notBefore);
  if (mandate.kind === "one_off") return anchor;
  const fixed: Partial<Record<NonNullable<Mandate["frequency"]>, number>> = {
    DAILY: dayMs,
    WEEKLY: 7 * dayMs,
    BIWEEKLY: 14 * dayMs,
  };
  const step = mandate.frequency ? fixed[mandate.frequency] : undefined;
  if (step !== undefined) {
    return anchor + Math.floor(Math.max(0, now - anchor) / step) * step;
  }
  const months =
    mandate.frequency === "MONTHLY"
      ? 1
      : mandate.frequency === "QUARTERLY"
        ? 3
        : mandate.frequency === "ANNUALLY"
          ? 12
          : undefined;
  // ON_DEMAND: the budget is for the mandate's whole life.
  if (months === undefined) return anchor;
  let start = new Date(anchor);
  for (;;) {
    const next = addMonths(start, months);
    if (next.getTime() > now) return start.getTime();
    start = next;
  }
}

function covers(mandate: Mandate, request: PaymentRequest) {
  if (mandate.payees) {
    return mandate.payees.some((payee) => payee.id === request.payee.id);
  }
  return (
    mandate.category !== undefined && mandate.category === request.category
  );
}

/** Why this one mandate does not cover this payment. Empty means it does. */
function reasonsAgainst(input: {
  readonly mandate: Mandate;
  readonly request: PaymentRequest;
  readonly spent: Spent;
  /** Every payment ever made under it, for a one-off or a capped recurrence. */
  readonly spentEver: Spent;
  readonly now: number;
  readonly indiaAfaFreeLimitMinor: number;
}): readonly OutsideReason[] {
  const { mandate, request, spent, spentEver, now } = input;
  const reasons: OutsideReason[] = [];
  const status = liveStatus(mandate, now);
  if (status === "expired") reasons.push("expired");
  else if (status !== "active") reasons.push("not_active");
  if (Date.parse(mandate.notBefore) > now) reasons.push("not_started");
  if (mandate.personRef !== request.personRef || !covers(mandate, request)) {
    reasons.push("payee_not_covered");
  }
  if (request.amount.currency !== mandate.currency) reasons.push("currency");
  if (request.amount.amountMinor > mandate.perPaymentMaxMinor) {
    reasons.push("over_per_payment");
  }
  if (spent.amountMinor + request.amount.amountMinor > mandate.budgetMinor) {
    reasons.push("over_budget");
  }
  if (mandate.kind === "one_off" && spentEver.count > 0) {
    reasons.push("occurrences_used");
  }
  if (
    mandate.maxOccurrences !== undefined &&
    spentEver.count >= mandate.maxOccurrences
  ) {
    reasons.push("occurrences_used");
  }
  if (!mandate.token) reasons.push("no_saved_method");
  // An Indian e-mandate debit above RBI's limit needs the payer's own authentication each time.
  if (
    mandate.token &&
    !mandate.token.instant &&
    request.amount.currency === "INR" &&
    request.amount.amountMinor > input.indiaAfaFreeLimitMinor
  ) {
    reasons.push("needs_own_authentication");
  }
  return [...new Set(reasons)];
}

/**
 * The first active mandate that covers this payment fully, or every reason the nearest one does
 * not. `spentFor` reads what has gone out under a mandate since a time.
 */
export function checkAgainstMandates(input: {
  readonly mandates: readonly Mandate[];
  readonly request: PaymentRequest;
  readonly spentFor: (mandate: Mandate, since: number) => Spent;
  readonly now: number;
  readonly indiaAfaFreeLimitMinor: number;
}): Verdict {
  let nearest:
    | { mandate: Mandate; reasons: readonly OutsideReason[] }
    | undefined;
  for (const mandate of input.mandates) {
    const reasons = reasonsAgainst({
      mandate,
      request: input.request,
      spent: input.spentFor(mandate, windowStart(mandate, input.now)),
      spentEver: input.spentFor(mandate, Date.parse(mandate.notBefore)),
      now: input.now,
      indiaAfaFreeLimitMinor: input.indiaAfaFreeLimitMinor,
    });
    if (reasons.length === 0) return { verdict: "inside", mandate };
    if (reasons.includes("payee_not_covered")) continue;
    if (!nearest || reasons.length < nearest.reasons.length) {
      nearest = { mandate, reasons };
    }
  }
  return nearest
    ? { verdict: "outside", nearest: nearest.mandate, reasons: nearest.reasons }
    : { verdict: "outside", reasons: ["no_mandate"] };
}
