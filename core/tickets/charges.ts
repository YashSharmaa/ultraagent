/**
 * What a ticket checkout says it will charge, read off its own lines (decision TKX6): the tickets,
 * each fee by its own name, and the total. The yes is bound to that total, and it is shown with
 * every fee named, because ticket fees are where a price grows after the seats are chosen. A page
 * whose parts do not add up to its total is read as unread, never guessed. Pure.
 */
import type { FeeLine, Money } from "../ports/booking/offers";

export interface Charges {
  readonly tickets?: Money | undefined;
  readonly fees: readonly FeeLine[];
  readonly total: Money;
  /** The tickets and the fees make the total, to the minor unit. */
  readonly addsUp: boolean;
}

/** Made per call: a global regex at module scope keeps its place between callers. */
const moneyPattern = () =>
  /(₹|Rs\.?|INR|A\$|AU\$|AUD|US\$|USD|\$)\s?(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/giu;

function currencyOf(sign: string, market: string) {
  const plain = sign.toUpperCase().replace(".", "");
  if (plain === "₹" || plain === "RS" || plain === "INR") return "INR";
  if (plain === "A$" || plain === "AU$" || plain === "AUD") return "AUD";
  if (plain === "US$" || plain === "USD") return "USD";
  return market === "AUD" ? "AUD" : "USD";
}

/** Every amount on a line, as money. */
export function amountsIn(line: string, marketCurrency: string): Money[] {
  return [...line.matchAll(moneyPattern())].map((match) => ({
    amountMinor: Math.round(Number((match[2] ?? "0").replace(/,/gu, "")) * 100),
    currency: currencyOf(match[1] ?? "$", marketCurrency),
  }));
}

const totalWords =
  /\b(?:order total|grand total|total (?:amount|payable|due|to pay)|amount payable|you pay|total)\b/iu;
const feeWords =
  /\b(?:fee|fees|charge|charges|tax|taxes|gst|surcharge|handling|convenience|service|processing|facility|booking)\b/iu;
const ticketWords = /\b(?:tickets?|seats?|subtotal|admission)\b/iu;

/**
 * The charges a checkout page shows, or undefined when it shows no total. Its own lines are read
 * one by one: a line's label says what its last amount is.
 */
export function chargesOn(
  pageLines: string,
  marketCurrency: string
): Charges | undefined {
  let total: Money | undefined;
  let tickets: Money | undefined;
  const fees: FeeLine[] = [];
  for (const raw of pageLines.split(/\r?\n/u)) {
    const line = raw.trim();
    const amounts = amountsIn(line, marketCurrency);
    const amount = amounts.at(-1);
    if (!amount) continue;
    const label = line
      .replace(moneyPattern(), "")
      .replace(/[:·–—-]+\s*$/u, "")
      .trim();
    if (totalWords.test(label) && !/\bsub\s?total\b/iu.test(label)) {
      // The last total on the page is the one the press pays.
      total = amount;
    } else if (feeWords.test(label)) {
      fees.push({ label: label.slice(0, 60), amount });
    } else if (ticketWords.test(label)) {
      tickets = tickets
        ? { ...tickets, amountMinor: tickets.amountMinor + amount.amountMinor }
        : amount;
    }
  }
  if (!total) return undefined;
  const { currency } = total;
  const sameCurrency = [tickets, ...fees.map((fee) => fee.amount)].every(
    (one) => one === undefined || one.currency === currency
  );
  const parts =
    (tickets?.amountMinor ?? 0) +
    fees.reduce((all, fee) => all + fee.amount.amountMinor, 0);
  return {
    tickets,
    fees,
    total,
    addsUp:
      sameCurrency && tickets !== undefined && parts === total.amountMinor,
  };
}

/** Money as a person reads it: "₹1,006.20", "$40.38", "A$52.90". */
export function moneyText(money: Money) {
  const sign =
    money.currency === "INR"
      ? "₹"
      : money.currency === "AUD"
        ? "A$"
        : money.currency === "USD"
          ? "$"
          : `${money.currency} `;
  const value = (money.amountMinor / 100).toLocaleString(
    money.currency === "INR" ? "en-IN" : "en-US",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 }
  );
  return `${sign}${value}`;
}
