/**
 * PayU India, for payments under a mandate (round 2, PY; decisions PM7, PM8, PM11). The person
 * registers a standing instruction (SI) on PayU's own hosted checkout, reached by a form post from
 * our page with `si=1` and the mandate's cap and end date, so the card or UPI details are typed at
 * PayU. The registration's `mihpayid` is the `authpayuid` every later debit names.
 *
 * PayU wants a pre-debit notification before each recurring debit (`pre_debit_SI`), and the debit
 * (`si_transaction`) afterwards. So `charge` sends the notice and returns `scheduled`; `status`, once
 * the debit day has come, checks for the transaction by its id and makes it only when there is none.
 * The transaction id comes from our key, and PayU refuses a repeated txnid, so a retry never debits
 * twice. Everything PayU needs later rides in the payment id we hand back, so nothing is kept here.
 *
 * The test host until the live switch is on.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ChargeResult,
  MandatePaymentsPort,
} from "@core/ports/mandate-payments";

const hosts = {
  test: { api: "https://test.payu.in", pay: "https://test.payu.in/_payment" },
  live: { api: "https://info.payu.in", pay: "https://secure.payu.in/_payment" },
} as const;
const callLimitMs = 15_000;
const dayMs = 24 * 60 * 60 * 1000;
/** PayU's own advice: the notice goes at least 48 hours before a UPI debit. */
const noticeDays = 2;

function sha512(text: string) {
  return createHash("sha512").update(text).digest("hex");
}

/** PayU's txnid is at most 25 characters. */
const txnOf = (key: string) => `t${key.slice(0, 24)}`;
const major = (minor: number) => (minor / 100).toFixed(2);

const transactionSchema = z.looseObject({
  status: z.string(),
  mihpayid: z.union([z.string(), z.number()]).optional(),
  payuid: z.union([z.string(), z.number()]).optional(),
  transactionid: z.string().optional(),
  amt: z.string().optional(),
  amount: z.union([z.string(), z.number()]).optional(),
  field9: z.string().optional(),
  card_no: z.string().optional(),
  mode: z.string().optional(),
});

const verifySchema = z.looseObject({
  status: z.union([z.number(), z.string()]),
  transaction_details: z.record(z.string(), transactionSchema).optional(),
});

const siSchema = z.looseObject({
  status: z.union([z.number(), z.string()]),
  message: z.string().optional(),
  details: z.record(z.string(), transactionSchema).optional(),
});

const noticeSchema = z.looseObject({
  status: z.union([z.number(), z.string()]),
  message: z.string().optional(),
});

const refundSchema = z.looseObject({
  status: z.union([z.number(), z.string()]),
  msg: z.string().optional(),
  request_id: z.union([z.string(), z.number()]).optional(),
});

/** What a payment id carries: our txnid, the SI's authpayuid, the amount and the debit day. */
function packId(parts: {
  txnid: string;
  authpayuid: string;
  amountMinor: number;
  debitOn: string;
}) {
  return [
    parts.txnid,
    parts.authpayuid,
    String(parts.amountMinor),
    parts.debitOn,
  ].join("|");
}
function unpackId(id: string) {
  const [txnid = "", authpayuid = "", amount = "0", debitOn = ""] =
    id.split("|");
  return { txnid, authpayuid, amountMinor: Number(amount), debitOn };
}

function stateOf(status: string): ChargeResult["status"] {
  const value = status.toLowerCase();
  if (value === "captured" || value === "success") return "succeeded";
  if (
    value === "failed" ||
    value === "failure" ||
    value === "bounced" ||
    value === "dropped" ||
    value === "usercancelled"
  ) {
    return "failed";
  }
  return "pending";
}

export function createPayuMandatePort(deps: AdapterDeps): MandatePaymentsPort {
  const key = deps.env.PAYU_MERCHANT_KEY ?? "";
  const salt = deps.env.PAYU_MERCHANT_SALT ?? "";
  const host =
    deps.env.PAY_MANDATES_PAYU_LIVE === "on" ? hosts.live : hosts.test;

  async function command<T extends z.ZodType>(
    name: string,
    vars: readonly string[],
    schema: T,
    ctl: Ctl
  ): Promise<z.infer<T>> {
    const [var1 = ""] = vars;
    const form = new URLSearchParams({
      key,
      command: name,
      hash: sha512(`${key}|${name}|${var1}|${salt}`),
    });
    vars.forEach((value, index) => {
      form.append(`var${String(index + 1)}`, value);
    });
    const response = await deps
      .fetch(`${host.api}/merchant/postservice.php?form=2`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payments.unreachable", "PayU did not answer.", {
          cause,
          retryable: true,
        });
      });
    if (response.status === 429 || response.status >= 500) {
      throw new PortError(
        "payments.status",
        `PayU answered ${String(response.status)}.`,
        {
          retryable: true,
        }
      );
    }
    const parsed = schema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!response.ok || !parsed.success) {
      throw new PortError(
        "payments.unreadable",
        "PayU's answer did not parse.",
        {
          retryable: response.ok,
        }
      );
    }
    return parsed.data;
  }

  async function verify(txnid: string, ctl: Ctl) {
    const verified = await command(
      "verify_payment",
      [txnid],
      verifySchema,
      ctl
    );
    const found = verified.transaction_details?.[txnid];
    return found && found.status.toLowerCase() !== "not found"
      ? found
      : undefined;
  }

  async function debitIfDue(id: string, ctl: Ctl): Promise<ChargeResult> {
    const parts = unpackId(id);
    const found = await verify(parts.txnid, ctl);
    if (found) return { status: stateOf(found.status), providerPaymentId: id };
    if (Date.parse(`${parts.debitOn}T00:00:00+05:30`) > deps.now()) {
      return {
        status: "scheduled",
        providerPaymentId: id,
        debitOn: parts.debitOn,
      };
    }
    const result = await command(
      "si_transaction",
      [
        JSON.stringify({
          authpayuid: parts.authpayuid,
          amount: major(parts.amountMinor),
          txnid: parts.txnid,
          // PayU lists these as required for card SI; the registration already holds the payer.
          firstname: "",
          lastname: "",
          address1: "",
          city: "",
          state: "",
          country: "",
          zipcode: "",
        }),
      ],
      siSchema,
      ctl
    );
    const detail = result.details?.[parts.txnid];
    return {
      status: detail ? stateOf(detail.status) : "failed",
      providerPaymentId: id,
      failureCode: detail ? undefined : (result.message ?? "si_failed"),
    };
  }

  return {
    provider: "payu",
    currencies: ["INR"],
    partnerPayouts: false,

    async startSetup(request) {
      const payer = request.payer;
      if (!payer?.name || !payer.email || !payer.phone) {
        throw new PortError(
          "payments.payer_missing",
          "PayU's checkout registers a standing instruction with the payer's name, email and phone."
        );
      }
      const txnid = txnOf(request.setupId);
      // The first debit is ₹1, the payer's own authentication of the instruction.
      const amount = "1.00";
      const productinfo = request.description.slice(0, 100);
      const siDetails = JSON.stringify({
        billingAmount: major(request.maxAmount.amountMinor),
        billingCurrency: request.maxAmount.currency,
        billingCycle: "ADHOC",
        billingInterval: 1,
        paymentStartDate: new Date(deps.now()).toISOString().slice(0, 10),
        paymentEndDate: request.expiresAt.slice(0, 10),
      });
      const hash = sha512(
        [
          key,
          txnid,
          amount,
          productinfo,
          payer.name,
          payer.email,
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          siDetails,
          salt,
        ].join("|")
      );
      return {
        url: host.pay,
        setupRef: txnid,
        post: {
          fields: {
            key,
            txnid,
            amount,
            productinfo,
            firstname: payer.name,
            email: payer.email,
            phone: payer.phone,
            surl: request.returnUrl,
            furl: request.returnUrl,
            api_version: "7",
            si: "1",
            si_details: siDetails,
            hash,
          },
        },
      };
    },

    async finishSetup(setupRef, ctl) {
      const found = await verify(setupRef, ctl);
      if (!found) return { state: "pending" };
      const state = stateOf(found.status);
      if (state === "failed") return { state: "failed", reason: found.status };
      if (state !== "succeeded") return { state: "pending" };
      const authpayuid = String(found.mihpayid ?? found.payuid ?? "");
      if (!authpayuid) return { state: "failed", reason: "no_authpayuid" };
      const upi = (found.mode ?? "").toUpperCase() === "UPI";
      return {
        state: "ready",
        token: {
          provider: "payu",
          tokenRef: authpayuid,
          display: upi ? "UPI AutoPay" : "Card standing instruction",
          kind: upi ? "upi_autopay" : "card",
          instant: false,
        },
      };
    },

    async charge(request, ctl) {
      if (request.destination.kind === "partner") {
        throw new PortError(
          "payments.partner_unsupported",
          "PayU standing instructions pay the operator only."
        );
      }
      const txnid = txnOf(request.idempotencyKey);
      const debitOn = new Date(deps.now() + noticeDays * dayMs)
        .toISOString()
        .slice(0, 10);
      const id = packId({
        txnid,
        authpayuid: request.token.tokenRef,
        amountMinor: request.amount.amountMinor,
        debitOn,
      });
      const notice = await command(
        "pre_debit_SI",
        [
          JSON.stringify({
            authPayuId: request.token.tokenRef,
            requestId: txnid,
            debitDate: debitOn,
            amount: major(request.amount.amountMinor),
          }),
        ],
        noticeSchema,
        ctl
      );
      if (String(notice.status) !== "1") {
        return {
          status: "failed",
          providerPaymentId: id,
          failureCode: notice.message ?? "pre_debit_refused",
        };
      }
      return { status: "scheduled", providerPaymentId: id, debitOn };
    },

    async findByKey({ idempotencyKey }, ctl) {
      const txnid = txnOf(idempotencyKey);
      const found = await verify(txnid, ctl);
      return found
        ? { status: stateOf(found.status), providerPaymentId: txnid }
        : undefined;
    },

    // PayU makes a debit only when our `status` call asks for it on the debit day, and the desk
    // never asks that under a revoked mandate (it only looks the debit up), so nothing waits there
    // (cold audit 116).
    async cancelMandate() {
      // Nothing to stop at the processor.
    },

    async status(providerPaymentId, ctl) {
      return debitIfDue(providerPaymentId, ctl);
    },

    async refund(request, ctl) {
      const { txnid } = unpackId(request.providerPaymentId);
      const found = await verify(txnid, ctl);
      const mihpayid = String(found?.mihpayid ?? "");
      if (!mihpayid)
        throw new PortError("payments.not_found", "PayU has no such payment.");
      // The refund's own token is unique per refund, and PayU refuses a repeated one.
      const token = `r${request.idempotencyKey.slice(0, 22)}`;
      const refund = await command(
        "cancel_refund_transaction",
        [mihpayid, token, major(request.amount.amountMinor)],
        refundSchema,
        ctl
      );
      const ok = String(refund.status) === "1";
      return {
        status: ok ? "pending" : "failed",
        providerRefundId: String(refund.request_id ?? token),
        amount: request.amount,
      };
    },
  };
}
