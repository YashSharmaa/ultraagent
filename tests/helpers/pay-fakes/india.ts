/**
 * Fakes of the Indian processors' documented APIs, for payments under a mandate: Razorpay's orders,
 * recurring payments and refunds; Cashfree's subscriptions and charges; PayU's postservice commands.
 * Each counts the money it actually moved. Debits a pre-debit notice must precede start as
 * scheduled and are settled by `settleAll`, as the processors' own schedules settle them later.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  FakeWire,
  formOf,
  json,
  numberField,
  readJson,
  textField,
} from "./common";
import type { FakeBody, FakeRequest } from "./common";

// Razorpay --------------------------------------------------------------------

export class FakeRazorpay {
  charges = 0;
  refunds = 0;
  readonly orders = new Map<
    string,
    {
      id: string;
      amount: number;
      currency: string;
      receipt: string;
      status: string;
    }
  >();
  readonly payments = new Map<
    string,
    {
      id: string;
      status: string;
      amount: number;
      currency: string;
      order_id: string;
      method: string;
      token_id: string;
      customer_id: string;
    }
  >();
  readonly refundsBy = new Map<
    string,
    {
      id: string;
      amount: number;
      currency: string;
      status: string;
      receipt: string;
    }[]
  >();
  readonly invoices = new Map<
    string,
    {
      id: string;
      status: string;
      payment_id?: string;
      customer_id: string;
      short_url: string;
    }
  >();
  #seq = 0;
  readonly wire = new FakeWire((request) => this.#handle(request));

  #id(prefix: string) {
    this.#seq += 1;
    return `${prefix}_T${String(this.#seq).padStart(8, "0")}`;
  }

  /** The person approves the registration link in their UPI app. */
  approveRegistration(invoiceId: string) {
    const invoice = this.invoices.get(invoiceId);
    if (!invoice) return;
    const id = this.#id("pay");
    this.payments.set(id, {
      id,
      status: "captured",
      amount: 100,
      currency: "INR",
      order_id: "",
      method: "upi",
      token_id: "token_TUPI0001",
      customer_id: invoice.customer_id,
    });
    invoice.status = "paid";
    invoice.payment_id = id;
  }

  /** The debit day comes: every scheduled debit goes through. */
  settleAll() {
    for (const payment of this.payments.values()) {
      if (payment.status === "created") {
        payment.status = "captured";
        this.charges += 1;
      }
    }
  }

  #handle(request: FakeRequest) {
    if (
      !(request.headers.authorization ?? "").startsWith(
        `Basic ${btoa("rzp_test_")}`.slice(0, 10)
      )
    ) {
      return json(401, {
        error: {
          code: "BAD_REQUEST_ERROR",
          description: "Authentication failed",
        },
      });
    }
    const path = request.url.pathname;
    const body = readJson(request.body);
    if (
      request.method === "POST" &&
      path === "/v1/subscription_registration/auth_links"
    ) {
      const id = this.#id("inv");
      this.invoices.set(id, {
        id,
        status: "issued",
        customer_id: "cust_T0001",
        short_url: `https://rzp.io/i/${id}`,
      });
      return json(200, {
        id,
        short_url: `https://rzp.io/i/${id}`,
        status: "issued",
        customer_id: "cust_T0001",
      });
    }
    const invoice = /^\/v1\/invoices\/([^/]+)$/u.exec(path);
    if (invoice) {
      const found = this.invoices.get(invoice[1] ?? "");
      return found
        ? json(200, found)
        : json(400, { error: { code: "BAD_REQUEST_ERROR" } });
    }
    if (request.method === "GET" && path === "/v1/orders") {
      const receipt = request.url.searchParams.get("receipt");
      return json(200, {
        entity: "collection",
        items: [...this.orders.values()].filter(
          (order) => order.receipt === receipt
        ),
      });
    }
    if (request.method === "POST" && path === "/v1/orders") {
      const id = this.#id("order");
      const made = {
        id,
        amount: numberField.parse(body.amount),
        currency: textField.parse(body.currency),
        receipt: textField.parse(body.receipt),
        status: "created",
      };
      this.orders.set(id, made);
      return json(200, made);
    }
    const orderPayments = /^\/v1\/orders\/([^/]+)\/payments$/u.exec(path);
    if (orderPayments) {
      return json(200, {
        entity: "collection",
        items: [...this.payments.values()].filter(
          (payment) => payment.order_id === orderPayments[1]
        ),
      });
    }
    if (request.method === "POST" && path === "/v1/payments/create/recurring") {
      const order = this.orders.get(textField.parse(body.order_id));
      if (
        !order ||
        body.recurring !== true ||
        !body.email ||
        !body.contact ||
        !body.token
      ) {
        return json(400, { error: { code: "BAD_REQUEST_ERROR" } });
      }
      // One debit per order, as an order is paid once.
      if (
        [...this.payments.values()].some(
          (payment) =>
            payment.order_id === order.id && payment.status !== "failed"
        )
      ) {
        return json(400, {
          error: {
            code: "BAD_REQUEST_ERROR",
            description: "Order already paid",
          },
        });
      }
      const id = this.#id("pay");
      this.payments.set(id, {
        id,
        status: "created",
        amount: order.amount,
        currency: "INR",
        order_id: order.id,
        method: "upi",
        token_id: textField.parse(body.token),
        customer_id: textField.parse(body.customer_id),
      });
      order.status = "attempted";
      return json(200, {
        razorpay_payment_id: id,
        razorpay_order_id: order.id,
      });
    }
    const refunds = /^\/v1\/payments\/([^/]+)\/refunds$/u.exec(path);
    if (refunds)
      return json(200, {
        entity: "collection",
        items: this.refundsBy.get(refunds[1] ?? "") ?? [],
      });
    const refund = /^\/v1\/payments\/([^/]+)\/refund$/u.exec(path);
    if (request.method === "POST" && refund) {
      const payment = this.payments.get(refund[1] ?? "");
      if (payment?.status !== "captured")
        return json(400, { error: { code: "BAD_REQUEST_ERROR" } });
      const made = {
        id: this.#id("rfnd"),
        amount: numberField.parse(body.amount),
        currency: "INR",
        status: "processed",
        receipt: textField.parse(body.receipt),
      };
      this.refundsBy.set(payment.id, [
        ...(this.refundsBy.get(payment.id) ?? []),
        made,
      ]);
      this.refunds += 1;
      return json(200, made);
    }
    const payment = /^\/v1\/payments\/([^/]+)$/u.exec(path);
    if (payment) {
      const found = this.payments.get(payment[1] ?? "");
      return found
        ? json(200, found)
        : json(400, { error: { code: "BAD_REQUEST_ERROR" } });
    }
    return json(404, { error: { code: "NOT_FOUND" } });
  }
}

// Cashfree --------------------------------------------------------------------

export class FakeCashfree {
  charges = 0;
  refunds = 0;
  readonly subscriptions = new Map<
    string,
    {
      subscription_id: string;
      subscription_status: string;
      subscription_session_id: string;
    }
  >();
  readonly payments = new Map<
    string,
    {
      payment_id: string;
      subscription_id: string;
      payment_amount: number;
      payment_status: string;
      payment_schedule_date?: string;
      payment_type: string;
    }
  >();
  readonly refundsMade = new Map<
    string,
    { refund_id: string; refund_amount: number; refund_status: string }
  >();
  readonly #idempotent = new Map<string, string>();
  readonly wire = new FakeWire((request) => this.#handle(request));

  activate(subscriptionId: string) {
    const found = this.subscriptions.get(subscriptionId);
    if (found) found.subscription_status = "ACTIVE";
  }

  settleAll() {
    for (const payment of this.payments.values()) {
      if (
        payment.payment_type === "CHARGE" &&
        payment.payment_status === "INITIALIZED"
      ) {
        payment.payment_status = "SUCCESS";
        this.charges += 1;
      }
    }
  }

  #handle(request: FakeRequest) {
    if (request.url.host !== "sandbox.cashfree.com")
      return json(401, { message: "wrong environment" });
    if (!request.headers["x-client-id"] || !request.headers["x-api-version"])
      return json(401, { message: "auth" });
    const path = request.url.pathname.replace(/^\/pg/u, "");
    const body = readJson(request.body);
    const key = request.headers["x-idempotency-key"];
    if (
      key &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(
        key
      )
    ) {
      return json(400, { message: "x-idempotency-key must be a UUID" });
    }
    if (request.method === "POST" && key) {
      const saved = this.#idempotent.get(key);
      if (saved) return new Response(saved, { status: 200 });
    }
    const respond = (status: number, value: FakeBody) => {
      if (request.method === "POST" && key && status === 200)
        this.#idempotent.set(key, JSON.stringify(value));
      return json(status, value);
    };
    if (request.method === "POST" && path === "/subscriptions") {
      const id = textField.parse(body.subscription_id);
      const made = {
        subscription_id: id,
        subscription_status: "INITIALIZED",
        subscription_session_id: `sess_${id}`,
      };
      this.subscriptions.set(id, made);
      return respond(200, made);
    }
    if (request.method === "POST" && path === "/subscriptions/pay") {
      const sub = this.subscriptions.get(textField.parse(body.subscription_id));
      if (!sub) return json(404, { message: "subscription not found" });
      const id = textField.parse(body.payment_id);
      if (this.payments.has(id))
        return json(409, { message: "payment_id already exists" });
      if (
        body.payment_type === "CHARGE" &&
        sub.subscription_status !== "ACTIVE"
      )
        return json(400, { message: "not active" });
      if (
        body.payment_method &&
        JSON.stringify(body.payment_method).includes("card_number")
      ) {
        return json(400, { message: "card in body" });
      }
      const made = {
        payment_id: id,
        subscription_id: sub.subscription_id,
        payment_amount: numberField.parse(body.payment_amount ?? 1),
        payment_status: "INITIALIZED",
        payment_schedule_date:
          body.payment_schedule_date === undefined
            ? undefined
            : textField.parse(body.payment_schedule_date),
        payment_type: textField.parse(body.payment_type),
        data:
          body.payment_type === "AUTH"
            ? { url: `upi://mandate?pa=cashfree@test&tr=${id}` }
            : {},
      };
      this.payments.set(id, made);
      return respond(200, made);
    }
    const payment = /^\/subscriptions\/([^/]+)\/payments\/([^/]+)$/u.exec(path);
    if (payment) {
      const found = this.payments.get(payment[2] ?? "");
      return found ? json(200, found) : json(404, { message: "not found" });
    }
    const refundOne = /^\/subscriptions\/([^/]+)\/refunds\/([^/]+)$/u.exec(
      path
    );
    if (request.method === "GET" && refundOne) {
      const found = this.refundsMade.get(refundOne[2] ?? "");
      return found ? json(200, found) : json(404, { message: "not found" });
    }
    if (
      request.method === "POST" &&
      /^\/subscriptions\/[^/]+\/refunds$/u.test(path)
    ) {
      const paid = this.payments.get(textField.parse(body.payment_id));
      if (paid?.payment_status !== "SUCCESS")
        return json(400, { message: "not refundable" });
      const made = {
        refund_id: textField.parse(body.refund_id),
        refund_amount: numberField.parse(body.refund_amount),
        refund_status: "SUCCESS",
      };
      this.refundsMade.set(made.refund_id, made);
      this.refunds += 1;
      return respond(200, made);
    }
    const sub = /^\/subscriptions\/([^/]+)$/u.exec(path);
    if (sub) {
      const found = this.subscriptions.get(sub[1] ?? "");
      return found ? json(200, found) : json(404, { message: "not found" });
    }
    return json(404, { message: "no route" });
  }
}

// PayU ------------------------------------------------------------------------

const noticeVars = z.looseObject({
  authPayuId: z.string(),
  requestId: z.string(),
  debitDate: z.string(),
  amount: z.string(),
});
const siVars = z.looseObject({
  authpayuid: z.string(),
  txnid: z.string(),
  amount: z.string(),
});

const sha512 = (text: string) =>
  createHash("sha512").update(text).digest("hex");

export class FakePayu {
  charges = 0;
  refunds = 0;
  readonly notices = new Map<
    string,
    { authPayuId: string; debitDate: string; amount: string }
  >();
  readonly transactions = new Map<
    string,
    { status: string; mihpayid: string; amt: string; mode: string }
  >();
  readonly #refundTokens = new Set<string>();
  #seq = 0;
  readonly wire = new FakeWire((request) => this.#handle(request));

  constructor(
    readonly key: string,
    readonly salt: string
  ) {}

  /** The person finishes PayU's hosted checkout with `si=1`: the registration's mihpayid is the SI. */
  register(txnid: string) {
    this.#seq += 1;
    this.transactions.set(txnid, {
      status: "success",
      mihpayid: `40300${String(this.#seq).padStart(5, "0")}`,
      amt: "1.00",
      mode: "UPI",
    });
  }

  #handle(request: FakeRequest) {
    if (request.url.host !== "test.payu.in")
      return json(401, { status: 0, msg: "wrong environment" });
    const form = formOf(request.body);
    const command = form.command ?? "";
    if (
      form.hash !==
      sha512(`${this.key}|${command}|${form.var1 ?? ""}|${this.salt}`)
    ) {
      return json(200, { status: 0, msg: "Invalid Hash." });
    }
    if (command === "verify_payment") {
      const txnid = form.var1 ?? "";
      const found = this.transactions.get(txnid);
      return json(200, {
        status: 1,
        transaction_details: { [txnid]: found ?? { status: "Not Found" } },
      });
    }
    if (command === "pre_debit_SI") {
      const var1 = noticeVars.parse(readJson(form.var1 ?? "{}"));
      this.notices.set(var1.requestId, var1);
      return json(200, { status: 1, message: "Pre-debit notification sent" });
    }
    if (command === "si_transaction") {
      const var1 = siVars.parse(readJson(form.var1 ?? "{}"));
      if (!this.notices.has(var1.txnid))
        return json(200, {
          status: 0,
          message: "pre-debit notification missing",
        });
      if (this.transactions.has(var1.txnid))
        return json(200, { status: 0, message: "Duplicate txnid" });
      this.#seq += 1;
      const made = {
        status: "captured",
        mihpayid: `40400${String(this.#seq).padStart(5, "0")}`,
        amt: var1.amount,
        mode: "UPI",
      };
      this.transactions.set(var1.txnid, made);
      this.charges += 1;
      return json(200, {
        status: 1,
        message: "Transaction processed",
        details: { [var1.txnid]: { ...made, transactionid: var1.txnid } },
      });
    }
    if (command === "cancel_refund_transaction") {
      const token = form.var2 ?? "";
      if (this.#refundTokens.has(token))
        return json(200, { status: 0, msg: "Duplicate token" });
      this.#refundTokens.add(token);
      this.refunds += 1;
      return json(200, {
        status: 1,
        msg: "Refund Request Queued",
        request_id: `rq${token}`,
      });
    }
    return json(200, { status: 0, msg: "unknown command" });
  }
}
