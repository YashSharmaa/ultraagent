/**
 * The store's side of a Link token purchase, in the Agentic Commerce Protocol, version 2026-04-17.
 * A checkout session prices the cart at the store, so the total someone approves is the store's
 * own, and completing it hands the store a one-purchase token and nothing else. A store issues us
 * its own key for this, so a store is reachable only once it has: that is the partnership.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { Money } from "@core/ports/booking/offers";
import type { Purchase } from "@core/ports/payments";

export const acpVersion = "2026-04-17";
const callLimitMs = 20_000;

const merchantSchema = z.strictObject({
  origin: z.url(),
  endpoint: z.url(),
  token: z.string().min(1),
  /** The store's network id, which a shared payment token is issued against. */
  networkId: z.string().min(1),
});
const merchantsSchema = z.array(merchantSchema);
type AcpMerchant = z.infer<typeof merchantSchema>;

/** The stores that have given us a key, from `ACP_MERCHANTS`. Anything unreadable is none. */
export function acpMerchants(raw: string | undefined): readonly AcpMerchant[] {
  if (!raw) return [];
  try {
    const parsed = merchantsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const sessionSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  currency: z.string(),
  totals: z.array(
    z.looseObject({ type: z.string(), amount: z.number().int() })
  ),
  links: z
    .array(z.looseObject({ type: z.string(), url: z.string() }))
    .default([]),
  order: z
    .looseObject({
      id: z.string(),
      checkout_session_id: z.string().optional(),
      permalink_url: z.string(),
    })
    .nullable()
    .optional(),
});
type AcpSession = z.infer<typeof sessionSchema>;

export function sessionTotal(session: AcpSession): Money | undefined {
  const total = session.totals.find(({ type }) => type === "total");
  return total
    ? { amountMinor: total.amount, currency: session.currency.toUpperCase() }
    : undefined;
}

export function acpClient(deps: AdapterDeps, merchant: AcpMerchant) {
  const call = async (
    path: string,
    body: JsonObject,
    idempotencyKey: string,
    ctl: Ctl
  ) => {
    const response = await deps
      .fetch(
        new URL(
          path.replace(/^\//u, ""),
          merchant.endpoint.replace(/\/?$/u, "/")
        ),
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${merchant.token}`,
            "api-version": acpVersion,
            "idempotency-key": idempotencyKey,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        }
      )
      .catch((cause: unknown) => {
        throw new PortError(
          "payments.store_unreachable",
          "The store did not answer.",
          {
            retryable: true,
            cause,
          }
        );
      });
    if (!response.ok) {
      throw new PortError(
        "payments.store_status",
        `The store answered ${String(response.status)}.`
      );
    }
    const read = sessionSchema.safeParse(await response.json());
    if (!read.success) {
      throw new PortError(
        "payments.store_unreadable",
        "The store's checkout could not be read."
      );
    }
    return read.data;
  };
  return {
    open: (purchase: Purchase, ctl: Ctl) =>
      call(
        "/checkout_sessions",
        {
          line_items: purchase.items.map((item) => ({
            id: item.sku ?? item.name,
            quantity: item.quantity,
          })),
          currency: purchase.total.currency.toLowerCase(),
        },
        `${purchase.idempotencyKey}:session`,
        ctl
      ),
    complete: (
      sessionId: string,
      token: string,
      purchase: Purchase,
      ctl: Ctl
    ) => {
      const body: JsonObject = {
        payment_data: { token, provider: "stripe" },
      };
      // Who is buying goes to the store here, at checkout, and never when the cart is priced.
      if (purchase.buyer) {
        body.buyer = {
          name: purchase.buyer.name,
          email: purchase.buyer.email,
        };
        if (purchase.buyer.address) {
          body.fulfillment_address = { text: purchase.buyer.address };
        }
      }
      return call(
        `/checkout_sessions/${encodeURIComponent(sessionId)}/complete`,
        body,
        `${purchase.idempotencyKey}:complete`,
        ctl
      );
    },
    cancel: (sessionId: string, purchase: Purchase, ctl: Ctl) =>
      call(
        `/checkout_sessions/${encodeURIComponent(sessionId)}/cancel`,
        {},
        `${purchase.idempotencyKey}:cancel`,
        ctl
      ),
  };
}
