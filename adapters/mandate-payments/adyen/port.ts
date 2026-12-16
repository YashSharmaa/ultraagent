/**
 * Adyen, behind the mandate payments port (decision PY2-3): a card, an Apple Pay or Google Pay
 * wallet, or an Australian PayTo agreement, saved on Adyen's own Hosted Checkout page and charged
 * with the Checkout API's stored payment method. The test host until the live switch is on.
 *
 * What we keep is Adyen's `storedPaymentMethodId`, the shopper reference we made for this one
 * setup, and "Apple Pay, Visa ending 4242". Apple Pay and Google Pay are not a separate rail here:
 * the wallet hands Adyen a network token on Adyen's page, and Adyen stores it as a method like any
 * card (the processor-token route the founders asked for).
 *
 * Idempotency: every create carries our key in Adyen's `Idempotency-Key` header, which Adyen keeps
 * for at least 7 days and answers with the first result. Adyen has no lookup by that key, so
 * `findByKey` answers nothing and the retried call with the same key is the lookup.
 *
 * Settling: a card answers at once (`Authorised`). A PayTo debit and every refund settle later,
 * by Adyen's webhook only (there is no payment read in the Checkout API), so `status` cannot answer
 * and `readNotification` checks a webhook's HMAC and says what it reports (integration request
 * PZ-5 wires it to the desk).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
  PaymentToken,
} from "@core/ports/mandate-payments";

const apiVersion = "v71";
const testBase = `https://checkout-test.adyen.com/${apiVersion}`;
const callLimitMs = 20_000;

const sessionSchema = z.looseObject({ id: z.string(), url: z.string() });
const storedSchema = z.looseObject({
  storedPaymentMethods: z
    .array(
      z.looseObject({
        id: z.string(),
        type: z.string(),
        brand: z.string().optional(),
        lastFour: z.string().optional(),
      })
    )
    .optional(),
});
const paymentSchema = z.looseObject({
  pspReference: z.string().optional(),
  resultCode: z.string(),
  refusalReasonCode: z.string().optional(),
  action: z.looseObject({ url: z.string().optional() }).optional(),
});
const refundSchema = z.looseObject({
  pspReference: z.string(),
  status: z.string(),
});

const brandNames: ReadonlyMap<string, string> = new Map([
  ["visa", "Visa"],
  ["mc", "Mastercard"],
  ["amex", "Amex"],
  ["discover", "Discover"],
  ["diners", "Diners"],
  ["jcb", "JCB"],
  ["cup", "UnionPay"],
  ["eftpos_australia", "eftpos"],
]);

/** What the person sees of a stored method, and which kind of token it is. */
function describe(method: {
  readonly type: string;
  readonly brand?: string | undefined;
  readonly lastFour?: string | undefined;
}): Pick<PaymentToken, "display" | "kind" | "instant"> {
  if (method.type === "payto") {
    return { display: "PayTo agreement", kind: "emandate", instant: true };
  }
  const brand = method.brand ?? "";
  const wallet = brand.includes("applepay")
    ? "Apple Pay"
    : brand.includes("googlepay") || brand.includes("paywithgoogle")
      ? "Google Pay"
      : undefined;
  const network =
    brandNames.get(
      brand.replace(/_(applepay|googlepay|paywithgoogle)$/u, "")
    ) ?? "Card";
  const card = method.lastFour
    ? `${network} ending ${method.lastFour}`
    : network;
  return {
    display: wallet ? `${wallet}, ${card}` : card,
    kind: "card",
    instant: true,
  };
}

function resultOf(
  answer: z.infer<typeof paymentSchema>,
  fallbackId: string
): ChargeResult {
  const providerPaymentId = answer.pspReference ?? fallbackId;
  switch (answer.resultCode) {
    case "Authorised":
      return { status: "succeeded", providerPaymentId };
    case "Pending":
    case "Received":
      return { status: "pending", providerPaymentId };
    case "RedirectShopper":
    case "IdentifyShopper":
    case "ChallengeShopper":
    case "PresentToShopper":
      return {
        status: "requires_action",
        providerPaymentId,
        actionUrl: answer.action?.url,
      };
    default:
      return {
        status: "failed",
        providerPaymentId,
        failureCode:
          answer.refusalReasonCode ?? answer.resultCode.toLowerCase(),
      };
  }
}

const frequencies: ReadonlyMap<string, string> = new Map([
  ["DAILY", "daily"],
  ["WEEKLY", "weekly"],
  ["BIWEEKLY", "biWeekly"],
  ["MONTHLY", "monthly"],
  ["QUARTERLY", "quarterly"],
  ["ANNUALLY", "yearly"],
]);

interface AdyenNotification {
  readonly merchantReference: string;
  readonly pspReference: string;
  readonly eventCode: string;
  readonly success: boolean;
}

/** One webhook item as Adyen sends it; the webhook route parses with this before handing it on. */
export const adyenNotificationSchema = z.looseObject({
  pspReference: z.string(),
  originalReference: z.string().optional(),
  merchantAccountCode: z.string(),
  merchantReference: z.string(),
  amount: z.looseObject({ value: z.number(), currency: z.string() }),
  eventCode: z.string(),
  success: z.enum(["true", "false"]),
  additionalData: z.looseObject({ hmacSignature: z.string() }),
});
type AdyenNotificationItem = z.infer<typeof adyenNotificationSchema>;

export interface AdyenPort extends MandatePaymentsPort {
  /**
   * One webhook item, checked against `ADYEN_HMAC_KEY` (Adyen's HMAC-SHA256 over its eight fields),
   * or undefined when the signature does not hold. `merchantReference` is our idempotency key.
   */
  readNotification(item: AdyenNotificationItem): AdyenNotification | undefined;
}

function unreadable(what: string, retryable = false): never {
  throw new PortError(
    "payments.unreadable",
    `Adyen's ${what} could not be read.`,
    // About a charge or a refund the money may have moved, so the desk looks it up (finding 20).
    { retryable }
  );
}

export function createAdyenPort(deps: AdapterDeps): AdyenPort {
  // Test hosts and test keys only, until the founders turn this on (decision PY2-11).
  const live = deps.env.PAY_MANDATES_ADYEN_LIVE === "on";
  const base = () => {
    if (!live) return testBase;
    const prefix = deps.env.ADYEN_LIVE_URL_PREFIX;
    if (!prefix)
      throw new PortError(
        "payments.not_configured",
        "Adyen's live prefix is missing."
      );
    return `https://${prefix}-checkout-live.adyenpayments.com/checkout/${apiVersion}`;
  };
  const merchantAccount = () => {
    const account = deps.env.ADYEN_MERCHANT_ACCOUNT;
    if (!account)
      throw new PortError(
        "payments.not_configured",
        "Adyen has no merchant account here."
      );
    return account;
  };

  const call = async (
    method: "GET" | "POST",
    path: string,
    ctl: Ctl,
    body?: JsonObject,
    idempotencyKey?: string
  ) => {
    const key = deps.env.ADYEN_API_KEY;
    if (!key)
      throw new PortError("payments.not_configured", "Adyen has no key here.");
    const headers = new Headers({
      "x-api-key": key,
      accept: "application/json",
    });
    if (body) headers.set("content-type", "application/json");
    if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
    const response = await deps
      .fetch(`${base()}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payments.unreachable", "Adyen did not answer.", {
          retryable: true,
          cause,
        });
      });
    if (response.status >= 500) {
      throw new PortError(
        "payments.provider_down",
        `Adyen answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    if (!response.ok) {
      throw new PortError(
        "payments.provider_refused",
        `Adyen refused this (${String(response.status)}).`
      );
    }
    // A 2xx that is not JSON may still be a payment: retryable, looked up by its key (finding 20).
    const json: unknown = await response.json().catch(() => {
      throw new PortError(
        "payments.unreadable",
        "Adyen's answer was not JSON.",
        { retryable: true }
      );
    });
    return json;
  };

  return {
    provider: "adyen",
    currencies: ["USD", "AUD", "CAD", "GBP", "EUR", "NZD", "SGD", "INR", "JPY"],
    partnerPayouts: false,

    async startSetup(request, ctl) {
      const shopperReference = `agent-${request.setupId.slice(0, 40)}`;
      const payto = request.maxAmount.currency === "AUD";
      const session: JsonObject = {
        merchantAccount: merchantAccount(),
        mode: "hosted",
        // Nothing is charged to save a method: a zero-value check of the card or agreement.
        amount: { value: 0, currency: request.maxAmount.currency },
        reference: `setup-${request.setupId.slice(0, 60)}`,
        returnUrl: request.returnUrl,
        shopperReference,
        shopperInteraction: "Ecommerce",
        recurringProcessingModel: "UnscheduledCardOnFile",
        storePaymentMethodMode: "enabled",
        expiresAt: new Date(
          Math.min(Date.parse(request.expiresAt), deps.now() + 3_600_000)
        ).toISOString(),
        allowedPaymentMethods: payto
          ? ["scheme", "applepay", "googlepay", "payto"]
          : ["scheme", "applepay", "googlepay"],
      };
      if (payto) {
        // The PayTo agreement the person approves in their bank: the mandate's own limits.
        session.mandate = {
          amount: String(request.maxAmount.amountMinor),
          amountRule: "max",
          frequency: frequencies.get(request.frequency ?? "") ?? "adhoc",
          endsAt: request.expiresAt.slice(0, 10),
          remarks: request.description.slice(0, 140),
        };
      }
      const answer = await call(
        "POST",
        "/sessions",
        ctl,
        session,
        `setup-${request.setupId}`
      );
      const read = sessionSchema.safeParse(answer);
      if (!read.success) return unreadable("session");
      return {
        url: read.data.url,
        setupRef: shopperReference,
        customerRef: shopperReference,
      };
    },

    async finishSetup(setupRef, ctl) {
      const query = new URLSearchParams({
        merchantAccount: merchantAccount(),
        shopperReference: setupRef,
      });
      const answer = await call(
        "GET",
        `/storedPaymentMethods?${query.toString()}`,
        ctl
      );
      const read = storedSchema.safeParse(answer);
      if (!read.success) return unreadable("methods");
      // One shopper reference per setup, so the method there is the one they just saved.
      const method = read.data.storedPaymentMethods?.at(-1);
      if (!method) return { state: "pending" };
      return {
        state: "ready",
        token: {
          provider: "adyen",
          tokenRef: method.id,
          customerRef: setupRef,
          ...describe(method),
        },
      };
    },

    async charge(request, ctl) {
      if (request.destination.kind !== "platform") {
        throw new PortError(
          "payments.partner_unsupported",
          "This Adyen account pays only our own."
        );
      }
      const answer = await call(
        "POST",
        "/payments",
        ctl,
        {
          merchantAccount: merchantAccount(),
          amount: {
            value: request.amount.amountMinor,
            currency: request.amount.currency,
          },
          reference: request.idempotencyKey.slice(0, 80),
          paymentMethod: {
            type: request.token.kind === "emandate" ? "payto" : "scheme",
            storedPaymentMethodId: request.token.tokenRef,
          },
          shopperReference: request.token.customerRef ?? "",
          shopperInteraction: "ContAuth",
          recurringProcessingModel: "UnscheduledCardOnFile",
        },
        request.idempotencyKey
      );
      const read = paymentSchema.safeParse(answer);
      if (!read.success) return unreadable("answer", true);
      return resultOf(
        read.data,
        `adyen:${request.idempotencyKey.slice(0, 24)}`
      );
    },

    async findByKey() {
      // No lookup by key in the Checkout API; the retried call with the same key is the lookup.
      return undefined;
    },

    // A charge here is made when we ask: nothing waits at Adyen to run without a call from us, so
    // there is nothing to stop there (cold audit 116).
    async cancelMandate() {
      // Nothing to stop at the processor.
    },

    async status() {
      throw new PortError(
        "payments.status_by_webhook",
        "Adyen reports a later outcome by webhook only."
      );
    },

    async refund(request, ctl) {
      const answer = await call(
        "POST",
        `/payments/${encodeURIComponent(request.providerPaymentId)}/refunds`,
        ctl,
        {
          merchantAccount: merchantAccount(),
          amount: {
            value: request.amount.amountMinor,
            currency: request.amount.currency,
          },
          reference: request.idempotencyKey.slice(0, 80),
        },
        request.idempotencyKey
      );
      const read = refundSchema.safeParse(answer);
      if (!read.success) return unreadable("refund", true);
      // `received`: Adyen took it, and its webhook says when the money is back.
      return {
        status: "pending",
        providerRefundId: read.data.pspReference,
        amount: request.amount,
      };
    },

    readNotification(n) {
      const hmacKey = deps.env.ADYEN_HMAC_KEY;
      if (!hmacKey) return undefined;
      const signed = [
        n.pspReference,
        n.originalReference ?? "",
        n.merchantAccountCode,
        n.merchantReference,
        String(n.amount.value),
        n.amount.currency,
        n.eventCode,
        n.success,
      ].join(":");
      const expected = createHmac("sha256", Buffer.from(hmacKey, "hex"))
        .update(signed)
        .digest();
      const given = Buffer.from(n.additionalData.hmacSignature, "base64");
      if (given.length !== expected.length || !timingSafeEqual(given, expected))
        return undefined;
      return {
        merchantReference: n.merchantReference,
        pspReference: n.pspReference,
        eventCode: n.eventCode,
        success: n.success === "true",
      };
    },
  };
}
