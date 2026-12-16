/**
 * UPI Reserve Pay through Cashfree, behind the mandate payments port (decision PY2-7): NPCI's
 * single-block-multiple-debit (SBMD) mandate. The person blocks an amount once in their own UPI
 * app, for us, and each payment under the mandate is debited from that block with no PIN and no
 * pre-debit wait, until the block is used up or expires. The block stays in their account, so it
 * is not credit and not a wallet. Sandbox until the live switch. India only, in rupees.
 *
 * The block is the mandate's whole budget when the desk passes one (`budget`, integration request
 * PZ-3), and otherwise its per-payment maximum.
 *
 * What we keep is our own `subscription_id` and "UPI Reserve Pay (Cashfree)". Cashfree's mandate
 * form needs the payer's phone, which goes to Cashfree only and only when the person gave it.
 *
 * Idempotency: every create carries our key in Cashfree's `x-idempotency-key` header, and our key
 * makes the debit's `payment_id` and the refund's `refund_id`, so `findByKey` and `refund` read
 * those back before anything is sent again.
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
  test: "https://sandbox.cashfree.com/pg",
  live: "https://api.cashfree.com/pg",
} as const;
const apiVersion = "2025-01-01";
const callLimitMs = 20_000;

const subscriptionSchema = z.looseObject({
  subscription_id: z.string(),
  subscription_status: z.string(),
});
const authSchema = z.looseObject({
  payment_id: z.string().optional(),
  data: z
    .looseObject({
      url: z.string().nullable().optional(),
      payload: z
        .looseObject({ default: z.string().optional() })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});
const paymentSchema = z.looseObject({
  payment_id: z.string(),
  cf_payment_id: z.union([z.string(), z.number()]).optional(),
  payment_status: z.string(),
  failure_details: z
    .looseObject({ failure_reason: z.string().nullable().optional() })
    .nullable()
    .optional(),
});
const refundSchema = z.looseObject({
  refund_id: z.string(),
  refund_status: z.string().optional(),
  status: z.string().optional(),
});

/**
 * A 2xx about a charge whose body could not be read: the money may have moved, so this is
 * retryable and the desk looks it up by its key rather than calling it failed (finding 20).
 */
function unreadableCharge(what: string): never {
  throw new PortError(
    "payments.unreadable",
    `Cashfree's answer to ${what} could not be read.`,
    { retryable: true }
  );
}

function refused(what: string, status: number): never {
  throw new PortError(
    "payments.provider_refused",
    `Cashfree refused ${what} (${String(status)}).`
  );
}

function refundStatusOf(status: string) {
  if (status === "SUCCESS") return "succeeded";
  return status === "FAILED" || status === "CANCELLED" ? "failed" : "pending";
}

function rupees(paise: number) {
  return Math.round(paise) / 100;
}

const paymentIdFor = (key: string) => `C${key.slice(0, 39)}`;
const refundIdFor = (key: string) => `R${key.slice(0, 39)}`;

function statusOf(status: string): ChargeResult["status"] {
  if (status === "SUCCESS") return "succeeded";
  if (status === "FAILED" || status === "CANCELLED") return "failed";
  return "pending";
}

function splitPayment(providerPaymentId: string) {
  const [subscriptionId = "", paymentId = ""] = providerPaymentId.split("|");
  if (!subscriptionId || !paymentId) {
    throw new PortError(
      "payments.bad_reference",
      "That payment reference is not one of ours."
    );
  }
  return { subscriptionId, paymentId };
}

export function createCashfreeReservePayPort(
  deps: AdapterDeps
): MandatePaymentsPort {
  // Test hosts and test keys only, until the founders turn this on (decision PY2-11).
  const live = deps.env.PAY_MANDATES_CASHFREE_RESERVE_LIVE === "on";
  const base = live ? hosts.live : hosts.test;

  const call = async (
    method: "GET" | "POST",
    path: string,
    ctl: Ctl,
    body?: JsonObject,
    idempotencyKey?: string
  ) => {
    const id = deps.env.CASHFREE_CLIENT_ID;
    const secret = deps.env.CASHFREE_CLIENT_SECRET;
    if (!id || !secret)
      throw new PortError(
        "payments.not_configured",
        "Cashfree has no keys here."
      );
    const headers = new Headers({
      "x-client-id": id,
      "x-client-secret": secret,
      "x-api-version": apiVersion,
      accept: "application/json",
    });
    if (body) headers.set("content-type", "application/json");
    if (idempotencyKey) headers.set("x-idempotency-key", idempotencyKey);
    const response = await deps
      .fetch(`${base}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "payments.unreachable",
          "Cashfree did not answer.",
          {
            retryable: true,
            cause,
          }
        );
      });
    if (response.status >= 500) {
      throw new PortError(
        "payments.provider_down",
        `Cashfree answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    const json: unknown = await response.json().catch(() => undefined);
    return { status: response.status, json };
  };

  const readPayment = async (
    subscriptionId: string,
    paymentId: string,
    ctl: Ctl
  ) => {
    const answer = await call(
      "GET",
      `/subscriptions/${encodeURIComponent(subscriptionId)}/payments/${encodeURIComponent(paymentId)}`,
      ctl
    );
    if (answer.status === 404) return undefined;
    const read = paymentSchema.safeParse(answer.json);
    if (answer.status !== 200 || !read.success)
      return refused("the payment status", answer.status);
    const result: ChargeResult = {
      status: statusOf(read.data.payment_status),
      providerPaymentId: `${subscriptionId}|${paymentId}`,
      failureCode:
        read.data.payment_status === "FAILED"
          ? (read.data.failure_details?.failure_reason ?? "failed")
          : undefined,
    };
    return result;
  };

  return {
    provider: "cashfree-reserve-pay",
    currencies: ["INR"],
    partnerPayouts: false,

    async startSetup(request, ctl) {
      if (request.maxAmount.currency !== "INR") {
        throw new PortError(
          "payments.currency",
          "UPI Reserve Pay is in rupees only."
        );
      }
      const phone = request.payer?.phone;
      if (!phone) {
        throw new PortError(
          "payments.payer_needed",
          "Cashfree's mandate form needs their phone number."
        );
      }
      const block = request.budget ?? request.maxAmount;
      const subscriptionId = `S${request.setupId.slice(0, 39)}`;
      const customer: JsonObject = { customer_phone: phone };
      if (request.payer.email) customer.customer_email = request.payer.email;
      const created = await call(
        "POST",
        "/subscriptions",
        ctl,
        {
          subscription_id: subscriptionId,
          customer_details: customer,
          plan_details: {
            plan_name: `reserve-${request.setupId.slice(0, 16)}`,
            plan_type: "ON_DEMAND",
            plan_currency: "INR",
            plan_max_amount: rupees(block.amountMinor),
          },
          authorization_details: {
            authorization_amount: 0,
            authorization_amount_refund: true,
            payment_methods: ["upi"],
          },
          subscription_meta: {
            return_url: request.returnUrl,
            category: "SBMD",
          },
          subscription_expiry_time: request.expiresAt,
          subscription_note: request.description.slice(0, 200),
        },
        `setup-${request.setupId}`
      );
      const made = subscriptionSchema.safeParse(created.json);
      if (created.status !== 200 || !made.success)
        return refused("the reserve", created.status);
      const auth = await call(
        "POST",
        "/subscriptions/pay",
        ctl,
        {
          subscription_id: subscriptionId,
          payment_id: `A${request.setupId.slice(0, 39)}`,
          payment_type: "AUTH",
          payment_method: { upi: { channel: "link" } },
        },
        `auth-${request.setupId}`
      );
      const read = authSchema.safeParse(auth.json);
      const link = read.success
        ? (read.data.data?.url ?? read.data.data?.payload?.default)
        : undefined;
      if (auth.status !== 200 || !link)
        return refused("the block request", auth.status);
      // A chat button carries only https: our page hands their phone the UPI app's link (PZ-6).
      const page = new URL(
        "/pay/setup/cashfree-reserve-pay",
        request.returnUrl
      );
      page.searchParams.set("link", link);
      page.searchParams.set("back", request.returnUrl);
      return { url: page.toString(), setupRef: subscriptionId };
    },

    async finishSetup(setupRef, ctl) {
      const answer = await call(
        "GET",
        `/subscriptions/${encodeURIComponent(setupRef)}`,
        ctl
      );
      const read = subscriptionSchema.safeParse(answer.json);
      if (answer.status !== 200 || !read.success)
        return refused("the reserve status", answer.status);
      const status = read.data.subscription_status;
      if (status === "ACTIVE") {
        return {
          state: "ready",
          token: {
            provider: "cashfree-reserve-pay",
            tokenRef: setupRef,
            display: "UPI Reserve Pay (Cashfree)",
            // The money is already blocked, so each debit is immediate and needs no pre-debit wait.
            kind: "upi_reserve",
            instant: true,
          },
        };
      }
      if (status === "INITIALISED" || status === "BANK_APPROVAL_PENDING")
        return { state: "pending" };
      return { state: "failed", reason: status.toLowerCase() };
    },

    async charge(request, ctl) {
      if (request.destination.kind !== "platform") {
        throw new PortError(
          "payments.partner_unsupported",
          "Cashfree here pays only our own account."
        );
      }
      const subscriptionId = request.token.tokenRef;
      const paymentId = paymentIdFor(request.idempotencyKey);
      const answer = await call(
        "POST",
        "/subscriptions/pay",
        ctl,
        {
          subscription_id: subscriptionId,
          payment_id: paymentId,
          payment_amount: rupees(request.amount.amountMinor),
          payment_type: "CHARGE",
          payment_remarks: request.description.slice(0, 100),
        },
        request.idempotencyKey
      );
      if (answer.status >= 400 && answer.status < 500) {
        // A definite no: more than is left of the block, or the block has ended.
        return {
          status: "failed",
          providerPaymentId: `${subscriptionId}|${paymentId}`,
          failureCode: `http_${String(answer.status)}`,
        };
      }
      const read = paymentSchema.safeParse(answer.json);
      if (!read.success) {
        if (answer.status >= 200 && answer.status < 300)
          return unreadableCharge("the debit");
        return refused("the debit", answer.status);
      }
      return {
        status: statusOf(read.data.payment_status),
        providerPaymentId: `${subscriptionId}|${paymentId}`,
      };
    },

    async findByKey(lookup, ctl) {
      if (!lookup.token) return undefined;
      return readPayment(
        lookup.token.tokenRef,
        paymentIdFor(lookup.idempotencyKey),
        ctl
      );
    },

    // Each debit from the block is made when we ask, with no pre-debit wait: nothing waits at
    // Cashfree to run without a call from us (cold audit 116). The block itself stays in their
    // account until it expires, which is a known issue.
    async cancelMandate() {
      // Nothing to stop at the processor.
    },

    async status(providerPaymentId, ctl) {
      const { subscriptionId, paymentId } = splitPayment(providerPaymentId);
      return (
        (await readPayment(subscriptionId, paymentId, ctl)) ??
        refused("the payment status", 404)
      );
    },

    async refund(request, ctl) {
      const { subscriptionId, paymentId } = splitPayment(
        request.providerPaymentId
      );
      const refundId = refundIdFor(request.idempotencyKey);
      const path = `/subscriptions/${encodeURIComponent(subscriptionId)}/refunds`;
      const earlier = await call(
        "GET",
        `${path}/${encodeURIComponent(refundId)}`,
        ctl
      );
      const seen =
        earlier.status === 200
          ? refundSchema.safeParse(earlier.json)
          : undefined;
      const read = seen?.success
        ? seen.data
        : await (async () => {
            const refund: JsonObject = {
              payment_id: paymentId,
              refund_id: refundId,
              refund_amount: rupees(request.amount.amountMinor),
            };
            if (request.reason)
              refund.refund_note = request.reason.slice(0, 100);
            const answer = await call(
              "POST",
              path,
              ctl,
              refund,
              request.idempotencyKey
            );
            const parsed = refundSchema.safeParse(answer.json);
            if (answer.status !== 200 || !parsed.success)
              return refused("the refund", answer.status);
            return parsed.data;
          })();
      return {
        status: refundStatusOf(read.refund_status ?? read.status ?? "PENDING"),
        providerRefundId: read.refund_id,
        amount: request.amount,
      };
    },
  };
}
