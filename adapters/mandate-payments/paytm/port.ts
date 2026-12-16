/**
 * Paytm Payment Gateway subscriptions (UPI AutoPay and card e-mandates), behind the mandate payments
 * port (decision PY2-6). The person approves the subscription on Paytm's own payment page, with the
 * mandate's per-payment maximum; each payment under it is a pre-debit notice (`preNotify`) and a
 * collection (`renew`) dated at least a day later, as RBI requires. Staging until the live switch.
 * India only, in rupees.
 *
 * What we keep is Paytm's `subscriptionId` and "UPI AutoPay (Paytm)". Paytm's status answer also
 * carries the payer's masked VPA, phone and email; this adapter reads its status field and drops the
 * rest at the boundary.
 *
 * Every request is signed with Paytm's checksum: sha256 of the body and a four-character salt,
 * encrypted with AES-128-CBC under the merchant key (Paytm's "Checksum Logic"), built here on
 * Node's own crypto from the published algorithm, so no Paytm library is vendored.
 *
 * Idempotency: our key makes the collection's `orderId` and the notice's `referenceId`, so
 * `findByKey` reads that order's status before anything is sent again, a duplicate notice is
 * recognised by Paytm's own code, and a refund's `refId` is read back before a refund is asked for.
 */
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
} from "@core/ports/mandate-payments";

const hosts = {
  test: "https://securestage.paytmpayments.com",
  live: "https://secure.paytmpayments.com",
} as const;
const callLimitMs = 20_000;
const checksumIv = "@@@@&&&&####$$$$";
const saltAlphabet =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const dayMs = 86_400_000;
/** India Standard Time, for the dates Paytm reads: UTC+05:30. */
const istOffsetMs = 330 * 60_000;

/** Paytm's checksum over the exact body text. */
function paytmSignature(body: string, merchantKey: string, salt?: string) {
  const bytes = randomBytes(4);
  const four =
    salt ??
    Array.from(
      bytes,
      (byte) => saltAlphabet[byte % saltAlphabet.length] ?? "a"
    ).join("");
  const hashed = `${createHash("sha256").update(`${body}|${four}`).digest("hex")}${four}`;
  const cipher = createCipheriv(
    "aes-128-cbc",
    Buffer.from(merchantKey, "utf8"),
    Buffer.from(checksumIv, "utf8")
  );
  return Buffer.concat([
    cipher.update(hashed, "utf8"),
    cipher.final(),
  ]).toString("base64");
}

function rupees(paise: number) {
  return `${String(Math.trunc(paise / 100))}.${String(paise % 100).padStart(2, "0")}`;
}

/** The date and time in India, as Paytm's fields want them. */
function ist(at: number) {
  const iso = new Date(at + istOffsetMs).toISOString();
  return {
    ymd: iso.slice(0, 10),
    dmy: `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`,
    time: iso.slice(11, 19),
  };
}

const frequencies: ReadonlyMap<string, string> = new Map([
  ["DAILY", "DAY"],
  ["WEEKLY", "WEEK"],
  ["MONTHLY", "MONTH"],
  ["QUARTERLY", "QUARTER"],
  ["ANNUALLY", "YEAR"],
]);

/**
 * A 2xx about a charge whose body could not be read: the money may have moved, so this is
 * retryable and the desk looks it up by its key rather than calling it failed (finding 20).
 */
function unreadableCharge(what: string): never {
  throw new PortError(
    "payments.unreadable",
    `Paytm's answer to ${what} could not be read.`,
    { retryable: true }
  );
}

/** A subscription in one of these makes no collection (Paytm's subscription statuses). */
const endedStatuses: ReadonlySet<string> = new Set([
  "CLOSED",
  "CANCELLED",
  "EXPIRED",
  "FAIL",
]);

function refused(what: string, status: number): never {
  throw new PortError(
    "payments.provider_refused",
    `Paytm refused ${what} (${String(status)}).`
  );
}

function resultOf(
  status: string,
  orderId: string,
  code?: string
): ChargeResult | undefined {
  if (status === "TXN_SUCCESS")
    return { status: "succeeded", providerPaymentId: orderId };
  if (status === "TXN_FAILURE") {
    // 334: an order Paytm never saw, so nothing was collected under this key.
    if (code === "334") return undefined;
    // 501: Paytm's own system error, which says nothing about the order.
    if (code === "501") {
      throw new PortError(
        "payments.provider_down",
        "Paytm could not read the order.",
        { retryable: true }
      );
    }
    return {
      status: "failed",
      providerPaymentId: orderId,
      failureCode: code ?? "failed",
    };
  }
  return { status: "scheduled", providerPaymentId: orderId };
}

function refundStatusOf(status: string) {
  if (status === "TXN_SUCCESS") return "succeeded";
  return status === "TXN_FAILURE" ? "failed" : "pending";
}

const createSchema = z.looseObject({
  body: z.looseObject({
    resultInfo: z.looseObject({
      resultStatus: z.string(),
      resultCode: z.string().optional(),
    }),
    txnToken: z.string().optional(),
    subscriptionId: z.string().optional(),
  }),
});
const checkSchema = z.looseObject({
  body: z.looseObject({ status: z.string().optional() }),
});
const noticeSchema = z.looseObject({
  body: z.looseObject({
    resultInfo: z.looseObject({ code: z.string(), status: z.string() }),
  }),
});
const renewSchema = z.looseObject({
  body: z.looseObject({
    resultInfo: z.looseObject({
      resultStatus: z.string(),
      resultCode: z.string().optional(),
    }),
  }),
});
const orderSchema = z.looseObject({
  body: z.looseObject({
    resultInfo: z.looseObject({
      resultStatus: z.string(),
      resultCode: z.string().optional(),
    }),
    txnId: z.string().optional(),
  }),
});
const refundSchema = z.looseObject({
  body: z.looseObject({
    resultInfo: z.looseObject({
      resultStatus: z.string(),
      resultCode: z.string().optional(),
    }),
    refundId: z.string().optional(),
  }),
});

const orderIdFor = (key: string) => `O${key.slice(0, 49)}`;
const noticeIdFor = (key: string) => `N${key.slice(0, 49)}`;
const refundIdFor = (key: string) => `R${key.slice(0, 49)}`;

function splitRef(setupRef: string) {
  const [subscriptionId = "", orderId = ""] = setupRef.split("|");
  if (!subscriptionId || !orderId) {
    throw new PortError(
      "payments.bad_reference",
      "That setup reference is not one of ours."
    );
  }
  return { subscriptionId, orderId };
}

export function createPaytmPort(deps: AdapterDeps): MandatePaymentsPort {
  // Test hosts and test keys only, until the founders turn this on (decision PY2-11).
  const live = deps.env.PAY_MANDATES_PAYTM_LIVE === "on";
  const host = live ? hosts.live : hosts.test;
  const keys = () => {
    const mid = deps.env.PAYTM_MID;
    const merchantKey = deps.env.PAYTM_MERCHANT_KEY;
    if (!mid || !merchantKey)
      throw new PortError("payments.not_configured", "Paytm has no keys here.");
    return {
      mid,
      merchantKey,
      website: deps.env.PAYTM_WEBSITE ?? (live ? "DEFAULT" : "WEBSTAGING"),
    };
  };

  const call = async (
    path: string,
    body: JsonObject,
    ctl: Ctl,
    head: Record<string, string> = {}
  ) => {
    const { merchantKey } = keys();
    const bodyText = JSON.stringify(body);
    const signature = paytmSignature(bodyText, merchantKey);
    const headText = JSON.stringify({ ...head, signature });
    const response = await deps
      .fetch(`${host}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        // The body text is sent exactly as it was signed.
        body: `{"body":${bodyText},"head":${headText}}`,
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payments.unreachable", "Paytm did not answer.", {
          retryable: true,
          cause,
        });
      });
    if (response.status >= 500) {
      throw new PortError(
        "payments.provider_down",
        `Paytm answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    const json: unknown = await response.json().catch(() => undefined);
    return { status: response.status, json };
  };

  const readOrder = async (orderId: string, ctl: Ctl) => {
    const { mid } = keys();
    const answer = await call("/v3/order/status", { mid, orderId }, ctl);
    const read = orderSchema.safeParse(answer.json);
    if (answer.status !== 200 || !read.success)
      return refused("the order status", answer.status);
    return read.data.body;
  };

  return {
    provider: "paytm",
    currencies: ["INR"],
    partnerPayouts: false,

    async startSetup(request, ctl) {
      if (request.maxAmount.currency !== "INR") {
        throw new PortError(
          "payments.currency",
          "Paytm subscriptions are in rupees only."
        );
      }
      const { mid, website } = keys();
      const orderId = `S${request.setupId.slice(0, 49)}`;
      const now = ist(deps.now());
      const answer = await call(
        `/subscription/create?mid=${encodeURIComponent(mid)}&orderId=${encodeURIComponent(orderId)}`,
        {
          requestType: "NATIVE_SUBSCRIPTION",
          mid,
          websiteName: website,
          orderId,
          callbackUrl: request.returnUrl,
          subscriptionAmountType: "VARIABLE",
          subscriptionMaxAmount: rupees(request.maxAmount.amountMinor),
          subscriptionFrequency: "1",
          subscriptionFrequencyUnit:
            frequencies.get(request.frequency ?? "") ?? "ONDEMAND",
          subscriptionStartDate: now.ymd,
          subscriptionGraceDays: "0",
          subscriptionExpiryDate: ist(Date.parse(request.expiresAt)).ymd,
          subscriptionEnableRetry: "0",
          autoRenewal: false,
          // The mandate's first transaction: Paytm takes ₹1 to register it.
          txnAmount: { value: "1.00", currency: "INR" },
          // A pseudonymous id of the setup, never their phone or email.
          userInfo: { custId: `C${request.setupId.slice(0, 40)}` },
        },
        ctl,
        { channelId: "WEB" }
      );
      const read = createSchema.safeParse(answer.json);
      const body = read.success ? read.data.body : undefined;
      if (
        !body?.txnToken ||
        !body.subscriptionId ||
        body.resultInfo.resultStatus !== "S"
      ) {
        return refused("the subscription", answer.status);
      }
      // Our own page posts the token to Paytm's payment page (integration request PZ-6).
      const page = new URL("/pay/setup/paytm", request.returnUrl);
      page.searchParams.set("mid", mid);
      page.searchParams.set("orderId", orderId);
      page.searchParams.set("txnToken", body.txnToken);
      page.searchParams.set("back", request.returnUrl);
      return {
        url: page.toString(),
        setupRef: `${body.subscriptionId}|${orderId}`,
      };
    },

    async finishSetup(setupRef, ctl) {
      const { subscriptionId } = splitRef(setupRef);
      const { mid } = keys();
      const answer = await call(
        "/subscription/checkStatus",
        { mid, subsId: subscriptionId },
        ctl,
        {
          tokenType: "AES",
        }
      );
      const read = checkSchema.safeParse(answer.json);
      // Only the status is read; the masked VPA, phone and email in the same answer are dropped.
      const status = read.success ? read.data.body.status : undefined;
      if (answer.status !== 200 || !status)
        return refused("the subscription status", answer.status);
      if (status === "ACTIVE" || status === "AUTHORIZED") {
        return {
          state: "ready",
          token: {
            provider: "paytm",
            tokenRef: subscriptionId,
            display: "UPI AutoPay (Paytm)",
            kind: "upi_autopay",
            // RBI: a pre-debit notice at least 24 hours before each debit.
            instant: false,
          },
        };
      }
      if (status === "INIT" || status === "IN_AUTHORIZATION")
        return { state: "pending" };
      return { state: "failed", reason: status.toLowerCase() };
    },

    async charge(request, ctl) {
      if (request.destination.kind !== "platform") {
        throw new PortError(
          "payments.partner_unsupported",
          "Paytm here pays only our own account."
        );
      }
      const { mid } = keys();
      const orderId = orderIdFor(request.idempotencyKey);
      const referenceId = noticeIdFor(request.idempotencyKey);
      const debitAt = deps.now() + dayMs + 3_600_000;
      const debit = ist(debitAt);
      const notice = await call(
        "/subscription/preNotify",
        {
          mid,
          subsId: request.token.tokenRef,
          txnAmount: rupees(request.amount.amountMinor),
          txnDate: debit.dmy,
          txnMessage: "Agentpayment",
          referenceId,
        },
        ctl,
        { tokenType: "AES" }
      );
      const noticed = noticeSchema.safeParse(notice.json);
      const code = noticed.success
        ? noticed.data.body.resultInfo.code
        : undefined;
      // 3006 sent; 3049 and 3046: this very notice was sent before, on an earlier try.
      if (code !== "3006" && code !== "3049" && code !== "3046") {
        return {
          status: "failed",
          providerPaymentId: orderId,
          failureCode: `notice_${code ?? String(notice.status)}`,
        };
      }
      const answer = await call(
        `/subscription/renew?mid=${encodeURIComponent(mid)}&orderId=${encodeURIComponent(orderId)}`,
        {
          mid,
          orderId,
          subscriptionId: request.token.tokenRef,
          txnAmount: {
            value: rupees(request.amount.amountMinor),
            currency: "INR",
          },
          prenotifyReferenceId: referenceId,
          debitDate: `${debit.ymd} ${debit.time}`,
        },
        ctl
      );
      const read = renewSchema.safeParse(answer.json);
      if (!read.success) {
        if (answer.status >= 200 && answer.status < 300)
          return unreadableCharge("the collection");
        return refused("the collection", answer.status);
      }
      const info = read.data.body.resultInfo;
      if (info.resultStatus !== "S") {
        return {
          status: "failed",
          providerPaymentId: orderId,
          failureCode: info.resultCode ?? "failed",
        };
      }
      return {
        status: "scheduled",
        providerPaymentId: orderId,
        debitOn: new Date(debitAt).toISOString(),
      };
    },

    async findByKey(lookup, ctl) {
      const orderId = orderIdFor(lookup.idempotencyKey);
      const body = await readOrder(orderId, ctl);
      return resultOf(
        body.resultInfo.resultStatus,
        orderId,
        body.resultInfo.resultCode
      );
    },

    // Cancel Subscription (AES token type): a closed subscription runs no collection, an accepted
    // one included. One no longer active there counts as stopped once its status says so.
    async cancelMandate(token, ctl) {
      const { mid } = keys();
      const subsId = token.tokenRef;
      const answer = await call("/subscription/cancel", { mid, subsId }, ctl, {
        tokenType: "AES",
      });
      const read = renewSchema.safeParse(answer.json);
      if (
        answer.status === 200 &&
        read.data?.body.resultInfo.resultStatus === "S"
      )
        return;
      const now = await call(
        "/subscription/checkStatus",
        { mid, subsId },
        ctl,
        {
          tokenType: "AES",
        }
      );
      // Only the status is read; the masked VPA, phone and email in the same answer are dropped.
      const status = checkSchema.safeParse(now.json).data?.body.status ?? "";
      if (now.status === 200 && endedStatuses.has(status)) return;
      refused("the cancel", answer.status);
    },

    async status(providerPaymentId, ctl) {
      const body = await readOrder(providerPaymentId, ctl);
      return (
        resultOf(
          body.resultInfo.resultStatus,
          providerPaymentId,
          body.resultInfo.resultCode
        ) ?? refused("the order status", 404)
      );
    },

    async refund(request, ctl) {
      const { mid } = keys();
      const refId = refundIdFor(request.idempotencyKey);
      // Read back first, so a retry after a lost answer finds the first refund.
      const earlier = await call(
        "/v2/refund/status",
        { mid, orderId: request.providerPaymentId, refId },
        ctl
      );
      const seen = refundSchema.safeParse(earlier.json);
      if (earlier.status === 200 && seen.success && seen.data.body.refundId) {
        return {
          status: refundStatusOf(seen.data.body.resultInfo.resultStatus),
          providerRefundId: seen.data.body.refundId,
          amount: request.amount,
        };
      }
      const order = await readOrder(request.providerPaymentId, ctl);
      if (!order.txnId) return refused("the refund (no transaction)", 404);
      const answer = await call(
        "/refund/apply",
        {
          mid,
          txnType: "REFUND",
          orderId: request.providerPaymentId,
          txnId: order.txnId,
          refId,
          refundAmount: rupees(request.amount.amountMinor),
        },
        ctl
      );
      const read = refundSchema.safeParse(answer.json);
      if (answer.status !== 200 || !read.success)
        return refused("the refund", answer.status);
      return {
        status: refundStatusOf(read.data.body.resultInfo.resultStatus),
        providerRefundId: read.data.body.refundId ?? refId,
        amount: request.amount,
      };
    },
  };
}
