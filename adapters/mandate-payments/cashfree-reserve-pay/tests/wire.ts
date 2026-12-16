/**
 * A fake Cashfree subscriptions API (sandbox, 2025-01-01) for UPI Reserve Pay, in its documented
 * shapes: an SBMD subscription, the AUTH that blocks, CHARGE debits against the block, payment and
 * refund reads, and `x-idempotency-key`. Made-up ids, phones and amounts.
 */
import type { JsonObject } from "@core/control-plane/types";
import { readWire } from "@tests/helpers/mandate-rails";
import type { FakeProcessor } from "@tests/helpers/mandate-rails";

export function fakeCashfree() {
  const subscriptions = new Map<
    string,
    { status: string; blockPaise: number; usedPaise: number; category: string }
  >();
  const payments = new Map<
    string,
    { subscription: string; status: string; paise: number; refunded: number }
  >();
  const refundsById = new Map<
    string,
    { refund_id: string; refund_status: string }
  >();
  const byKey = new Map<string, JsonObject>();
  const typed: string[] = [];
  let charges = 0;
  let refunds = 0;
  let dropNext = false;
  const seen: { path: string; headers: Headers; body: unknown }[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { request, url, body, read } = await readWire(input, init);
    seen.push({ path: url.pathname, headers: request.headers, body });
    if (url.host !== "sandbox.cashfree.com")
      return new Response(null, { status: 599 });
    if (
      request.headers.get("x-api-version") !== "2025-01-01" ||
      !request.headers.get("x-client-secret")
    ) {
      return Response.json(
        { message: "authentication failed" },
        { status: 401 }
      );
    }
    const key = request.headers.get("x-idempotency-key");
    if (key && byKey.has(key)) return Response.json(byKey.get(key));
    const remember = (answer: JsonObject) => {
      if (key) byKey.set(key, answer);
      return Response.json(answer);
    };
    const path = url.pathname.replace(/^\/pg/u, "");
    if (request.method === "POST" && path === "/subscriptions") {
      const id = read.str("subscription_id");
      subscriptions.set(id, {
        status: "INITIALISED",
        blockPaise: Math.round(read.num("plan_details.plan_max_amount") * 100),
        usedPaise: 0,
        category: read.str("subscription_meta.category"),
      });
      return remember({
        subscription_id: id,
        cf_subscription_id: `cf-${id}`,
        subscription_status: "INITIALISED",
      });
    }
    if (request.method === "POST" && path === "/subscriptions/pay") {
      const sub = subscriptions.get(read.str("subscription_id"));
      if (!sub)
        return Response.json(
          { message: "subscription not found" },
          { status: 404 }
        );
      if (read.str("payment_type") === "AUTH") {
        return remember({
          payment_id: read.str("payment_id"),
          payment_status: "PENDING",
          data: {
            url: null,
            payload: {
              default: `upi://mandate?pa=cashfree@sandbox&tr=${read.str("payment_id")}`,
            },
          },
        });
      }
      const paise = Math.round(read.num("payment_amount") * 100);
      if (sub.status !== "ACTIVE" || sub.usedPaise + paise > sub.blockPaise) {
        return Response.json(
          { message: "amount exceeds blocked limit" },
          { status: 400 }
        );
      }
      const paymentId = read.str("payment_id");
      if (payments.has(paymentId))
        return Response.json(
          { message: "duplicate payment_id" },
          { status: 409 }
        );
      charges += 1;
      sub.usedPaise += paise;
      payments.set(paymentId, {
        subscription: read.str("subscription_id"),
        status: "PENDING",
        paise,
        refunded: 0,
      });
      if (dropNext) {
        dropNext = false;
        if (key)
          byKey.set(key, { payment_id: paymentId, payment_status: "PENDING" });
        throw new TypeError("fetch failed");
      }
      return remember({
        payment_id: paymentId,
        cf_payment_id: charges,
        payment_status: "PENDING",
        payment_type: "CHARGE",
      });
    }
    const one = /^\/subscriptions\/([^/]+)$/u.exec(path);
    if (request.method === "GET" && one) {
      const sub = subscriptions.get(one[1] ?? "");
      return sub
        ? Response.json({
            subscription_id: one[1],
            subscription_status: sub.status,
          })
        : Response.json({ message: "not found" }, { status: 404 });
    }
    const payment = /^\/subscriptions\/([^/]+)\/payments\/([^/]+)$/u.exec(path);
    if (request.method === "GET" && payment) {
      const found = payments.get(payment[2] ?? "");
      return found && found.subscription === payment[1]
        ? Response.json({
            payment_id: payment[2],
            payment_status: found.status,
          })
        : Response.json({ message: "not found" }, { status: 404 });
    }
    const refundOne = /^\/subscriptions\/([^/]+)\/refunds\/([^/]+)$/u.exec(
      path
    );
    if (request.method === "GET" && refundOne) {
      const found = refundsById.get(refundOne[2] ?? "");
      return found
        ? Response.json(found)
        : Response.json({ message: "not found" }, { status: 404 });
    }
    if (
      request.method === "POST" &&
      /^\/subscriptions\/[^/]+\/refunds$/u.test(path)
    ) {
      const found = payments.get(read.str("payment_id"));
      const paise = Math.round(read.num("refund_amount") * 100);
      if (found?.status !== "SUCCESS" || found.refunded + paise > found.paise) {
        return Response.json(
          { message: "refund not allowed" },
          { status: 400 }
        );
      }
      refunds += 1;
      found.refunded += paise;
      const made = {
        refund_id: read.str("refund_id"),
        refund_status: "PENDING",
      };
      refundsById.set(made.refund_id, made);
      return remember(made);
    }
    return Response.json({ message: "not found" }, { status: 404 });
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
    subscriptions,
    /** The person approves the block in their own UPI app. */
    approve(setupRef: string) {
      const sub = subscriptions.get(setupRef);
      if (!sub) throw new Error("No such subscription.");
      typed.push("samplepayer@okaxis");
      sub.status = "ACTIVE";
    },
    /** Cashfree settles every debit still on its way. */
    settleAll() {
      for (const each of payments.values())
        if (each.status === "PENDING") each.status = "SUCCESS";
    },
  };
}
