/**
 * After-sale tools (field round 2, C3; PU-7; decisions AST1 to AST10): follow an order from the
 * store's own mail in their connected mailbox, track it, cancel it before it ships, start a return
 * within the window, and chase a refund until it lands, for an order bought anywhere. Only the
 * order's facts are kept. A cancel or a return goes only with their yes to the exact question
 * `after_sale_terms` built, which for a return always names the window and any fee; the terms are read
 * again before anything is sent, and a change sends nothing and asks again. Nothing is called done
 * without the store's or courier's own proof. Where the store's own interface is not connected for
 * them (every store until eBay's buyer sign-in, PU-6), the tools hand them the store's own page.
 */
import { createHash } from "node:crypto";
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import {
  actOnOrder,
  afterSaleTerms,
  chaseRefund,
  followFromMail,
  keptFacts,
  trackOrder,
} from "@core/commerce/after-sale/desk";
import { storeById } from "@core/commerce/after-sale/stores";
import { db } from "@db";
import { followedOrdersOf } from "@db/services/after-sale";
import { withAfterSaleDesk } from "@agent/lib/commerce/after-sale";
import { holdsAnyOf } from "@agent/lib/tool-scope";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const afterSaleFollowWords = toolWords("tool/after-sale-follow");
const afterSaleTermsWords = toolWords("tool/after-sale-terms");
const afterSaleCancelWords = toolWords("tool/after-sale-cancel");

const store = z
  .string()
  .trim()
  .refine((id) => storeById(id) !== undefined, "Not a store this follows.")
  .describe(afterSaleFollowWords.parameter("store"));
const orderId = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .describe(afterSaleFollowWords.parameter("order_id"));
const reason = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .describe(afterSaleTermsWords.parameter("reason"));

const orderSchema = z.strictObject({ store, order_id: orderId });

export const ordersFromMail = registeredTool("tool/after-sale-follow", {
  availableInSubagents: false,
  inputSchema: z.strictObject({
    store: store.optional(),
    order_id: orderId.optional(),
  }),
  execute: (input, context) =>
    withAfterSaleDesk(context, async (world) => {
      const followed = await followFromMail(world, {
        store: input.store,
        orderId: input.order_id,
      });
      if (!followed.followed) {
        return {
          followed: false,
          why: followed.why,
          say:
            followed.why === "no_mailbox"
              ? "Their mail isn't connected, so there's no order mail to read. Offer to connect it."
              : "No order mail from that store matched.",
        };
      }
      return { followed: true, orders: followed.orders, kept: keptFacts };
    }),
});

export const trackOrderTool = registeredTool("tool/after-sale-track", {
  availableInSubagents: false,
  inputSchema: orderSchema,
  execute: (input, context) =>
    withAfterSaleDesk(context, (world) =>
      trackOrder(world, { store: input.store, orderId: input.order_id })
    ),
});

const termsSchema = z.strictObject({
  store,
  order_id: orderId,
  act: z.enum(["cancel", "return"]),
  reason,
});

export const orderTerms = registeredTool("tool/after-sale-terms", {
  availableInSubagents: false,
  inputSchema: termsSchema,
  execute: (input, context) =>
    withAfterSaleDesk(context, (world) =>
      afterSaleTerms(world, {
        store: input.store,
        orderId: input.order_id,
        act: input.act,
        reason: input.reason,
      })
    ),
});

const actSchema = z.strictObject({
  store,
  order_id: orderId,
  reason,
  question: z
    .string()
    .trim()
    .min(10)
    .max(1200)
    .describe(afterSaleCancelWords.parameter("question")),
});
type ActInput = z.infer<typeof actSchema>;

/** One key per approved action: the same yes retried is the same request at the store. */
const keyOf = (act: string, input: ActInput) =>
  createHash("sha256")
    .update([act, input.store, input.order_id, input.question].join("\n"))
    .digest("hex")
    .slice(0, 40);

/** The question their yes is to, as after_sale_terms built it: the window and fee are in it. */
const askedWith = (input: ActInput, notes: string) =>
  [notes, input.question].filter(Boolean).join("\n");

function actTool(act: "cancel" | "return") {
  const name = act === "cancel" ? "after_sale_cancel" : "after_sale_return";
  return registeredTool(
    act === "cancel" ? "tool/after-sale-cancel" : "tool/after-sale-return",
    {
      availableInSubagents: false,
      inputSchema: actSchema,
      approval: slotApproval<ActInput>(name, { always: true, ask: askedWith }),
      execute: (input, context) =>
        withAfterSaleDesk(context, (world) =>
          actOnOrder(world, {
            store: input.store,
            orderId: input.order_id,
            act,
            reason: input.reason,
            yes: input.question,
            idempotencyKey: keyOf(act, input),
          })
        ),
    }
  );
}

export const cancelOrder = actTool("cancel");
export const returnOrder = actTool("return");

export const refundStatus = registeredTool("tool/after-sale-refund", {
  availableInSubagents: false,
  inputSchema: orderSchema,
  execute: (input, context) =>
    withAfterSaleDesk(context, (world) =>
      chaseRefund(world, { store: input.store, orderId: input.order_id })
    ),
});

/** The rest only once they follow an order, so a turn with none carries one tool, not six (F2X3). */
export default defineDynamic(async (context) => {
  const any = await holdsAnyOf(
    context,
    "followed-orders",
    async (userId) => (await followedOrdersOf(db, { userId })).length > 0,
    // An order followed from their mail brings the rest on the next step.
    ["after_sale_follow"]
  );
  return resolveModeTools(context, {
    interactive: any
      ? {
          after_sale_follow: ordersFromMail,
          after_sale_track: trackOrderTool,
          after_sale_terms: orderTerms,
          after_sale_cancel: cancelOrder,
          after_sale_return: returnOrder,
          after_sale_refund: refundStatus,
        }
      : { after_sale_follow: ordersFromMail },
  });
});
