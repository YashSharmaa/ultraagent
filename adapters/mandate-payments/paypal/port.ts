/**
 * PayPal, for payments under a mandate anywhere PayPal serves (round 2, PY; decisions PM7, PM8).
 * The person saves their PayPal wallet through a vault setup token they approve on PayPal's own page;
 * the payment token it becomes is what we keep. A payment is an Orders v2 order with that
 * `vault_id` as its payment source, captured at once.
 *
 * Idempotency: our key is the `PayPal-Request-Id` on the order and the capture (PayPal keeps those
 * for hours, not days), and the order's `invoice_id`, which PayPal refuses to take twice, so a retry
 * long after still cannot pay twice: it comes back as a duplicate, which is reported as unknown
 * rather than charged again. A booking partner onboarded through PayPal's partner programme is paid
 * as the order's payee.
 *
 * The sandbox until the live switch is on.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
} from "@core/ports/mandate-payments";

const sandbox = "https://api-m.sandbox.paypal.com";
const production = "https://api-m.paypal.com";
const callLimitMs = 15_000;
/** PayPal's zero-decimal currencies. */
const zeroDecimal: ReadonlySet<string> = new Set(["JPY", "HUF", "TWD"]);

function value(minor: number, currency: string) {
  return zeroDecimal.has(currency) ? String(minor) : (minor / 100).toFixed(2);
}
function minorOf(text: string, currency: string) {
  return zeroDecimal.has(currency)
    ? Number(text)
    : Math.round(Number(text) * 100);
}

const linkSchema = z.looseObject({ rel: z.string(), href: z.string() });

const captureSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  links: z.array(linkSchema).optional(),
});

const orderSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  links: z.array(linkSchema).optional(),
  purchase_units: z
    .array(
      z.looseObject({
        invoice_id: z.string().optional(),
        payments: z
          .looseObject({ captures: z.array(captureSchema).optional() })
          .optional(),
      })
    )
    .optional(),
});

const tokenSchema = z.looseObject({
  access_token: z.string(),
  expires_in: z.number(),
});
const setupSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  links: z.array(linkSchema).optional(),
});
const paymentTokenSchema = z.looseObject({
  id: z.string(),
  customer: z.looseObject({ id: z.string() }).optional(),
});
const refundSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  amount: z
    .looseObject({ value: z.string(), currency_code: z.string() })
    .optional(),
});
const errorSchema = z.looseObject({
  name: z.string().optional(),
  details: z.array(z.looseObject({ issue: z.string().optional() })).optional(),
});

function chargeOf(order: z.infer<typeof orderSchema>): ChargeResult {
  const capture = order.purchase_units?.[0]?.payments?.captures?.[0];
  const status: ChargeResult["status"] =
    capture?.status === "COMPLETED"
      ? "succeeded"
      : capture?.status === "PENDING"
        ? "pending"
        : order.status === "PAYER_ACTION_REQUIRED"
          ? "requires_action"
          : capture?.status === "DECLINED" ||
              capture?.status === "FAILED" ||
              order.status === "VOIDED"
            ? "failed"
            : order.status === "COMPLETED"
              ? "succeeded"
              : "pending";
  return {
    status,
    providerPaymentId: order.id,
    captureRef: capture?.id,
    actionUrl: order.links?.find(({ rel }) => rel === "payer-action")?.href,
    failureCode:
      status === "failed" ? (capture?.status ?? order.status) : undefined,
  };
}

export function createPaypalMandatePort(
  deps: AdapterDeps
): MandatePaymentsPort {
  const base =
    deps.env.PAY_MANDATES_PAYPAL_LIVE === "on" ? production : sandbox;
  /** This instance's access token, renewed a minute before PayPal says it ends. */
  let access: { readonly token: string; readonly until: number } | undefined;

  async function send(
    method: "GET" | "POST",
    path: string,
    ctl: Ctl,
    options: {
      readonly json?: object;
      readonly form?: string;
      readonly requestId?: string;
      readonly bearer?: string;
    } = {}
  ) {
    const basic = btoa(
      `${deps.env.PAYPAL_CLIENT_ID ?? ""}:${deps.env.PAYPAL_CLIENT_SECRET ?? ""}`
    );
    const headers = new Headers({
      accept: "application/json",
      authorization: options.bearer
        ? `Bearer ${options.bearer}`
        : `Basic ${basic}`,
    });
    if (options.json !== undefined) {
      headers.set("content-type", "application/json");
      headers.set("prefer", "return=representation");
    }
    if (options.form !== undefined)
      headers.set("content-type", "application/x-www-form-urlencoded");
    if (options.requestId) headers.set("PayPal-Request-Id", options.requestId);
    const response = await deps
      .fetch(`${base}${path}`, {
        method,
        headers,
        body:
          options.json === undefined
            ? options.form
            : JSON.stringify(options.json),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payments.unreachable", "PayPal did not answer.", {
          cause,
          retryable: true,
        });
      });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 401 || response.status === 403) {
      throw new PortError(
        "payments.unauthorized",
        "PayPal refused the credentials."
      );
    }
    if (response.status === 429 || response.status >= 500) {
      throw new PortError(
        "payments.status",
        `PayPal answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    if (!response.ok) {
      const error = errorSchema.safeParse(body);
      const issue = error.success
        ? (error.data.details?.[0]?.issue ?? error.data.name)
        : undefined;
      if (issue === "DUPLICATE_INVOICE_ID") {
        // Paid before, under this key: never charge again, and say we cannot tell how it ended.
        throw new PortError(
          "payments.duplicate",
          "PayPal already has this payment.",
          {
            retryable: true,
          }
        );
      }
      return { ok: false as const, status: response.status, issue };
    }
    return { ok: true as const, body };
  }

  async function bearer(ctl: Ctl) {
    if (access && access.until > deps.now()) return access.token;
    const got = await send("POST", "/v1/oauth2/token", ctl, {
      form: "grant_type=client_credentials",
    });
    const parsed = got.ok ? tokenSchema.safeParse(got.body) : undefined;
    if (!parsed?.success)
      throw new PortError(
        "payments.unauthorized",
        "PayPal gave no access token."
      );
    access = {
      token: parsed.data.access_token,
      until: deps.now() + (parsed.data.expires_in - 60) * 1000,
    };
    return access.token;
  }

  async function call<T extends z.ZodType>(
    method: "GET" | "POST",
    path: string,
    schema: T,
    ctl: Ctl,
    options: { readonly json?: object; readonly requestId?: string } = {}
  ): Promise<z.infer<T>> {
    const got = await send(method, path, ctl, {
      ...options,
      bearer: await bearer(ctl),
    });
    if (!got.ok) {
      throw new PortError(
        "payments.refused",
        `PayPal refused it: ${got.issue ?? String(got.status)}.`
      );
    }
    const parsed = schema.safeParse(got.body);
    if (!parsed.success) {
      throw new PortError(
        "payments.unreadable",
        "PayPal's answer did not parse.",
        { retryable: true }
      );
    }
    return parsed.data;
  }

  return {
    provider: "paypal",
    currencies: [
      "USD",
      "AUD",
      "CAD",
      "GBP",
      "EUR",
      "NZD",
      "SGD",
      "JPY",
      "HKD",
      "CHF",
      "SEK",
      "NOK",
      "DKK",
      "PLN",
      "MXN",
      "BRL",
    ],
    partnerPayouts: true,

    async startSetup(request, ctl) {
      const setup = await call(
        "POST",
        "/v3/vault/setup-tokens",
        setupSchema,
        ctl,
        {
          json: {
            payment_source: {
              paypal: {
                description: request.description.slice(0, 127),
                usage_type: "MERCHANT",
                usage_pattern: "UNSCHEDULED_PREPAID",
                experience_context: {
                  return_url: request.returnUrl,
                  cancel_url: request.returnUrl,
                  shipping_preference: "NO_SHIPPING",
                },
              },
            },
          },
          requestId: request.setupId,
        }
      );
      const approve = setup.links?.find(({ rel }) => rel === "approve")?.href;
      if (!approve)
        throw new PortError(
          "payments.unreadable",
          "PayPal gave no approval page."
        );
      return { url: approve, setupRef: setup.id };
    },

    async finishSetup(setupRef, ctl) {
      const setup = await call(
        "GET",
        `/v3/vault/setup-tokens/${encodeURIComponent(setupRef)}`,
        setupSchema,
        ctl
      );
      if (
        setup.status === "PAYER_ACTION_REQUIRED" ||
        setup.status === "CREATED"
      )
        return { state: "pending" };
      if (setup.status !== "APPROVED" && setup.status !== "VAULTED") {
        return { state: "failed", reason: setup.status.toLowerCase() };
      }
      const token = await call(
        "POST",
        "/v3/vault/payment-tokens",
        paymentTokenSchema,
        ctl,
        {
          json: {
            payment_source: { token: { id: setupRef, type: "SETUP_TOKEN" } },
          },
          requestId: `${setupRef}:token`,
        }
      );
      return {
        state: "ready",
        token: {
          provider: "paypal",
          tokenRef: token.id,
          customerRef: token.customer?.id,
          display: "PayPal",
          kind: "paypal_wallet",
          instant: true,
        },
      };
    },

    async charge(request, ctl) {
      const { currency } = request.amount;
      const destination = request.destination;
      const order = await call(
        "POST",
        "/v2/checkout/orders",
        orderSchema,
        ctl,
        {
          json: {
            intent: "CAPTURE",
            purchase_units: [
              {
                invoice_id: request.idempotencyKey,
                custom_id: request.idempotencyKey,
                description: request.description.slice(0, 127),
                amount: {
                  currency_code: currency,
                  value: value(request.amount.amountMinor, currency),
                },
                payee:
                  destination.kind === "partner"
                    ? { merchant_id: destination.accountRef }
                    : undefined,
                payment_instruction:
                  destination.kind === "partner" && destination.platformFeeMinor
                    ? {
                        platform_fees: [
                          {
                            amount: {
                              currency_code: currency,
                              value: value(
                                destination.platformFeeMinor,
                                currency
                              ),
                            },
                          },
                        ],
                      }
                    : undefined,
              },
            ],
            payment_source: {
              paypal: {
                vault_id: request.token.tokenRef,
                stored_credential: {
                  payment_initiator: "MERCHANT",
                  usage: "SUBSEQUENT",
                  usage_pattern: "UNSCHEDULED_PREPAID",
                },
              },
            },
          },
          requestId: request.idempotencyKey,
        }
      );
      if (
        order.status === "COMPLETED" ||
        order.status === "PAYER_ACTION_REQUIRED"
      )
        return chargeOf(order);
      const captured = await call(
        "POST",
        `/v2/checkout/orders/${encodeURIComponent(order.id)}/capture`,
        orderSchema,
        ctl,
        { json: {}, requestId: `${request.idempotencyKey}:capture` }
      );
      return chargeOf(captured);
    },

    async findByKey() {
      // PayPal has no lookup by our key; its invoice_id refuses a second payment instead (above).
      return undefined;
    },

    // A charge here is made when we ask and settles then: nothing waits at PayPal to run without a
    // call from us, so there is nothing to stop there (cold audit 116).
    async cancelMandate() {
      // Nothing to stop at the processor.
    },

    async status(providerPaymentId, ctl) {
      return chargeOf(
        await call(
          "GET",
          `/v2/checkout/orders/${encodeURIComponent(providerPaymentId)}`,
          orderSchema,
          ctl
        )
      );
    },

    async refund(request, ctl) {
      if (!request.captureRef)
        throw new PortError(
          "payments.not_found",
          "No PayPal capture to refund."
        );
      const { currency } = request.amount;
      const refund = await call(
        "POST",
        `/v2/payments/captures/${encodeURIComponent(request.captureRef)}/refund`,
        refundSchema,
        ctl,
        {
          json: {
            amount: {
              currency_code: currency,
              value: value(request.amount.amountMinor, currency),
            },
            invoice_id: request.idempotencyKey,
            note_to_payer: request.reason?.slice(0, 255),
          },
          requestId: request.idempotencyKey,
        }
      );
      return {
        status:
          refund.status === "COMPLETED"
            ? "succeeded"
            : refund.status === "PENDING"
              ? "pending"
              : "failed",
        providerRefundId: refund.id,
        amount: refund.amount
          ? {
              amountMinor: minorOf(
                refund.amount.value,
                refund.amount.currency_code
              ),
              currency: refund.amount.currency_code,
            }
          : request.amount,
      };
    },
  };
}
