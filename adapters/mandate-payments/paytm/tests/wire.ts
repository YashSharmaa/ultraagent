/**
 * A fake Paytm PG (staging), in the documented shapes of subscription create, status, pre-notify,
 * renew, order status and refunds, and checking every request's checksum the way Paytm does: AES
 * decrypt, then sha256 of the body and the salt. Made-up ids and amounts.
 */
import { createDecipheriv, createHash } from "node:crypto";
import type { JsonObject } from "@core/control-plane/types";
import { readWire } from "@tests/helpers/mandate-rails";
import type { FakeProcessor } from "@tests/helpers/mandate-rails";

/** Made up, 16 characters, for these tests only. */
export const merchantKey = "fake_key".repeat(2);

function checksumHolds(bodyText: string, signature: string) {
  try {
    const decipher = createDecipheriv(
      "aes-128-cbc",
      Buffer.from(merchantKey),
      Buffer.from("@@@@&&&&####$$$$")
    );
    const plain = Buffer.concat([
      decipher.update(Buffer.from(signature, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const salt = plain.slice(-4);
    return (
      plain ===
      `${createHash("sha256").update(`${bodyText}|${salt}`).digest("hex")}${salt}`
    );
  } catch {
    return false;
  }
}

function ok(body: JsonObject) {
  return Response.json({ head: { responseTimestamp: "0" }, body });
}

export function fakePaytm() {
  const subscriptions = new Map<string, { status: string; maxPaise: number }>();
  const notices = new Set<string>();
  const orders = new Map<
    string,
    {
      status: string;
      paise: number;
      refunded: number;
      txnId: string;
      subsId: string;
    }
  >();
  const refundsByRef = new Map<string, { refundId: string; status: string }>();
  const typed: string[] = [];
  let charges = 0;
  let refunds = 0;
  let dropNext = false;
  let counter = 0;
  let badSignatures = 0;
  const seen: { path: string; text: string }[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { url, text, read } = await readWire(input, init);
    seen.push({ path: url.pathname, text });
    if (url.host !== "securestage.paytmpayments.com")
      return new Response(null, { status: 599 });
    // The signed body is the exact text between `{"body":` and `,"head":`.
    const bodyText = text.slice(
      '{"body":'.length,
      text.lastIndexOf(',"head":')
    );
    if (!checksumHolds(bodyText, read.str("head.signature"))) {
      badSignatures += 1;
      return ok({
        resultInfo: {
          resultStatus: "F",
          resultCode: "2005",
          resultMsg: "Checksum invalid",
        },
      });
    }
    const path = url.pathname;
    if (path === "/subscription/create") {
      counter += 1;
      const id = `SUB${String(counter)}`;
      subscriptions.set(id, {
        status: "INIT",
        maxPaise: Math.round(read.num("body.subscriptionMaxAmount") * 100),
      });
      return ok({
        resultInfo: { resultStatus: "S", resultCode: "0000" },
        txnToken: `tok${String(counter)}`,
        subscriptionId: id,
      });
    }
    if (path === "/subscription/checkStatus") {
      const sub = subscriptions.get(read.str("body.subsId"));
      return ok({
        resultInfo: { resultStatus: sub ? "SUCCESS" : "FAILURE" },
        status: sub?.status ?? null,
        // What Paytm also returns, which the adapter must drop.
        custEmailId: "payer@example.com",
        custMobileNo: "9876543210",
        vpa: "sa****er@paytm",
      });
    }
    // Cancel Subscription: the subscription closes, and no collection under it is made.
    if (path === "/subscription/cancel") {
      const sub = subscriptions.get(read.str("body.subsId"));
      if (read.str("head.tokenType") !== "AES" || sub?.status !== "ACTIVE") {
        return ok({
          resultInfo: { resultStatus: "F", resultCode: "3030" },
        });
      }
      sub.status = "CLOSED";
      return ok({
        resultInfo: {
          resultStatus: "S",
          resultCode: "200",
          resultMsg: "Subscription cancelled",
        },
      });
    }
    if (path === "/subscription/preNotify") {
      const reference = read.str("body.referenceId");
      const sub = subscriptions.get(read.str("body.subsId"));
      if (sub?.status !== "ACTIVE")
        return ok({ resultInfo: { code: "3004", status: "FAILURE" } });
      if (Math.round(read.num("body.txnAmount") * 100) > sub.maxPaise) {
        return ok({ resultInfo: { code: "400", status: "FAILURE" } });
      }
      if (notices.has(reference))
        return ok({ resultInfo: { code: "3049", status: "FAILURE" } });
      notices.add(reference);
      return ok({
        resultInfo: { code: "3006", status: "SUCCESS" },
        paytmReferenceId: `PR${reference}`,
      });
    }
    if (path === "/subscription/renew") {
      const orderId = read.str("body.orderId");
      if (!notices.has(read.str("body.prenotifyReferenceId"))) {
        return ok({ resultInfo: { resultStatus: "F", resultCode: "3005" } });
      }
      if (orders.has(orderId))
        return ok({ resultInfo: { resultStatus: "F", resultCode: "325" } });
      counter += 1;
      charges += 1;
      orders.set(orderId, {
        status: "PENDING",
        paise: Math.round(read.num("body.txnAmount.value") * 100),
        refunded: 0,
        txnId: `TXN${String(counter)}`,
        subsId: read.str("body.subscriptionId"),
      });
      if (dropNext) {
        dropNext = false;
        throw new TypeError("fetch failed");
      }
      return ok({
        resultInfo: {
          resultStatus: "S",
          resultCode: "900",
          resultMsg: "Subscription Txn accepted.",
        },
      });
    }
    if (path === "/v3/order/status") {
      const order = orders.get(read.str("body.orderId"));
      if (!order)
        return ok({
          resultInfo: { resultStatus: "TXN_FAILURE", resultCode: "334" },
        });
      return ok({
        resultInfo: { resultStatus: order.status, resultCode: "01" },
        txnId: order.txnId,
      });
    }
    if (path === "/v2/refund/status") {
      const refund = refundsByRef.get(read.str("body.refId"));
      return refund
        ? ok({
            resultInfo: { resultStatus: refund.status },
            refundId: refund.refundId,
          })
        : ok({
            resultInfo: { resultStatus: "TXN_FAILURE", resultCode: "631" },
          });
    }
    if (path === "/refund/apply") {
      const order = orders.get(read.str("body.orderId"));
      const paise = Math.round(read.num("body.refundAmount") * 100);
      if (
        order?.status !== "TXN_SUCCESS" ||
        order.txnId !== read.str("body.txnId") ||
        order.refunded + paise > order.paise
      ) {
        return ok({
          resultInfo: { resultStatus: "TXN_FAILURE", resultCode: "617" },
        });
      }
      counter += 1;
      refunds += 1;
      order.refunded += paise;
      const refund = { refundId: `RF${String(counter)}`, status: "PENDING" };
      refundsByRef.set(read.str("body.refId"), refund);
      return ok({
        resultInfo: { resultStatus: "PENDING", resultCode: "601" },
        ...refund,
      });
    }
    return Response.json({}, { status: 404 });
  };

  const fake: FakeProcessor = {
    charges: () => charges,
    refunds: () => refunds,
    dropNextAnswer: () => {
      dropNext = true;
    },
    typedByPerson: () => typed,
  };

  return {
    fetch,
    fake,
    seen,
    badSignatures: () => badSignatures,
    /** The person approves the subscription on Paytm's page, in their UPI app. */
    approve(setupRef: string) {
      const sub = subscriptions.get(setupRef.split("|")[0] ?? "");
      if (!sub) throw new Error("No such subscription.");
      typed.push("samplepayer@paytm", "9876543210");
      sub.status = "ACTIVE";
    },
    /** The debit date passes and Paytm collects every accepted order whose subscription stands. */
    settleAll() {
      for (const order of orders.values()) {
        if (order.status !== "PENDING") continue;
        order.status =
          subscriptions.get(order.subsId)?.status === "ACTIVE"
            ? "TXN_SUCCESS"
            : "TXN_FAILURE";
      }
    },
  };
}
