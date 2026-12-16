/**
 * An invoice's chasers (decision MO9): when a client has not paid by the due day, a reminder ready
 * to go to them, shown in its exact words with [Send] [Paid] [Later]; it goes only on [Send], their
 * yes to exactly those words and that address. The first comes the day after it was due, then one
 * every week, three at most, each at the desk's minute on their clock and never at night. The words
 * are fixed and filled by code: the number, the total, the days and their own UPI ID. Pure.
 */
import type { MoneyDeskConfig } from "../control-plane/money";
import { fill, moneyCopy } from "./copy";
import { addDays, dayShown, momentOf, moneyText } from "./model";
import type { MoneyCurrency } from "./model";

/** When the next chaser is due, or undefined once they have had the most. */
export function nextChaseAt(input: {
  readonly dueOn: string;
  readonly chased: number;
  /** A [Later] tap's day, which moves the next one to it. */
  readonly snoozedTo?: string | undefined;
  readonly zone: string;
  readonly config: MoneyDeskConfig["chasers"];
}) {
  const { config } = input;
  if (input.chased >= config.most) return undefined;
  const day =
    input.snoozedTo ??
    addDays(
      input.dueOn,
      config.firstAfterDays + config.everyDays * input.chased
    );
  return momentOf(day, config.minute, input.zone);
}

export interface ChaserInvoice {
  readonly number: string;
  readonly client: string;
  readonly clientEmail?: string | undefined;
  readonly totalMinor: number;
  readonly currency: MoneyCurrency;
  readonly issuedOn: string;
  readonly dueOn: string;
  readonly sellerName: string;
  readonly sellerUpi?: string | undefined;
  /** The invoice's own PDF, by its file name, where it is still kept: it goes with the chaser. */
  readonly attachment?: string | undefined;
}

/** The chaser's own words, which go to the client exactly as shown. */
export function chaserWords(invoice: ChaserInvoice) {
  const total = moneyText(invoice.totalMinor, invoice.currency, {
    cents: true,
  });
  return fill(moneyCopy.chaser.words, {
    client: invoice.client,
    number: invoice.number,
    total,
    issued: dayShown(invoice.issuedOn),
    due: dayShown(invoice.dueOn),
    upi:
      invoice.sellerUpi === undefined
        ? ""
        : fill(moneyCopy.chaser.upiWords, { upi: invoice.sellerUpi }),
    seller: invoice.sellerName,
  });
}

/** The message that brings a chaser to them: what is owed, then the words, ready. */
export function chaserMessage(invoice: ChaserInvoice) {
  const total = moneyText(invoice.totalMinor, invoice.currency, {
    cents: true,
  });
  return [
    fill(moneyCopy.chaser.head, {
      client: invoice.client,
      number: invoice.number,
      total,
      day: dayShown(invoice.dueOn),
    }),
    invoice.clientEmail === undefined
      ? moneyCopy.chaser.readyNoMail
      : invoice.attachment === undefined
        ? fill(moneyCopy.chaser.ready, { to: invoice.clientEmail })
        : fill(moneyCopy.chaser.readyAttached, {
            to: invoice.clientEmail,
            file: invoice.attachment,
          }),
    chaserWords(invoice),
  ].join("\n\n");
}
