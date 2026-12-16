/**
 * A fake PhonePe PG (UAT), in the documented shapes of its OAuth token, AutoPay setup through
 * Standard Checkout, subscription status, redemption notify, order status and refunds. Made-up ids
 * and amounts; the payer's UPI id lives only here, as chosen in their UPI app.
 */
import { readWire } from "@tests/helpers/mandate-rails";
import type { FakeProcessor } from "@tests/helpers/mandate-rails";

export function fakePhonepe(clock: { now: number }) {
  const subscriptions = new Map<string, { state: string; maxAmount: number }>();
  const orders = new Map<
    string,
    {
      state: string;
      amount: number;
      refunded: number;
      validAfter: number;
      subscription: string;
    }
  >();
  const refundsById = new Map<string, { refundId: string; state: string }>();
  const typed: string[] = [];
  let charges = 0;
  let refunds = 0;
  let tokens = 0;
  let dropNext = false;
  let counter = 0;
  const seen: { path: string; headers: Headers; body: unknown }[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { request, url, body, read } = await readWire(input, init);
    seen.push({ path: url.pathname, headers: request.headers, body });
    if (url.host !== "api-preprod.phonepe.com")
      return new Response(null, { status: 599 });
    const path = url.pathname.replace(/^\/apis\/pg-sandbox/u, "");
    if (path === "/v1/oauth/token") {
      if (read.str("grant_type") !== "client_credentials")
        return Response.json({}, { status: 400 });
      tokens += 1;
      return Response.json({
        access_token: `uat-token-${String(tokens)}`,
        expires_at: Math.floor(clock.now / 1000) + 3600,
        token_type: "O-Bearer",
      });
    }
    if (
      !request.headers.get("authorization")?.startsWith("O-Bearer uat-token-")
    ) {
      return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
    }
    if (request.method === "POST" && path === "/checkout/v2/pay") {
      const id = read.str(
        "paymentFlow.subscriptionDetails.merchantSubscriptionId"
      );
      subscriptions.set(id, {
        state: "PENDING",
        maxAmount: read.num("paymentFlow.subscriptionDetails.maxAmount"),
      });
      counter += 1;
      return Response.json({
        orderId: `OMO${String(counter)}`,
        state: "PENDING",
        expireAt: clock.now + 1_200_000,
        redirectUrl: `https://mercury-uat.phonepe.com/transact/autopay?subscription=${id}`,
      });
    }
    const subscription = /^\/subscriptions\/v2\/([^/]+)\/status$/u.exec(path);
    if (
      request.method === "GET" &&
      subscription &&
      subscription[1] !== "order"
    ) {
      const found = subscriptions.get(subscription[1] ?? "");
      return found
        ? Response.json({ state: found.state })
        : Response.json({}, { status: 404 });
    }
    // Cancel Subscription: 204, and the subscription triggers no more debits.
    const cancel = /^\/subscriptions\/v2\/([^/]+)\/cancel$/u.exec(path);
    if (request.method === "POST" && cancel) {
      const found = subscriptions.get(cancel[1] ?? "");
      if (!found) return Response.json({}, { status: 404 });
      if (found.state !== "ACTIVE")
        return Response.json(
          { code: "SUBSCRIPTION_NOT_ACTIVE" },
          { status: 400 }
        );
      found.state = "CANCELLED";
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST" && path === "/subscriptions/v2/notify") {
      const sub = subscriptions.get(
        read.str("paymentFlow.merchantSubscriptionId")
      );
      const merchantOrderId = read.str("merchantOrderId");
      if (sub?.state !== "ACTIVE")
        return Response.json(
          { code: "SUBSCRIPTION_NOT_ACTIVE" },
          { status: 400 }
        );
      if (read.num("amount") > sub.maxAmount)
        return Response.json({ code: "AMOUNT_LIMIT" }, { status: 400 });
      if (orders.has(merchantOrderId))
        return Response.json({ code: "DUPLICATE_ORDER" }, { status: 409 });
      charges += 1;
      counter += 1;
      orders.set(merchantOrderId, {
        state: "NOTIFIED",
        amount: read.num("amount"),
        refunded: 0,
        validAfter: clock.now + 86_400_000,
        subscription: read.str("paymentFlow.merchantSubscriptionId"),
      });
      if (dropNext) {
        dropNext = false;
        throw new TypeError("fetch failed");
      }
      return Response.json({
        orderId: `OMO${String(counter)}`,
        state: "NOTIFICATION_IN_PROGRESS",
        expireAt: clock.now + 172_800_000,
      });
    }
    const order = /^\/subscriptions\/v2\/order\/([^/]+)\/status$/u.exec(path);
    if (request.method === "GET" && order) {
      const found = orders.get(order[1] ?? "");
      if (!found)
        return Response.json({ code: "ORDER_NOT_FOUND" }, { status: 404 });
      return Response.json({
        merchantOrderId: order[1],
        state: found.state === "NOTIFIED" ? "PENDING" : found.state,
        amount: found.amount,
        paymentFlow: {
          type: "SUBSCRIPTION_REDEMPTION",
          validAfter: found.validAfter,
        },
        paymentDetails:
          found.state === "COMPLETED"
            ? [{ transactionId: `TX${order[1] ?? ""}`, state: "COMPLETED" }]
            : [],
      });
    }
    if (request.method === "POST" && path === "/payments/v2/refund") {
      const original = orders.get(read.str("originalMerchantOrderId"));
      const amount = read.num("amount");
      const id = read.str("merchantRefundId");
      if (refundsById.has(id))
        return Response.json({ code: "DUPLICATE_REFUND" }, { status: 409 });
      if (
        original?.state !== "COMPLETED" ||
        original.refunded + amount > original.amount
      ) {
        return Response.json({ code: "INVALID_REFUND" }, { status: 400 });
      }
      refunds += 1;
      counter += 1;
      original.refunded += amount;
      const made = { refundId: `OMR${String(counter)}`, state: "PENDING" };
      refundsById.set(id, made);
      return Response.json({ ...made, amount });
    }
    const refund = /^\/payments\/v2\/refund\/([^/]+)\/status$/u.exec(path);
    if (request.method === "GET" && refund) {
      const found = refundsById.get(refund[1] ?? "");
      return found
        ? Response.json(found)
        : Response.json({ code: "NOT_FOUND" }, { status: 404 });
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
    tokensIssued: () => tokens,
    /** The person approves the AutoPay mandate in their own UPI app. */
    approve(redirectUrl: string) {
      const id = new URL(redirectUrl).searchParams.get("subscription") ?? "";
      const found = subscriptions.get(id);
      if (!found) throw new Error("No such subscription.");
      typed.push("samplepayer@ybl", "9876543210");
      found.state = "ACTIVE";
    },
    /** The notice day passes and PhonePe debits every notified order whose mandate still stands. */
    settleAll() {
      for (const each of orders.values()) {
        if (each.state !== "NOTIFIED") continue;
        each.state =
          subscriptions.get(each.subscription)?.state === "ACTIVE"
            ? "COMPLETED"
            : "FAILED";
      }
    },
  };
}
