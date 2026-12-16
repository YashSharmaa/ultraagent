/**
 * Paying at the commit gate (round 3b, W5; PY-6, decision WTP7). Where a booking's last step is a
 * processor charge rather than a page's own press (a partner that takes a payment from us, a
 * destination charge to an onboarded partner), the gate hands the payment to the mandate desk with
 * the booking's own id as the request id, so the gate's retry is the same payment:
 *
 * - inside a mandate it completes, with the receipt and its signed record;
 * - outside every mandate the desk's question becomes the gate's, and the yes to it is kept with
 *   its hash and moment; on that yes, and within the desk's window, the same payment goes;
 * - a debit that settles later, or needs the bank's own step, is said as it stands and settled by
 *   the hourly schedule (PY-9) until it is final;
 * - over the person's own spend limits (`set_spend_limits`) nothing is charged (PY-7).
 *
 * A page's own checkout press is unchanged: the gate still stops before it (decision 21). Pure: it
 * only reads the desk it is given.
 *
 * Today only `pay_under_mandate` calls it, with the tool's own request id; no booking, browser or
 * travel path does yet (wanted-features: the browser gate's hunk waits for a merchant that takes a
 * processor charge). Finding 305 of the cold audit, 2026-11-18.
 */
import type { SpendLimits } from "../commerce/rules";
import type { Ctl } from "../ports/common";
import { payWords } from "./copy";
import type { PaymentDesk, PayOutcome } from "./desk";
import type { OutsideReason } from "./evaluate";
import type { PaymentRequest } from "./types";

/** The yes the gate keeps with its pending question: single use, bound by the desk's own hash. */
export interface PendingPayYes {
  readonly request: PaymentRequest;
  readonly yesHash: string;
  readonly askedAt: string;
}

export type GatePayment =
  | {
      readonly kind: "paid";
      readonly text: string;
      readonly idempotencyKey: string;
      /** The signed record's hash, as the ledger chains it. */
      readonly recordHash?: string | undefined;
    }
  | {
      readonly kind: "ask";
      readonly question: string;
      /** The desk's reasons the question names, so a yes pays only while they still stand (F11). */
      readonly reasons: readonly OutsideReason[];
      readonly pending: PendingPayYes;
    }
  | {
      /** The payment is not final yet: the settle schedule follows it by its key. */
      readonly kind: "settling";
      readonly text: string;
      readonly idempotencyKey: string;
      readonly url?: string | undefined;
    }
  | {
      /** Nothing was charged, and nothing will be on this request. */
      readonly kind: "stopped";
      readonly text: string;
      readonly why: string;
    };

/** Two requests are the same payment only if every part a yes was asked about is the same. */
function samePayment(a: PaymentRequest, b: PaymentRequest) {
  return (
    a.personRef === b.personRef &&
    a.requestId === b.requestId &&
    a.payee.id === b.payee.id &&
    a.payee.name === b.payee.name &&
    a.amount.amountMinor === b.amount.amountMinor &&
    a.amount.currency === b.amount.currency &&
    a.purpose === b.purpose
  );
}

function fromOutcome(outcome: PayOutcome): GatePayment {
  switch (outcome.kind) {
    case "paid":
      return {
        kind: "paid",
        text: outcome.text,
        idempotencyKey: outcome.idempotencyKey,
        recordHash: outcome.record?.hash,
      };
    case "scheduled":
    case "pending":
    case "needs_person":
      return {
        kind: "settling",
        text: outcome.text,
        idempotencyKey: outcome.idempotencyKey,
        url: outcome.url,
      };
    case "unknown":
      return {
        kind: "settling",
        text: payWords.checking,
        idempotencyKey: outcome.idempotencyKey,
      };
    case "failed":
      return { kind: "stopped", text: outcome.text, why: "failed" };
    case "off":
      return { kind: "stopped", text: outcome.text, why: "off" };
    case "refused":
      return {
        kind: "stopped",
        text:
          outcome.why === "earlier_unsettled"
            ? payWords.earlierUnsettled
            : payWords.nothingPaid,
        why: outcome.why,
      };
    default:
      // An `ask` reaching here was asked already, so a second question is never put.
      return { kind: "stopped", text: payWords.nothingPaid, why: "asked" };
  }
}

/**
 * The gate's payment step. With no `yes`, it pays inside a mandate or asks; with the gate's kept
 * `yes`, it pays exactly what that yes was given to, once.
 */
export async function payAtGate(
  desk: Pick<PaymentDesk, "pay" | "payWithYes">,
  input: {
    readonly request: PaymentRequest;
    readonly yes?: PendingPayYes | undefined;
    /** The person's own spend limits, said as the stop, or undefined when this fits them. */
    readonly overLimit?: string | undefined;
  },
  ctl: Ctl
): Promise<GatePayment> {
  if (input.overLimit !== undefined) {
    return { kind: "stopped", text: input.overLimit, why: "spend_limit" };
  }
  if (input.yes !== undefined) {
    if (!samePayment(input.yes.request, input.request)) {
      return {
        kind: "stopped",
        text: payWords.yesOtherPayment,
        why: "yes_mismatch",
      };
    }
    return fromOutcome(
      await desk.payWithYes(
        {
          request: input.request,
          yesHash: input.yes.yesHash,
          askedAt: input.yes.askedAt,
        },
        ctl
      )
    );
  }
  const outcome = await desk.pay(input.request, ctl);
  if (outcome.kind !== "ask") return fromOutcome(outcome);
  if (outcome.method === undefined) {
    return {
      kind: "stopped",
      text: payWords.noSavedMethod,
      why: "no_saved_method",
    };
  }
  return {
    kind: "ask",
    question: outcome.text,
    reasons: outcome.reasons,
    pending: {
      request: input.request,
      yesHash: outcome.yesHash,
      askedAt: outcome.askedAt,
    },
  };
}

/** Where a payment that was not final has got to, for the settle schedule (PY-9). */
export async function settleAtGate(
  desk: Pick<PaymentDesk, "settle">,
  input: { readonly personRef: string; readonly idempotencyKey: string },
  ctl: Ctl
): Promise<GatePayment> {
  return fromOutcome(
    await desk.settle(input.personRef, input.idempotencyKey, ctl)
  );
}

/** How many times a recurring budget can renew inside 30 days, rounded up. */
const periodsInThirtyDays: ReadonlyMap<string, number> = new Map([
  ["DAILY", 30],
  ["WEEKLY", 5],
  ["BIWEEKLY", 3],
  ["MONTHLY", 1],
  ["QUARTERLY", 1],
  ["ANNUALLY", 1],
]);

/**
 * A mandate may never allow more than the person's own spend limits do (PY-7): they stay the outer
 * limit. Returns the limit it would pass, or undefined when it fits (or none is set).
 */
export function mandateOverLimits(
  limits: SpendLimits | undefined,
  proposal: {
    readonly currency: string;
    readonly perPaymentMaxMinor: number;
    readonly budgetMinor: number;
    /** Recurring only: how often the budget renews, which scales it to a day and 30 days. */
    readonly frequency?: string | undefined;
  }
): "currency" | "per_purchase" | "daily" | "thirty_day" | undefined {
  if (limits === undefined) return undefined;
  const anySet =
    limits.perPurchaseMinor !== undefined ||
    limits.dailyMinor !== undefined ||
    limits.thirtyDayMinor !== undefined;
  if (!anySet) return undefined;
  if (limits.currency !== proposal.currency) return "currency";
  if (
    limits.perPurchaseMinor !== undefined &&
    proposal.perPaymentMaxMinor > limits.perPurchaseMinor
  ) {
    return "per_purchase";
  }
  // A budget that renews counts once for each time it can renew in the window (finding 37).
  const perDay =
    proposal.frequency === "DAILY"
      ? proposal.budgetMinor
      : proposal.perPaymentMaxMinor;
  const perThirtyDays =
    proposal.budgetMinor *
    (periodsInThirtyDays.get(proposal.frequency ?? "") ?? 1);
  if (limits.dailyMinor !== undefined && perDay > limits.dailyMinor) {
    return "daily";
  }
  if (
    limits.thirtyDayMinor !== undefined &&
    perThirtyDays > limits.thirtyDayMinor
  ) {
    return "thirty_day";
  }
  return undefined;
}
