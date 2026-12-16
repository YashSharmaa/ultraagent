/**
 * Cashfree Payments, for payments under a mandate in India (round 2, PY; decisions PM7, PM8, PM11).
 * A mandate is a Cashfree subscription on an on-demand plan capped at the mandate's own limit; the
 * person authorises it through a UPI AutoPay link (no card number ever crosses this adapter: card
 * authorisation would need one in the request body, so it is not offered). A payment is a CHARGE on
 * that subscription, scheduled for after RBI's pre-debit notice.
 *
 * Idempotency: our key goes in Cashfree's `x-idempotency-key` (as a UUID, the format it asks for),
 * and the charge's own `payment_id` is derived from the key, so a retry finds the same payment by id.
 *
 * The sandbox host until the live switch is on, whatever key is set.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
} from "@core/ports/mandate-payments";

const sandbox = "https://sandbox.cashfree.com/pg";
const production = "https://api.cashfree.com/pg";
const apiVersion = "2025-01-01";
const callLimitMs = 15_000;
/** A subscription in one of these runs no charge (Cashfree's subscription statuses). */
const endedStatuses: ReadonlySet<string> = new Set([
  "CANCELLED",
  "CUSTOMER_CANCELLED",
  "COMPLETED",
  "EXPIRED",
]);
const dayMs = 24 * 60 * 60 * 1000;

/**
 * Cashfree asks for a UUID: 128 bits of the sha256 of the whole key, in that shape. Hashing the
 * whole key matters: a setup's two calls share a prefix, and must not share an idempotency key.
 */
function uuidOf(key: string) {
  const hex = createHash("sha256").update(key).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Our own payment id for a key: Cashfree's ids are ours to choose, so the key finds it again. */
const paymentIdOf = (key: string) => `pm${key.slice(0, 38)}`;
const major = (minor: number) => Math.round(minor) / 100;

const paymentSchema = z.looseObject({
  cf_payment_id: z.union([z.string(), z.number()]).optional(),
  payment_id: z.string(),
  subscription_id: z.string(),
  payment_amount: z.number().optional(),
  payment_status: z.string(),
  payment_initiated_date: z.string().nullish(),
  payment_schedule_date: z.string().nullish(),
  failure_details: z
    .looseObject({ failure_reason: z.string().nullish() })
    .nullish(),
  data: z.looseObject({ url: z.string().nullish() }).nullish(),
});

const subscriptionSchema = z.looseObject({
  subscription_id: z.string(),
  cf_subscription_id: z.union([z.string(), z.number()]).optional(),
  subscription_session_id: z.string().nullish(),
  subscription_status: z.string(),
});

const refundSchema = z.looseObject({
  refund_id: z.string(),
  refund_amount: z.number(),
  refund_status: z.string(),
  cf_refund_id: z.union([z.string(), z.number()]).optional(),
});

function chargeOf(payment: z.infer<typeof paymentSchema>): ChargeResult {
  const state = payment.payment_status.toUpperCase();
  const status: ChargeResult["status"] =
    state === "SUCCESS"
      ? "succeeded"
      : state === "FAILED" || state === "CANCELLED" || state === "DECLINED"
        ? "failed"
        : state === "PENDING"
          ? "pending"
          : "scheduled";
  return {
    status,
    providerPaymentId: `${payment.subscription_id}/${payment.payment_id}`,
    debitOn: payment.payment_schedule_date ?? undefined,
    actionUrl: payment.data?.url ?? undefined,
    failureCode:
      status === "failed"
        ? (payment.failure_details?.failure_reason ?? state)
        : undefined,
  };
}

async function must<T>(value: Promise<T | undefined>) {
  const got = await value;
  if (got === undefined)
    throw new PortError("payments.not_found", "Cashfree has no such record.");
  return got;
}

export function createCashfreeMandatePort(
  deps: AdapterDeps
): MandatePaymentsPort {
  const live = deps.env.PAY_MANDATES_CASHFREE_LIVE === "on";
  const base = live ? production : sandbox;

  async function call<T extends z.ZodType>(
    method: "GET" | "POST",
    path: string,
    schema: T,
    ctl: Ctl,
    options: { readonly json?: object; readonly idempotencyKey?: string } = {}
  ): Promise<z.infer<T> | undefined> {
    const headers = new Headers({
      accept: "application/json",
      "x-api-version": apiVersion,
      "x-client-id": deps.env.CASHFREE_CLIENT_ID ?? "",
      "x-client-secret": deps.env.CASHFREE_CLIENT_SECRET ?? "",
    });
    if (options.json !== undefined)
      headers.set("content-type", "application/json");
    if (options.idempotencyKey)
      headers.set("x-idempotency-key", uuidOf(options.idempotencyKey));
    const response = await deps
      .fetch(`${base}${path}`, {
        method,
        headers,
        body:
          options.json === undefined ? undefined : JSON.stringify(options.json),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "payments.unreachable",
          "Cashfree did not answer.",
          {
            cause,
            retryable: true,
          }
        );
      });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 404 && method === "GET") return undefined;
    if (response.status === 401 || response.status === 403) {
      throw new PortError("payments.unauthorized", "Cashfree refused the key.");
    }
    // 422 is Cashfree's idempotency conflict: the first request is still being worked on.
    if (
      response.status === 422 ||
      response.status === 429 ||
      response.status >= 500
    ) {
      throw new PortError(
        "payments.status",
        `Cashfree answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    if (!response.ok) {
      throw new PortError(
        "payments.refused",
        `Cashfree refused it (${String(response.status)}).`
      );
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new PortError(
        "payments.unreadable",
        "Cashfree's answer did not parse.",
        {
          retryable: true,
        }
      );
    }
    return parsed.data;
  }

  return {
    provider: "cashfree",
    currencies: ["INR"],
    // Cashfree's split settlements apply to orders, not to subscription charges.
    partnerPayouts: false,

    async startSetup(request, ctl) {
      const payer = request.payer;
      if (!payer?.name || !payer.email || !payer.phone) {
        throw new PortError(
          "payments.payer_missing",
          "Cashfree registers a subscription with the payer's name, email and phone."
        );
      }
      const subscriptionId = `sub${request.setupId.slice(0, 37)}`;
      const subscription = await must(
        call("POST", "/subscriptions", subscriptionSchema, ctl, {
          json: {
            subscription_id: subscriptionId,
            customer_details: {
              customer_name: payer.name,
              customer_email: payer.email,
              customer_phone: payer.phone,
            },
            plan_details: {
              plan_name: request.description.slice(0, 60),
              plan_type: "ON_DEMAND",
              plan_currency: request.maxAmount.currency,
              plan_max_amount: major(request.maxAmount.amountMinor),
            },
            authorization_details: {
              authorization_amount: 1,
              authorization_amount_refund: true,
              payment_methods: ["upi"],
            },
            subscription_meta: { return_url: request.returnUrl },
            subscription_expiry_time: request.expiresAt,
          },
          idempotencyKey: `${request.setupId}:subscription`,
        })
      );
      const auth = await must(
        call("POST", "/subscriptions/pay", paymentSchema, ctl, {
          json: {
            subscription_id: subscriptionId,
            subscription_session_id: subscription.subscription_session_id,
            payment_id: `au${request.setupId.slice(0, 38)}`,
            payment_type: "AUTH",
            payment_method: { upi: { channel: "link" } },
          },
          idempotencyKey: `${request.setupId}:auth`,
        })
      );
      if (!auth.data?.url) {
        throw new PortError(
          "payments.unreadable",
          "Cashfree gave no authorisation link."
        );
      }
      return { url: auth.data.url, setupRef: subscriptionId };
    },

    async finishSetup(setupRef, ctl) {
      const subscription = await call(
        "GET",
        `/subscriptions/${encodeURIComponent(setupRef)}`,
        subscriptionSchema,
        ctl
      );
      if (!subscription) return { state: "failed", reason: "not_found" };
      const status = subscription.subscription_status.toUpperCase();
      if (status === "ACTIVE") {
        return {
          state: "ready",
          token: {
            provider: "cashfree",
            tokenRef: subscription.subscription_id,
            display: "UPI AutoPay",
            kind: "upi_autopay",
            instant: false,
          },
        };
      }
      if (status === "INITIALIZED" || status === "BANK_APPROVAL_PENDING")
        return { state: "pending" };
      return { state: "failed", reason: status.toLowerCase() };
    },

    async charge(request, ctl) {
      if (request.destination.kind === "partner") {
        throw new PortError(
          "payments.partner_unsupported",
          "Cashfree subscription charges go to the operator only."
        );
      }
      // RBI: the payer's bank notifies them at least 24 hours before the debit.
      const debitOn = new Date(deps.now() + dayMs).toISOString().slice(0, 10);
      const made = await must(
        call("POST", "/subscriptions/pay", paymentSchema, ctl, {
          json: {
            subscription_id: request.token.tokenRef,
            payment_id: paymentIdOf(request.idempotencyKey),
            payment_type: "CHARGE",
            payment_amount: major(request.amount.amountMinor),
            payment_schedule_date: debitOn,
            payment_remarks: request.description.slice(0, 100),
          },
          idempotencyKey: request.idempotencyKey,
        })
      );
      return {
        ...chargeOf(made),
        debitOn: made.payment_schedule_date ?? debitOn,
      };
    },

    async findByKey({ idempotencyKey, token }, ctl) {
      if (!token) return undefined;
      const found = await call(
        "GET",
        `/subscriptions/${encodeURIComponent(token.tokenRef)}/payments/${encodeURIComponent(paymentIdOf(idempotencyKey))}`,
        paymentSchema,
        ctl
      );
      return found ? chargeOf(found) : undefined;
    },

    // "Manage Subscription" with the CANCEL action: a cancelled subscription runs no scheduled
    // CHARGE. One already ended there (refused again) counts as stopped once its status says so.
    async cancelMandate(token, ctl) {
      const path = `/subscriptions/${encodeURIComponent(token.tokenRef)}`;
      try {
        await call("POST", `${path}/manage`, z.unknown(), ctl, {
          json: { subscription_id: token.tokenRef, action: "CANCEL" },
        });
      } catch (cause) {
        if (!(cause instanceof PortError) || cause.code !== "payments.refused")
          throw cause;
        const now = await call("GET", path, subscriptionSchema, ctl);
        const status = now?.subscription_status.toUpperCase() ?? "";
        if (!endedStatuses.has(status)) throw cause;
      }
    },

    async status(providerPaymentId, ctl) {
      const [subscriptionId = "", paymentId = ""] =
        providerPaymentId.split("/");
      return chargeOf(
        await must(
          call(
            "GET",
            `/subscriptions/${encodeURIComponent(subscriptionId)}/payments/${encodeURIComponent(paymentId)}`,
            paymentSchema,
            ctl
          )
        )
      );
    },

    async refund(request, ctl) {
      const [subscriptionId = "", paymentId = ""] =
        request.providerPaymentId.split("/");
      const refundId = `rf${request.idempotencyKey.slice(0, 38)}`;
      const earlier = await call(
        "GET",
        `/subscriptions/${encodeURIComponent(subscriptionId)}/refunds/${encodeURIComponent(refundId)}`,
        refundSchema,
        ctl
      );
      const refund =
        earlier ??
        (await must(
          call(
            "POST",
            `/subscriptions/${encodeURIComponent(subscriptionId)}/refunds`,
            refundSchema,
            ctl,
            {
              json: {
                payment_id: paymentId,
                refund_id: refundId,
                refund_amount: major(request.amount.amountMinor),
                refund_note: request.reason?.slice(0, 100),
                refund_speed: "STANDARD",
              },
              idempotencyKey: request.idempotencyKey,
            }
          )
        ));
      const state = refund.refund_status.toUpperCase();
      return {
        status:
          state === "SUCCESS"
            ? "succeeded"
            : state === "PENDING"
              ? "pending"
              : "failed",
        providerRefundId: refund.refund_id,
        amount: {
          amountMinor: Math.round(refund.refund_amount * 100),
          currency: "INR",
        },
      };
    },
  };
}
