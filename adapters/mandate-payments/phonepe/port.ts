/**
 * PhonePe Payment Gateway's UPI AutoPay, behind the mandate payments port (decision PY2-5): the
 * person approves a UPI AutoPay mandate in their own UPI app through PhonePe's Standard Checkout,
 * with the mandate's per-payment maximum, and each payment under it is a redemption: PhonePe sends
 * the RBI pre-debit notice, then debits at least 24 hours later. UAT (`pg-sandbox`) until the live
 * switch is on. India only, in rupees.
 *
 * What we keep is our own `merchantSubscriptionId` and "UPI AutoPay (PhonePe)". Their UPI id and
 * bank are chosen in their UPI app and never reach us.
 *
 * Idempotency: our key, cut to PhonePe's 63 characters, is the redemption's `merchantOrderId`, so
 * `findByKey` reads that order's status before anything is sent again, and a refund's
 * `merchantRefundId` is read the same way before a refund is asked for.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
} from "@core/ports/mandate-payments";

const hosts = {
  test: {
    api: "https://api-preprod.phonepe.com/apis/pg-sandbox",
    token: "https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token",
  },
  live: {
    api: "https://api.phonepe.com/apis/pg",
    token: "https://api.phonepe.com/apis/identity-manager/v1/oauth/token",
  },
} as const;
const callLimitMs = 20_000;
/** PhonePe's AutoPay maximum per debit for this flow: ₹15,000, in paise (its setup docs). */
const autopayMaxPaise = 1_500_000;
const dayMs = 86_400_000;
/** A subscription in one of these makes no debit (PhonePe's subscription states). */
const endedStates: ReadonlySet<string> = new Set([
  "CANCELLED",
  "REVOKED",
  "EXPIRED",
  "COMPLETED",
  "FAILED",
]);

const tokenSchema = z.looseObject({
  access_token: z.string(),
  expires_at: z.number().optional(),
});
const payAnswerSchema = z.looseObject({
  orderId: z.string(),
  state: z.string(),
  redirectUrl: z.string(),
});
const subscriptionSchema = z.looseObject({ state: z.string() });
const orderSchema = z.looseObject({
  orderId: z.string().optional(),
  merchantOrderId: z.string().optional(),
  state: z.string(),
  paymentFlow: z.looseObject({ validAfter: z.number().optional() }).optional(),
  paymentDetails: z
    .array(z.looseObject({ transactionId: z.string().optional() }))
    .optional(),
});
const notifySchema = z.looseObject({ orderId: z.string(), state: z.string() });
const refundSchema = z.looseObject({
  refundId: z.string().optional(),
  state: z.string(),
});

const frequencies: ReadonlyMap<string, string> = new Map([
  ["DAILY", "DAILY"],
  ["WEEKLY", "WEEKLY"],
  ["BIWEEKLY", "FORTNIGHTLY"],
  ["MONTHLY", "MONTHLY"],
  ["QUARTERLY", "QUARTERLY"],
  ["ANNUALLY", "YEARLY"],
]);

/**
 * A 2xx about a charge whose body could not be read: the money may have moved, so this is
 * retryable and the desk looks it up by its key rather than calling it failed (finding 20).
 */
function unreadableCharge(what: string): never {
  throw new PortError(
    "payments.unreadable",
    `PhonePe's answer to ${what} could not be read.`,
    { retryable: true }
  );
}

function refused(what: string, status: number): never {
  throw new PortError(
    "payments.provider_refused",
    `PhonePe refused ${what} (${String(status)}).`
  );
}

function resultOf(
  order: z.infer<typeof orderSchema>,
  id: string
): ChargeResult {
  if (order.state === "COMPLETED")
    return { status: "succeeded", providerPaymentId: id };
  if (order.state === "FAILED")
    return { status: "failed", providerPaymentId: id, failureCode: "failed" };
  const validAfter = order.paymentFlow?.validAfter;
  return {
    status: "scheduled",
    providerPaymentId: id,
    debitOn: validAfter ? new Date(validAfter).toISOString() : undefined,
  };
}

/** PhonePe ids: letters, digits, `_` and `-`, 63 at most. */
const orderIdFor = (key: string) => `P${key.slice(0, 62)}`;
const refundIdFor = (key: string) => `R${key.slice(0, 62)}`;

export function createPhonepePort(deps: AdapterDeps): MandatePaymentsPort {
  // Test hosts and test keys only, until the founders turn this on (decision PY2-11).
  const live = deps.env.PAY_MANDATES_PHONEPE_LIVE === "on";
  const host = live ? hosts.live : hosts.test;
  // The access token, on this instance only, until shortly before PhonePe says it expires.
  let cached: { token: string; until: number } | undefined;

  const send = (url: string, init: RequestInit, ctl: Ctl) =>
    deps
      .fetch(url, {
        ...init,
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payments.unreachable", "PhonePe did not answer.", {
          retryable: true,
          cause,
        });
      });

  const accessToken = async (ctl: Ctl) => {
    if (cached && cached.until > deps.now()) return cached.token;
    const id = deps.env.PHONEPE_CLIENT_ID;
    const secret = deps.env.PHONEPE_CLIENT_SECRET;
    const version = deps.env.PHONEPE_CLIENT_VERSION;
    if (!id || !secret || !version) {
      throw new PortError(
        "payments.not_configured",
        "PhonePe has no keys here."
      );
    }
    const response = await send(
      host.token,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          client_id: id,
          client_version: version,
          client_secret: secret,
          grant_type: "client_credentials",
        }).toString(),
      },
      ctl
    );
    const read = tokenSchema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!response.ok || !read.success) {
      throw new PortError(
        "payments.not_configured",
        "PhonePe did not give a token.",
        {
          retryable: response.status >= 500,
        }
      );
    }
    const until = read.data.expires_at
      ? read.data.expires_at * 1000 - 60_000
      : deps.now() + 600_000;
    cached = { token: read.data.access_token, until };
    return cached.token;
  };

  const call = async (
    method: "GET" | "POST",
    path: string,
    ctl: Ctl,
    body?: JsonObject
  ) => {
    const token = await accessToken(ctl);
    const headers = new Headers({
      authorization: `O-Bearer ${token}`,
      accept: "application/json",
    });
    if (body) headers.set("content-type", "application/json");
    const response = await send(
      `${host.api}${path}`,
      {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      },
      ctl
    );
    if (response.status === 401) cached = undefined;
    if (response.status >= 500) {
      throw new PortError(
        "payments.provider_down",
        `PhonePe answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    const json: unknown = await response.json().catch(() => undefined);
    return { status: response.status, json };
  };

  const readOrder = async (merchantOrderId: string, ctl: Ctl) => {
    const answer = await call(
      "GET",
      `/subscriptions/v2/order/${encodeURIComponent(merchantOrderId)}/status?details=true`,
      ctl
    );
    if (answer.status === 404) return undefined;
    const read = orderSchema.safeParse(answer.json);
    if (answer.status !== 200 || !read.success)
      return refused("the order status", answer.status);
    return resultOf(read.data, merchantOrderId);
  };

  return {
    provider: "phonepe",
    currencies: ["INR"],
    partnerPayouts: false,

    async startSetup(request, ctl) {
      if (request.maxAmount.currency !== "INR") {
        throw new PortError(
          "payments.currency",
          "UPI AutoPay is in rupees only."
        );
      }
      const merchantSubscriptionId = `M${request.setupId.slice(0, 62)}`;
      const answer = await call("POST", "/checkout/v2/pay", ctl, {
        merchantOrderId: `S${request.setupId.slice(0, 62)}`,
        // Penny drop: PhonePe checks the account with ₹2, not a payment for anything.
        amount: 200,
        expireAfter: 1200,
        paymentFlow: {
          type: "SUBSCRIPTION_CHECKOUT_SETUP",
          merchantUrls: { redirectUrl: request.returnUrl },
          subscriptionDetails: {
            subscriptionType: "RECURRING",
            merchantSubscriptionId,
            authWorkflowType: "PENNY_DROP",
            amountType: "VARIABLE",
            maxAmount: Math.min(request.maxAmount.amountMinor, autopayMaxPaise),
            frequency: frequencies.get(request.frequency ?? "") ?? "ON_DEMAND",
            expireAt: Date.parse(request.expiresAt),
          },
        },
      });
      const read = payAnswerSchema.safeParse(answer.json);
      if (answer.status !== 200 || !read.success)
        return refused("the mandate setup", answer.status);
      return { url: read.data.redirectUrl, setupRef: merchantSubscriptionId };
    },

    async finishSetup(setupRef, ctl) {
      const answer = await call(
        "GET",
        `/subscriptions/v2/${encodeURIComponent(setupRef)}/status?details=false`,
        ctl
      );
      const read = subscriptionSchema.safeParse(answer.json);
      if (answer.status !== 200 || !read.success)
        return refused("the mandate status", answer.status);
      if (read.data.state === "ACTIVE") {
        return {
          state: "ready",
          token: {
            provider: "phonepe",
            tokenRef: setupRef,
            display: "UPI AutoPay (PhonePe)",
            kind: "upi_autopay",
            // RBI: a pre-debit notice at least 24 hours before each debit.
            instant: false,
          },
        };
      }
      if (
        ["PENDING", "CREATED", "ACTIVATION_IN_PROGRESS"].includes(
          read.data.state
        )
      ) {
        return { state: "pending" };
      }
      return { state: "failed", reason: read.data.state.toLowerCase() };
    },

    async charge(request, ctl) {
      if (request.destination.kind !== "platform") {
        throw new PortError(
          "payments.partner_unsupported",
          "PhonePe here pays only our own account."
        );
      }
      const merchantOrderId = orderIdFor(request.idempotencyKey);
      const answer = await call("POST", "/subscriptions/v2/notify", ctl, {
        merchantOrderId,
        amount: request.amount.amountMinor,
        expireAt: deps.now() + 2 * dayMs,
        paymentFlow: {
          type: "SUBSCRIPTION_REDEMPTION",
          merchantSubscriptionId: request.token.tokenRef,
          redemptionRetryStrategy: "STANDARD",
          autoDebit: true,
        },
      });
      if (answer.status >= 400 && answer.status < 500) {
        // A definite no, such as an amount over the mandate's maximum. Nothing will be debited.
        return {
          status: "failed",
          providerPaymentId: merchantOrderId,
          failureCode: `http_${String(answer.status)}`,
        };
      }
      const read = notifySchema.safeParse(answer.json);
      if (!read.success) return unreadableCharge("the debit notice");
      return {
        status: "scheduled",
        providerPaymentId: merchantOrderId,
        debitOn: new Date(deps.now() + dayMs).toISOString(),
      };
    },

    async findByKey(lookup, ctl) {
      return readOrder(orderIdFor(lookup.idempotencyKey), ctl);
    },

    // Cancel Subscription (204): PhonePe then makes no more debits under it, a notified one
    // included. One no longer active there counts as stopped once its status says so.
    async cancelMandate(token, ctl) {
      const id = encodeURIComponent(token.tokenRef);
      const answer = await call("POST", `/subscriptions/v2/${id}/cancel`, ctl);
      if (answer.status >= 200 && answer.status < 300) return;
      const now = await call(
        "GET",
        `/subscriptions/v2/${id}/status?details=false`,
        ctl
      );
      const read = subscriptionSchema.safeParse(now.json);
      if (
        now.status === 200 &&
        read.success &&
        endedStates.has(read.data.state)
      )
        return;
      refused("the cancel", answer.status);
    },

    async status(providerPaymentId, ctl) {
      const found = await readOrder(providerPaymentId, ctl);
      if (!found) return refused("the order status", 404);
      return found;
    },

    async refund(request, ctl) {
      const merchantRefundId = refundIdFor(request.idempotencyKey);
      // Asked before refunding, so a retry after a lost answer finds the first refund.
      const earlier = await call(
        "GET",
        `/payments/v2/refund/${encodeURIComponent(merchantRefundId)}/status`,
        ctl
      );
      const seen =
        earlier.status === 200
          ? refundSchema.safeParse(earlier.json)
          : undefined;
      const read = seen?.success
        ? seen
        : await (async () => {
            const answer = await call("POST", "/payments/v2/refund", ctl, {
              merchantRefundId,
              originalMerchantOrderId: request.providerPaymentId,
              amount: request.amount.amountMinor,
            });
            const parsed = refundSchema.safeParse(answer.json);
            if (answer.status !== 200 || !parsed.success)
              return refused("the refund", answer.status);
            return parsed;
          })();
      const state = read.data.state;
      return {
        status:
          state === "COMPLETED"
            ? "succeeded"
            : state === "FAILED"
              ? "failed"
              : "pending",
        providerRefundId: read.data.refundId ?? merchantRefundId,
        amount: request.amount,
      };
    },
  };
}
