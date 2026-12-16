/**
 * Square, behind the mandate payments port (decision PY2-2): a card saved on file with the Cards
 * API and charged with the Payments API, in the US, Australia, Canada, the UK, Ireland, France,
 * Spain and Japan. Sandbox hosts until the live switch is on.
 *
 * The card is typed into Square's own Web Payments SDK fields, which Square serves in its own
 * frames on a page of ours, so its number never reaches our code (PCI DSS SAQ A). That page hands
 * the one-time token it gets to `saveCard`, which files the card against the setup's customer. What
 * we keep is Square's card id and "Visa ending 4242".
 *
 * Square does not let a card paid with Apple Pay or Google Pay be saved on file (Cards API
 * overview), so a wallet is a one-time payment there and never a mandate's method.
 *
 * Idempotency: Square's own `idempotency_key` (45 characters at most) carries our key on every
 * create, so a retry returns the first payment or refund. Square has no lookup by that key, so
 * `findByKey` answers nothing and the retried charge itself returns the first payment.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
  RefundResult,
} from "@core/ports/mandate-payments";

const hosts = {
  test: "https://connect.squareupsandbox.com",
  live: "https://connect.squareup.com",
} as const;
/** The API version this was built and tested against (Square's changelog, read 2026-11-14). */
const squareVersion = "2025-10-16";
const callLimitMs = 20_000;

const moneySchema = z.looseObject({ amount: z.number(), currency: z.string() });
const errorSchema = z.looseObject({
  errors: z
    .array(z.looseObject({ code: z.string(), category: z.string().optional() }))
    .optional(),
});
const customerSchema = z.looseObject({
  customer: z.looseObject({ id: z.string() }),
});
const cardSchema = z.looseObject({
  id: z.string(),
  card_brand: z.string().optional(),
  last_4: z.string().optional(),
  enabled: z.boolean().optional(),
  customer_id: z.string().optional(),
  reference_id: z.string().optional(),
});
const cardsSchema = z.looseObject({ cards: z.array(cardSchema).optional() });
const paymentSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  receipt_url: z.string().optional(),
  amount_money: moneySchema.optional(),
});
const paymentAnswerSchema = z.looseObject({
  payment: paymentSchema.optional(),
  errors: errorSchema.shape.errors,
});
const refundAnswerSchema = z.looseObject({
  refund: z.looseObject({
    id: z.string(),
    status: z.string(),
    amount_money: moneySchema,
  }),
});

const brands: ReadonlyMap<string, string> = new Map([
  ["VISA", "Visa"],
  ["MASTERCARD", "Mastercard"],
  ["AMERICAN_EXPRESS", "Amex"],
  ["DISCOVER", "Discover"],
  ["DISCOVER_DINERS", "Diners"],
  ["JCB", "JCB"],
  ["CHINA_UNIONPAY", "UnionPay"],
  ["EFTPOS", "eftpos"],
  ["INTERAC", "Interac"],
  ["SQUARE_GIFT_CARD", "Square gift card"],
]);

/**
 * A 2xx about a charge whose body could not be read: the money may have moved, so this is
 * retryable and the desk looks it up by its key rather than calling it failed (finding 20).
 */
function unreadableCharge(what: string): never {
  throw new PortError(
    "payments.unreadable",
    `Square's answer to ${what} could not be read.`,
    { retryable: true }
  );
}

function fail(what: string, status: number): never {
  throw new PortError(
    "payments.provider_refused",
    `Square refused ${what} (${String(status)}).`
  );
}

/** Square's payment status, as the port says it. One this does not know is pending, never paid. */
function statusOf(status: string): ChargeResult["status"] {
  if (status === "COMPLETED") return "succeeded";
  if (status === "FAILED" || status === "CANCELED") return "failed";
  return "pending";
}

function refundStatusOf(status: string): RefundResult["status"] {
  if (status === "COMPLETED") return "succeeded";
  if (status === "REJECTED" || status === "FAILED") return "failed";
  return "pending";
}

/** Square caps idempotency keys at 45 characters; ours are 64 hex, so the first 45 stay unique. */
const squareKey = (key: string) => key.slice(0, 45);

function splitRef(setupRef: string) {
  const [customerId = "", referenceId = ""] = setupRef.split("|");
  if (!customerId || !referenceId) {
    throw new PortError(
      "payments.bad_reference",
      "That setup reference is not one of ours."
    );
  }
  return { customerId, referenceId };
}

export interface SquarePort extends MandatePaymentsPort {
  /**
   * Files the card the person typed into Square's own fields on our card page: `sourceId` is the
   * one-time token Square's SDK gave that page, and `verificationToken` its buyer verification
   * (3-D Secure) where Square asked for one. Never a card number.
   */
  saveCard(
    input: {
      readonly setupRef: string;
      readonly sourceId: string;
      readonly verificationToken?: string | undefined;
    },
    ctl: Ctl
  ): Promise<{ readonly saved: boolean }>;
}

export function createSquarePort(deps: AdapterDeps): SquarePort {
  // Test hosts and test keys only, until the founders turn this on (decision PY2-11).
  const live = deps.env.PAY_MANDATES_SQUARE_LIVE === "on";
  const base = live ? hosts.live : hosts.test;

  const call = async (
    method: "GET" | "POST",
    path: string,
    ctl: Ctl,
    body?: JsonObject
  ) => {
    const token = deps.env.SQUARE_ACCESS_TOKEN;
    if (!token)
      throw new PortError("payments.not_configured", "Square has no key here.");
    const headers = new Headers({
      authorization: `Bearer ${token}`,
      "square-version": squareVersion,
      accept: "application/json",
    });
    if (body) headers.set("content-type", "application/json");
    const response = await deps
      .fetch(`${base}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payments.unreachable", "Square did not answer.", {
          retryable: true,
          cause,
        });
      });
    if (response.status >= 500) {
      throw new PortError(
        "payments.provider_down",
        `Square answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    const json: unknown = await response.json().catch(() => undefined);
    return { status: response.status, json };
  };

  return {
    provider: "square",
    currencies: ["USD", "AUD", "CAD", "GBP", "EUR", "JPY"],
    partnerPayouts: false,

    async startSetup(request, ctl) {
      const customer: JsonObject = {
        idempotency_key: squareKey(request.setupId),
        reference_id: request.setupId.slice(0, 40),
      };
      // Square needs one of a name, a company, an email or a phone. Only an email the person gave
      // for receipts goes; otherwise a label for the record, and nothing about them.
      const email = request.payer?.email;
      if (email) customer.email_address = email;
      else customer.company_name = "Saved for agent payments";
      const created = await call("POST", "/v2/customers", ctl, customer);
      const read = customerSchema.safeParse(created.json);
      if (created.status !== 200 || !read.success)
        return fail("the customer", created.status);
      const setupRef = `${read.data.customer.id}|${request.setupId.slice(0, 40)}`;
      // Our own card page, which serves Square's Web Payments SDK fields (integration request PZ-6).
      const page = new URL("/pay/setup/square", request.returnUrl);
      page.searchParams.set("setup", setupRef);
      page.searchParams.set("back", request.returnUrl);
      return {
        url: page.toString(),
        setupRef,
        customerRef: read.data.customer.id,
      };
    },

    async saveCard(input, ctl) {
      const { customerId, referenceId } = splitRef(input.setupRef);
      const card: JsonObject = {
        idempotency_key: squareKey(`card-${referenceId}`),
        source_id: input.sourceId,
        card: { customer_id: customerId, reference_id: referenceId },
      };
      if (input.verificationToken)
        card.verification_token = input.verificationToken;
      const saved = await call("POST", "/v2/cards", ctl, card);
      return { saved: saved.status === 200 };
    },

    async finishSetup(setupRef, ctl) {
      const { customerId, referenceId } = splitRef(setupRef);
      const query = new URLSearchParams({
        customer_id: customerId,
        reference_id: referenceId,
      });
      const listed = await call("GET", `/v2/cards?${query.toString()}`, ctl);
      const read = cardsSchema.safeParse(listed.json);
      if (listed.status !== 200 || !read.success)
        return fail("the card list", listed.status);
      const card = read.data.cards?.find(
        (each) =>
          each.customer_id === customerId && each.reference_id === referenceId
      );
      if (!card) return { state: "pending" };
      if (card.enabled === false)
        return { state: "failed", reason: "card_disabled" };
      const brand = brands.get(card.card_brand ?? "") ?? "Card";
      return {
        state: "ready",
        token: {
          provider: "square",
          tokenRef: card.id,
          customerRef: customerId,
          display: card.last_4 ? `${brand} ending ${card.last_4}` : brand,
          kind: "card",
          instant: true,
        },
      };
    },

    async charge(request, ctl) {
      if (request.destination.kind !== "platform") {
        throw new PortError(
          "payments.partner_unsupported",
          "Square pays only our own account."
        );
      }
      const payment: JsonObject = {
        idempotency_key: squareKey(request.idempotencyKey),
        source_id: request.token.tokenRef,
        amount_money: {
          amount: request.amount.amountMinor,
          currency: request.amount.currency,
        },
        autocomplete: true,
        reference_id: request.idempotencyKey.slice(0, 40),
        note: request.description.slice(0, 500),
      };
      if (request.token.customerRef)
        payment.customer_id = request.token.customerRef;
      const answer = await call("POST", "/v2/payments", ctl, payment);
      const read = paymentAnswerSchema.safeParse(answer.json);
      if (!read.success) {
        if (answer.status >= 200 && answer.status < 300)
          return unreadableCharge("the payment");
        return fail("the payment", answer.status);
      }
      const made = read.data.payment;
      if (made) {
        const result: ChargeResult = {
          status: answer.status === 200 ? statusOf(made.status) : "failed",
          providerPaymentId: made.id,
          receiptUrl: made.receipt_url,
          failureCode: read.data.errors?.[0]?.code.toLowerCase(),
        };
        return result;
      }
      // A decline with no payment object: nothing was taken.
      const code = read.data.errors?.[0]?.code;
      if (answer.status === 402 && code) {
        return {
          status: "failed",
          providerPaymentId: `declined:${squareKey(request.idempotencyKey)}`,
          failureCode: code.toLowerCase(),
        };
      }
      // A 2xx with no payment in it says nothing of the money: retryable, looked up by key (finding 20).
      if (answer.status >= 200 && answer.status < 300)
        return unreadableCharge("the payment");
      return fail("the payment", answer.status);
    },

    async findByKey() {
      // No lookup by idempotency key at Square; a retried charge with the same key is the lookup.
      return undefined;
    },

    // A charge here is made when we ask: nothing waits at Square to run without a call from us, so
    // there is nothing to stop there (cold audit 116).
    async cancelMandate() {
      // Nothing to stop at the processor.
    },

    async status(providerPaymentId, ctl) {
      const answer = await call(
        "GET",
        `/v2/payments/${encodeURIComponent(providerPaymentId)}`,
        ctl
      );
      const read = paymentAnswerSchema.safeParse(answer.json);
      const payment = read.success ? read.data.payment : undefined;
      if (answer.status !== 200 || !payment)
        return fail("the status", answer.status);
      return {
        status: statusOf(payment.status),
        providerPaymentId: payment.id,
        receiptUrl: payment.receipt_url,
      };
    },

    async refund(request, ctl) {
      const refund: JsonObject = {
        idempotency_key: squareKey(request.idempotencyKey),
        payment_id: request.providerPaymentId,
        amount_money: {
          amount: request.amount.amountMinor,
          currency: request.amount.currency,
        },
      };
      if (request.reason) refund.reason = request.reason.slice(0, 192);
      const answer = await call("POST", "/v2/refunds", ctl, refund);
      const read = refundAnswerSchema.safeParse(answer.json);
      if (answer.status !== 200 || !read.success)
        return fail("the refund", answer.status);
      return {
        status: refundStatusOf(read.data.refund.status),
        providerRefundId: read.data.refund.id,
        amount: request.amount,
      };
    },
  };
}
