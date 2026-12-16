/**
 * A tap on the money desk's messages (decision MO8). Each is the person's yes to exactly what its
 * button shows, read by its key with no model, and only from the row's own person: the row is read
 * again from the database before anything happens.
 *
 * - [Pay n] on a bill or payee with a UPI ID: their own payee, set in their own words, goes to
 *   their UPI app at once; one read off a forward or photo is shown first with its UPI ID and
 *   where it came from, and goes on a second tap (AC1), so a scammer's ID is never paid unseen.
 * - [Paid n] marks it paid (a payee for this month only) and puts the payment on next week's card.
 * - [Not mine n] takes it off every card. [Cancel n] on a subscription asks first, naming the
 *   service and its site (N4), and only that yes starts the browser.
 * - Under an invoice: [Chase n] brings the chaser ready to go, [Send] sends exactly those words to
 *   that address from their own mailbox, on the ledger first, [Later] a week on, [Paid] marks it.
 *
 * The card changes in place where the channel can edit; elsewhere the tick is a line of its own.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { moneyDesk as moneyConfig } from "@config/money";
import { chaserMessage, chaserWords } from "@core/money/chasers";
import { fill, moneyCopy } from "@core/money/copy";
import { moneyKey, readMoneyKey } from "@core/money/keys";
import type { MoneyTap } from "@core/money/keys";
import { addDays, isoDayOf, momentOf, moneyText } from "@core/money/model";
import { outcomeUnknown } from "@core/ports/acting";
import { lastOccurrence } from "@core/money/payees";
import { cancelSiteOf } from "@core/money/subscriptions";
import type {
  ButtonRows,
  ChannelEvent,
  ConversationRef,
} from "@core/ports/channel";
import { db } from "@db";
import { findChannelIdentity } from "@db/services/messaging";
import { claimDoorEvent, releaseDoorEvent } from "@db/services/onboarding";
import {
  invoiceOf,
  keepMoneyItem,
  moneyDeskOf,
  moneyItemOf,
  setInvoiceStatus,
  setMoneyItemStatus,
  snoozeChase,
} from "@db/services/money";
import type { InvoiceRow, MoneyItemRow } from "@db/services/money";
import { conversationIdFor } from "@db/services/tasks";
import { readUserProfile } from "@db/services/user-profile";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { sendOnRecord } from "@agent/lib/audit/sends";
import { secondYesFor, secondYesSaid } from "@agent/lib/circles/approvals";
import { handUpiPayment } from "@agent/lib/commerce/pay-links";
import { onConnectedAccount } from "@agent/lib/google-workspace/client";
import { workMailboxOf } from "@agent/lib/work/mailbox";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { asThirdPartyMessage } from "@agent/lib/messaging/third-party";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { refreshMoneyCard } from "./card";
import { chaserOf, invoiceAttachment, invoicePdfOf } from "./invoice-file";
import { cancelsOnSitesOn, moneyDeskOn, payButtonsOn, placeOf } from "./place";
import { startCancel } from "./subscriptions";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

interface Tapped {
  readonly userId: string;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subjectHash: string;
  readonly eventId: string;
}

/** A line of ours in their chat, keyed to the tap so a retried tap says it once. */
async function say(
  tapped: Tapped,
  key: string,
  text: string,
  buttons?: ButtonRows
) {
  const sent = await sendOwed({
    conversationId: tapped.conversationId,
    conversation: tapped.conversation,
    market: tapped.market,
    subjectHash: tapped.subjectHash,
    key: `money:tap:${tapped.eventId}:${key}`,
    body: text,
    bubbles: [text],
    buttons,
  });
  return sent === "landed";
}

/** The card ticks in place, or the tick is said where it cannot. */
async function tick(tapped: Tapped, line: string) {
  if (!(await refreshMoneyCard(tapped.userId).catch(() => false))) {
    await say(tapped, "tick", line);
  }
}

function moneyOf(row: Pick<MoneyItemRow, "amountMinor" | "currency">) {
  return moneyText(row.amountMinor, row.currency, { cents: true });
}

async function tapOnItem(tapped: Tapped, row: MoneyItemRow, action: MoneyTap) {
  const place = await placeOf(tapped.conversationId, tapped.market);
  const zone = place?.zone ?? "UTC";
  const today = isoDayOf(Date.now(), zone);
  switch (action) {
    case "pay": {
      if (
        (row.kind !== "bill" && row.kind !== "payee") ||
        row.upi === null ||
        row.currency !== "INR" ||
        row.status !== "open" ||
        !(await payButtonsOn(tapped.market))
      ) {
        return;
      }
      // A UPI ID they gave us goes at once; one read off something they forwarded is shown first.
      if (row.source.kind !== "their_words") {
        await say(
          tapped,
          "confirm",
          [
            `${row.title} ${moneyOf(row)} to ${row.upi}?`,
            fill(moneyCopy.kept.upi, { upi: row.upi }),
          ].join("\n"),
          [
            [
              {
                kind: "callback",
                label: `Pay ${moneyOf(row)} to ${row.upi}`.slice(0, 60),
                value: moneyKey("item", row.id, "send"),
              },
            ],
          ]
        );
        return;
      }
      await handOver(tapped, row);
      return;
    }
    case "send": {
      if (row.kind === "subscription" || row.kind === "price_change") {
        await cancelConfirmed(tapped, row);
        return;
      }
      if (
        row.upi === null ||
        row.status !== "open" ||
        !(await payButtonsOn(tapped.market))
      ) {
        return;
      }
      await handOver(tapped, row);
      return;
    }
    case "paid": {
      if (row.kind !== "bill" && row.kind !== "payee") return;
      const paidDay =
        row.kind === "payee" && row.everyDay !== null
          ? lastOccurrence(row.everyDay, addDays(today, 6))
          : today;
      await setMoneyItemStatus(
        tapped.userId,
        row.id,
        { status: "paid", paidDay },
        moneyConfig.keepDays
      );
      // What they paid is money out, on next week's card, in their own word.
      await keepMoneyItem(
        {
          userId: tapped.userId,
          conversationId: tapped.conversationId,
          market: tapped.market,
          subjectHash: tapped.subjectHash,
          kind: "spent",
          title: row.title,
          amountMinor: row.amountMinor,
          currency: row.currency,
          day: today,
          source: { kind: "their_words", text: "Marked paid" },
        },
        moneyConfig.keepDays
      );
      await tick(
        tapped,
        fill(moneyCopy.payee.paidSaid, {
          title: row.title,
          amount: moneyOf(row),
          month: paidDay.slice(0, 7),
        })
      );
      return;
    }
    case "not_mine": {
      await setMoneyItemStatus(
        tapped.userId,
        row.id,
        { status: "dismissed" },
        moneyConfig.keepDays
      );
      await tick(tapped, moneyCopy.kept.undone);
      return;
    }
    case "stop": {
      if (row.kind !== "payee") return;
      await setMoneyItemStatus(
        tapped.userId,
        row.id,
        { status: "stopped" },
        moneyConfig.keepDays
      );
      await tick(tapped, `Stopped: no more reminders to pay ${row.title}.`);
      return;
    }
    case "cancel": {
      if (row.kind !== "subscription" && row.kind !== "price_change") return;
      const site = cancelSiteOf(row.title, moneyConfig.cancelSites);
      if (site === undefined || !(await cancelsOnSitesOn(tapped.market))) {
        await say(
          tapped,
          "cancel-not-here",
          fill(moneyCopy.subscription.cancelNotOn, { title: row.title })
        );
        return;
      }
      // One found in a statement says where, with the line itself, before they say yes (XJ3).
      const { file, where, text } = row.source;
      const found =
        row.source.kind === "statement" &&
        file !== undefined &&
        where !== undefined &&
        text !== undefined
          ? `\n${fill(moneyCopy.subscription.fromStatement, { file, where, line: text })}`
          : "";
      await say(
        tapped,
        "cancel-ask",
        `${fill(moneyCopy.subscription.cancelAsk, {
          title: row.title,
          amount: moneyOf(row),
          site,
        })}${found}`,
        [
          [
            {
              kind: "callback",
              label: `Yes, cancel ${row.title}`.slice(0, 60),
              value: moneyKey("item", row.id, "send"),
            },
          ],
        ]
      );
      traceMetric("money.cancel", 1, {
        market: tapped.market,
        outcome: "asked",
      });
      return;
    }
    default:
      return;
  }
}

/**
 * Their UPI app, opened with exactly this payee and amount (FN6). Nothing is paid here. Over a cap
 * they agreed with someone in their circle, it waits for that person's tap first, bound to this
 * UPI ID and this amount, as every spend does (9A, CR10; XJ2).
 */
async function handOver(tapped: Tapped, row: MoneyItemRow) {
  const payee = row.upi ?? "";
  const second = await secondYesFor({
    userId: tapped.userId,
    conversationId: tapped.conversationId,
    payee,
    what: `UPI payment to ${row.title.slice(0, 50)}`,
    amountMinor: row.amountMinor,
    currency: "INR",
    subjectHash: tapped.subjectHash,
    market: tapped.market,
    now: Date.now(),
  });
  if (second.outcome === "waiting" || second.outcome === "declined") {
    await say(tapped, "second-yes", await secondYesSaid(second));
    return;
  }
  await handUpiPayment({
    conversationId: tapped.conversationId,
    conversation: tapped.conversation,
    market: tapped.market,
    userId: tapped.userId,
    subjectHash: tapped.subjectHash,
    key: `money:pay:${row.id}:${tapped.eventId}`,
    payment: {
      payeeAddress: payee,
      payeeName: row.title.slice(0, 50),
      amountMinor: row.amountMinor,
      currency: "INR",
      note: row.title.slice(0, 50),
    },
    // They named this payee, or saw its UPI ID shown on its own and tapped to pay it.
    source: { kind: "their_words" },
  });
}

/** Their yes to cancelling, naming the service and the site: the browser job starts now. */
async function cancelConfirmed(tapped: Tapped, row: MoneyItemRow) {
  if (row.status === "cancel_asked" || row.status === "cancelled") return;
  const site = cancelSiteOf(row.title, moneyConfig.cancelSites);
  if (site === undefined || !(await cancelsOnSitesOn(tapped.market))) return;
  const started = await startCancel({
    row,
    site,
    owner: tapped,
  });
  await say(
    tapped,
    "cancel-started",
    started
      ? fill(moneyCopy.subscription.cancelStarted, { title: row.title, site })
      : `I couldn't start the browser for ${row.title} just now. Try again in a minute.`
  );
}

async function tapOnInvoice(
  tapped: Tapped,
  invoice: InvoiceRow,
  action: MoneyTap
) {
  const place = await placeOf(tapped.conversationId, tapped.market);
  const zone = place?.zone ?? "UTC";
  const today = isoDayOf(Date.now(), zone);
  const total = moneyText(invoice.totalMinor, invoice.currency, {
    cents: true,
  });
  // The invoice's own PDF, named in the question and carried by [Send] (F93, CWK8). [Send] under
  // a chaser that named none carries none, so no file goes that they never saw named (R3CY6).
  const pdf =
    action === "chase" || action === "send"
      ? await invoicePdfOf(invoice)
      : undefined;
  const chaser = chaserOf(invoice, pdf);
  switch (action) {
    case "chase": {
      if (invoice.status === "paid" || invoice.status === "cancelled") return;
      await showChaser(
        tapped,
        invoice,
        chaserMessage(chaser),
        "now",
        pdf !== undefined
      );
      return;
    }
    case "send":
    case "send_bare": {
      if (invoice.status === "paid" || invoice.status === "cancelled") return;
      const to = invoice.client.email;
      if (to === undefined) return;
      const stack = productionComposition.stackFor(tapped.market);
      const ctl = () => ({
        market: tapped.market,
        signal: AbortSignal.timeout(20_000),
        correlationHash: tapped.subjectHash,
      });
      const attachment =
        pdf === undefined || action === "send_bare"
          ? undefined
          : await invoiceAttachment({ invoice, pdf, stack, ctl: ctl() });
      // Their yes was to the mail with its PDF: without the file, nothing goes. A [Send] under a
      // chaser that named the file is that yes, even when the file's row has gone since (R3CY6).
      if (action === "send" && attachment === undefined) {
        traceMetric("money.chaser", 1, {
          market: tapped.market,
          outcome: "file_gone",
        });
        await say(
          tapped,
          "send-failed",
          fill(moneyCopy.chaser.fileGone, {
            file: pdf?.name ?? `invoice ${invoice.number}`,
            to,
          })
        );
        return;
      }
      // One mail for this chaser, however many taps (finding 222): the mailbox does not dedupe
      // by our id, so the chaser is claimed first, and given back only if the send fails.
      const claim = `${invoice.id}:${String(invoice.chased)}`;
      if (!(await claimDoorEvent(db, "money-chaser", claim))) return;
      // To their client, who is not the person: who it is from, the first time (finding 58).
      const profile = await readUserProfile(
        accessScopeForUser(`better-auth:${tapped.userId}`)
      ).catch(() => undefined);
      const framed = await asThirdPartyMessage({
        market: tapped.market,
        userId: tapped.userId,
        recipients: [to],
        body: chaserWords(chaser),
        userName: profile?.firstName,
      });
      try {
        await sendOnRecord({
          where: {
            subject: tapped.subjectHash,
            market: tapped.market,
            channel: tapped.conversation.channel,
            target: { kind: "invoice", id: invoice.id },
            traceId: undefined,
            reasonCode: "chaser",
          },
          key: `invoice-chaser:${invoice.id}:${String(invoice.chased)}`,
          // From their Gmail, or their Outlook where that is what they have (WA13).
          send: async () =>
            onConnectedAccount({
              userId: tapped.userId,
              provider: await workMailboxOf(tapped.userId),
              stack,
              ability: "mail.send",
              ctl,
              // Their own [Send] waits on it, never background work (OLK18).
              asked: () => Promise.resolve(true),
              execute: (gated, access, callCtl) =>
                gated.mail.send(
                  {
                    access,
                    mail: {
                      to: [to],
                      cc: [],
                      bcc: [],
                      subject: `Invoice ${invoice.number}: a reminder`,
                      body: framed.body,
                      idempotencyId: `invoice-chaser-${invoice.id}-${String(invoice.chased)}`,
                      attachments:
                        attachment === undefined ? undefined : [attachment],
                    },
                  },
                  callCtl
                ),
            }),
        });
      } catch (cause) {
        // Given back either way, so their own next [Send] is what sends: nothing of ours sends an
        // invoice chaser by itself. A lost answer (ONP10) may have sent it, and is said so.
        await releaseDoorEvent(db, "money-chaser", claim).catch(
          () => undefined
        );
        logFailure("invoice chaser send", cause);
        await say(
          tapped,
          "send-failed",
          outcomeUnknown(cause)
            ? fill(moneyCopy.chaser.sendUnknown, { to })
            : `It didn't go to ${to}: your mailbox refused it. Nothing was sent.`
        );
        return;
      }
      await framed.delivered();
      if (invoice.status === "made") {
        await setInvoiceStatus(tapped.userId, invoice.id, { status: "sent" });
      }
      traceMetric("money.chaser", 1, {
        market: tapped.market,
        outcome: "sent",
      });
      await say(tapped, "sent", fill(moneyCopy.chaser.sent, { to }));
      return;
    }
    case "later": {
      await snoozeChase(
        tapped.userId,
        invoice.id,
        new Date(momentOf(addDays(today, 7), moneyConfig.chasers.minute, zone))
      );
      await say(tapped, "later", moneyCopy.chaser.later);
      return;
    }
    case "paid": {
      if (invoice.status === "paid") return;
      await setInvoiceStatus(tapped.userId, invoice.id, {
        status: "paid",
        paidOn: today,
      });
      await keepMoneyItem(
        {
          userId: tapped.userId,
          conversationId: tapped.conversationId,
          market: tapped.market,
          subjectHash: tapped.subjectHash,
          kind: "received",
          title: invoice.client.name,
          amountMinor: invoice.totalMinor,
          currency: invoice.currency,
          day: today,
          source: { kind: "invoice", text: invoice.number },
        },
        moneyConfig.keepDays
      );
      await tick(
        tapped,
        fill(moneyCopy.invoice.paid, { number: invoice.number, total })
      );
      return;
    }
    default:
      return;
  }
}

/** A chaser's buttons: [Send] where their client's address is known, [Paid] and [Later]. */
export function chaserButtons(
  invoice: InvoiceRow,
  /** Whether the chaser above named the invoice's PDF: [Send] then carries it, and only then. */
  withFile: boolean
): ButtonRows {
  return [
    [
      ...(invoice.client.email === undefined
        ? []
        : [
            {
              kind: "callback" as const,
              label: moneyCopy.buttons.send,
              value: moneyKey(
                "invoice",
                invoice.id,
                withFile ? "send" : "send_bare"
              ),
            },
          ]),
      {
        kind: "callback",
        label: fill(moneyCopy.buttons.paid, { n: "" }).trim(),
        value: moneyKey("invoice", invoice.id, "paid"),
      },
      {
        kind: "callback",
        label: moneyCopy.buttons.later,
        value: moneyKey("invoice", invoice.id, "later"),
      },
    ],
  ];
}

/** A chaser in their chat on their tap: who owes what, then the words ready, with its buttons. */
export async function showChaser(
  owner: Tapped,
  invoice: InvoiceRow,
  text: string,
  key: string,
  /** Whether `text` named the invoice's PDF (R3CY6). */
  withFile: boolean
) {
  const buttons = chaserButtons(invoice, withFile);
  const sent = await sendOwed({
    conversationId: owner.conversationId,
    conversation: owner.conversation,
    market: owner.market,
    subjectHash: owner.subjectHash,
    key: `money:chaser:${invoice.id}:${String(invoice.chased)}:${key}`,
    body: text,
    bubbles: [text],
    buttons,
  });
  if (sent === "landed") {
    traceMetric("money.chaser", 1, { market: owner.market, outcome: "shown" });
  }
  return sent === "landed";
}

/**
 * A tap on one of the money desk's buttons. "handled" when it was ours, whatever came of it;
 * undefined when the key is not the money desk's.
 */
export async function passMoneyTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | undefined> {
  const key = readMoneyKey(input.event.optionId);
  if (!key) return undefined;
  const channel = input.event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: input.event.conversation.conversationId,
  });
  if (!conversationId) return "handled";
  const identity = await findChannelIdentity(db, channel, input.event.senderId);
  if (!identity) return "handled";
  const desk = await moneyDeskOf(identity.userId);
  if (!desk) return "handled";
  const tapped: Tapped = {
    userId: identity.userId,
    conversationId,
    conversation: input.event.conversation,
    market: desk.market,
    subjectHash: desk.subjectHash,
    eventId: input.event.eventId,
  };
  traceMetric("money.tap", 1, { market: desk.market, kind: key.action });
  // A desk switched off for the market does nothing on a tap (finding 57). Their own desk being
  // off is no stop: an invoice and its chasers work without the weekly card.
  if (!(await moneyDeskOn(desk.market))) {
    await say(
      tapped,
      "desk-off",
      "The money desk is off here, so that did nothing."
    );
    return "handled";
  }
  try {
    if (key.of === "item") {
      const row = await moneyItemOf(identity.userId, key.id);
      // Only their own row, in the chat it lives in.
      if (row?.conversationId !== conversationId) return "handled";
      await tapOnItem(tapped, row, key.action);
    } else {
      const invoice = await invoiceOf(identity.userId, key.id);
      if (invoice?.conversationId !== conversationId) return "handled";
      await tapOnInvoice(tapped, invoice, key.action);
    }
  } catch (cause) {
    logFailure("money tap", cause);
  }
  return "handled";
}
