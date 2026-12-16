import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeCashfree } from "@tests/helpers/pay-fakes/india";
import { cashfreeMandatesDefinition } from "./definition";

const fake = new FakeCashfree();
const token = {
  provider: "cashfree",
  tokenRef: "subcontract",
  display: "test",
  kind: "upi_autopay",
  instant: false,
} as const;

describeAdapterContract("cashfree-mandates", {
  definition: cashfreeMandatesDefinition,
  env: {
    CASHFREE_CLIENT_ID: "TEST-contract",
    CASHFREE_CLIENT_SECRET: "cfsk_ma_test_contract",
  },
  expectedHost: "sandbox.cashfree.com",
  respond: (request) =>
    fake.wire.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  async exercise(port, ctl) {
    const payments = port;
    fake.subscriptions.set("subcontract", {
      subscription_id: "subcontract",
      subscription_status: "ACTIVE",
      subscription_session_id: "sess",
    });
    const paid = await payments.charge(
      {
        token,
        amount: { amountMinor: 10_000, currency: "INR" },
        description: "contract",
        idempotencyKey: "a".repeat(64),
        destination: { kind: "platform" },
      },
      ctl
    );
    await payments.status(paid.providerPaymentId, ctl);
  },
});
