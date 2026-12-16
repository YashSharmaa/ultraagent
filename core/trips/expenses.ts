/**
 * A trip's expenses (decision TR8). A receipt photographed on the trip is kept as the trip's, its
 * picture as a made file of theirs for the album and the workbook, and three facts read off it: who
 * it is from, its total with its currency, and its day. The vision model reads them as JSON and each
 * is checked here: a total only with a currency written on it (AC2's rule, so a bare number is never
 * money), a day only as a real date, a name only as a short name. What does not stand is left off,
 * and the receipt still counts. Totals are added in whole minor units, a currency each, and never
 * converted. The workbook itself is a code job's, over the whole pictures (TR8). Pure.
 */
import { z } from "zod";
import { formats } from "../ports/formats";
import { amountsIn } from "../actions/values";
import type { ReadAmount } from "../actions/values";
import type { LlmMessage } from "../ports/llm";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { priceText } from "../turn/disclosure";
import { tripLimits } from "./model";

export const expenseCurrencies = ["INR", "AUD", "USD", "EUR", "GBP"] as const;
export type ExpenseCurrency = (typeof expenseCurrencies)[number];

/** One receipt, as the trip keeps it. */
export interface Expense {
  readonly merchant?: string | undefined;
  readonly amountMinor?: number | undefined;
  readonly currency?: ExpenseCurrency | undefined;
  /** YYYY-MM-DD. */
  readonly day?: string | undefined;
}

/** What the vision model is asked to give back of a receipt. */
const receiptReadSchema = z.looseObject({
  is_receipt: z.boolean().nullish(),
  merchant: z.string().nullish(),
  total: z.string().nullish(),
  date: z.string().nullish(),
});

/** The request: a fixed instruction and the picture, which is data. */
export function receiptMessages(
  prompts: RegistryView,
  picture: {
    readonly bytes: Uint8Array;
    readonly mediaType: string;
  }
): readonly LlmMessage[] {
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: prompts.text("system/trip-receipt"),
        },
      ],
    },
    {
      role: "user",
      content: [
        { type: "image", mediaType: picture.mediaType, bytes: picture.bytes },
      ],
    },
  ];
}

const notAName =
  /\b(?:reply|send|pay|transfer|call|click|open|visit|forward|email|ignore|delete|refund)\b|[@/:]/iu;

/** What can be kept of a receipt's reading: undefined where the picture is no receipt. */
export function receiptOf(answer: string): Expense | undefined {
  const trimmed = answer
    .trim()
    .replace(/^```(?:json)?\s*/u, "")
    .replace(/\s*```$/u, "");
  let parsed: z.infer<typeof receiptReadSchema>;
  try {
    const read = receiptReadSchema.safeParse(JSON.parse(trimmed));
    if (!read.success) return undefined;
    parsed = read.data;
  } catch {
    return undefined;
  }
  if (parsed.is_receipt === false) return undefined;
  const merchant = parsed.merchant?.replaceAll(/\s+/gu, " ").trim();
  const amount: ReadAmount | undefined = amountsIn(parsed.total ?? "")[0];
  const day = formats.isoDate().safeParse(parsed.date?.trim());
  return {
    merchant:
      merchant !== undefined &&
      merchant.length >= 2 &&
      merchant.length <= 60 &&
      !notAName.test(merchant)
        ? merchant
        : undefined,
    amountMinor: amount?.minor,
    currency: amount?.currency,
    day: day.success ? day.data : undefined,
  };
}

/** What the receipts come to, a currency each, in whole minor units. */
export function expenseTotals(expenses: readonly Expense[]) {
  const totals = new Map<ExpenseCurrency, number>();
  for (const expense of expenses) {
    if (expense.amountMinor === undefined || expense.currency === undefined) {
      continue;
    }
    totals.set(
      expense.currency,
      (totals.get(expense.currency) ?? 0) + expense.amountMinor
    );
  }
  return totals;
}

/** "A$187.20", or "A$120.00 and ₹2,340.00" across currencies; nothing where no total was read. */
export function totalsText(totals: ReadonlyMap<ExpenseCurrency, number>) {
  const parts = [...totals.entries()]
    .toSorted(([one], [other]) => one.localeCompare(other))
    .map(([currency, minor]) => priceText({ amountMinor: minor, currency }));
  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`;
}

/** "Uber, A$42.50, 12 Nov": one receipt, as a line names it. */
export function expenseLine(expense: Expense) {
  const parts = [
    expense.merchant,
    expense.amountMinor === undefined || expense.currency === undefined
      ? undefined
      : priceText({
          amountMinor: expense.amountMinor,
          currency: expense.currency,
        }),
    expense.day === undefined
      ? undefined
      : new Intl.DateTimeFormat("en-GB", {
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        }).format(Date.parse(`${expense.day}T00:00:00Z`)),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? "a receipt" : parts.join(", ");
}

/** Whether a trip can keep another receipt. */
export function roomForReceipt(count: number) {
  return count < tripLimits.expenses;
}
