import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakePaypal } from "@tests/helpers/pay-fakes/paypal";
import { paypalMandatesDefinition } from "./definition";

const fake = new FakePaypal();
const token = {
  provider: "paypal",
  tokenRef: "VAULT00000001",
  customerRef: "CUST0001",
  display: "test",
  kind: "paypal_wallet",
  instant: true,
} as const;

describeAdapterContract("paypal-mandates", {
  definition: paypalMandatesDefinition,
  env: {
    PAYPAL_CLIENT_ID: "contract-client",
    PAYPAL_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "api-m.sandbox.paypal.com",
  respond: (request) =>
    fake.wire.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  async exercise(port, ctl) {
    const payments = port;
    const paid = await payments.charge(
      {
        token,
        amount: { amountMinor: 1_000, currency: "USD" },
        description: "contract",
        idempotencyKey: "a".repeat(64),
        destination: { kind: "platform" },
      },
      ctl
    );
    await payments.refund(
      {
        providerPaymentId: paid.providerPaymentId,
        captureRef: paid.captureRef,
        amount: { amountMinor: 500, currency: "USD" },
        idempotencyKey: "b".repeat(64),
      },
      ctl
    );
  },
});
