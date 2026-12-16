import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { cashfreeReservePayDefinition } from "./definition";
import { fakeCashfree } from "./tests/wire";

const built = cashfreeReservePayDefinition;
const definition = built;
const wire = fakeCashfree();

describeAdapterContract("cashfree-reserve-pay", {
  definition,
  env: {
    CASHFREE_CLIENT_ID: "TEST-contract-app",
    CASHFREE_CLIENT_SECRET: "cashfree-contract-secret",
  },
  market: "in",
  expectedHost: "sandbox.cashfree.com",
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
        payer: { phone: "9999999999" },
      },
      ctl
    );
    wire.approve(started.setupRef);
    const paid = await payments.charge(
      {
        token: {
          provider: "cashfree-reserve-pay",
          tokenRef: started.setupRef,
          display: "UPI Reserve Pay (Cashfree)",
          kind: "upi_autopay",
          instant: true,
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
