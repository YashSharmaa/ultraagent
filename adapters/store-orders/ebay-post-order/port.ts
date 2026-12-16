/**
 * eBay's Post-Order API v2, acting as the buyer with the buyer's own eBay user token: request a
 * cancellation, create a return, and read a return's refund back. A buyer's cancellation is a
 * request the seller approves or rejects, so it is `requested` until eBay says it is closed with
 * a refund. The sandbox is used when `EBAY_ENVIRONMENT` is `sandbox`. Off until the founders hold
 * an eBay developer keyset and each person signs in to eBay to grant us their token.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { StoreAccess, StoreOrdersPort } from "@core/ports/store-orders";

const limitMs = 15_000;

const cancelSchema = z.object({ cancelId: z.coerce.string().optional() });
const returnSchema = z.object({
  returnId: z.coerce.string().optional(),
  summary: z.object({ returnId: z.coerce.string().optional() }).optional(),
});
const amountSchema = z.object({
  value: z.coerce.number(),
  currency: z.string(),
});
const returnReadSchema = z.object({
  summary: z.object({
    returnId: z.coerce.string().optional(),
    state: z.string().optional(),
    status: z.string().optional(),
    buyerTotalRefund: z
      .object({
        actualRefundAmount: amountSchema.optional(),
        estimatedRefundAmount: amountSchema.optional(),
      })
      .optional(),
  }),
  detail: z
    .object({
      refundInfo: z
        .object({
          actualRefundDetail: z
            .object({
              actualRefund: z
                .object({
                  refundIssuedDate: z.object({ value: z.string() }).optional(),
                })
                .optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

/** The buyer's own words, as one of eBay's return reasons. */
export function returnReasonOf(reason: string) {
  const text = reason.toLowerCase();
  if (/wrong|different|not as described/u.test(text)) return "NOT_AS_DESCRIBED";
  if (/broken|damaged|defect|doesn.?t work|faulty/u.test(text))
    return "DEFECTIVE_ITEM";
  if (/size|fit|small|large/u.test(text)) return "WRONG_SIZE";
  if (/better price|cheaper/u.test(text)) return "FOUND_BETTER_PRICE";
  return "NO_LONGER_NEED_ITEM";
}

/** eBay's error envelope: only its own message words are read from a refusal. */
const refusalSchema = z.object({
  error: z.array(z.looseObject({ message: z.string().optional() })).optional(),
  errors: z.array(z.looseObject({ message: z.string().optional() })).optional(),
});

/**
 * Why eBay said no, in its own message words only (decision MKV3): never the raw body, which goes
 * on to the person and could carry back anything that was sent, the person's own grant included.
 */
async function refusalWords(response: Response, access: StoreAccess) {
  const read = refusalSchema.safeParse(await response.json().catch(() => null));
  if (!read.success) return undefined;
  const words = [...(read.data.errors ?? []), ...(read.data.error ?? [])]
    .flatMap((one) => (one.message ? [one.message] : []))
    .join(" ")
    .slice(0, 200);
  const token = access.accessToken.trim();
  if (words === "" || (token !== "" && words.includes(token))) return undefined;
  return words;
}

const marketplace = (ctl: Ctl) => (ctl.market === "au" ? "EBAY_AU" : "EBAY_US");

export function createEbayPostOrderPort(deps: AdapterDeps): StoreOrdersPort {
  const host =
    deps.env.EBAY_ENVIRONMENT === "sandbox"
      ? "api.sandbox.ebay.com"
      : "api.ebay.com";

  async function call(
    path: string,
    init: RequestInit,
    access: StoreAccess,
    ctl: Ctl
  ) {
    if (access.accessToken.trim() === "") {
      throw new PortError(
        "store_orders.no_grant",
        "The person has not connected eBay.",
        { retryable: false }
      );
    }
    const response = await deps
      .fetch(`https://${host}/post-order/v2${path}`, {
        ...init,
        headers: {
          authorization: `IAF ${access.accessToken}`,
          "content-type": "application/json",
          accept: "application/json",
          "x-ebay-c-marketplace-id": marketplace(ctl),
        },
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "store_orders.unreachable",
          "eBay did not answer.",
          { retryable: false, cause }
        );
      });
    ctl.account?.({ kind: "search", calls: 1, state: "finished" });
    return response;
  }

  return {
    store: "ebay",
    // A return needs eBay's item and sale ids, which nothing that calls this carries yet, so
    // the after-sale desk offers eBay's own return page instead (cold audit 189).
    abilities: { cancel: true, startReturn: false, refund: true },
    async cancel(request, ctl) {
      const response = await call(
        "/cancellation",
        {
          method: "POST",
          body: JSON.stringify({
            legacyOrderId: request.order.orderId,
            cancelReason: "BUYER_ASKED_CANCEL",
            buyerPaid: true,
          }),
        },
        request.access,
        ctl
      );
      if (response.status === 400 || response.status === 409) {
        return {
          state: "refused",
          says: await refusalWords(response, request.access),
        };
      }
      if (!response.ok) {
        // A write whose answer is not a clear yes or no is never sent again from here.
        throw new PortError(
          "store_orders.status",
          `eBay answered ${String(response.status)}.`,
          { retryable: false }
        );
      }
      const read = cancelSchema.safeParse(await response.json());
      return { state: "requested", storeRef: read.data?.cancelId };
    },
    async startReturn(request, ctl) {
      if (!request.order.itemId || !request.order.transactionId) {
        throw new PortError(
          "store_orders.missing_item",
          "eBay needs the item and transaction ids for a return.",
          { retryable: false }
        );
      }
      const response = await call(
        "/return",
        {
          method: "POST",
          body: JSON.stringify({
            itemId: request.order.itemId,
            transactionId: request.order.transactionId,
            reason: returnReasonOf(request.reason),
            returnQuantity: request.quantity,
            type: "MONEY_BACK",
            comments: { content: request.reason.slice(0, 300) },
          }),
        },
        request.access,
        ctl
      );
      if (response.status === 400 || response.status === 409) {
        return {
          state: "refused",
          says: await refusalWords(response, request.access),
        };
      }
      if (!response.ok) {
        throw new PortError(
          "store_orders.status",
          `eBay answered ${String(response.status)}.`,
          { retryable: false }
        );
      }
      const read = returnSchema.safeParse(await response.json());
      const storeRef = read.data?.returnId ?? read.data?.summary?.returnId;
      return { state: "requested", storeRef };
    },
    async refund(request, ctl) {
      if (!request.returnId) return { state: "none" };
      const response = await call(
        `/return/${encodeURIComponent(request.returnId)}`,
        { method: "GET" },
        request.access,
        ctl
      );
      if (!response.ok) {
        throw new PortError(
          "store_orders.status",
          `eBay answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const read = returnReadSchema.safeParse(await response.json());
      if (!read.success)
        throw new PortError(
          "store_orders.unreadable",
          "eBay answered something unreadable.",
          { retryable: true }
        );
      const summary = read.data.summary;
      const actual = summary.buyerTotalRefund?.actualRefundAmount;
      const state =
        `${summary.state ?? ""} ${summary.status ?? ""}`.toUpperCase();
      const issued =
        actual !== undefined &&
        actual.value > 0 &&
        /REFUND|CLOSED/u.test(state);
      return {
        state: issued
          ? "issued"
          : /DECLINED|DENIED|REJECT/u.test(state)
            ? "refused"
            : "pending",
        amount: actual
          ? {
              amountMinor: Math.round(actual.value * 100),
              currency: actual.currency,
            }
          : undefined,
        issuedAt:
          read.data.detail?.refundInfo?.actualRefundDetail?.actualRefund
            ?.refundIssuedDate?.value,
        storeRef: summary.returnId,
      };
    },
  };
}
