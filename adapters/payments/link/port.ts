/**
 * Stripe's Link agent wallet, with shared payment tokens only. The store prices the cart first, a
 * spend request for exactly that total goes to the person's wallet, they approve it there, and the
 * one-purchase token it issues goes to the store and nowhere else. No card number is ever asked
 * for: `card` is a credential type this adapter never requests and never reads, which is decision
 * 21, and the token lives for one call in this process and reaches no model, log or row.
 *
 * Link serves US and Canadian customers by its own terms. Any balance a person holds in their
 * wallet, stablecoin or not, stays on Stripe's side: we hold no funds, keys or coins.
 */
import { z } from "zod";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { PaymentsPort, Purchase, RailState } from "@core/ports/payments";
import { acpClient, acpMerchants, sessionTotal } from "./acp";

const base = "https://api.link.com";
const callLimitMs = 15_000;

const spendRequestSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  approval_url: z.string().optional(),
  expires_at: z.number().optional(),
  shared_payment_token: z
    .union([
      z.string().transform((id) => ({ id })),
      z.looseObject({ id: z.string() }),
    ])
    .nullable()
    .optional(),
});
const approvalSchema = z.looseObject({
  id: z.string(),
  approval_link: z.string(),
});

const states = {
  created: "awaiting_approval",
  pending_approval: "awaiting_approval",
  requires_action: "awaiting_approval",
  approved: "approved",
  submitted: "approved",
  succeeded: "approved",
  denied: "denied",
  expired: "expired",
  failed: "failed",
  canceled: "cancelled",
  cancelled: "cancelled",
} as const satisfies Readonly<Record<string, RailState>>;

/** What a spend request's status means here. One this does not know is a failure. */
/**
 * A checkout session's states, in the Agentic Commerce Protocol, that say after a complete that the
 * store took no payment: it still waits for one, or it was called off (LAH4).
 */
const notPaidStates: ReadonlySet<string> = new Set([
  "not_ready_for_payment",
  "ready_for_payment",
  "canceled",
]);

function stateOf(status: string): RailState {
  return (
    Object.entries(states).find(([name]) => name === status)?.[1] ?? "failed"
  );
}

function headersFor(token: string, hasBody: boolean) {
  const headers = new Headers({
    authorization: `Bearer ${token}`,
    accept: "application/json",
  });
  if (hasBody) headers.set("content-type", "application/json");
  return headers;
}

function refOf(railRef: string) {
  const [spendRequest = "", session = ""] = railRef.split("|");
  if (!spendRequest || !session) {
    throw new PortError(
      "payments.bad_reference",
      "That purchase reference is not one of ours."
    );
  }
  return { spendRequest, session };
}

export function createLinkPort(deps: AdapterDeps): PaymentsPort {
  const merchantFor = (origin: string) =>
    acpMerchants(deps.env.ACP_MERCHANTS).find(
      (merchant) => new URL(merchant.origin).origin === new URL(origin).origin
    );

  const wallet = async <T>(
    method: "GET" | "POST",
    path: string,
    schema: z.ZodType<T>,
    purchase: Purchase,
    ctl: Ctl,
    body?: JsonObject
  ): Promise<T> => {
    const token = purchase.wallet?.accessToken;
    if (!token) {
      throw new PortError(
        "payments.wallet_not_connected",
        "Their wallet is not connected."
      );
    }
    const response = await deps
      .fetch(`${base}${path}`, {
        method,
        headers: headersFor(token, body !== undefined),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "payments.wallet_unreachable",
          "The wallet did not answer.",
          {
            retryable: true,
            cause,
          }
        );
      });
    if (response.status === 401) {
      throw new PortError(
        "payments.wallet_not_connected",
        "Their wallet connection has lapsed."
      );
    }
    if (!response.ok) {
      throw new PortError(
        "payments.wallet_status",
        `The wallet answered ${String(response.status)}.`
      );
    }
    const read = schema.safeParse(await response.json());
    if (!read.success) {
      throw new PortError(
        "payments.wallet_unreadable",
        "The wallet's answer could not be read."
      );
    }
    return read.data;
  };

  return {
    accepts: (purchase) => merchantFor(purchase.merchant.origin) !== undefined,
    async start(purchase, ctl) {
      const merchant = merchantFor(purchase.merchant.origin);
      if (!merchant) throw new PortUnsupportedError("link", "this store");
      const store = acpClient(deps, merchant);
      const session = await store.open(purchase, ctl);
      const priced = sessionTotal(session);
      if (
        priced?.amountMinor !== purchase.total.amountMinor ||
        priced.currency !== purchase.total.currency
      ) {
        await store.cancel(session.id, purchase, ctl).catch(() => undefined);
        throw new PortError(
          "payments.price_changed",
          "The store's total is not the one approved."
        );
      }
      const created = await wallet(
        "POST",
        "/spend_requests",
        spendRequestSchema,
        purchase,
        ctl,
        {
          idempotency_key: purchase.idempotencyKey,
          credential_type: "shared_payment_token",
          network_id: merchant.networkId,
          amount: purchase.total.amountMinor,
          currency: purchase.total.currency.toLowerCase(),
          context: purchase.context,
          line_items: purchase.items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            unit_amount: item.unitMinor,
          })),
          totals: [
            {
              type: "total",
              display_text: "Total",
              amount: purchase.total.amountMinor,
            },
          ],
          request_approval: true,
          metadata: { approval: purchase.approvalHash.slice(0, 40) },
        }
      );
      let approvalUrl = created.approval_url;
      if (!approvalUrl) {
        const asked = await wallet(
          "POST",
          `/spend_requests/${encodeURIComponent(created.id)}/request_approval`,
          approvalSchema,
          purchase,
          ctl
        );
        approvalUrl = asked.approval_link;
      }
      return {
        kind: "awaiting_approval",
        railRef: `${created.id}|${session.id}`,
        approvalUrl,
        expiresAt:
          created.expires_at === undefined
            ? undefined
            : new Date(created.expires_at * 1000).toISOString(),
      };
    },
    async status(railRef, purchase, ctl) {
      const { spendRequest } = refOf(railRef);
      const read = await wallet(
        "GET",
        `/spend_requests/${encodeURIComponent(spendRequest)}`,
        spendRequestSchema,
        purchase,
        ctl
      );
      return stateOf(read.status);
    },
    async finish(railRef, purchase, ctl) {
      const { spendRequest, session } = refOf(railRef);
      const merchant = merchantFor(purchase.merchant.origin);
      if (!merchant) throw new PortUnsupportedError("link", "this store");
      const read = await wallet(
        "GET",
        `/spend_requests/${encodeURIComponent(spendRequest)}?include=shared_payment_token`,
        spendRequestSchema,
        purchase,
        ctl
      );
      if (stateOf(read.status) !== "approved") {
        throw new PortError(
          "payments.not_approved",
          "Their wallet has not approved this."
        );
      }
      const issued = read.shared_payment_token;
      const token = issued?.id;
      if (!token)
        throw new PortError("payments.no_token", "The wallet issued no token.");
      const done = await acpClient(deps, merchant).complete(
        session,
        token,
        purchase,
        ctl
      );
      const total = sessionTotal(done);
      // The token went to the store with this request: only the store's own word that the order
      // did not complete says nothing was paid (LAH4). Completed with no order or no total line,
      // or any other state (processing), is an answer we could not take, so it may be paid.
      if (notPaidStates.has(done.status)) {
        throw new PortError(
          "payments.store_declined",
          "The store did not complete the order."
        );
      }
      if (done.status !== "completed" || !done.order || !total) {
        throw new PortError(
          "payments.store_unreadable",
          "The store's answer did not say the order is complete."
        );
      }
      return {
        orderId: done.order.id,
        total,
        merchantOrigin: new URL(merchant.origin).origin,
        orderUrl: done.order.permalink_url,
        returnsUrl: done.links.find(({ type }) => type === "return_policy")
          ?.url,
      };
    },
    async cancel(railRef, purchase, ctl) {
      const { spendRequest, session } = refOf(railRef);
      await wallet(
        "POST",
        `/spend_requests/${encodeURIComponent(spendRequest)}/cancel`,
        spendRequestSchema,
        purchase,
        ctl
      );
      const merchant = merchantFor(purchase.merchant.origin);
      if (merchant) {
        await acpClient(deps, merchant)
          .cancel(session, purchase, ctl)
          .catch(() => undefined);
      }
    },
  };
}
