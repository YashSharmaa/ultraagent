import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { adyenDefinition } from "./definition";
import { fakeAdyen } from "./tests/wire";

const definition = adyenDefinition;
const wire = fakeAdyen();

describeAdapterContract("adyen-mandates", {
  definition,
  env: {
    ADYEN_API_KEY: "adyen-contract-key",
    ADYEN_MERCHANT_ACCOUNT: "SampleMerchantECOM",
  },
  market: "us",
  expectedHost: "checkout-test.adyen.com",
  respond: (request) =>
    wire.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  async exercise(port, ctl) {
    const payments = port;
    await payments.startSetup(
      {
        setupId: "c0ffee".repeat(10) + "abcd",
        maxAmount: { amountMinor: 100_000, currency: "AUD" },
        expiresAt: "2027-06-01T00:00:00.000Z",
        description: "Contract",
        returnUrl: "https://agent.example/back",
      },
      ctl
    );
    const paid = await payments.charge(
      {
        token: {
          provider: "adyen",
          tokenRef: "SM1",
          customerRef: "agent-contract",
          display: "Visa ending 1111",
          kind: "card",
          instant: true,
        },
        amount: { amountMinor: 1000, currency: "USD" },
        description: "contract",
        idempotencyKey: "a".repeat(64),
        destination: { kind: "platform" },
      },
      ctl
    );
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
