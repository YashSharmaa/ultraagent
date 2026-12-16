import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeStripeMandates } from "@tests/helpers/pay-fakes/stripe";
import { stripeMandatesDefinition } from "./definition";

const fake = new FakeStripeMandates();
const token = {
  provider: "stripe",
  tokenRef: "pm_card_visa",
  customerRef: "cus_test000001",
  display: "test",
  kind: "card",
  instant: true,
} as const;

describeAdapterContract("stripe-mandates", {
  definition: stripeMandatesDefinition,
  env: { STRIPE_MANDATE_SECRET_KEY: `sk_test_${"x".repeat(15)}` },
  expectedHost: "api.stripe.com",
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
    await payments.status(paid.providerPaymentId, ctl);
    await payments.refund(
      {
        providerPaymentId: paid.providerPaymentId,
        amount: { amountMinor: 500, currency: "USD" },
        idempotencyKey: "b".repeat(64),
      },
      ctl
    );
  },
});
