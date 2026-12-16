import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { phonepeDefinition } from "./definition";
import { fakePhonepe } from "./tests/wire";

const definition = phonepeDefinition;
const wire = fakePhonepe({ now: Date.parse("2026-11-14T10:00:00Z") });

describeAdapterContract("phonepe-mandates", {
  definition,
  env: {
    PHONEPE_CLIENT_ID: "SAMPLE_UAT",
    PHONEPE_CLIENT_SECRET: "phonepe-contract-secret",
    PHONEPE_CLIENT_VERSION: "1",
  },
  market: "in",
  expectedHost: "api-preprod.phonepe.com",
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
        maxAmount: { amountMinor: 100_000, currency: "INR" },
        expiresAt: "2027-06-01T00:00:00.000Z",
        description: "Contract",
        returnUrl: "https://agent.example/back",
      },
      ctl
    );
    wire.approve(started.url);
    await payments.finishSetup(started.setupRef, ctl);
    const paid = await payments.charge(
      {
        token: {
          provider: "phonepe",
          tokenRef: started.setupRef,
          display: "UPI AutoPay (PhonePe)",
          kind: "upi_autopay",
          instant: false,
        },
        amount: { amountMinor: 10000, currency: "INR" },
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
        amount: { amountMinor: 5000, currency: "INR" },
        idempotencyKey: "b".repeat(64),
      },
      ctl
    );
  },
});
