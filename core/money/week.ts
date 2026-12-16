/**
 * The weekly money card (GAP-51, MY-01; decision MO1): what went out and came in last week, each
 * with where it came from; what is due in the next seven days and what is overdue, each with [Pay]
 * where a UPI ID is known and the money last mile is on, and [Paid]; a price rise flagged with what
 * it costs a month; their invoices still owed, with [Chase]; and their subscriptions' monthly total.
 *
 * It adds up exactly: every section's total is the sum of the rows it shows, in whole minor units,
 * per currency, worked out here from the same rows that are drawn, and every figure shows its paise
 * or cents. A row is numbered so words work as well as buttons ("2 is paid"). Pure.
 */
import { fill, moneyCopy } from "./copy";
import type { MoneyCopy } from "./copy";
import { moneyKey } from "./keys";
import type { MoneyTap } from "./keys";
import {
  addDays,
  dayShown,
  daysBetween,
  moneyText,
  shortDayShown,
  weekdayOf,
} from "./model";
import type { MoneyCurrency, MoneyItemView } from "./model";
import { payeeStanding } from "./payees";

export const invoiceStatuses = ["made", "sent", "paid", "cancelled"] as const;
export type InvoiceStatus = (typeof invoiceStatuses)[number];

/** An invoice of theirs, as the card reads it. */
export interface InvoiceView {
  readonly id: string;
  readonly number: string;
  readonly client: string;
  readonly totalMinor: number;
  readonly currency: MoneyCurrency;
  readonly issuedOn: string;
  readonly dueOn: string;
  readonly status: InvoiceStatus;
}

/** A row the card shows, and what its number answers to. */
interface CardRow {
  readonly n: number;
  readonly of: "item" | "invoice";
  readonly id: string;
  readonly section: "out" | "in" | "due" | "overdue" | "flagged" | "invoices";
  readonly amountMinor: number;
  readonly currency: MoneyCurrency;
  readonly text: string;
  readonly taps: readonly MoneyTap[];
}

type Totals = ReadonlyMap<MoneyCurrency, number>;

export interface MoneyCard {
  readonly text: string;
  readonly rows: readonly CardRow[];
  readonly buttons?:
    | readonly (readonly {
        readonly kind: "callback";
        readonly label: string;
        readonly value: string;
      }[])[]
    | undefined;
  readonly totals: {
    readonly out: Totals;
    readonly in: Totals;
    readonly due: Totals;
    readonly overdue: Totals;
    readonly subscriptions: Totals;
  };
  /** Nothing to show: a weekly card that would be empty is not sent. */
  readonly empty: boolean;
}

/** The Monday of the week a day is in. */
export function mondayOf(day: string) {
  return addDays(day, 1 - weekdayOf(day));
}

/**
 * The days whose spends and payments in a card shows: Monday's card last week, Monday to Sunday;
 * one asked for mid-week, this week so far. The rows are read for exactly these days (XJ3).
 */
export function cardWindow(today: string, mode: "weekly" | "now") {
  const thisMonday = mondayOf(today);
  return mode === "weekly"
    ? { from: addDays(thisMonday, -7), to: addDays(thisMonday, -1) }
    : { from: thisMonday, to: today };
}

function sum(
  rows: readonly { amountMinor: number; currency: MoneyCurrency }[]
) {
  const totals = new Map<MoneyCurrency, number>();
  for (const row of rows) {
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amountMinor);
  }
  return totals;
}

/** "₹4,617.00", or "₹4,617.00 and A$84.20" across currencies, every figure with its paise. */
function totalsText(totals: Totals, copy: MoneyCopy = moneyCopy) {
  return [...totals.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([currency, minor]) => moneyText(minor, currency, { cents: true }))
    .join(copy.card.and);
}

function fromWords(item: MoneyItemView, copy: MoneyCopy) {
  switch (item.source.kind) {
    case "forward":
      return copy.card.fromForward;
    case "photo":
      return copy.card.fromPhoto;
    case "statement":
      return item.source.file === undefined
        ? ""
        : fill(copy.card.fromStatement, {
            file: item.source.file,
            where: item.source.where ?? "",
          });
    default:
      return copy.card.fromWords;
  }
}

/** A subscription's next charge, a month after its last, as near as a statement can say. */
export function nextCharge(lastDay: string, today: string) {
  let next = lastDay;
  for (let step = 0; step < 24 && next < today; step += 1) {
    const [year = 0, month = 0, day = 0] = next.split("-").map(Number);
    const target = new Date(Date.UTC(year, month, 1));
    const last = new Date(
      Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
    ).getUTCDate();
    next = new Date(
      Date.UTC(
        target.getUTCFullYear(),
        target.getUTCMonth(),
        Math.min(day, last)
      )
    )
      .toISOString()
      .slice(0, 10);
  }
  return next;
}

function byDay(a: MoneyItemView, b: MoneyItemView) {
  return (
    (a.day ?? "").localeCompare(b.day ?? "") || a.title.localeCompare(b.title)
  );
}

/** An amount on the card, always with its paise or cents. */
function amount(item: {
  readonly amountMinor: number;
  readonly currency: MoneyCurrency;
}) {
  return moneyText(item.amountMinor, item.currency, { cents: true });
}

function dueFirst(
  a: { readonly day: string; readonly item: MoneyItemView },
  b: { readonly day: string; readonly item: MoneyItemView }
) {
  return a.day.localeCompare(b.day) || a.item.title.localeCompare(b.item.title);
}

/**
 * The card for a day of theirs. `weekly` is Monday's: last week, Monday to Sunday, and the week
 * ahead. `now` is this week so far, asked for. `payButtons` is whether a [Pay] may be offered: the
 * money last mile is on, the channel takes buttons, and the row has a UPI ID in rupees.
 */
export function moneyCard(input: {
  readonly items: readonly MoneyItemView[];
  readonly invoices: readonly InvoiceView[];
  readonly today: string;
  readonly mode: "weekly" | "now";
  readonly buttons: boolean;
  readonly payButtons: boolean;
  /** When each payee was set up, so nothing before it is owed. */
  readonly payeeSince?: ReadonlyMap<string, string> | undefined;
  readonly copy?: MoneyCopy | undefined;
  /** "Payments you allowed" (PY-7): each mandate, what it used, its last receipts. */
  readonly allowed?:
    | { readonly heading: string; readonly lines: readonly string[] }
    | undefined;
}): MoneyCard {
  const copy = input.copy ?? moneyCopy;
  const { today } = input;
  const { from, to } = cardWindow(today, input.mode);
  const weekAhead = addDays(today, 6);
  const live = input.items.filter((item) => item.status !== "dismissed");
  const inWindow = (day: string | undefined) =>
    day !== undefined && day >= from && day <= to;

  const rows: CardRow[] = [];
  const add = (
    row: Omit<CardRow, "n" | "text"> & {
      readonly template: string;
      readonly values: Readonly<Record<string, string>>;
    }
  ) => {
    const n = rows.length + 1;
    rows.push({
      n,
      of: row.of,
      id: row.id,
      section: row.section,
      amountMinor: row.amountMinor,
      currency: row.currency,
      taps: row.taps,
      text: fill(row.template, { ...row.values, n: String(n) }),
    });
  };
  const payTaps = (item: MoneyItemView): MoneyTap[] => [
    ...(input.payButtons && item.upi !== undefined && item.currency === "INR"
      ? (["pay"] as const)
      : []),
    "paid",
  ];

  for (const item of live
    .filter((each) => each.kind === "spent" && inWindow(each.day))
    .toSorted(byDay)) {
    add({
      of: "item",
      id: item.id,
      section: "out",
      amountMinor: item.amountMinor,
      currency: item.currency,
      taps: [],
      template: copy.card.spentRow,
      values: {
        title: item.title,
        amount: amount(item),
        day: dayShown(item.day ?? today),
        from: fromWords(item, copy),
      },
    });
  }
  for (const item of live
    .filter((each) => each.kind === "received" && inWindow(each.day))
    .toSorted(byDay)) {
    add({
      of: "item",
      id: item.id,
      section: "in",
      amountMinor: item.amountMinor,
      currency: item.currency,
      taps: [],
      template: copy.card.receivedRow,
      values: {
        title: item.title,
        amount: amount(item),
        day: dayShown(item.day ?? today),
        from: fromWords(item, copy),
      },
    });
  }
  // What is still to pay: bills by their day, payees by where they stand, subscriptions renewing.
  const dueRows: {
    item: MoneyItemView;
    day: string;
    overdue: boolean;
    template: string;
    taps: MoneyTap[];
  }[] = [];
  for (const item of live) {
    if (
      item.kind === "bill" &&
      item.status === "open" &&
      item.day !== undefined
    ) {
      if (item.day < today) {
        dueRows.push({
          item,
          day: item.day,
          overdue: true,
          template: copy.card.billRow,
          taps: payTaps(item),
        });
      } else if (item.day <= weekAhead) {
        dueRows.push({
          item,
          day: item.day,
          overdue: false,
          template: copy.card.billRow,
          taps: payTaps(item),
        });
      }
    }
    if (
      item.kind === "payee" &&
      item.status === "open" &&
      item.everyDay !== undefined
    ) {
      const standing = payeeStanding({
        everyDay: item.everyDay,
        paidDay: item.paidDay,
        since: input.payeeSince?.get(item.id) ?? "0000-00-00",
        today,
      });
      if (standing.state !== "settled") {
        dueRows.push({
          item,
          day: standing.day,
          overdue: standing.state === "overdue",
          template: copy.card.payeeRow,
          taps: payTaps(item),
        });
      }
    }
    if (
      item.kind === "subscription" &&
      (item.status === "open" || item.status === "cancel_asked") &&
      item.day !== undefined
    ) {
      const next = nextCharge(item.day, today);
      if (next >= today && next <= weekAhead) {
        dueRows.push({
          item,
          day: next,
          overdue: false,
          template: copy.card.renewRow,
          taps: item.status === "open" ? ["cancel"] : [],
        });
      }
    }
  }
  for (const overdue of [false, true]) {
    for (const due of dueRows
      .filter((row) => row.overdue === overdue)
      .toSorted(dueFirst)) {
      add({
        of: "item",
        id: due.item.id,
        section: overdue ? "overdue" : "due",
        amountMinor: due.item.amountMinor,
        currency: due.item.currency,
        taps: due.taps,
        template: due.template,
        values: {
          title: due.item.title,
          amount: amount(due.item),
          day: dayShown(due.day),
          from: fromWords(due.item, copy),
          paid: "",
        },
      });
    }
  }
  // Price changes from the last month or still to come: flagged, with what a month more costs.
  for (const item of live
    .filter(
      (each) =>
        each.kind === "price_change" &&
        each.status === "open" &&
        each.previousMinor !== undefined &&
        (each.day === undefined || each.day >= addDays(today, -30))
    )
    .toSorted(byDay)) {
    const previous = item.previousMinor ?? item.amountMinor;
    const up = item.amountMinor > previous;
    add({
      of: "item",
      id: item.id,
      section: "flagged",
      amountMinor: item.amountMinor - previous,
      currency: item.currency,
      taps: up ? ["cancel", "not_mine"] : ["not_mine"],
      template: up ? copy.card.priceUp : copy.card.priceDown,
      values: {
        title: item.title,
        was: moneyText(previous, item.currency, { cents: true }),
        to: amount(item),
        from: fromWords(item, copy),
        diff: moneyText(Math.abs(item.amountMinor - previous), item.currency, {
          cents: true,
        }),
        when: item.day === undefined ? "" : ` from ${shortDayShown(item.day)}`,
      },
    });
  }
  // Their invoices still owed: overdue first, then due this week.
  const owed = input.invoices.filter(
    (invoice) => invoice.status === "made" || invoice.status === "sent"
  );
  for (const invoice of owed
    .filter((each) => each.dueOn < today)
    .toSorted((a, b) => a.dueOn.localeCompare(b.dueOn))) {
    const days = daysBetween(invoice.dueOn, today);
    add({
      of: "invoice",
      id: invoice.id,
      section: "invoices",
      amountMinor: invoice.totalMinor,
      currency: invoice.currency,
      taps: ["chase", "paid"],
      template: copy.card.invoiceOverdue,
      values: {
        client: invoice.client,
        amount: amount({
          amountMinor: invoice.totalMinor,
          currency: invoice.currency,
        }),
        number: invoice.number,
        day: dayShown(invoice.dueOn),
        days: `${String(days)} day${days === 1 ? "" : "s"}`,
      },
    });
  }
  for (const invoice of owed
    .filter((each) => each.dueOn >= today && each.dueOn <= weekAhead)
    .toSorted((a, b) => a.dueOn.localeCompare(b.dueOn))) {
    add({
      of: "invoice",
      id: invoice.id,
      section: "invoices",
      amountMinor: invoice.totalMinor,
      currency: invoice.currency,
      taps: ["paid"],
      template: copy.card.invoiceDue,
      values: {
        client: invoice.client,
        amount: amount({
          amountMinor: invoice.totalMinor,
          currency: invoice.currency,
        }),
        number: invoice.number,
        day: dayShown(invoice.dueOn),
      },
    });
  }
  const subscriptions = live.filter(
    (item) =>
      item.kind === "subscription" &&
      (item.status === "open" || item.status === "cancel_asked")
  );

  const section = (name: CardRow["section"]) =>
    rows.filter((row) => row.section === name);
  const totals = {
    out: sum(section("out")),
    in: sum(section("in")),
    due: sum(section("due")),
    overdue: sum(section("overdue")),
    subscriptions: sum(subscriptions),
  };
  const blocks: string[] = [];
  const block = (heading: string | undefined, of: readonly CardRow[]) => {
    if (of.length === 0) return;
    blocks.push(
      [
        ...(heading === undefined ? [] : [heading]),
        ...of.map((row) => row.text),
      ].join("\n")
    );
  };
  block(
    fill(copy.card.out, { total: totalsText(totals.out, copy) }),
    section("out")
  );
  block(
    fill(copy.card.in, { total: totalsText(totals.in, copy) }),
    section("in")
  );
  block(
    fill(copy.card.due, { total: totalsText(totals.due, copy) }),
    section("due")
  );
  block(
    fill(copy.card.overdue, { total: totalsText(totals.overdue, copy) }),
    section("overdue")
  );
  block(copy.card.flagged, section("flagged"));
  block(copy.card.invoices, section("invoices"));
  // Every subscription with where it was read, however far off its next charge (XJ3).
  if (subscriptions.length > 0) {
    blocks.push(
      [
        fill(copy.card.subscriptions, {
          total: totalsText(totals.subscriptions, copy),
        }),
        ...subscriptions
          .toSorted((a, b) => a.title.localeCompare(b.title))
          .map((item) =>
            fill(copy.card.subscriptionRow, {
              title: item.title,
              amount: amount(item),
              from: fromWords(item, copy),
            })
          ),
      ].join("\n")
    );
  }
  if (input.allowed !== undefined && input.allowed.lines.length > 0) {
    blocks.push([input.allowed.heading, ...input.allowed.lines].join("\n"));
  }
  const empty = blocks.length === 0;
  const title = fill(
    input.mode === "weekly" ? copy.card.weekTitle : copy.card.nowTitle,
    { day: dayShown(from) }
  );
  const actionable = rows.filter((row) => row.taps.length > 0);
  const text = empty
    ? copy.card.nothing
    : [
        title,
        ...blocks,
        ...(input.buttons && actionable.length > 0 ? [copy.card.hint] : []),
      ].join("\n\n");
  const label = (tap: MoneyTap, n: number) => {
    const words =
      tap === "pay"
        ? copy.buttons.pay
        : tap === "paid"
          ? copy.buttons.paid
          : tap === "cancel"
            ? copy.buttons.cancel
            : tap === "chase"
              ? copy.buttons.chase
              : copy.buttons.notMine;
    return fill(words, { n: String(n) });
  };
  const buttons = input.buttons
    ? actionable.slice(0, 10).map((row) =>
        row.taps.map((tap) => ({
          kind: "callback" as const,
          label: label(tap, row.n),
          value: moneyKey(row.of, row.id, tap),
        }))
      )
    : undefined;
  return {
    text,
    rows,
    buttons: buttons && buttons.length > 0 ? buttons : undefined,
    totals,
    empty,
  };
}
