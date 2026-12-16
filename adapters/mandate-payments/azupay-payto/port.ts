/**
 * PayTo through Azupay, behind the mandate payments port (decision PY2-4): Australia's NPP mandate
 * rail, the closest match there is to our mandates. The person approves a PayTo agreement in their
 * own banking app, through Azupay's hosted page, with a maximum the mandate sets; each payment
 * under it is a Payment Initiation that settles over the NPP in seconds. UAT until the live switch.
 *
 * What we keep is Azupay's `paymentAgreementId` and "PayTo agreement". Their PayID or BSB and
 * account number are typed on Azupay's page and never reach us.
 *
 * Idempotency: Azupay identifies a collection by our client id and `clientTransactionId`, which is
 * our key, and a retry of the same request returns the first collection. Refunds carry no key at
 * Azupay, so before refunding this reads the payment and does not refund twice what is already in
 * flight (see `refund`).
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
  test: "https://api-uat.azupay.com.au/v1",
  live: "https://api.azupay.com.au/v1",
} as const;
const callLimitMs = 20_000;
/** How long the person has to approve the agreement in their bank, in minutes (Azupay: 5 to 7199). */
const approveWithinMinutes = 60;

const requestStatusSchema = z.looseObject({
  PaymentAgreementRequestStatus: z.looseObject({
    paymentAgreementId: z.string(),
    sessionUrl: z.string(),
  }),
});
const agreementStatusSchema = z.looseObject({
  PaymentAgreementStatus: z.looseObject({
    paymentAgreementId: z.string(),
    status: z.string(),
  }),
});
const initiationSchema = z.looseObject({
  PaymentInitiationStatus: z.looseObject({
    paymentInitiationId: z.string(),
    status: z.string(),
    statusReason: z.string().optional(),
    refundInformation: z
      .looseObject({
        availableBalance: z.union([z.string(), z.number()]).optional(),
        requests: z
          .array(
            z.looseObject({
              status: z.string(),
              amount: z.union([z.string(), z.number()]),
            })
          )
          .optional(),
      })
      .optional(),
  }),
});
const errorSchema = z.looseObject({
  details: z.looseObject({ failureCode: z.string().optional() }).optional(),
});

/** Minor units to Azupay's "99.99". */
function dollars(minor: number) {
  return `${String(Math.trunc(minor / 100))}.${String(minor % 100).padStart(2, "0")}`;
}

function cents(value: string | number) {
  return Math.round(Number(value) * 100);
}

function statusOf(status: string): ChargeResult["status"] {
  if (status === "SETTLED" || status.startsWith("RETURN_")) return "succeeded";
  if (status === "FAILED") return "failed";
  return "pending";
}

/** The search answers one record or a list of them; either way, the agreements in it. */
const searchSchema = z.union([
  agreementStatusSchema.transform((one) => [one.PaymentAgreementStatus]),
  z
    .looseObject({ records: z.array(agreementStatusSchema) })
    .transform((many) =>
      many.records.map((each) => each.PaymentAgreementStatus)
    ),
]);

/**
 * A 2xx about a charge whose body could not be read: the money may have moved, so this is
 * retryable and the desk looks it up by its key rather than calling it failed (finding 20).
 */
function unreadableCharge(what: string): never {
  throw new PortError(
    "payments.unreadable",
    `Azupay's answer to ${what} could not be read.`,
    { retryable: true }
  );
}

function refused(what: string, status: number): never {
  throw new PortError(
    "payments.provider_refused",
    `Azupay refused ${what} (${String(status)}).`
  );
}

export function createAzupayPaytoPort(deps: AdapterDeps): MandatePaymentsPort {
  // Test hosts and test keys only, until the founders turn this on (decision PY2-11).
  const live = deps.env.PAY_MANDATES_AZUPAY_LIVE === "on";
  const base = live ? hosts.live : hosts.test;
  const clientId = () => {
    const id = deps.env.AZUPAY_CLIENT_ID;
    if (!id)
      throw new PortError(
        "payments.not_configured",
        "Azupay has no client id here."
      );
    return id;
  };

  const call = async (
    method: "GET" | "POST",
    path: string,
    ctl: Ctl,
    body?: JsonObject
  ) => {
    const key = deps.env.AZUPAY_API_KEY;
    if (!key)
      throw new PortError("payments.not_configured", "Azupay has no key here.");
    const headers = new Headers({
      authorization: key,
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
        throw new PortError("payments.unreachable", "Azupay did not answer.", {
          retryable: true,
          cause,
        });
      });
    if (response.status >= 500) {
      throw new PortError(
        "payments.provider_down",
        `Azupay answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    const json: unknown = await response.json().catch(() => undefined);
    return { status: response.status, json };
  };

  const readInitiation = async (id: string, ctl: Ctl) => {
    const answer = await call(
      "GET",
      `/paymentInitiation?id=${encodeURIComponent(id)}`,
      ctl
    );
    const read = initiationSchema.safeParse(answer.json);
    if (answer.status !== 200 || !read.success)
      return refused("the status", answer.status);
    return read.data.PaymentInitiationStatus;
  };

  return {
    provider: "azupay-payto",
    currencies: ["AUD"],
    partnerPayouts: false,

    async startSetup(request, ctl) {
      if (request.maxAmount.currency !== "AUD") {
        throw new PortError(
          "payments.currency",
          "PayTo is in Australian dollars only."
        );
      }
      const answer = await call("POST", "/paymentAgreementRequest", ctl, {
        PaymentAgreementRequest: {
          clientTransactionId: request.setupId.slice(0, 100),
          agreementMaximumAmount: dollars(request.maxAmount.amountMinor),
          agreementExpiryMinutes: approveWithinMinutes,
        },
      });
      const read = requestStatusSchema.safeParse(answer.json);
      if (answer.status !== 201 || !read.success)
        return refused("the agreement request", answer.status);
      const status = read.data.PaymentAgreementRequestStatus;
      const url = new URL(status.sessionUrl);
      url.searchParams.set("redirectURL", request.returnUrl);
      url.searchParams.set("cancelRedirectURL", request.returnUrl);
      return { url: url.toString(), setupRef: status.paymentAgreementId };
    },

    async finishSetup(setupRef, ctl) {
      const answer = await call("POST", "/paymentAgreement/search", ctl, {
        PaymentAgreementSearch: { paymentAgreementId: setupRef },
      });
      const found = searchSchema.safeParse(answer.json);
      const agreement =
        answer.status === 200 && found.success ? found.data[0] : undefined;
      if (!agreement) return refused("the agreement search", answer.status);
      if (agreement.status === "CREATED") return { state: "pending" };
      if (agreement.status !== "ACTIVE") {
        return { state: "failed", reason: agreement.status.toLowerCase() };
      }
      return {
        state: "ready",
        token: {
          provider: "azupay-payto",
          tokenRef: agreement.paymentAgreementId,
          display: "PayTo agreement",
          kind: "emandate",
          // NPP settles in seconds, and PayTo needs no pre-debit notice.
          instant: true,
        },
      };
    },

    async charge(request, ctl) {
      if (request.destination.kind !== "platform") {
        throw new PortError(
          "payments.partner_unsupported",
          "PayTo here pays only our own account."
        );
      }
      const description = request.description.padEnd(5, ".").slice(0, 280);
      const answer = await call("POST", "/paymentInitiation", ctl, {
        PaymentInitiation: {
          clientId: clientId(),
          clientTransactionId: request.idempotencyKey,
          paymentAmount: dollars(request.amount.amountMinor),
          paymentAgreementId: request.token.tokenRef,
          description,
        },
      });
      if (answer.status === 400) {
        const code = errorSchema.safeParse(answer.json);
        return {
          status: "failed",
          providerPaymentId: `refused:${request.idempotencyKey.slice(0, 24)}`,
          failureCode:
            (code.success ? code.data.details?.failureCode : undefined) ??
            "refused",
        };
      }
      const read = initiationSchema.safeParse(answer.json);
      if (answer.status !== 201 || !read.success) {
        // A 2xx that is not the 201 due, or one we cannot read: it may have gone (finding 20).
        if (answer.status >= 200 && answer.status < 300)
          return unreadableCharge("the payment");
        return refused("the payment", answer.status);
      }
      const status = read.data.PaymentInitiationStatus;
      const result: ChargeResult = {
        status: statusOf(status.status),
        providerPaymentId: status.paymentInitiationId,
        failureCode:
          status.status === "FAILED"
            ? (status.statusReason ?? "failed")
            : undefined,
      };
      return result;
    },

    async findByKey() {
      // No lookup by client transaction id is documented; the retried create is the lookup.
      return undefined;
    },

    // A PayTo payment here is initiated when we ask: nothing waits at Azupay to run without a call
    // from us, so there is nothing to stop there (cold audit 116).
    async cancelMandate() {
      // Nothing to stop at the processor.
    },

    async status(providerPaymentId, ctl) {
      const status = await readInitiation(providerPaymentId, ctl);
      return {
        status: statusOf(status.status),
        providerPaymentId: status.paymentInitiationId,
      };
    },

    async refund(request, ctl) {
      const before = await readInitiation(request.providerPaymentId, ctl);
      const providerRefundId = `${before.paymentInitiationId}:${request.idempotencyKey.slice(0, 16)}`;
      // No key on Azupay refunds: a request for this amount already in flight or done is this one,
      // so a retry after a lost answer does not send the money back twice.
      const earlier = before.refundInformation?.requests?.find(
        (each) =>
          each.status !== "FAILED" &&
          cents(each.amount) === request.amount.amountMinor
      );
      if (earlier && before.status === "RETURN_IN_PROGRESS") {
        return { status: "pending", providerRefundId, amount: request.amount };
      }
      const query = new URLSearchParams({
        id: request.providerPaymentId,
        refundAmount: dollars(request.amount.amountMinor),
      });
      const answer = await call(
        "POST",
        `/paymentInitiation/refund?${query.toString()}`,
        ctl
      );
      if (answer.status === 400) {
        return { status: "failed", providerRefundId, amount: request.amount };
      }
      if (answer.status !== 200) return refused("the refund", answer.status);
      return { status: "pending", providerRefundId, amount: request.amount };
    },
  };
}
