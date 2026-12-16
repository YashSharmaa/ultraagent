/**
 * Price protection after a purchase (bet 24, MY-04; decision MO11): a standing watch on what they
 * bought, from the day it was bought until its return window closes, that tells them once when the
 * price drops below what they paid by enough to be worth a claim, and says how to claim. It only
 * ever tells them: it asks no store for anything and returns nothing. Pure.
 */
import { fill, moneyCopy } from "./copy";
import { dayShown, moneyText } from "./model";
import type { MoneyCurrency } from "./model";

/** Whether a price now is a drop worth telling them about: under what they paid by the floor. */
export function worthAClaim(input: {
  readonly paidMinor: number;
  readonly nowMinor: number;
  /** In basis points of what they paid: 100 is 1%. */
  readonly floorBp: number;
}) {
  const drop = input.paidMinor - input.nowMinor;
  return drop > 0 && drop * 10_000 >= input.paidMinor * input.floorBp;
}

/** The line they get: how much it dropped, inside the window, and how to claim. */
export function protectionAlert(input: {
  readonly item: string;
  readonly site: string;
  readonly paidMinor: number;
  readonly nowMinor: number;
  readonly currency: MoneyCurrency;
  /** The last day of the return window, on their calendar. */
  readonly until: string;
}) {
  const money = (minor: number) => moneyText(minor, input.currency);
  const values = {
    diff: money(input.paidMinor - input.nowMinor),
    item: input.item,
    now: money(input.nowMinor),
    paid: money(input.paidMinor),
    site: input.site,
    until: dayShown(input.until),
  };
  return [
    fill(moneyCopy.protect.dropped, values),
    fill(moneyCopy.protect.claim, values),
  ].join(" ");
}

/** What they are told when the watch is set. */
export function protectionSet(input: {
  readonly item: string;
  readonly paidMinor: number;
  readonly currency: MoneyCurrency;
  readonly until: string;
}) {
  return fill(moneyCopy.protect.set, {
    item: input.item,
    paid: moneyText(input.paidMinor, input.currency),
    until: dayShown(input.until),
  });
}
