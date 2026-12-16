/**
 * Buying, on whichever rail the market allows. The rail is settled before they are asked, because
 * their yes is bound to it: merchant, items, amount, currency and rail, hashed. The limits they
 * set stop a purchase before any rail hears of it, and nothing is approved for them on our side,
 * whatever the limit. Only the store's or the rail's own receipt makes anything paid, and a rail
 * that cannot run in their market leaves a link for them to pay on their own device.
 */
import { createHash } from "node:crypto";
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import controlPlane from "@config/control-plane";
import type { PaymentMode } from "@core/control-plane/types";
import { approvalTermsText } from "@core/commerce/confirmation";
import {
  approvalLapsed,
  approvalSubjectText,
  checkLimits,
  feesTotalMinor,
  itemsTotalMinor,
} from "@core/commerce/rules";
import {
  alwaysTrue,
  howEachModeWorks,
  limitStopWords,
  limitsMean,
} from "@core/commerce/words";
import { outcomeUnknown } from "@core/ports/acting";
import { PortError } from "@core/ports/common";
import type { Purchase } from "@core/ports/payments";
import { commitmentText, priceText } from "@core/turn/disclosure";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import type { PurchaseRow } from "@db/services/purchases";
import {
  claimPurchaseStart,
  purchasesOf,
  readPurchase,
  readSpendLimits,
  recordPurchase,
  saveSpendLimits,
  spentSince,
  updatePurchase,
} from "@db/services/purchases";
import { linkAuth } from "@agent/lib/link-auth";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { secondYesFor, secondYesNote } from "@agent/lib/circles/approvals";
import { handTo, sendOrderConfirmation } from "@agent/lib/commerce/confirm";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const buyWords = toolWords("tool/buy");

const named = (text: string) => fillName(controlPlane, text);

const buySchema = z.strictObject({
  merchant_name: z.string().trim().min(1).max(120),
  merchant_origin: z.url().describe(buyWords.parameter("merchant_origin")),
  items: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(160),
        quantity: z.number().int().min(1).max(50),
        unit_minor: z.number().int().nonnegative(),
        sku: z.string().trim().min(1).max(120).optional(),
      })
    )
    .min(1)
    .max(20),
  total_minor: z
    .number()
    .int()
    .positive()
    .describe(buyWords.parameter("total_minor")),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  why: z.string().trim().min(10).max(400).describe(buyWords.parameter("why")),
  checkout_url: z.url().optional().describe(buyWords.parameter("checkout_url")),
  cart_variants: z
    .array(
      z.strictObject({
        id: z.string().regex(/^\d{1,20}$/u),
        quantity: z.number().int().min(1).max(50),
      })
    )
    .max(20)
    .optional()
    .describe(buyWords.parameter("cart_variants")),
  upi_payee_address: z.string().trim().max(256).optional(),
  upi_payee_name: z.string().trim().max(80).optional(),
  fees: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(80),
        amount_minor: z.number().int().nonnegative(),
      })
    )
    .max(10)
    .optional()
    .describe(buyWords.parameter("fees")),
  refund_terms: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .optional()
    .describe(buyWords.parameter("refund_terms")),
  cancel_by: formats
    .isoDatetime({ offset: true })
    .optional()
    .describe(buyWords.parameter("cancel_by")),
  expires_at: formats
    .isoDatetime({ offset: true })
    .optional()
    .describe(buyWords.parameter("expires_at")),
  merchant_contact: z
    .string()
    .trim()
    .min(3)
    .max(200)
    .optional()
    .describe(buyWords.parameter("merchant_contact")),
  buyer: z
    .strictObject({
      name: z.string().trim().min(1).max(120),
      email: formats.email(),
      address: z.string().trim().min(5).max(300).optional(),
    })
    .optional()
    .describe(buyWords.parameter("buyer")),
});
type BuyInput = z.infer<typeof buySchema>;

/** The fees as the rules read them, in the purchase's own currency. */
function feesOf(input: BuyInput) {
  return (input.fees ?? []).map((fee) => ({
    label: fee.label,
    amount: { amountMinor: fee.amount_minor, currency: input.currency },
  }));
}

/** The longest a yes to a purchase can be given for, whatever the store's own hold says. */
const longestYesMs = 24 * 60 * 60 * 1000;

/** A purchase as a rail reads it, before it is bound to any yes. */
function purchaseOf(
  input: BuyInput
): Omit<Purchase, "approvalHash" | "idempotencyKey"> {
  const items = input.items.map((item) => ({
    name: item.name,
    quantity: item.quantity,
    unitMinor: item.unit_minor,
    sku: item.sku,
  }));
  return {
    merchant: {
      name: input.merchant_name,
      origin: new URL(input.merchant_origin).origin,
    },
    items,
    total: { amountMinor: input.total_minor, currency: input.currency },
    // A wallet asks for at least 100 characters, which is what they read when it asks them.
    context:
      `Buying ${items.map((item) => `${String(item.quantity)} x ${item.name}`).join(", ")} from ${input.merchant_name} (${new URL(input.merchant_origin).hostname}) for ${priceText({ amountMinor: input.total_minor, currency: input.currency })}. They asked: ${input.why}`.padEnd(
        100,
        "."
      ),
    buyer: input.buyer,
    checkout: {
      checkoutUrl: input.checkout_url,
      cartVariants: input.cart_variants,
      upi:
        input.upi_payee_address && input.upi_payee_name
          ? {
              payeeAddress: input.upi_payee_address,
              payeeName: input.upi_payee_name,
            }
          : undefined,
    },
  };
}

function hashOf(
  input: BuyInput,
  rail: string,
  yes: { readonly userId: string; readonly approvalId: string }
) {
  const base = purchaseOf(input);
  return createHash("sha256")
    .update(
      approvalSubjectText({
        merchantOrigin: base.merchant.origin,
        // Who they share themselves as with the store is part of what they said yes to.
        items: input.buyer
          ? [
              ...base.items,
              {
                name: `buyer:${JSON.stringify(input.buyer)}`,
                quantity: 0,
                unitMinor: 0,
              },
            ]
          : base.items,
        total: base.total,
        rail,
        fees: feesOf(input),
        refundTerms: input.refund_terms,
        cancelBy: input.cancel_by,
        expiresAt: input.expires_at,
        ...yes,
      })
    )
    .digest("hex");
}

/**
 * The rail each call's question was asked about, so the yes and the run are about the same one, or
 * null where none was found and the question said nothing would be paid. In this process only, as
 * `askedPayments` in `pay_mandates.ts` is, kept a little longer than a yes is good for: a yes whose
 * entry is gone (the other container, a deploy), or whose entry no question was shown from, is not
 * shown to match, so nothing is paid and they are asked again (SAF32, D7). A call id that comes
 * again finds the same entry, so a replay still reads as the yes it was.
 */
const askedAbout = new Map<
  string,
  {
    readonly rail: { readonly rail: string; readonly mode: PaymentMode } | null;
    readonly at: number;
    /** The question was built from this entry, not only the policy's read before the yes. */
    readonly shown: boolean;
  }
>();
const askedKeptMs = 20 * 60_000;

function buyPrompt(
  input: BuyInput,
  notes: string,
  mode: PaymentMode | undefined
) {
  const closing = controlPlane.copy.notice.commitment;
  const copy = controlPlane.copy.commerce;
  const how = mode
    ? named(howEachModeWorks[mode])
    : "there is no way to pay for this from here, so nothing will be paid.";
  const terms = approvalTermsText(
    {
      fees: feesOf(input),
      refundTerms: input.refund_terms,
      cancelBy: input.cancel_by,
      expiresAt: input.expires_at,
      seller: input.merchant_name,
    },
    copy
  );
  const wallet = mode === "link_token" ? ` ${copy.walletExpiry}` : "";
  return commitmentText(
    {
      what: input.items
        .map((item) => `${String(item.quantity)} × ${item.name}`)
        .join(", "),
      payee: `${input.merchant_name} (${new URL(input.merchant_origin).hostname})`,
      terms: `${how}${wallet} ${named(terms)} ${named(alwaysTrue)}`,
      price: { amountMinor: input.total_minor, currency: input.currency },
    },
    notes === "" ? closing : `${notes} ${closing}`
  );
}

const slotAsk = slotApproval<BuyInput>("buy", {
  always: true,
  ask: (input, notes) => `${notes}\u0000${JSON.stringify(input)}`,
});

const buyApproval = {
  request: async (call: Parameters<typeof slotAsk.request>[0]) => {
    const input = buySchema.safeParse(call.toolInput);
    if (input.success && call.callId) {
      const now = Date.now();
      for (const [id, kept] of askedAbout) {
        if (now - kept.at > askedKeptMs) askedAbout.delete(id);
      }
      // What was shown stays what was asked: the read just before the yes does not replace it.
      if (askedAbout.get(call.callId)?.shown !== true) {
        const { stack, ctl } = await turnStack({
          session: call.session,
          callId: call.callId,
        });
        askedAbout.set(call.callId, {
          rail:
            (await stack.payments
              .railFor(purchaseOf(input.data), ctl())
              .catch(() => undefined)) ?? null,
          at: now,
          shown: false,
        });
      }
    }
    return slotAsk.request(call);
  },
  prompt: (call: { readonly callId: string; readonly input: BuyInput }) => {
    const [notes = ""] = slotAsk.prompt(call).split("\u0000");
    // A question built where nothing was read says nothing will be paid, and is held to that: the
    // entry it leaves has no rail, so a yes to it pays on none (SAF32, D7).
    const kept = askedAbout.get(call.callId) ?? {
      rail: null,
      at: Date.now(),
      shown: false,
    };
    askedAbout.set(call.callId, { ...kept, shown: true });
    return buyPrompt(call.input, notes, kept.rail?.mode);
  },
};

function shownOf(row: PurchaseRow) {
  return {
    purchase_id: row.id,
    what: row.items
      .map((item) => `${String(item.quantity)} × ${item.name}`)
      .join(", "),
    from: row.merchantName,
    total: priceText({ amountMinor: row.amountMinor, currency: row.currency }),
    status: row.status,
    reference: row.reference ?? row.orderId ?? undefined,
    order_page: row.orderUrl ?? undefined,
    when: row.createdAt.toISOString(),
  };
}

/** Their wallet's own connection, for a rail that needs it. Never shown to a model. */
async function withWallet(
  context: Parameters<typeof turnStack>[0] & {
    getToken: (auth: typeof linkAuth) => Promise<{ token: string }>;
  },
  purchase: Purchase
): Promise<Purchase> {
  const { token } = await context.getToken(linkAuth);
  return { ...purchase, wallet: { accessToken: token } };
}

function isWalletMissing(cause: unknown) {
  return (
    cause instanceof PortError && cause.code === "payments.wallet_not_connected"
  );
}

const railRefusals = {
  "payments.price_changed":
    "The store's total is not the one they agreed to. Nothing was paid. Tell them the store's price may have changed, and ask again with the new total.",
  "payments.receipt_mismatch":
    "The store's receipt does not match what they agreed to. Treat it as not paid as agreed, tell them plainly, and point them to the store.",
  "payments.not_approved":
    "Their wallet has not approved it yet. Nothing was paid.",
  "payments.store_declined":
    "The store did not complete the order. Nothing was paid.",
} as const;

/** A cancel whose answer was lost (ONP10): it may already be called off. */
const cancelUnknownNote =
  "No answer came back to say whether it was called off, so it may already be. Never say it is or is not called off, and never try to call it off again unless they ask after hearing this. Tell them in plain words to check the order's own page or their wallet.";

function refusalOf(cause: unknown) {
  const code = cause instanceof PortError ? cause.code : "";
  // A start or a finish whose answer was lost may have paid (ONP9): never said as nothing paid.
  if (outcomeUnknown(cause)) {
    return "No answer came back to say whether it went through, so it may already be paid. Never say it is paid or that nothing was paid, and never try this payment again unless they ask after hearing this. Tell them in plain words to check the store's order email or their wallet first.";
  }
  return (
    Object.entries(railRefusals).find(([known]) => known === code)?.[1] ??
    "That did not go through. Nothing was paid. Say so plainly and offer the store's own page."
  );
}

export const buy = registeredTool("tool/buy", {
  availableInSubagents: false,
  inputSchema: buySchema,
  approval: buyApproval,
  async execute(input, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer)
      return {
        paid: false,
        message:
          "This only works in a conversation with the person themselves.",
      };
    const asked = askedAbout.get(context.callId);
    // The yes was to the question shown. One this process cannot show was asked pays nothing, asks
    // no one in their circle, and is asked again (SAF32, D7).
    if (asked?.shown !== true) {
      return {
        paid: false,
        message:
          "What they were asked about this payment could not be checked here. Nothing was paid. Ask them again.",
      };
    }
    const base = purchaseOf(input);
    if (
      itemsTotalMinor(base.items) + feesTotalMinor(feesOf(input)) >
      input.total_minor
    ) {
      return {
        paid: false,
        message:
          "The items and fees add up to more than the total. Nothing was paid. Check the store's total.",
      };
    }
    const askedAt = Date.now();
    if (
      approvalLapsed(input.expires_at, askedAt) ||
      (input.expires_at !== undefined &&
        Date.parse(input.expires_at) - askedAt > longestYesMs)
    ) {
      return {
        paid: false,
        message:
          "Their yes has lapsed, or was given for longer than a day, so nothing was asked of any store or wallet. Ask them again with the store's price as it is now.",
      };
    }
    const { stack, ctl, routing } = await turnStack(context);
    const limits = await readSpendLimits(db, buyer.userId);
    if (limits) {
      const limit = checkLimits(
        limits,
        {
          dayMinor: await spentSince(
            db,
            buyer.userId,
            limits.currency,
            new Date(askedAt - 86_400_000)
          ),
          thirtyDayMinor: await spentSince(
            db,
            buyer.userId,
            limits.currency,
            new Date(askedAt - 30 * 86_400_000)
          ),
        },
        base.total
      );
      if (!limit.ok) {
        return {
          paid: false,
          limit: limit.limit,
          message: `${limitStopWords(limit.limit)}. Nothing was asked of any store or wallet. Tell them, and that they can change their limits.`,
        };
      }
    }
    // Over a cap they agreed with someone in their circle, it waits for that person's tap too,
    // bound to this store and this total, before any rail hears of it (9A, CR10).
    const second = await secondYesFor({
      userId: buyer.userId,
      conversationId: buyer.turn.conversationId,
      payee: base.merchant.origin,
      what: base.items
        .map((item) => `${String(item.quantity)} × ${item.name}`)
        .join(", "),
      amountMinor: input.total_minor,
      currency: input.currency,
      subjectHash: buyer.turn.subjectHash,
      market: buyer.turn.market,
      now: askedAt,
    });
    if (second.outcome === "waiting" || second.outcome === "declined") {
      return { paid: false, message: secondYesNote(second) };
    }
    const chosen = await stack.payments.railFor(base, ctl(context.abortSignal));
    if (!chosen) {
      return {
        paid: false,
        message: `There is no way to pay for this from here in their market. Nothing was paid. Give them the store's own page, ${base.merchant.origin}, to buy it themselves.`,
      };
    }
    if (chosen.mode === "link_token" && !input.buyer) {
      return {
        paid: false,
        message:
          "A store their wallet pays has to be given who is buying, by name and email, at checkout. Nothing was paid. Ask them for those and ask again.",
      };
    }
    // The yes was about this rail: asked about another, or none, it pays nothing (SAF32, D7).
    if (asked.rail?.rail !== chosen.rail) {
      return {
        paid: false,
        message:
          "The way to pay changed after they were asked. Nothing was paid. Ask them again.",
      };
    }
    const approvalHash = hashOf(input, chosen.rail, {
      userId: buyer.userId,
      approvalId: context.callId,
    });
    let purchase: Purchase = {
      ...base,
      approvalHash,
      idempotencyKey: approvalHash,
    };
    const record = await recordPurchase(db, {
      id: crypto.randomUUID(),
      userId: buyer.userId,
      market: routing.market,
      kind: "purchase",
      rail: chosen.rail,
      mode: chosen.mode,
      merchantOrigin: base.merchant.origin,
      merchantName: base.merchant.name,
      items: base.items,
      amountMinor: base.total.amountMinor,
      currency: base.total.currency,
      approvalHash,
      status: "approved",
      fees: feesOf(input),
      refundTerms: input.refund_terms,
      cancelBy:
        input.cancel_by === undefined ? undefined : new Date(input.cancel_by),
      merchantContact: input.merchant_contact,
      buyer: input.buyer,
    });
    // The same yes found a row that has moved on: it is never started again, whatever a vendor's
    // call id did. A row still at approved goes on to the rail only for the one call that takes
    // it to starting, so two calls with the same yes at once start it once.
    const claimed =
      record.status === "approved"
        ? await claimPurchaseStart(db, buyer.userId, record.id)
        : undefined;
    if (!claimed) {
      const now =
        record.status === "approved"
          ? ((await readPurchase(db, buyer.userId, record.id)) ?? record)
          : record;
      return {
        paid: now.status === "paid",
        purchase_id: now.id,
        status: now.status,
        already: true,
        message:
          "This yes was used already, so nothing was started again. Tell them where it stands from this status, and ask them again if they want to buy it once more.",
      };
    }
    try {
      let started;
      try {
        started = await stack.payments.start(
          chosen.rail,
          purchase,
          ctl(context.abortSignal)
        );
      } catch (cause) {
        if (!isWalletMissing(cause)) throw cause;
        purchase = await withWallet(context, purchase);
        started = await stack.payments.start(
          chosen.rail,
          purchase,
          ctl(context.abortSignal)
        );
      }
      if (started.kind === "pay_on_device") {
        const handed = await updatePurchase(db, buyer.userId, record.id, {
          status: "handed_off",
        });
        const copy = controlPlane.copy.commerce;
        const words =
          started.what === "upi"
            ? copy.payUpi
            : started.what === "cart"
              ? copy.payCart
              : copy.payCheckout;
        const sent = await handTo(
          context.session.auth,
          `pay-${record.id}`,
          words,
          started.url
        );
        if (handed) await sendOrderConfirmation(context.session.auth, handed);
        return {
          paid: false,
          purchase_id: record.id,
          handed_off: sent,
          how: named(howEachModeWorks[chosen.mode]),
          say: sent
            ? "The link is with them already. Say in a line that nothing is paid until they finish it there, and that you can't see whether they did."
            : `Give them this link to pay on their phone, and say nothing is paid until they do: ${started.url}`,
        };
      }
      const waiting = await updatePurchase(db, buyer.userId, record.id, {
        status: "awaiting_wallet",
        railRef: started.railRef,
      });
      const sent = await handTo(
        context.session.auth,
        `approve-${record.id}`,
        "your wallet will ask you to approve this exact amount. once you have, tell me and i'll finish it.",
        started.approvalUrl
      );
      if (waiting) await sendOrderConfirmation(context.session.auth, waiting);
      return {
        paid: false,
        purchase_id: record.id,
        awaiting_their_wallet: true,
        approval_link_sent: sent,
        how: named(howEachModeWorks[chosen.mode]),
        say: "Their wallet asks them to approve it, on its own page, within 30 minutes. When they say they have, call finish_purchase with this purchase_id. Nothing is paid yet.",
      };
    } catch (cause) {
      // A start whose answer was lost may have paid (LAH4): its row stays `starting`, counted
      // against their limits and never started again for this yes, never written as failed.
      if (!outcomeUnknown(cause)) {
        await updatePurchase(db, buyer.userId, record.id, { status: "failed" });
      }
      return { paid: false, message: refusalOf(cause) };
    }
  },
});

const purchaseIdSchema = z.strictObject({ purchase_id: formats.uuid() });
type PurchaseIdInput = z.infer<typeof purchaseIdSchema>;

/** The purchase as a rail reads it again, from our record and nothing a model sent. */
function purchaseFromRow(row: PurchaseRow): Purchase {
  return {
    merchant: { name: row.merchantName, origin: row.merchantOrigin },
    items: row.items,
    total: { amountMinor: row.amountMinor, currency: row.currency },
    context: "",
    approvalHash: row.approvalHash,
    idempotencyKey: row.approvalHash,
    buyer: row.buyer ?? undefined,
    checkout: {},
  };
}

export const finishPurchase = registeredTool("tool/finish-purchase", {
  availableInSubagents: false,
  inputSchema: purchaseIdSchema,
  approval: slotApproval<PurchaseIdInput>("finish_purchase", {
    always: true,
    ask: () =>
      named(
        "ok to finish paying the store now, for exactly what you approved in your wallet?"
      ),
  }),
  async execute({ purchase_id }, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer)
      return {
        paid: false,
        message:
          "This only works in a conversation with the person themselves.",
      };
    const row = await readPurchase(db, buyer.userId, purchase_id);
    if (!row?.railRef || row.status !== "awaiting_wallet") {
      return {
        paid: false,
        message: "There is no purchase waiting on their wallet with that id.",
      };
    }
    const { stack, ctl } = await turnStack(context);
    let purchase = purchaseFromRow(row);
    try {
      purchase = await withWallet(context, purchase);
      const state = await stack.payments.status(
        row.rail,
        row.railRef,
        purchase,
        ctl(context.abortSignal)
      );
      if (state !== "approved") {
        if (state !== "awaiting_approval") {
          await updatePurchase(db, buyer.userId, row.id, {
            status:
              state === "denied"
                ? "denied"
                : state === "expired"
                  ? "expired"
                  : "failed",
          });
        }
        return {
          paid: false,
          wallet: state,
          message:
            state === "awaiting_approval"
              ? "Their wallet has not approved it yet. Nothing is paid."
              : `Their wallet says ${state.replace("_", " ")}. Nothing was paid.`,
        };
      }
      const receipt = await stack.payments.finish(
        row.rail,
        row.railRef,
        purchase,
        ctl(context.abortSignal)
      );
      const paid = await updatePurchase(db, buyer.userId, row.id, {
        status: "paid",
        orderId: receipt.orderId,
        reference: receipt.orderId,
        orderUrl: receipt.orderUrl,
        returnsUrl: receipt.returnsUrl,
      });
      if (paid) await sendOrderConfirmation(context.session.auth, paid);
      const evidenceId = await recordEvidence(context, {
        kind: "receipt",
        source: "finish_purchase",
        url: receipt.orderUrl,
        text: `${row.merchantName} order ${receipt.orderId} ${priceText(receipt.total)}`,
        action: "paid",
      });
      return {
        paid: true,
        evidence_id: evidenceId,
        order: receipt.orderId,
        total: priceText(receipt.total),
        order_page: receipt.orderUrl,
        say: "It is paid, on the store's receipt, and its order confirmation is with them already. Say it in a line with the order number, and don't repeat the confirmation.",
      };
    } catch (cause) {
      return { paid: false, message: refusalOf(cause) };
    }
  },
});

export const cancelPurchase = registeredTool("tool/cancel-purchase", {
  availableInSubagents: false,
  inputSchema: purchaseIdSchema,
  approval: slotApproval<PurchaseIdInput>("cancel_purchase", {
    ask: () => named("call off that purchase?"),
  }),
  async execute({ purchase_id }, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer) return { cancelled: false };
    const row = await readPurchase(db, buyer.userId, purchase_id);
    if (!row?.railRef || row.status !== "awaiting_wallet") {
      return { cancelled: false, message: "Nothing is waiting with that id." };
    }
    const { stack, ctl } = await turnStack(context);
    try {
      const purchase = await withWallet(context, purchaseFromRow(row));
      await stack.payments.cancel(
        row.rail,
        row.railRef,
        purchase,
        ctl(context.abortSignal)
      );
      await updatePurchase(db, buyer.userId, row.id, { status: "cancelled" });
      return { cancelled: true };
    } catch (cause) {
      // A cancel whose answer was lost may have called it off (ONP10): the row stays as it was,
      // so nothing of ours calls it off or pays it by itself; only their own next ask does.
      if (outcomeUnknown(cause)) {
        return { cancelled: false, message: cancelUnknownNote };
      }
      return {
        cancelled: false,
        message: "That could not be called off just now.",
      };
    }
  },
});

export const returnPurchase = registeredTool("tool/return-purchase", {
  availableInSubagents: false,
  inputSchema: purchaseIdSchema,
  approval: slotApproval<PurchaseIdInput>("return_purchase", {
    ask: () => named("send you the store's returns page for that order?"),
  }),
  async execute({ purchase_id }, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer) return { started: false };
    const row = await readPurchase(db, buyer.userId, purchase_id);
    if (row?.status !== "paid") {
      return {
        started: false,
        message: "There is no paid order with that id.",
      };
    }
    const page = row.returnsUrl ?? row.orderUrl ?? row.merchantOrigin;
    await updatePurchase(db, buyer.userId, row.id, {
      status: "return_requested",
    });
    const sent = await handTo(
      context.session.auth,
      `return-${row.id}`,
      "this is the store's own returns page for that order. the return is theirs to accept.",
      page
    );
    return {
      started: true,
      link_sent: sent,
      say: "Say the return goes through the store, and it isn't returned until the store confirms it.",
    };
  },
});

// A limit left out keeps what was saved; 0 takes that one limit away (tools-5).
const minor = z.number().int().nonnegative().optional();
const limitOf = (value: number | undefined) => (value === 0 ? null : value);

const spendLimitsSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/u),
  per_purchase_minor: minor,
  daily_minor: minor,
  thirty_day_minor: minor,
});

/**
 * The question, naming each limit it saves as `priceText` writes it, so a held amount is on show
 * (`notesOn` finds it there) and they see what they are saying yes to (the founders' answer F3,
 * C3F3). A limit left out is not named: it keeps what was saved. A 0 takes that one away.
 */
function spendLimitsQuestion(
  input: z.infer<typeof spendLimitsSchema>,
  notes: string
) {
  const each = (
    [
      [input.per_purchase_minor, "a purchase"],
      [input.daily_minor, "a day"],
      [input.thirty_day_minor, "in 30 days"],
    ] as const
  ).flatMap(([amountMinor, per]) =>
    amountMinor === undefined
      ? []
      : [
          amountMinor === 0
            ? `no limit ${per}`
            : `${priceText({ amountMinor, currency: input.currency })} ${per}`,
        ]
  );
  const last = each.at(-1);
  const asked =
    last === undefined
      ? "Okay to save these spending limits?"
      : `Okay to save these spending limits: ${[each.slice(0, -1).join(", "), last].filter(Boolean).join(" and ")}?`;
  return notes === "" ? asked : `${asked} ${notes}`;
}

export const setSpendLimits = registeredTool("tool/set-spend-limits", {
  inputSchema: spendLimitsSchema,
  // On a session that has read something, an amount they did not type asks, with the amount shown
  // (its slots are in `config/tools.ts`); one they typed saves with no question, as before.
  approval: slotApproval<z.infer<typeof spendLimitsSchema>>(
    "set_spend_limits",
    { ask: (input, notes) => spendLimitsQuestion(input, notes) }
  ),
  async execute(input, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer) return { saved: false };
    const saved = await saveSpendLimits(db, buyer.userId, {
      currency: input.currency,
      perPurchaseMinor: limitOf(input.per_purchase_minor),
      dailyMinor: limitOf(input.daily_minor),
      thirtyDayMinor: limitOf(input.thirty_day_minor),
    });
    if (!saved.saved) {
      return {
        saved: false,
        note: "Their limits are saved in another currency. Nothing changed: ask for each limit in the new currency, or 0 to take one away, and save all three together.",
      };
    }
    return { saved: true, means: named(limitsMean) };
  },
});

export const whatDidYouBuy = registeredTool("tool/what-did-you-buy", {
  inputSchema: z.object({}),
  async execute(_input, context) {
    const buyer = buyerOf(context.session.auth);
    if (!buyer) return { purchases: [] };
    const rows = await purchasesOf(db, buyer.userId, 10);
    const limits = await readSpendLimits(db, buyer.userId);
    return {
      note: "From the record. Say only what is here. handed_off means a link went to them and nothing is known to be paid. placed means the browser placed it on the store's own site after their yes and the store's page showed it done: it is paid there, on delivery or on their phone, never from here. To cancel one they ask about, start a browser job on its order page to press the site's own cancel, which asks them first; where the site has no way to cancel, the job reports how.",
      purchases: rows.map(shownOf),
      limits: limits ?? "none set",
    };
  },
});

export const howPayingWorks = registeredTool("tool/how-paying-works", {
  inputSchema: z.object({}),
  async execute(_input, context) {
    const { routing } = await turnStack(context);
    const plane = controlPlane.markets[routing.market];
    const modes = plane?.payments.modes ?? [];
    return {
      ways: modes.map((mode) => named(howEachModeWorks[mode])),
      always: named(alwaysTrue),
      limits: named(limitsMean),
      cards: named(howEachModeWorks.stored_card),
    };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: {
      buy,
      finish_purchase: finishPurchase,
      cancel_purchase: cancelPurchase,
      return_purchase: returnPurchase,
      set_spend_limits: setSpendLimits,
      what_did_you_buy: whatDidYouBuy,
      how_paying_works: howPayingWorks,
    },
  })
);
