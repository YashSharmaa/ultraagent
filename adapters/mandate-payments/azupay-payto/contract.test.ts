import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { azupayPaytoDefinition } from "./definition";
import { fakeAzupay } from "./tests/wire";

const definition = azupayPaytoDefinition;
const wire = fakeAzupay();

describeAdapterContract("azupay-payto", {
  definition,
  env: { AZUPAY_CLIENT_ID: "SAMPLEBIZ", AZUPAY_API_KEY: "azupay-contract-key" },
  market: "au",
  expectedHost: "api-uat.azupay.com.au",
  respond: (request) =>
    wire.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  async exercise(port, ctl) {
    const payments = port;
    const started = await payments.startSetup(
      {
        setupId: "c0ffee".repeat(10) + "abcd",
        maxAmount: { amountMinor: 100_000, currency: "AUD" },
        expiresAt: "2027-06-01T00:00:00.000Z",
        description: "Contract",
        returnUrl: "https://agent.example/back",
      },
      ctl
    );
    wire.approve(started.url);
    const paid = await payments.charge(
      {
        token: {
          provider: "azupay-payto",
          tokenRef: started.setupRef,
          display: "PayTo agreement",
          kind: "emandate",
          instant: true,
        },
        amount: { amountMinor: 1000, currency: "AUD" },
        description: "contract",
        idempotencyKey: "a".repeat(64),
        destination: { kind: "platform" },
      },
      ctl
    );
    wire.settleAll();
    await payments.status(paid.providerPaymentId, ctl);
    await payments.refund(
      {
        providerPaymentId: paid.providerPaymentId,
        amount: { amountMinor: 500, currency: "AUD" },
        idempotencyKey: "b".repeat(64),
      },
      ctl
    );
  },
});
