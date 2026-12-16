import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeRazorpay } from "@tests/helpers/pay-fakes/india";
import { razorpayMandatesDefinition } from "./definition";

const fake = new FakeRazorpay();

describeAdapterContract("razorpay-mandates", {
  definition: razorpayMandatesDefinition,
  env: {
    RAZORPAY_KEY_ID: "rzp_test_contract01",
    RAZORPAY_KEY_SECRET: "contract-secret",
  },
  expectedHost: "api.razorpay.com",
  respond: (request) =>
    fake.wire.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  async exercise(port, ctl) {
    const payments = port;
    // Razorpay's recurring debit itself carries the payer's email and phone, which its API requires
    // (declared under chosen-seller), so the contract exercises the calls that carry nobody.
    fake.payments.set("pay_TCONTRACT1", {
      id: "pay_TCONTRACT1",
      status: "captured",
      amount: 10_000,
      currency: "INR",
      order_id: "order_TCONTRACT1",
      method: "upi",
      token_id: "token_TUPI0001",
      customer_id: "cust_T0001",
    });
    await payments.findByKey(
      {
        idempotencyKey: "a".repeat(64),
        amount: { amountMinor: 10_000, currency: "INR" },
      },
      ctl
    );
    await payments.status("pay_TCONTRACT1", ctl);
    await payments.refund(
      {
        providerPaymentId: "pay_TCONTRACT1",
        amount: { amountMinor: 5_000, currency: "INR" },
        idempotencyKey: "b".repeat(64),
      },
      ctl
    );
  },
});
