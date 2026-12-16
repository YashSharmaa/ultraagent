/**
 * Stripe, for payments under a mandate (round 2, PY; decisions PM7, PM8). The person saves a card on
 * Stripe Checkout in setup mode, so the card number is typed on Stripe's page and we keep its
 * PaymentMethod id. A payment is an off-session PaymentIntent, confirmed at once, under our
 * idempotency key in Stripe's own `Idempotency-Key` header, so a retry returns the first payment.
 * A booking partner onboarded to the operator's Connect platform is paid by a destination charge.
 *
 * Test mode only until the operator's live switch is on: a live key is refused before any call.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
  PaymentToken,
} from "@core/ports/mandate-payments";

const base = "https://api.stripe.com";
const callLimitMs = 15_000;

const testKey = /^(?:sk|rk)_test_[A-Za-z0-9]+$/u;
const liveKey = /^(?:sk|rk)_live_[A-Za-z0-9]+$/u;

/** Whether this key may be used with the live switch as it is. */
export function stripeKeyUsable(key: string, live: boolean) {
  return testKey.test(key) || (live && liveKey.test(key));
}

const errorSchema = z.looseObject({
  error: z.looseObject({
    code: z.string().optional(),
    decline_code: z.string().optional(),
    type: z.string().optional(),
    payment_intent: z
      .looseObject({ id: z.string(), status: z.string() })
      .optional(),
  }),
});

const intentSchema = z.looseObject({
  id: z.string().regex(/^pi_[A-Za-z0-9]+$/u),
  status: z.string(),
  amount: z.number().int(),
  currency: z.string(),
  latest_charge: z
    .union([z.string(), z.looseObject({ receipt_url: z.string().nullish() })])
    .nullish(),
  next_action: z
    .looseObject({
      redirect_to_url: z.looseObject({ url: z.string() }).nullish(),
    })
    .nullish(),
  last_payment_error: z.looseObject({ code: z.string().optional() }).nullish(),
  metadata: z.record(z.string(), z.string()).optional(),
});

const refundSchema = z.looseObject({
  id: z.string().regex(/^re_[A-Za-z0-9]+$/u),
  status: z.string(),
  amount: z.number().int(),
  currency: z.string(),
});

const sessionSchema = z.looseObject({
  id: z.string().regex(/^cs_[A-Za-z0-9_]+$/u),
  url: z.string().nullish(),
  status: z.string().nullish(),
  customer: z.string().nullish(),
  setup_intent: z
    .union([
      z.string(),
      z.looseObject({
        status: z.string(),
        payment_method: z
          .union([
            z.string(),
            z.looseObject({
              id: z.string().regex(/^pm_[A-Za-z0-9_]+$/u),
              type: z.string(),
              card: z
                .looseObject({
                  brand: z.string().optional(),
                  last4: z
                    .string()
                    .regex(/^\d{4}$/u)
                    .optional(),
                })
                .nullish(),
            }),
          ])
          .nullish(),
      }),
    ])
    .nullish(),
});

const customerSchema = z.looseObject({
  id: z.string().regex(/^cus_[A-Za-z0-9]+$/u),
});

const searchSchema = z.looseObject({ data: z.array(intentSchema) });

type Form = Readonly<Record<string, string | number | boolean | undefined>>;

function encode(form: Form) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(form)) {
    if (value !== undefined) body.append(key, String(value));
  }
  return body.toString();
}

function chargeOf(intent: z.infer<typeof intentSchema>): ChargeResult {
  const charge = intent.latest_charge;
  const receiptUrl =
    charge instanceof Object ? (charge.receipt_url ?? undefined) : undefined;
  const status: ChargeResult["status"] =
    intent.status === "succeeded"
      ? "succeeded"
      : intent.status === "processing"
        ? "pending"
        : intent.status === "requires_action" ||
            intent.status === "requires_confirmation"
          ? "requires_action"
          : "failed";
  return {
    status,
    providerPaymentId: intent.id,
    receiptUrl,
    actionUrl: intent.next_action?.redirect_to_url?.url,
    failureCode:
      status === "failed"
        ? (intent.last_payment_error?.code ?? intent.status)
        : undefined,
  };
}

const brandWords: ReadonlyMap<string, string> = new Map([
  ["visa", "Visa"],
  ["mastercard", "Mastercard"],
  ["amex", "Amex"],
  ["discover", "Discover"],
  ["jcb", "JCB"],
  ["diners", "Diners"],
  ["unionpay", "UnionPay"],
  ["rupay", "RuPay"],
]);

function refused(error: z.infer<typeof errorSchema>): never {
  throw new PortError(
    "payments.refused",
    `Stripe refused it: ${error.error.code ?? error.error.type ?? "unknown"}.`
  );
}

export function createStripeMandatePort(
  deps: AdapterDeps
): MandatePaymentsPort {
  const key = deps.env.STRIPE_MANDATE_SECRET_KEY ?? "";
  const live = deps.env.PAY_MANDATES_STRIPE_LIVE === "on";

  async function call<T extends z.ZodType>(
    method: "GET" | "POST",
    path: string,
    schema: T,
    ctl: Ctl,
    options: { readonly form?: Form; readonly idempotencyKey?: string } = {}
  ): Promise<
    | { readonly ok: true; readonly data: z.infer<T> }
    | { readonly ok: false; readonly error: z.infer<typeof errorSchema> }
  > {
    if (!stripeKeyUsable(key, live)) {
      throw new PortError(
        "payments.live_off",
        "Only a Stripe test-mode key may be used while the live switch is off."
      );
    }
    const headers = new Headers({
      accept: "application/json",
      authorization: `Bearer ${key}`,
    });
    if (method === "POST") {
      headers.set("content-type", "application/x-www-form-urlencoded");
    }
    if (options.idempotencyKey)
      headers.set("Idempotency-Key", options.idempotencyKey);
    const response = await deps
      .fetch(`${base}${path}`, {
        method,
        headers,
        body: options.form ? encode(options.form) : undefined,
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payments.unreachable", "Stripe did not answer.", {
          cause,
          retryable: true,
        });
      });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 401 || response.status === 403) {
      throw new PortError("payments.unauthorized", "Stripe refused the key.");
    }
    if (response.status === 429 || response.status >= 500) {
      throw new PortError(
        "payments.status",
        `Stripe answered ${String(response.status)}.`,
        { retryable: true }
      );
    }
    if (!response.ok) {
      const error = errorSchema.safeParse(body);
      if (error.success) return { ok: false, error: error.data };
      throw new PortError(
        "payments.status",
        `Stripe answered ${String(response.status)}.`
      );
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      // A 200 we cannot read may still be a payment: the caller must look it up, not assume.
      throw new PortError(
        "payments.unreadable",
        "Stripe's answer did not parse.",
        {
          retryable: true,
        }
      );
    }
    return { ok: true, data: parsed.data };
  }

  return {
    provider: "stripe",
    currencies: ["USD", "AUD", "CAD", "GBP", "EUR", "NZD", "SGD", "INR"],
    partnerPayouts: true,

    async startSetup(request, ctl) {
      let customer = request.customerRef;
      if (!customer) {
        // No name, email or phone: Checkout asks for what it needs on its own page.
        const made = await call("POST", "/v1/customers", customerSchema, ctl, {
          form: { "metadata[setup]": request.setupId },
          idempotencyKey: `${request.setupId}:customer`,
        });
        if (!made.ok) refused(made.error);
        customer = made.data.id;
      }
      const joiner = request.returnUrl.includes("?") ? "&" : "?";
      const session = await call(
        "POST",
        "/v1/checkout/sessions",
        sessionSchema,
        ctl,
        {
          form: {
            mode: "setup",
            customer,
            currency: request.maxAmount.currency.toLowerCase(),
            "payment_method_types[]": "card",
            success_url: `${request.returnUrl}${joiner}setup={CHECKOUT_SESSION_ID}`,
            cancel_url: request.returnUrl,
            "setup_intent_data[description]": request.description.slice(0, 200),
            "metadata[setup]": request.setupId,
          },
          idempotencyKey: `${request.setupId}:session`,
        }
      );
      if (!session.ok) refused(session.error);
      if (!session.data.url) {
        throw new PortError(
          "payments.unreadable",
          "Stripe gave no setup page."
        );
      }
      return {
        url: session.data.url,
        setupRef: session.data.id,
        customerRef: customer,
      };
    },

    async finishSetup(setupRef, ctl) {
      const session = await call(
        "GET",
        `/v1/checkout/sessions/${encodeURIComponent(setupRef)}?expand[]=setup_intent.payment_method`,
        sessionSchema,
        ctl
      );
      if (!session.ok) refused(session.error);
      const { status, setup_intent: intent, customer } = session.data;
      if (status === "expired") return { state: "failed", reason: "expired" };
      if (status !== "complete" || !(intent instanceof Object)) {
        return { state: "pending" };
      }
      if (intent.status !== "succeeded") return { state: "pending" };
      const method = intent.payment_method;
      if (!(method instanceof Object)) {
        return { state: "failed", reason: "no_method" };
      }
      const brand = brandWords.get(method.card?.brand ?? "") ?? "Card";
      const token: PaymentToken = {
        provider: "stripe",
        tokenRef: method.id,
        customerRef: customer ?? undefined,
        display: method.card?.last4
          ? `${brand} ending ${method.card.last4}`
          : brand,
        kind: "card",
        instant: true,
      };
      return { state: "ready", token };
    },

    async charge(request, ctl) {
      const destination = request.destination;
      const made = await call(
        "POST",
        "/v1/payment_intents?expand[]=latest_charge",
        intentSchema,
        ctl,
        {
          form: {
            amount: request.amount.amountMinor,
            currency: request.amount.currency.toLowerCase(),
            customer: request.token.customerRef,
            payment_method: request.token.tokenRef,
            off_session: true,
            confirm: true,
            description: request.description,
            "metadata[idempotency]": request.idempotencyKey,
            "transfer_data[destination]":
              destination.kind === "partner"
                ? destination.accountRef
                : undefined,
            application_fee_amount:
              destination.kind === "partner"
                ? destination.platformFeeMinor
                : undefined,
          },
          idempotencyKey: request.idempotencyKey,
        }
      );
      if (made.ok) return chargeOf(made.data);
      // An off-session decline or a bank that wants the cardholder: Stripe still names the intent.
      const intent = made.error.error.payment_intent;
      const code = made.error.error.code;
      if (intent) {
        return {
          status:
            code === "authentication_required" ? "requires_action" : "failed",
          providerPaymentId: intent.id,
          failureCode: made.error.error.decline_code ?? code,
        };
      }
      return refused(made.error);
    },

    async findByKey({ idempotencyKey }, ctl) {
      // Stripe's search index can trail a write by a minute; the charge after a miss reuses the
      // same Idempotency-Key, so a payment that is there but not yet indexed is returned, not made.
      const query = encodeURIComponent(
        `metadata['idempotency']:'${idempotencyKey}'`
      );
      const found = await call(
        "GET",
        `/v1/payment_intents/search?query=${query}&expand[]=data.latest_charge`,
        searchSchema,
        ctl
      );
      if (!found.ok) refused(found.error);
      const intent = found.data.data[0];
      return intent ? chargeOf(intent) : undefined;
    },

    // A charge here is made when we ask and settles then: nothing waits at Stripe to run without a
    // call from us, so there is nothing to stop there (cold audit 116).
    async cancelMandate() {
      // Nothing to stop at the processor.
    },

    async status(providerPaymentId, ctl) {
      const got = await call(
        "GET",
        `/v1/payment_intents/${encodeURIComponent(providerPaymentId)}?expand[]=latest_charge`,
        intentSchema,
        ctl
      );
      if (!got.ok) refused(got.error);
      return chargeOf(got.data);
    },

    async refund(request, ctl) {
      const made = await call("POST", "/v1/refunds", refundSchema, ctl, {
        form: {
          payment_intent: request.providerPaymentId,
          amount: request.amount.amountMinor,
          reason: "requested_by_customer",
        },
        idempotencyKey: request.idempotencyKey,
      });
      if (!made.ok) refused(made.error);
      return {
        status:
          made.data.status === "succeeded"
            ? "succeeded"
            : made.data.status === "pending" ||
                made.data.status === "requires_action"
              ? "pending"
              : "failed",
        providerRefundId: made.data.id,
        amount: {
          amountMinor: made.data.amount,
          currency: made.data.currency.toUpperCase(),
        },
      };
    },
  };
}
