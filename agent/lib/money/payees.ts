/**
 * A regular payee's day (MY-02; decision MO7): "pay Sunita ₹8,000 on the 1st every month". On the
 * day, at the desk's minute on their clock, one reminder they asked for, with [Pay] where a UPI ID
 * is known and the money last mile is on, and [Paid]; once a day at most, keyed by the payee and
 * the day, so a sweep that runs twice says it once. A payee marked paid for this month is quiet.
 */
import { moneyDesk as moneyConfig } from "@config/money";
import { fill, moneyCopy, ordinal } from "@core/money/copy";
import { moneyKey } from "@core/money/keys";
import { isoDayOf, momentOf, moneyText, partsOf } from "@core/money/model";
import { lastOccurrence } from "@core/money/payees";
import type { ButtonRows } from "@core/ports/channel";
import { db } from "@db";
import { outboundByKey } from "@db/services/living";
import { openPayees } from "@db/services/money";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { reachPerson } from "@agent/lib/messaging/proactive";
import { logFailure } from "@agent/lib/messaging/trace";
import { moneyDeskOn, payButtonsOn, placeOf } from "./place";

/** Every payee whose day it is where they are, and whose minute has come: one reminder each. */
export async function remindPayees(now = Date.now()) {
  const payees = await openPayees();
  let reminded = 0;
  for (const row of payees) {
    if (row.everyDay === null) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- A sweep's payees, one after another.
    const place = await placeOf(row.conversationId, row.market).catch(
      () => undefined
    );
    if (!place) continue;
    const today = isoDayOf(now, place.zone);
    const due = lastOccurrence(row.everyDay, today);
    // Its day is today, its minute has come, and it is not marked paid for this month.
    if (due !== today) continue;
    if (now < momentOf(today, moneyConfig.payeeMinute, place.zone)) continue;
    if (row.paidDay !== null && row.paidDay >= due) continue;
    // Set up today, after its minute: it starts next month.
    if (
      row.createdAt.getTime() >
      momentOf(today, moneyConfig.payeeMinute, place.zone)
    ) {
      continue;
    }
    const key = `money:payee:${row.id}:${today}`;
    // Said today already: a sweep each minute says it once.
    if (
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      (await outboundByKey(db, {
        conversationId: row.conversationId,
        key: `${proactiveKeyPrefix}${key}`,
      })) !== undefined
    ) {
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    if (!(await moneyDeskOn(row.market))) continue;
    const amount = moneyText(row.amountMinor, row.currency, { cents: true });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const payHere = await payButtonsOn(row.market);
    const pay =
      row.upi !== null && row.currency === "INR" && place.buttons && payHere;
    const buttons: ButtonRows | undefined = place.buttons
      ? [
          [
            ...(pay
              ? [
                  {
                    kind: "callback" as const,
                    label: `Pay ${amount}`,
                    value: moneyKey("item", row.id, "pay"),
                  },
                ]
              : []),
            {
              kind: "callback" as const,
              label: "Paid",
              value: moneyKey("item", row.id, "paid"),
            },
          ],
        ]
      : undefined;
    const text = [
      fill(moneyCopy.payee.reminder, {
        ordinal: ordinal(partsOf(today).day),
        title: row.title,
        amount,
      }),
      ...(row.upi === null
        ? [fill(moneyCopy.payee.noUpi, { title: row.title })]
        : []),
    ].join(" ");
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const outcome = await reachPerson({
      kind: "reminder",
      conversationId: row.conversationId,
      key,
      text,
      askedForThisTime: true,
      buttons,
      dueAt: momentOf(today, moneyConfig.payeeMinute, place.zone),
    }).catch((cause: unknown) => {
      logFailure("money payee", cause);
      return undefined;
    });
    if (
      outcome !== undefined &&
      "outcome" in outcome &&
      outcome.outcome === "sent"
    ) {
      reminded += 1;
    }
  }
  return reminded;
}
