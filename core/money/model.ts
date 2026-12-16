/**
 * The money desk's own words for what it keeps (wave 9, 9B; GAP-51; decisions MO1 to MO12). A
 * money row is one thing of theirs with an amount: money that went out or came in, a bill they owe,
 * someone they pay every month, a subscription, or a price change. Each says where it came from
 * (a forward, a photo, their own words, a line of a statement), and an amount is always whole
 * minor units (paise, cents) with its currency, so a total is right to the paisa or it is not.
 * Pure.
 */
import { z } from "zod";
import { dayIn, instantOf } from "../actions/values";
import type { MoneyDeskConfig } from "../control-plane/money";

export const moneyItemKinds = [
  // Money that went out: a bank alert, a receipt, "I paid the plumber 1,500".
  "spent",
  // Money that came in: a credit alert, a client's payment.
  "received",
  // Something to pay by a day: a bill, a rent request.
  "bill",
  // Someone they pay on a day every month: "pay Sunita ₹8,000 on the 1st".
  "payee",
  // A charge that repeats, found in a statement or a receipt.
  "subscription",
  // A subscription's price going up or down, from a notice they forwarded.
  "price_change",
] as const;
export type MoneyItemKind = (typeof moneyItemKinds)[number];

export const moneyItemStatuses = [
  // Spent, received or a price change: on the card. A bill: still to pay.
  "open",
  "paid",
  // Not theirs to track, by their word: off every card.
  "dismissed",
  // A payee they stopped paying, or a subscription they ended themselves.
  "stopped",
  // A subscription whose cancel is under way in the browser, then done there.
  "cancel_asked",
  "cancelled",
] as const;
export type MoneyItemStatus = (typeof moneyItemStatuses)[number];

const moneySourceKinds = [
  "forward",
  "photo",
  "their_words",
  "statement",
  "filed",
  "invoice",
] as const;

/** Where a row came from, said on the card and in their export: never a model's say-so. */
const moneySourceSchema = z.strictObject({
  kind: z.enum(moneySourceKinds),
  /** A statement's file, as they sent it. */
  file: z.string().trim().min(1).max(200).optional(),
  /** The line or page of that file the row was read from. */
  where: z.string().trim().min(1).max(40).optional(),
  /** The words it was read from, as they stood, one line at most. */
  text: z.string().max(300).optional(),
});
export type MoneySource = z.infer<typeof moneySourceSchema>;

export const moneyCurrencies = [
  "INR",
  "AUD",
  "USD",
  "CAD",
  "EUR",
  "GBP",
  "SGD",
] as const;
export type MoneyCurrency = (typeof moneyCurrencies)[number];
export const moneyCurrencySchema = z.enum(moneyCurrencies);

/** One row, as the card and the tools read it. */
export interface MoneyItemView {
  readonly id: string;
  readonly kind: MoneyItemKind;
  readonly status: MoneyItemStatus;
  /** The payee, the merchant, the service or who paid them, as read or as they said it. */
  readonly title: string;
  readonly amountMinor: number;
  readonly currency: MoneyCurrency;
  /** A price change's old amount; a subscription's amount before a change. */
  readonly previousMinor?: number | undefined;
  /** When it went out or came in, when it is due, when a change starts, a subscription's last charge. */
  readonly day?: string | undefined;
  /** A payee's day of the month. */
  readonly everyDay?: number | undefined;
  /** A payee's or bill's UPI ID, with where it came from on `source`. */
  readonly upi?: string | undefined;
  /** The last day a payee or bill was marked paid. */
  readonly paidDay?: string | undefined;
  readonly source: MoneySource;
}

/** The currency's sign, as a card shows it beside a figure. */
const signs: Readonly<Record<MoneyCurrency, string>> = {
  INR: "₹",
  AUD: "A$",
  USD: "$",
  CAD: "C$",
  EUR: "€",
  GBP: "£",
  SGD: "S$",
};

/**
 * An amount as a person reads it: "₹1,23,456.00" in India's grouping, "A$5,500.00" elsewhere.
 * `paise` keeps the minor units even when they are zero, so a column of figures adds up on sight.
 */
export function moneyText(
  minor: number,
  currency: MoneyCurrency,
  options: { readonly cents?: boolean } = {}
) {
  const negative = minor < 0;
  const value = Math.abs(minor);
  const cents = options.cents ?? value % 100 !== 0;
  const units = Math.floor(value / 100);
  const fraction = String(value % 100).padStart(2, "0");
  const grouped =
    currency === "INR" ? indianGrouping(units) : westernGrouping(units);
  return `${negative ? "-" : ""}${signs[currency]}${grouped}${cents ? `.${fraction}` : ""}`;
}

function westernGrouping(units: number) {
  return String(units).replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

/** 1,23,45,678: the last three digits, then pairs. */
function indianGrouping(units: number) {
  const digits = String(units);
  if (digits.length <= 3) return digits;
  const last = digits.slice(-3);
  const rest = digits.slice(0, -3).replaceAll(/\B(?=(\d{2})+(?!\d))/gu, ",");
  return `${rest},${last}`;
}

/** A day on their calendar: `2026-11-17`. */
export function isoDayOf(at: number, zone: string) {
  const { year, month, day } = dayIn(at, zone);
  return `${String(year)}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The parts of `2026-11-17`. */
export function partsOf(day: string) {
  const [year = 0, month = 0, date = 0] = day.split("-").map(Number);
  return { year, month, day: date };
}

/** The moment a minute of their day falls, on a day of their calendar. */
export function momentOf(day: string, minute: number, zone: string) {
  return instantOf(partsOf(day), minute, zone);
}

/** A day moved by so many days, as a calendar moves: no clock, no zone. */
export function addDays(day: string, days: number) {
  const { year, month, day: date } = partsOf(day);
  return new Date(Date.UTC(year, month - 1, date + days))
    .toISOString()
    .slice(0, 10);
}

/** Days from one calendar day to another. */
export function daysBetween(from: string, to: string) {
  const a = partsOf(from);
  const b = partsOf(to);
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) -
      Date.UTC(a.year, a.month - 1, a.day)) /
      86_400_000
  );
}

/** 1 for Monday to 7 for Sunday, as ISO counts them. */
export function weekdayOf(day: string) {
  const { year, month, day: date } = partsOf(day);
  const weekday = new Date(Date.UTC(year, month - 1, date)).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

/** "Mon 17 Nov", as a card names a day. */
export function dayShown(day: string) {
  const { year, month, day: date } = partsOf(day);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(Date.UTC(year, month - 1, date, 12));
}

/** "17 Nov", without the weekday. */
export function shortDayShown(day: string) {
  const { year, month, day: date } = partsOf(day);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  }).format(Date.UTC(year, month - 1, date, 12));
}

/** The last day of a month, 28 to 31. */
export function lastDayOfMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** A name folded for matching and for keys: lower case, letters and digits, single spaces. */
export function foldName(name: string) {
  return name
    .normalize("NFKD")
    .replaceAll(/[̀-ͯ]/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * What makes a row the same row however often it comes in: a bank alert forwarded twice, a
 * statement read again, a payee set again. Hashed by the caller; never a person's words alone.
 */
export function dedupeMaterial(input: {
  readonly kind: MoneyItemKind;
  readonly title: string;
  readonly amountMinor: number;
  readonly currency: MoneyCurrency;
  readonly day?: string | undefined;
  readonly everyDay?: number | undefined;
}) {
  switch (input.kind) {
    // A payee is who and how much, whatever day they move it to.
    case "payee":
      return `payee|${foldName(input.title)}`;
    // A subscription is the service: its price moves, and that is a change, not a new row.
    case "subscription":
      return `subscription|${foldName(input.title)}|${input.currency}`;
    default:
      return [
        input.kind,
        foldName(input.title),
        String(input.amountMinor),
        input.currency,
        input.day ?? "",
      ].join("|");
  }
}

const dayMs = 86_400_000;

/**
 * When a row is let go (rule 8): money that moved and a price change a quarter after their day, a
 * bill, payee or subscription a month after it closed, and an open one a year after its last word.
 */
export function expiryOf(
  input: {
    readonly kind: MoneyItemKind;
    readonly status: MoneyItemStatus;
    readonly day?: string | undefined;
    readonly now: number;
  },
  keep: MoneyDeskConfig["keepDays"]
) {
  const closed =
    input.status === "paid" ||
    input.status === "dismissed" ||
    input.status === "stopped" ||
    input.status === "cancelled";
  if (
    closed &&
    (input.kind === "bill" ||
      input.kind === "payee" ||
      input.kind === "subscription")
  ) {
    return new Date(input.now + keep.closed * dayMs);
  }
  if (
    input.kind === "spent" ||
    input.kind === "received" ||
    input.kind === "price_change"
  ) {
    const from =
      input.day === undefined
        ? input.now
        : Math.max(input.now, Date.parse(`${input.day}T00:00:00Z`));
    return new Date(from + keep.moved * dayMs);
  }
  return new Date(input.now + 365 * dayMs);
}
