/**
 * What the person reads about payments under a mandate: the mandate read back before their yes,
 * the question when a payment falls outside, the receipt, and the few other states. Sentence
 * case, warm and short. The integration request moves these into `config/copy.ts` with the rest.
 */
import { moneyText } from "../money/model";
import { priceText } from "../turn/disclosure";
import type { MoneyCurrency } from "../money/model";
import type { OutsideReason } from "./evaluate";
import type { Amount, Mandate, PaymentRequest } from "./types";

const knownCurrencies: ReadonlySet<string> = new Set([
  "INR",
  "AUD",
  "USD",
  "CAD",
  "EUR",
  "GBP",
  "SGD",
]);

function isKnown(currency: string): currency is MoneyCurrency {
  return knownCurrencies.has(currency);
}

export function amountText(amount: Amount) {
  if (isKnown(amount.currency)) {
    return moneyText(amount.amountMinor, amount.currency);
  }
  // In the currency's own digits: ¥10,000 is not ¥100.00 (finding 301).
  return priceText(amount);
}

const frequencyWords: Readonly<
  Record<NonNullable<Mandate["frequency"]>, string>
> = {
  ON_DEMAND: "in all",
  DAILY: "a day",
  WEEKLY: "a week",
  BIWEEKLY: "a fortnight",
  MONTHLY: "a month",
  QUARTERLY: "a quarter",
  ANNUALLY: "a year",
};

const categoryWords: Readonly<
  Record<NonNullable<Mandate["category"]>, string>
> = {
  food_delivery: "food delivery",
  groceries: "groceries",
  restaurants: "restaurants",
  rides: "rides",
  travel: "travel",
  stays: "stays",
  tickets: "tickets",
  subscriptions: "subscriptions",
  utilities: "utilities",
  telecom: "phone and internet",
};

function day(iso: string) {
  return iso.slice(0, 10);
}

function whoText(mandate: Mandate) {
  if (mandate.payees) return mandate.payees.map(({ name }) => name).join(", ");
  return mandate.category ? categoryWords[mandate.category] : "nobody";
}

/** The mandate in plain words, read back before the person's yes. */
export function mandateSummary(mandate: Mandate) {
  const cap = amountText({
    amountMinor: mandate.perPaymentMaxMinor,
    currency: mandate.currency,
  });
  const budget = amountText({
    amountMinor: mandate.budgetMinor,
    currency: mandate.currency,
  });
  const window =
    mandate.kind === "one_off"
      ? "One payment"
      : `Up to ${budget} ${frequencyWords[mandate.frequency ?? "ON_DEMAND"]}`;
  const method = mandate.token ? ` with ${mandate.token.display}` : "";
  return [
    `I can pay ${whoText(mandate)} up to ${cap} each time${method}.`,
    `${window}, until ${day(mandate.expiresAt)}.`,
    "Anything above that or anywhere else, I'll ask you first. You can stop this any time.",
    // Nothing here saves a card yet, so a permission without one says it cannot pay (302).
    ...(mandate.token
      ? []
      : ["No card is saved for this yet, so it can't pay until one is."]),
  ].join("\n");
}

export const mandateQuestion = "Shall I set this up?";

const reasonWords: Readonly<Record<OutsideReason, string>> = {
  no_mandate: "you haven't said I can pay them without asking",
  not_active: "that permission isn't switched on",
  expired: "your permission for this has ended",
  not_started: "your permission for this hasn't started yet",
  payee_not_covered: "they aren't on your list",
  currency: "it's in a different currency",
  over_per_payment: "it's over your limit for one payment",
  over_budget: "it would go over your budget",
  occurrences_used: "your permission has been used",
  no_saved_method: "there's no saved way to pay",
  // Never asked: a payment with this reason is refused, at the question and again before paying,
  // with `payWords.ownAuthentication` (ruling R1; the founders' answer F11, C3F11). The entry
  // stays so the table covers every reason.
  needs_own_authentication: "your bank needs you to approve this one yourself",
};

/** The question when a payment falls outside every mandate. */
export function outsideQuestion(
  request: PaymentRequest,
  reasons: readonly OutsideReason[]
) {
  const why = reasons.map((reason) => reasonWords[reason]);
  return `${request.payee.name} wants ${amountText(request.amount)} for ${request.purpose}. I'm checking first because ${why.join(", and ")}. Shall I pay it?`;
}

export function receiptText(input: {
  readonly request: Pick<PaymentRequest, "payee" | "amount" | "purpose">;
  readonly at: string;
  readonly reference: string;
  readonly method: string;
  readonly underMandate: boolean;
  readonly receiptUrl?: string | undefined;
}) {
  const lines = [
    `Paid ${amountText(input.request.amount)} to ${input.request.payee.name} for ${input.request.purpose}.`,
    `${input.method}, ${day(input.at)}. Reference ${input.reference}.`,
    input.underMandate
      ? "That was within the limit you set."
      : "That was the one you said yes to.",
  ];
  if (input.receiptUrl) lines.push(`Their receipt: ${input.receiptUrl}`);
  return lines.join("\n");
}

export function scheduledText(
  request: PaymentRequest,
  debitOn: string | undefined
) {
  return `${amountText(request.amount)} to ${request.payee.name} is set to go${debitOn ? ` on ${day(debitOn)}` : ""}. Your bank sends you a notice first. I'll send the receipt once it's through.`;
}

export function actionText(request: PaymentRequest, url: string | undefined) {
  return `Your bank wants you to confirm ${amountText(request.amount)} to ${request.payee.name}${url ? `: ${url}` : " in your banking app"}. Nothing has gone yet.`;
}

export function failedText(request: PaymentRequest) {
  return `The payment of ${amountText(request.amount)} to ${request.payee.name} didn't go through, and nothing was taken. Want me to try another way?`;
}

export function refundText(
  amount: Amount,
  payeeName: string,
  pending: boolean
) {
  return pending
    ? `I've asked for ${amountText(amount)} back from ${payeeName}. It usually lands in 5 to 7 working days.`
    : `${amountText(amount)} is on its way back from ${payeeName}.`;
}

// Nothing here sends a link, so no line promises one (finding 302).
export const offText =
  "I can't pay for things myself yet, so nothing was paid.";

/** The commit gate's own lines about a payment (PY-6, WTP7). They move with the rest in PY-8. */
export const payWords = {
  checking:
    "Checking whether that went through. Nothing more will be taken for it.",
  earlierUnsettled:
    "Nothing new was paid: an earlier payment of the same amount to them may still go through, so I'm checking that first.",
  nothingPaid: "Nothing was paid.",
  /**
   * A debit the bank must authenticate itself: a yes in chat is not that, and no rail here hands
   * the person to the bank's own step, so it is never charged from chat (ruling R1, C3F11).
   */
  ownAuthentication:
    "Your bank needs you to approve this one yourself, so I can't pay it from here. Nothing was paid.",
  noSavedMethod: "There's no saved way to pay yet, so nothing was paid.",
  yesOtherPayment:
    "That yes was for a different payment, so nothing was paid. I'll ask again with this one.",
  allowedHeading: "Payments you allowed",
  allowedNone: "No payment permissions are on.",
} as const;
