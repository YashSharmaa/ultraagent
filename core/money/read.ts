/**
 * What a forwarded bank alert, bill or price notice says about money, read by code (decisions AC2
 * and MO2): whether money went out, came in, is due, or a price is changing; the amount with its
 * currency (never a bare number, never the balance a bank alert ends with); the day; who it went to;
 * and a UPI ID where one is written. A photo's values are read by the vision model as JSON and each
 * is checked here the same way, so a figure that is no figure, a day that is no day and a payee
 * that is no UPI ID are left off. Nothing it reads is an instruction. Pure.
 */
import { z } from "zod";
import { isPayeeAddress } from "../commerce/last-mile";
import { amountsIn } from "../actions/values";
import type { ReadAmount } from "../actions/values";
import { lastDayOfMonth } from "./model";
import type { MoneyCurrency } from "./model";

export interface MoneyRead {
  readonly kind: "spent" | "received" | "bill" | "price_change";
  readonly title: string;
  readonly amountMinor: number;
  readonly currency: MoneyCurrency;
  /** A price change's old price. */
  readonly previousMinor?: number | undefined;
  /** When it went out or came in (never ahead of today), when it is due, or when a price changes. */
  readonly day?: string | undefined;
  /** A UPI ID written in it, shown with where it came from before anything is paid to it. */
  readonly upi?: string | undefined;
  /** The words it was read from, one line, as they were. */
  readonly line: string;
}

/** Services a price notice or a statement names, and how a card names them. */
const knownServices: readonly {
  readonly name: string;
  readonly pattern: RegExp;
}[] = [
  { name: "Netflix", pattern: /\bnetflix\b/iu },
  { name: "Spotify", pattern: /\bspotify\b/iu },
  { name: "YouTube Premium", pattern: /\byoutube\s*(?:premium|music)\b/iu },
  { name: "Amazon Prime", pattern: /\b(?:amazon\s*)?prime(?:\s*video)?\b/iu },
  { name: "JioHotstar", pattern: /\b(?:jio\s*)?hotstar\b/iu },
  { name: "Apple", pattern: /\bapple(?:\.com\/bill| one| tv\+?| music)?\b/iu },
  { name: "iCloud+", pattern: /\bicloud\b/iu },
  { name: "Google One", pattern: /\bgoogle\s*one\b/iu },
  { name: "Google Workspace", pattern: /\bgoogle\s*workspace|\bg\s?suite\b/iu },
  { name: "Microsoft 365", pattern: /\bmicrosoft\s*365|office\s*365\b/iu },
  { name: "Adobe", pattern: /\badobe\b/iu },
  { name: "Canva", pattern: /\bcanva\b/iu },
  { name: "Notion", pattern: /\bnotion\b/iu },
  { name: "Figma", pattern: /\bfigma\b/iu },
  { name: "Slack", pattern: /\bslack\b/iu },
  { name: "Zoom", pattern: /\bzoom\b/iu },
  { name: "GitHub", pattern: /\bgithub\b/iu },
  { name: "Dropbox", pattern: /\bdropbox\b/iu },
  { name: "ChatGPT", pattern: /\bchatgpt|openai\b/iu },
  { name: "Swiggy One", pattern: /\bswiggy\s*one\b/iu },
  { name: "Zomato Gold", pattern: /\bzomato\s*gold\b/iu },
];

const outWords =
  /\b(?:debited|spent|paid\s+to|sent\s+to|withdrawn|purchase\s+(?:of|at)|txn\s+of|transaction\s+of|charged|deducted|trf\s+to|payment\s+of\s+[^.]{0,20}\s+to)\b/iu;
const inWords =
  /\b(?:credited\s+(?:to|in)\s+(?:your\s+)?a\/?c|credited\s+with|received|deposited|refund(?:ed)?|has\s+been\s+credited)\b/iu;
const dueWords =
  /\b(?:due|pay\s+by|payable|amount\s+due|bill\s+(?:of|for|amount)|last\s+date|rent)\b/iu;
const changeWords =
  /\b(?:price|plan|subscription|membership|fee)\b[^.\n]{0,120}\b(?:increase|increasing|change|changing|going\s+up|will\s+(?:be|cost|now\s+be)|rise|rising|update|updating|new\s+price)\b|\b(?:increase|change|update)[^.\n]{0,60}\b(?:price|plan|subscription|membership)\b/iu;

/** An amount that is a balance or a limit, not what moved: "Avl Bal Rs 12,345.67". */
function isBalance(text: string, written: string) {
  const at = text.indexOf(written);
  if (at === -1) return false;
  return /(?:bal(?:ance)?|limit|avl|available)[\s.:a-z]{0,12}$/iu.test(
    text.slice(Math.max(0, at - 20), at)
  );
}

function currencyOf(amount: ReadAmount): MoneyCurrency {
  return amount.currency;
}

/** A merchant in capitals, as banks write them, put in the case a person reads. */
function titled(name: string) {
  const trimmed = name.trim().replaceAll(/\s+/gu, " ");
  if (trimmed !== trimmed.toUpperCase()) return trimmed;
  return trimmed
    .toLowerCase()
    .replaceAll(/\b\p{L}/gu, (letter) => letter.toUpperCase());
}

/** Who money went to or came from, as a bank alert writes it. */
function counterpartyIn(text: string) {
  const vpa =
    /\b(?:to|from|by)\s+VPA\s+([A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,64})/iu.exec(
      text
    )?.[1];
  const patterns = [
    /;\s*([A-Z][A-Z0-9 &.'-]{1,40}?)\s+credited\b/u,
    /\bUPI\/P2[MA]\/\d+\/([A-Za-z][A-Za-z0-9 &.'-]{1,40})/u,
    /\btrf\s+to\s+([A-Za-z][A-Za-z0-9 &.'-]{1,40}?)(?=\s+(?:ref|refno|on|upi)\b|[.(]|$)/iu,
    /\b(?:at|to|towards|paid\s+to|sent\s+to|from)\s+([A-Z][A-Za-z0-9 &.'-]{1,40}?)(?=\s+(?:on|ref|refno|upi|via|using|avl|bal|for|txn|thru)\b|[.(,;]|\s*$)/u,
  ];
  for (const pattern of patterns) {
    const found = pattern.exec(text)?.[1]?.trim();
    if (found && !/^(?:a\/?c|account|your|vpa|upi)\b/iu.test(found)) {
      return { name: titled(found), upi: vpa };
    }
  }
  if (vpa) {
    const handle = (vpa.split("@")[0] ?? vpa).replaceAll(/[._-]+/gu, " ");
    return { name: titled(handle.toUpperCase()), upi: vpa };
  }
  return undefined;
}

const monthNames = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

/** A month's number from its name or its first three letters, or 0 for none. */
function monthNumber(word: string) {
  const start = word.slice(0, 3).toLowerCase();
  return monthNames.findIndex((name) => name === start) + 1;
}

function iso(year: number, month: number, day: number) {
  if (month < 1 || month > 12 || day < 1 || day > lastDayOfMonth(year, month)) {
    return undefined;
  }
  return `${String(year)}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function fullYear(written: string, today: string) {
  if (written.length === 4) return Number(written);
  const century = Math.floor(Number(today.slice(0, 4)) / 100) * 100;
  return century + Number(written);
}

/**
 * The days a bank alert or a bill writes: `10-11-26`, `10-Nov-26`, `10Nov26`, `10/11/2026`,
 * `2026-11-10`, `10 Nov 2026`, `Nov 10`. Day first, except in the US. Without a year, the latest
 * such day not ahead of today for money that moved, the next for something due.
 */
export function daysIn(
  text: string,
  options: {
    readonly today: string;
    readonly dayFirst: boolean;
    readonly ahead: boolean;
  }
) {
  const found: string[] = [];
  const today = options.today;
  const [year] = today.split("-").map(Number);
  const withoutYear = (month: number, day: number) => {
    const thisYear = iso(year ?? 2026, month, day);
    if (!thisYear) return undefined;
    if (options.ahead) {
      return thisYear >= today ? thisYear : iso((year ?? 2026) + 1, month, day);
    }
    return thisYear <= today ? thisYear : iso((year ?? 2026) - 1, month, day);
  };
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/gu)) {
    const day = iso(Number(match[1]), Number(match[2]), Number(match[3]));
    if (day) found.push(day);
  }
  for (const match of text.matchAll(
    /\b(\d{1,2})[-/. ]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[-/, ]*(\d{4}|\d{2})?\b/giu
  )) {
    const month = monthNumber(match[2] ?? "");
    if (month === 0) continue;
    const day =
      match[3] === undefined
        ? withoutYear(month, Number(match[1]))
        : iso(fullYear(match[3], today), month, Number(match[1]));
    if (day) found.push(day);
  }
  for (const match of text.matchAll(
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s(\d{1,2})(?:st|nd|rd|th)?,?\s?(\d{4})?\b/giu
  )) {
    const month = monthNumber(match[1] ?? "");
    if (month === 0) continue;
    const day =
      match[3] === undefined
        ? withoutYear(month, Number(match[2]))
        : iso(Number(match[3]), month, Number(match[2]));
    if (day) found.push(day);
  }
  for (const match of text.matchAll(
    /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/gu
  )) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const [day, month] = options.dayFirst ? [first, second] : [second, first];
    const read = iso(fullYear(match[3] ?? "", today), month, day);
    if (read) found.push(read);
  }
  return [...new Set(found)];
}

function serviceIn(text: string) {
  return knownServices.find((service) => service.pattern.test(text))?.name;
}

/** The line of the words that holds this, for the card's "where it came from". */
function lineHolding(text: string, written: string) {
  const line = text.split(/\n/u).find((each) => each.includes(written)) ?? text;
  return line.trim().slice(0, 300);
}

/**
 * What a forward says about money, or undefined when it says nothing a card can keep: no amount
 * with a currency, or no way to tell whether it went out, came in, is due or is a price changing.
 */
export function moneyInWords(
  text: string,
  options: {
    readonly today: string;
    readonly currency?: ReadAmount["currency"] | undefined;
    readonly dayFirst: boolean;
  }
): MoneyRead | undefined {
  const amounts = amountsIn(text, options.currency).filter(
    (amount) => !isBalance(text, amount.written)
  );
  const [first] = amounts;
  if (!first) return undefined;
  const service = serviceIn(text);
  if (changeWords.test(text) && amounts.length >= 2) {
    // "from ₹649 to ₹799": the old price, then the new, in the same currency.
    const second = amounts.find(
      (amount) => amount !== first && amount.currency === first.currency
    );
    if (second && second.minor !== first.minor) {
      const ahead = daysIn(text, { ...options, ahead: true });
      return {
        kind: "price_change",
        title: service ?? "A subscription",
        amountMinor: second.minor,
        previousMinor: first.minor,
        currency: currencyOf(second),
        day: ahead[0],
        line: lineHolding(text, second.written),
      };
    }
  }
  const party = counterpartyIn(text);
  const upi =
    party?.upi ??
    text
      .match(
        /\b[A-Za-z0-9][A-Za-z0-9._-]{1,63}@[A-Za-z][A-Za-z0-9]{1,63}\b(?!\.[a-z])/gu
      )
      ?.find((address) => isPayeeAddress(address) && !address.includes(".."));
  const title = party?.name ?? service;
  if (
    outWords.test(text) &&
    !/\bcredited\s+(?:to|in)\s+(?:your\s+)?a\/?c/iu.test(text)
  ) {
    return {
      kind: "spent",
      title: title ?? "A payment",
      amountMinor: first.minor,
      currency: currencyOf(first),
      day: daysIn(text, { ...options, ahead: false })[0],
      line: lineHolding(text, first.written),
    };
  }
  if (inWords.test(text)) {
    return {
      kind: "received",
      title: title ?? "Money in",
      amountMinor: first.minor,
      currency: currencyOf(first),
      day: daysIn(text, { ...options, ahead: false })[0],
      line: lineHolding(text, first.written),
    };
  }
  if (dueWords.test(text)) {
    return {
      kind: "bill",
      title: title ?? billTitle(text) ?? "A bill",
      amountMinor: first.minor,
      currency: currencyOf(first),
      day: daysIn(text, { ...options, ahead: true })[0],
      upi,
      line: lineHolding(text, first.written),
    };
  }
  return undefined;
}

/** "Rent", "Electricity", "Water": what a bill is for, where its words say. */
function billTitle(text: string) {
  const known: readonly [RegExp, string][] = [
    [/\brent\b/iu, "Rent"],
    [
      /\belectricity|bescom|tata power|adani electricity|power bill\b/iu,
      "Electricity",
    ],
    [/\bwater\b/iu, "Water"],
    [/\bgas\b/iu, "Gas"],
    [/\bbroadband|internet|wifi|jiofiber|airtel xstream\b/iu, "Internet"],
    [/\bmobile|postpaid|phone bill\b/iu, "Phone"],
    [/\bmaintenance\b/iu, "Maintenance"],
    [/\bcredit card\b/iu, "Credit card"],
    [/\binsurance|premium\b/iu, "Insurance"],
    [/\bschool|tuition|fees?\b/iu, "Fees"],
  ];
  return known.find(([pattern]) => pattern.test(text))?.[1];
}

/** What the vision model is asked to read off a photo of a bank alert, a bill or a notice. */
export const photoMoneyAsk =
  'Read the money in this picture as one JSON object: {"kind": "debit" for money that went out, "credit" for money that came in, "bill" for something to pay, or "price_change" for a price going up or down; "amount": the figure that moved or is due, exactly as written, with its currency mark (never a balance or a limit); "date": the day it moved, is due or changes, exactly as written; "party": who it went to, came from or is owed to, exactly as written; "upi": a UPI ID written in it, exactly; "old_amount" and "new_amount": for a price change, exactly as written}. Leave out anything the picture does not show.';

export const photoMoneySchema = z.looseObject({
  kind: z.enum(["debit", "credit", "bill", "price_change"]).optional(),
  amount: z.string().max(60).optional(),
  date: z.string().max(60).optional(),
  party: z.string().max(80).optional(),
  upi: z.string().max(120).optional(),
  old_amount: z.string().max(60).optional(),
  new_amount: z.string().max(60).optional(),
});

/**
 * A photo's money as the vision model read it, each value checked here as if it were written in a
 * message: an amount must read as one with its currency, a day must be a day, a UPI ID must be one.
 */
export type PhotoMoney = z.infer<typeof photoMoneySchema>;

export function moneyInPhoto(
  values: PhotoMoney | undefined,
  options: {
    readonly today: string;
    readonly currency: ReadAmount["currency"];
    readonly dayFirst: boolean;
  }
): MoneyRead | undefined {
  if (values?.kind === undefined) return undefined;
  const one = (written: string | undefined) => {
    if (written === undefined) return undefined;
    const [amount] = amountsIn(written, options.currency);
    return amount;
  };
  const ahead = values.kind === "bill" || values.kind === "price_change";
  const day =
    values.date === undefined
      ? undefined
      : daysIn(values.date, { ...options, ahead })[0];
  const party = values.party?.trim();
  const upi =
    values.upi !== undefined && isPayeeAddress(values.upi.trim())
      ? values.upi.trim()
      : undefined;
  if (values.kind === "price_change") {
    const before = one(values.old_amount);
    const after = one(values.new_amount ?? values.amount);
    if (!before || !after || before.currency !== after.currency)
      return undefined;
    if (before.minor === after.minor) return undefined;
    return {
      kind: "price_change",
      title: (party && serviceIn(party)) ?? party ?? "A subscription",
      amountMinor: after.minor,
      previousMinor: before.minor,
      currency: after.currency,
      day,
      line: `${before.written} to ${after.written}`,
    };
  }
  const amount = one(values.amount);
  if (!amount) return undefined;
  const kind =
    values.kind === "debit"
      ? "spent"
      : values.kind === "credit"
        ? "received"
        : "bill";
  // Money that moved did so on or before today; a photo saying otherwise is read wrong.
  if (kind !== "bill" && day !== undefined && day > options.today)
    return undefined;
  return {
    kind,
    title:
      party === undefined || party === ""
        ? kind === "bill"
          ? "A bill"
          : kind === "spent"
            ? "A payment"
            : "Money in"
        : titled(party),
    amountMinor: amount.minor,
    currency: amount.currency,
    day,
    upi,
    line: [values.party, values.amount, values.date]
      .filter((part) => part !== undefined)
      .join(", ")
      .slice(0, 300),
  };
}
