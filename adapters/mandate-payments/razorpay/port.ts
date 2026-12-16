/**
 * Razorpay, for payments under a mandate in India (round 2, PY; decisions PM7, PM8, PM11). The
 * person registers a recurring mandate (UPI AutoPay, a card, or an e-mandate on their bank) through a
 * Razorpay registration link, with the mandate's own cap and end date, so the bank holds the limit
 * too. A payment is an order, then a subsequent recurring payment on the token. RBI's rules make
 * that debit wait for a pre-debit notice, so it is `scheduled`, never instant, and settles later.
 *
 * Razorpay documents no idempotency header for these calls. The key goes in the order's `receipt`
 * (40 characters of it), and before anything is made the order under that receipt is looked up,
 * with its payments, so a retry reuses the order and its payment. A refund is looked up the same
 * way by its own receipt before one is asked for. A partner onboarded to Razorpay Route is paid by
 * a transfer on the order.
 *
 * Test mode only until the live switch is on: an `rzp_live_` key is refused before any call.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
  PaymentToken,
} from "@core/ports/mandate-payments";

const base = "https://api.razorpay.com";
const callLimitMs = 15_000;
/** Razorpay's longest receipt. */
const receiptLength = 40;

export function razorpayKeyUsable(keyId: string, live: boolean) {
  return (
    /^rzp_test_[A-Za-z0-9]+$/u.test(keyId) ||
    (live && /^rzp_live_[A-Za-z0-9]+$/u.test(keyId))
  );
}

const orderSchema = z.looseObject({
  id: z.string().regex(/^order_[A-Za-z0-9]+$/u),
  amount: z.number().int(),
  currency: z.string(),
  receipt: z.string().nullish(),
  status: z.string(),
});
const listOf = <T extends z.ZodType>(item: T) =>
  z.looseObject({ items: z.array(item), count: z.number().int().optional() });

const paymentSchema = z.looseObject({
  id: z.string().regex(/^pay_[A-Za-z0-9]+$/u),
  status: z.enum(["created", "authorized", "captured", "refunded", "failed"]),
  amount: z.number().int(),
  currency: z.string(),
  order_id: z.string().nullish(),
  method: z.string().nullish(),
  token_id: z.string().nullish(),
  customer_id: z.string().nullish(),
  error_code: z.string().nullish(),
  card: z
    .looseObject({
      last4: z
        .string()
        .regex(/^\d{4}$/u)
        .optional(),
      network: z.string().optional(),
    })
    .nullish(),
});

const recurringSchema = z.looseObject({
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]+$/u),
});

const refundSchema = z.looseObject({
  id: z.string().regex(/^rfnd_[A-Za-z0-9]+$/u),
  amount: z.number().int(),
  currency: z.string(),
  status: z.enum(["pending", "processed", "failed"]),
  receipt: z.string().nullish(),
});

const invoiceSchema = z.looseObject({
  id: z.string().regex(/^inv_[A-Za-z0-9]+$/u),
  short_url: z.string().nullish(),
  status: z.string(),
  payment_id: z.string().nullish(),
  customer_id: z.string().nullish(),
});

const errorSchema = z.looseObject({
  error: z.looseObject({
    code: z.string().optional(),
    reason: z.string().nullish(),
  }),
});

/** A request body, as Razorpay's API reference lists the fields. */
type RazorpayField =
  | string
  | number
  | boolean
  | undefined
  | readonly RazorpayField[]
  | RazorpayBody;
interface RazorpayBody {
  readonly [field: string]: RazorpayField;
}

function chargeOf(payment: z.infer<typeof paymentSchema>): ChargeResult {
  const status: ChargeResult["status"] =
    payment.status === "captured" || payment.status === "refunded"
      ? "succeeded"
      : payment.status === "authorized"
        ? "pending"
        : payment.status === "created"
          ? "scheduled"
          : "failed";
  return {
    status,
    providerPaymentId: payment.id,
    failureCode:
      status === "failed" ? (payment.error_code ?? "failed") : undefined,
  };
}

function seconds(iso: string) {
  return Math.floor(Date.parse(iso) / 1000);
}

export function createRazorpayMandatePort(
  deps: AdapterDeps
): MandatePaymentsPort {
  const keyId = deps.env.RAZORPAY_KEY_ID ?? "";
  const secret = deps.env.RAZORPAY_KEY_SECRET ?? "";
  const live = deps.env.PAY_MANDATES_RAZORPAY_LIVE === "on";

  async function call<T extends z.ZodType>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    schema: T,
    ctl: Ctl,
    json?: RazorpayBody
  ): Promise<z.infer<T>> {
    if (!razorpayKeyUsable(keyId, live)) {
      throw new PortError(
        "payments.live_off",
        "Only a Razorpay test-mode key may be used while the live switch is off."
      );
    }
    const headers = new Headers({
      accept: "application/json",
      authorization: `Basic ${btoa(`${keyId}:${secret}`)}`,
    });
    if (json !== undefined) headers.set("content-type", "application/json");
    const response = await deps
      .fetch(`${base}${path}`, {
        method,
        headers,
        body: json === undefined ? undefined : JSON.stringify(json),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "payments.unreachable",
          "Razorpay did not answer.",
          {
            cause,
            retryable: true,
          }
        );
      });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 401) {
      throw new PortError("payments.unauthorized", "Razorpay refused the key.");
    }
    if (response.status === 429 || response.status >= 500) {
      throw new PortError(
        "payments.status",
        `Razorpay answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    if (!response.ok) {
      const error = errorSchema.safeParse(body);
      throw new PortError(
        "payments.refused",
        `Razorpay refused it: ${error.success ? (error.data.error.code ?? "unknown") : String(response.status)}.`
      );
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new PortError(
        "payments.unreadable",
        "Razorpay's answer did not parse.",
        {
          retryable: true,
        }
      );
    }
    return parsed.data;
  }

  async function orderFor(receipt: string, ctl: Ctl) {
    const found = await call(
      "GET",
      `/v1/orders?receipt=${encodeURIComponent(receipt)}`,
      listOf(orderSchema),
      ctl
    );
    return found.items.find((order) => order.receipt === receipt);
  }

  async function livePaymentOf(orderId: string, ctl: Ctl) {
    const payments = await call(
      "GET",
      `/v1/orders/${encodeURIComponent(orderId)}/payments`,
      listOf(paymentSchema),
      ctl
    );
    return (
      payments.items.find((payment) => payment.status !== "failed") ??
      payments.items[0]
    );
  }

  return {
    provider: "razorpay",
    currencies: ["INR"],
    partnerPayouts: true,

    async startSetup(request, ctl) {
      const payer = request.payer;
      if (!payer?.name || !payer.email || !payer.phone) {
        throw new PortError(
          "payments.payer_missing",
          "Razorpay registers a mandate with the payer's name, email and phone."
        );
      }
      const receipt = request.setupId.slice(0, receiptLength);
      const link = await call(
        "POST",
        "/v1/subscription_registration/auth_links",
        invoiceSchema,
        ctl,
        {
          customer: {
            name: payer.name,
            email: payer.email,
            contact: payer.phone,
          },
          type: "link",
          // The first debit always needs the payer's own authentication; ₹1, refunded by Razorpay.
          amount: 100,
          currency: request.maxAmount.currency,
          description: request.description.slice(0, 200),
          receipt,
          email_notify: false,
          sms_notify: false,
          expire_by: Math.floor(Date.parse(request.expiresAt) / 1000),
          subscription_registration: {
            max_amount: request.maxAmount.amountMinor,
            expire_at: seconds(request.expiresAt),
            frequency: "as_presented",
          },
        }
      );
      if (!link.short_url) {
        throw new PortError(
          "payments.unreadable",
          "Razorpay gave no registration link."
        );
      }
      return {
        url: link.short_url,
        setupRef: link.id,
        customerRef: link.customer_id ?? undefined,
      };
    },

    async finishSetup(setupRef, ctl) {
      const invoice = await call(
        "GET",
        `/v1/invoices/${encodeURIComponent(setupRef)}`,
        invoiceSchema,
        ctl
      );
      if (invoice.status === "expired" || invoice.status === "cancelled") {
        return { state: "failed", reason: invoice.status };
      }
      if (invoice.status !== "paid" || !invoice.payment_id)
        return { state: "pending" };
      const payment = await call(
        "GET",
        `/v1/payments/${encodeURIComponent(invoice.payment_id)}`,
        paymentSchema,
        ctl
      );
      if (!payment.token_id) return { state: "failed", reason: "no_token" };
      const kind: PaymentToken["kind"] =
        payment.method === "upi"
          ? "upi_autopay"
          : payment.method === "card"
            ? "card"
            : "emandate";
      const display =
        kind === "upi_autopay"
          ? "UPI AutoPay"
          : kind === "card"
            ? `${payment.card?.network ?? "Card"}${payment.card?.last4 ? ` ending ${payment.card.last4}` : ""}`
            : "Bank e-mandate";
      return {
        state: "ready",
        token: {
          provider: "razorpay",
          tokenRef: payment.token_id,
          customerRef: payment.customer_id ?? invoice.customer_id ?? undefined,
          display,
          kind,
          instant: false,
        },
      };
    },

    async charge(request, ctl) {
      const receipt = request.idempotencyKey.slice(0, receiptLength);
      const payer = request.payer;
      if (!payer?.email || !payer.phone || !request.token.customerRef) {
        throw new PortError(
          "payments.payer_missing",
          "Razorpay's recurring payment needs the payer's email, phone and customer id."
        );
      }
      const destination = request.destination;
      const order =
        (await orderFor(receipt, ctl)) ??
        (await call("POST", "/v1/orders", orderSchema, ctl, {
          amount: request.amount.amountMinor,
          currency: request.amount.currency,
          payment_capture: true,
          receipt,
          notes: { idempotency: request.idempotencyKey },
          transfers:
            destination.kind === "partner"
              ? [
                  {
                    account: destination.accountRef,
                    amount:
                      request.amount.amountMinor -
                      (destination.platformFeeMinor ?? 0),
                    currency: request.amount.currency,
                    on_hold: false,
                  },
                ]
              : undefined,
        }));
      const earlier = await livePaymentOf(order.id, ctl);
      if (earlier && earlier.status !== "failed") return chargeOf(earlier);
      const made = await call(
        "POST",
        "/v1/payments/create/recurring",
        recurringSchema,
        ctl,
        {
          email: payer.email,
          contact: payer.phone,
          amount: request.amount.amountMinor,
          currency: request.amount.currency,
          order_id: order.id,
          customer_id: request.token.customerRef,
          token: request.token.tokenRef,
          recurring: true,
          description: request.description,
          notes: { idempotency: request.idempotencyKey },
        }
      );
      const payment = await call(
        "GET",
        `/v1/payments/${encodeURIComponent(made.razorpay_payment_id)}`,
        paymentSchema,
        ctl
      );
      return chargeOf(payment);
    },

    async findByKey({ idempotencyKey }, ctl) {
      const order = await orderFor(idempotencyKey.slice(0, receiptLength), ctl);
      if (!order) return undefined;
      const payment = await livePaymentOf(order.id, ctl);
      return payment && payment.status !== "failed"
        ? chargeOf(payment)
        : undefined;
    },

    // UPI AutoPay's mandate is cancelled at NPCI by "Cancel a token" (a delete would only drop
    // Razorpay's record of it); a card's or an e-mandate's by deleting the token. A mandate no
    // longer active there (`invalid_mandate_state`) debits nothing, so it counts as stopped.
    async cancelMandate(token, ctl) {
      if (!token.customerRef) {
        throw new PortError(
          "payments.not_found",
          "This Razorpay token names no customer, so it cannot be cancelled here."
        );
      }
      const path = `/v1/customers/${encodeURIComponent(token.customerRef)}/tokens/${encodeURIComponent(token.tokenRef)}`;
      try {
        await (token.kind === "upi_autopay"
          ? call("PUT", `${path}/cancel`, z.unknown(), ctl)
          : call("DELETE", path, z.unknown(), ctl));
      } catch (cause) {
        if (
          cause instanceof PortError &&
          cause.code === "payments.refused" &&
          cause.message.includes("invalid_mandate_state")
        ) {
          return;
        }
        throw cause;
      }
    },

    async status(providerPaymentId, ctl) {
      return chargeOf(
        await call(
          "GET",
          `/v1/payments/${encodeURIComponent(providerPaymentId)}`,
          paymentSchema,
          ctl
        )
      );
    },

    async refund(request, ctl) {
      const receipt = request.idempotencyKey.slice(0, receiptLength);
      const path = `/v1/payments/${encodeURIComponent(request.providerPaymentId)}/refunds`;
      const earlier = (
        await call("GET", path, listOf(refundSchema), ctl)
      ).items.find((refund) => refund.receipt === receipt);
      const refund =
        earlier ??
        (await call(
          "POST",
          `/v1/payments/${encodeURIComponent(request.providerPaymentId)}/refund`,
          refundSchema,
          ctl,
          {
            amount: request.amount.amountMinor,
            speed: "normal",
            receipt,
            notes: { idempotency: request.idempotencyKey },
          }
        ));
      return {
        status:
          refund.status === "processed"
            ? "succeeded"
            : refund.status === "pending"
              ? "pending"
              : "failed",
        providerRefundId: refund.id,
        amount: { amountMinor: refund.amount, currency: refund.currency },
      };
    },
  };
}
