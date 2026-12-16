/**
 * The words around a purchase that no model writes: what a yes covers beyond the price, and the
 * order confirmation that follows every purchase and booking. Built from the record and the
 * wording in config, so it says only what was agreed and what the rail or seller said back.
 */
import type { ControlPlane } from "../control-plane/types";
import type { FeeLine, Money } from "../ports/booking/offers";
import type { PurchaseItem } from "../ports/payments";
import { priceText } from "../turn/disclosure";

type CommerceCopy = ControlPlane["copy"]["commerce"];

function filled(text: string, values: Readonly<Record<string, string>>) {
  return text.replaceAll(/\{\{(\w+)\}\}/gu, (whole, key: string) =>
    Object.hasOwn(values, key) ? (values[key] ?? "") : whole
  );
}

/** A moment as a person reads it, in UTC so it is the same wherever it is read. */
export function momentText(iso: string) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function feesText(fees: readonly FeeLine[]) {
  return fees
    .map((fee) => `${fee.label.trim()} ${priceText(fee.amount)}`)
    .join(", ");
}

/** What a yes covers beyond the item and the price, in the order a person needs it. */
export interface ApprovalTerms {
  readonly fees?: readonly FeeLine[] | undefined;
  readonly refundTerms?: string | undefined;
  readonly cancelBy?: string | undefined;
  readonly expiresAt?: string | undefined;
  /** The seller who gets their details at checkout, by name. */
  readonly seller: string;
}

export function approvalTermsText(terms: ApprovalTerms, copy: CommerceCopy) {
  const fees = terms.fees ?? [];
  const refund = terms.refundTerms?.trim();
  return [
    fees.length > 0 ? filled(copy.fees, { fees: feesText(fees) }) : undefined,
    refund
      ? filled(copy.refundTerms, { terms: refund })
      : copy.refundTermsUnknown,
    terms.cancelBy === undefined
      ? undefined
      : filled(copy.cancelBy, { when: momentText(terms.cancelBy) }),
    filled(copy.chosenSeller, { seller: terms.seller }),
    terms.expiresAt === undefined
      ? undefined
      : filled(copy.yesUntil, { when: momentText(terms.expiresAt) }),
  ]
    .filter((line): line is string => line !== undefined)
    .join(" ");
}

/** What the record holds of one purchase or booking, as much as a confirmation says. */
export interface ConfirmedOrder {
  readonly items: readonly PurchaseItem[];
  readonly merchantName: string;
  readonly merchantOrigin: string;
  readonly merchantContact?: string | null | undefined;
  readonly total: Money;
  readonly status: string;
  readonly reference?: string | null | undefined;
  readonly payBy?: string | null | undefined;
  readonly refundTerms?: string | null | undefined;
}

function statusText(order: ConfirmedOrder, copy: CommerceCopy) {
  const reference = order.reference ?? "";
  switch (order.status) {
    case "paid":
      return filled(copy.orderPaid, { reference });
    case "booked":
      return filled(copy.orderBooked, { reference });
    case "held":
      return filled(copy.orderHeld, {
        reference,
        payBy:
          order.payBy === null || order.payBy === undefined
            ? ""
            : momentText(order.payBy),
      });
    case "awaiting_wallet":
      return copy.orderAwaitingWallet;
    case "handed_off":
      return copy.orderHandedOff;
    default:
      return undefined;
  }
}

/**
 * The confirmation that goes into the chat after a purchase or a booking moves: the item, the
 * merchant and how to reach them, the total and its currency, where it stands, and the refund
 * terms. Undefined for a status that is no order at all, such as a failed one.
 */
export function orderConfirmationText(
  order: ConfirmedOrder,
  copy: CommerceCopy
) {
  const status = statusText(order, copy);
  if (status === undefined) return undefined;
  const refund = order.refundTerms?.trim();
  const contact = order.merchantContact?.trim() ?? "";
  return filled(copy.orderConfirmation, {
    what: order.items
      .map((item) => `${String(item.quantity)} × ${item.name}`)
      .join(", "),
    merchant: order.merchantName,
    contact:
      contact !== ""
        ? contact
        : order.merchantOrigin.startsWith("https://")
          ? order.merchantOrigin
          : order.merchantName,
    total: `${priceText(order.total)} ${order.total.currency}`,
    status,
    terms: refund
      ? filled(copy.orderTerms, { terms: refund.replace(/\.$/u, "") })
      : copy.orderTermsUnknown,
  });
}
