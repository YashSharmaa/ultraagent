/**
 * The question a person answers before anything is held, booked, paid, changed or cancelled, and
 * the exact subject their yes is bound to. The question always carries the change and cancel terms
 * (decision TV2-3), and the subject carries the partner, the option, the total, the fees, the
 * rules, whose yes it is and when it lapses, so a yes to one thing never moves another (TV2-4).
 * The framework's own approval hashes `subject` with the rest of the call (BK14). Pure.
 */
import { momentText } from "../commerce/confirmation";
import type { Money } from "../ports/booking/offers";
import type {
  CancelQuote,
  ChangeQuote,
  TravelChange,
  TravelQuote,
} from "../ports/travel-partner";
import { jsonValueSchema } from "../control-plane/types";
import type { JsonValue } from "../control-plane/types";
import { feesText, moneyText, rulesLines } from "./rules";
import { wordsFor } from "./words";

type ApprovalKind = "hold" | "book" | "pay_hold" | "change" | "cancel";

export interface TravelApproval {
  readonly kind: ApprovalKind;
  /** The question as the person sees it, every term in it. */
  readonly question: string;
  /** The canonical text a yes is bound to. Two approvals are the same yes only if equal. */
  readonly subject: string;
  /** What moves if they say yes, where something does. */
  readonly amount?: Money | undefined;
  /** ISO 8601. Past it, the yes buys and books nothing. */
  readonly expiresAt: string;
}

/** The person's yes, as the framework hands it back: the subject it was given to. */
export interface TravelYes {
  readonly subject: string;
}

function earliest(
  now: number,
  windowMs: number,
  ...moments: (string | undefined)[]
) {
  let at = now + windowMs;
  for (const moment of moments) {
    if (moment === undefined) continue;
    const parsed = Date.parse(moment);
    if (!Number.isNaN(parsed) && parsed < at) at = parsed;
  }
  return new Date(at).toISOString();
}

function sentence(lines: readonly string[]) {
  return lines
    .filter((line) => line.trim() !== "")
    .map((line) => (/[.?!]$/u.test(line) ? line : `${line}.`))
    .join(" ");
}

type OfferBinding = ReturnType<typeof offerBinding>;

/** Every subject a yes can be bound to, each named for what it binds. */
type ApprovalSubject =
  | OfferBinding
  | (OfferBinding & { kind: "hold" | "book"; owner: string; expiresAt: string })
  | {
      kind: "pay_hold";
      owner: string;
      booking: string;
      reference: string;
      total: Money;
      rules: TravelQuote["offer"]["rules"];
      expiresAt: string;
    }
  | {
      kind: "change";
      owner: string;
      booking: string;
      quote: string;
      change: TravelChange;
      penalty: Money | undefined;
      difference: Money;
      newTotal: Money;
      rules: ChangeQuote["rules"];
      expiresAt: string;
    }
  | {
      kind: "cancel";
      owner: string;
      booking: string;
      quote: string;
      refund: Money | undefined;
      fee: Money | undefined;
      refundTo: string | undefined;
      nothingPaid: boolean;
      expiresAt: string;
    };

function sortedJson(value: JsonValue): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => sortedJson(item)).join(",")}]`;
  }
  if (value !== null && value instanceof Object) {
    const entries = Object.entries(value).toSorted(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${sortedJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Keys sorted and undefined left out, so the same subject always makes the same text, whichever
 * order its parts were built in. Read back through the JSON schema first, so only data is bound.
 */
function canonicalJson(subject: ApprovalSubject): string {
  return sortedJson(jsonValueSchema.parse(JSON.parse(JSON.stringify(subject))));
}

/** Two offers bind the same yes only if this text is equal. */
export function bindingText(quote: TravelQuote) {
  return canonicalJson(offerBinding(quote));
}

/** What a yes to an offer is bound to, besides its kind, owner and moment. */
function offerBinding(quote: TravelQuote) {
  const { offer } = quote;
  return {
    partner: offer.partner,
    offerId: offer.id,
    title: offer.title,
    price: offer.price,
    fees: offer.fees ?? [],
    rules: offer.rules,
    travellers: offer.travellers,
    startsAt: offer.startsAt,
    endsAt: offer.endsAt,
  };
}

export function offerApproval(input: {
  readonly quote: TravelQuote;
  readonly action: "hold" | "book";
  readonly ownerRef: string;
  readonly now: number;
  readonly windowMs: number;
  readonly testMode: boolean;
}): TravelApproval {
  const { offer } = input.quote;
  const fees = feesText(offer.fees);
  const expiresAt = earliest(
    input.now,
    input.windowMs,
    offer.expiresAt,
    input.action === "hold" ? offer.rules.holdUntil : undefined
  );
  const ask = wordsFor(input.action === "hold" ? "askHold" : "askBook", {
    title: offer.title,
    supplier: offer.supplier,
    total: moneyText(offer.price),
    fees: fees === "" ? "" : wordsFor("askFees", { fees }),
  });
  const question = sentence([
    ask,
    ...rulesLines(offer.rules, offer.supplier),
    wordsFor("yesUntil", { when: momentText(expiresAt) }),
    ...(input.testMode ? [wordsFor("testMode")] : []),
  ]);
  return {
    kind: input.action,
    question,
    subject: canonicalJson({
      kind: input.action,
      owner: input.ownerRef,
      expiresAt,
      ...offerBinding(input.quote),
    }),
    amount:
      input.action === "book" && offer.rules.payment === "now"
        ? offer.price
        : undefined,
    expiresAt,
  };
}

export function payHoldApproval(input: {
  readonly ownerRef: string;
  readonly bookingId: string;
  readonly title: string;
  readonly supplier: string;
  readonly reference: string;
  readonly total: Money;
  readonly payBy: string;
  readonly rules: Parameters<typeof rulesLines>[0];
  readonly now: number;
  readonly windowMs: number;
  readonly testMode: boolean;
}): TravelApproval {
  const expiresAt = earliest(input.now, input.windowMs, input.payBy);
  const question = sentence([
    wordsFor("askPayHold", {
      total: moneyText(input.total),
      title: input.title,
      reference: input.reference,
    }),
    ...rulesLines(input.rules, input.supplier),
    wordsFor("yesUntil", { when: momentText(expiresAt) }),
    ...(input.testMode ? [wordsFor("testMode")] : []),
  ]);
  return {
    kind: "pay_hold",
    question,
    subject: canonicalJson({
      kind: "pay_hold",
      owner: input.ownerRef,
      booking: input.bookingId,
      reference: input.reference,
      total: input.total,
      rules: input.rules,
      expiresAt,
    }),
    amount: input.total,
    expiresAt,
  };
}

function datesText(change: TravelChange) {
  const parts = [
    change.departOn ?? change.checkIn,
    change.returnOn ?? change.checkOut,
  ].filter((part): part is string => part !== undefined);
  return parts.join(" to ");
}

function differenceLine(difference: Money) {
  if (difference.amountMinor > 0) {
    return wordsFor("changeMore", { amount: moneyText(difference) });
  }
  if (difference.amountMinor < 0) {
    return wordsFor("changeLess", {
      amount: moneyText({
        ...difference,
        amountMinor: -difference.amountMinor,
      }),
    });
  }
  return wordsFor("changeSame");
}

export function changeApproval(input: {
  readonly ownerRef: string;
  readonly bookingId: string;
  readonly title: string;
  readonly supplier: string;
  readonly reference: string;
  readonly quote: ChangeQuote;
  readonly now: number;
  readonly windowMs: number;
  readonly testMode: boolean;
}): TravelApproval {
  const { quote } = input;
  const expiresAt = earliest(input.now, input.windowMs, quote.expiresAt);
  const diff = differenceLine(quote.difference);
  const question = sentence([
    wordsFor("askChange", {
      title: input.title,
      reference: input.reference,
      dates: datesText(quote.change),
    }),
    quote.penalty === undefined
      ? diff.charAt(0).toUpperCase() + diff.slice(1)
      : `${wordsFor("changePenalty", { fee: moneyText(quote.penalty) })}, and ${diff}`,
    wordsFor("changeNewTotal", { total: moneyText(quote.newTotal) }),
    ...(quote.rules === undefined
      ? []
      : rulesLines(quote.rules, input.supplier)),
    wordsFor("yesUntil", { when: momentText(expiresAt) }),
    ...(input.testMode ? [wordsFor("testMode")] : []),
  ]);
  return {
    kind: "change",
    question,
    subject: canonicalJson({
      kind: "change",
      owner: input.ownerRef,
      booking: input.bookingId,
      quote: quote.id,
      change: quote.change,
      penalty: quote.penalty,
      difference: quote.difference,
      newTotal: quote.newTotal,
      rules: quote.rules,
      expiresAt,
    }),
    amount: quote.difference.amountMinor > 0 ? quote.difference : undefined,
    expiresAt,
  };
}

export function cancelApproval(input: {
  readonly ownerRef: string;
  readonly bookingId: string;
  readonly title: string;
  readonly supplier: string;
  readonly reference: string;
  readonly quote: CancelQuote;
  readonly now: number;
  readonly windowMs: number;
  readonly testMode: boolean;
}): TravelApproval {
  const { quote } = input;
  const expiresAt = earliest(input.now, input.windowMs, quote.expiresAt);
  const question = sentence([
    wordsFor("askCancel", { title: input.title, reference: input.reference }),
    refundLine(quote, input.supplier),
    ...(quote.fee !== undefined && quote.fee.amountMinor > 0
      ? [wordsFor("cancelFee", { fee: moneyText(quote.fee) })]
      : []),
    wordsFor("yesUntil", { when: momentText(expiresAt) }),
    ...(input.testMode ? [wordsFor("testMode")] : []),
  ]);
  return {
    kind: "cancel",
    question,
    subject: canonicalJson({
      kind: "cancel",
      owner: input.ownerRef,
      booking: input.bookingId,
      quote: quote.id,
      refund: quote.refund,
      fee: quote.fee,
      refundTo: quote.refundTo,
      nothingPaid: quote.nothingPaid,
      expiresAt,
    }),
    expiresAt,
  };
}

export function refundLine(
  quote: Pick<CancelQuote, "refund" | "refundTo" | "nothingPaid">,
  supplier: string
) {
  if (quote.nothingPaid) return wordsFor("cancelNothingPaid");
  if (quote.refund === undefined) {
    return wordsFor("cancelRefundUnknown", { supplier });
  }
  if (quote.refund.amountMinor <= 0) return wordsFor("cancelNothingBack");
  return wordsFor("cancelRefund", {
    refund: moneyText(quote.refund),
    to:
      quote.refundTo === undefined
        ? ""
        : wordsFor("cancelRefundTo", {
            to: quote.refundTo.replaceAll("_", " "),
          }),
  });
}

/** A yes counts only for the exact subject it was given to, and only until it lapses. */
export function yesHolds(
  approval: TravelApproval,
  yes: TravelYes | undefined,
  now: number
): "ok" | "not_approved" | "yes_lapsed" {
  if (yes === undefined || yes.subject !== approval.subject) {
    return "not_approved";
  }
  const until = Date.parse(approval.expiresAt);
  return Number.isNaN(until) || now > until ? "yes_lapsed" : "ok";
}
