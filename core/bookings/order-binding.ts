/**
 * What a yes to an order binds to (field round 2, C1; ODC-3, FD-3, GR-3, RD-4; decision ORT2): the
 * exact cart, every fee, tax, tip, promotion and surge, the total, and for groceries the delivery
 * slot and each line's substitution rule. The question the person answers is built from it, and
 * the place is refused unless a fresh quote still has the same binding, so a price that moved
 * after the quote asks again, with what changed named. Pure.
 */
import type { FeeLine, Money } from "../ports/booking/offers";
import type { Cart, Quote } from "../ports/booking/on-demand";
import { extrasOf, slotOf } from "../ports/booking/groceries";
import { formatMoney } from "./orders";

const minor = (money: Money) =>
  `${money.currency}:${String(money.amountMinor)}`;
const feeKey = (fee: FeeLine) => `${fee.label}=${minor(fee.amount)}`;

/**
 * The binding as one stable string: the same cart at the same price gives the same text, and any
 * change a person would pay or wait for changes it. The quote's own id is left out, since a fresh
 * quote for the same thing has a new one.
 */
export function orderBinding(quote: Quote, cart?: Cart): string {
  const slot = slotOf(quote);
  const rules = cart ? extrasOf(cart).rules : undefined;
  return JSON.stringify({
    v: quote.vertical,
    p: quote.provider,
    s: quote.storeId,
    l: quote.lines
      .map((line) => [
        line.itemId,
        line.quantity,
        minor(line.unitPrice),
        line.substitution ?? "",
      ])
      .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    f: quote.fees.map(feeKey),
    x: quote.taxes.map(feeKey),
    t: quote.tip ? minor(quote.tip) : "",
    o: quote.promotions.map(feeKey),
    u: quote.surge
      ? `${String(quote.surge.multiplier)}:${minor(quote.surge.amount)}`
      : "",
    total: minor(quote.total),
    slot: slot ? [slot.slotId, slot.start, slot.end] : null,
    // A grocery's substitution rules, as sent with the cart (GR-3).
    r: rules
      ? Object.entries(rules)
          .map(([itemId, rule]) => [itemId, JSON.stringify(rule)])
          .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))
      : null,
  });
}

/** Whether a yes given to `bound` still covers `fresh`. */
export function sameBinding(bound: string, fresh: Quote, cart?: Cart) {
  return bound === orderBinding(fresh, cart);
}

function feeChanges(
  label: string,
  before: readonly FeeLine[],
  after: readonly FeeLine[]
) {
  const changes: string[] = [];
  const was = new Map(before.map((fee) => [fee.label, fee.amount]));
  const now = new Map(after.map((fee) => [fee.label, fee.amount]));
  for (const [name, amount] of now) {
    const old = was.get(name);
    if (!old) changes.push(`New ${label}: ${name} ${formatMoney(amount)}`);
    else if (minor(old) !== minor(amount))
      changes.push(`${name}: ${formatMoney(old)} → ${formatMoney(amount)}`);
  }
  for (const [name, amount] of was) {
    if (!now.has(name))
      changes.push(`No more ${name} (${formatMoney(amount)})`);
  }
  return changes;
}

/**
 * What moved between the quote they saw and a fresh one, in short lines, total first: the words
 * for asking again (ORT2). Empty when nothing a person pays or waits for changed.
 */
export function quoteChanges(before: Quote, after: Quote): readonly string[] {
  const changes: string[] = [];
  if (minor(before.total) !== minor(after.total)) {
    changes.push(
      `Total: ${formatMoney(before.total)} → ${formatMoney(after.total)}`
    );
  }
  const was = new Map(before.lines.map((line) => [line.itemId, line]));
  const now = new Map(after.lines.map((line) => [line.itemId, line]));
  for (const line of after.lines) {
    const old = was.get(line.itemId);
    if (!old) {
      changes.push(`Added: ${String(line.quantity)} × ${line.name}`);
      continue;
    }
    if (old.quantity !== line.quantity)
      changes.push(
        `${line.name}: ${String(old.quantity)} → ${String(line.quantity)}`
      );
    if (minor(old.unitPrice) !== minor(line.unitPrice))
      changes.push(
        `${line.name}: ${formatMoney(old.unitPrice)} → ${formatMoney(line.unitPrice)} each`
      );
    if ((old.substitution ?? "") !== (line.substitution ?? ""))
      changes.push(`${line.name}: swaps ${line.substitution ?? "unset"}`);
  }
  for (const line of before.lines) {
    if (!now.has(line.itemId)) changes.push(`Not available now: ${line.name}`);
  }
  changes.push(
    ...feeChanges("fee", before.fees, after.fees),
    ...feeChanges("tax", before.taxes, after.taxes),
    ...feeChanges("promotion", before.promotions, after.promotions)
  );
  if (
    (before.tip ? minor(before.tip) : "") !==
    (after.tip ? minor(after.tip) : "")
  )
    changes.push(`Tip: ${after.tip ? formatMoney(after.tip) : "none"}`);
  if (!before.surge && after.surge)
    changes.push(`Busy-time price now ×${String(after.surge.multiplier)}`);
  const slotBefore = slotOf(before);
  const slotAfter = slotOf(after);
  if (
    (slotBefore?.slotId ?? "") !== (slotAfter?.slotId ?? "") ||
    slotBefore?.start !== slotAfter?.start
  ) {
    changes.push(
      slotAfter
        ? `Delivery slot moved to ${slotAfter.start}`
        : "No delivery slot now"
    );
  }
  if (changes.length === 0 && orderBinding(before) !== orderBinding(after))
    changes.push("The order changed since it was priced");
  return changes;
}
