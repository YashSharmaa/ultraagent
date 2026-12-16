/**
 * Keeping a money row of theirs and saying so in one line (decisions MO1 and MO2): what was read,
 * its day, and where it came from; a UPI ID read off a forward is shown with "check it against the
 * bill before you pay" (AC1); and [Not this one] takes it off again. A row comes in once however
 * often the same thing is forwarded (`keepMoneyItem`), and that is said too.
 */
import { moneyDesk as moneyConfig } from "@config/money";
import { fill, moneyCopy } from "@core/money/copy";
import { moneyKey } from "@core/money/keys";
import { dayShown, moneyText, shortDayShown } from "@core/money/model";
import type { MoneySource } from "@core/money/model";
import type { MoneyRead } from "@core/money/read";
import type { ButtonRows } from "@core/ports/channel";
import { keepMoneyItem } from "@db/services/money";
import { traceMetric } from "@agent/lib/messaging/trace";

export interface MoneyOwner {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
}

/** Keeps what was read as a row of theirs, and the line and button that say so. */
export async function keepRead(
  owner: MoneyOwner,
  read: MoneyRead,
  source: MoneySource,
  options: { readonly today: string; readonly buttons: boolean }
) {
  const kept = await keepMoneyItem(
    {
      ...owner,
      kind: read.kind,
      title: read.title,
      amountMinor: read.amountMinor,
      currency: read.currency,
      previousMinor: read.previousMinor,
      // Money that moved with no day written on it moved the day they forwarded it.
      day:
        read.day ??
        (read.kind === "spent" || read.kind === "received"
          ? options.today
          : undefined),
      upi: read.upi,
      source: { ...source, text: source.text ?? read.line },
    },
    moneyConfig.keepDays
  );
  if (!kept) return undefined;
  traceMetric("money.kept", 1, {
    market: owner.market,
    kind: read.kind,
    id: source.kind,
    outcome: kept.kept ? "new" : "again",
  });
  const row = kept.row;
  const money = (minor: number) =>
    moneyText(minor, row.currency, { cents: true });
  const values = {
    title: row.title,
    amount: money(row.amountMinor),
    day: row.day === null ? "" : dayShown(row.day),
    from: money(row.previousMinor ?? row.amountMinor),
    to: money(row.amountMinor),
    when: row.day === null ? "" : ` from ${shortDayShown(row.day)}`,
    upi: row.upi ?? "",
  };
  const lines = kept.kept
    ? [
        fill(
          row.kind === "spent"
            ? moneyCopy.kept.spent
            : row.kind === "received"
              ? moneyCopy.kept.received
              : row.kind === "price_change"
                ? moneyCopy.kept.priceChange
                : row.day === null
                  ? moneyCopy.kept.billNoDay
                  : moneyCopy.kept.bill,
          values
        ),
        ...(row.upi !== null && source.kind !== "their_words"
          ? [fill(moneyCopy.kept.upi, values)]
          : []),
      ]
    : [moneyCopy.kept.already];
  const buttons: ButtonRows | undefined =
    options.buttons && kept.kept
      ? [
          [
            {
              kind: "callback",
              label: moneyCopy.kept.undo,
              value: moneyKey("item", row.id, "not_mine"),
            },
          ],
        ]
      : undefined;
  return { row, kept: kept.kept, text: lines.join("\n"), buttons };
}
