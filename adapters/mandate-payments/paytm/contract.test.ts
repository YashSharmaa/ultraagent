import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { paytmDefinition } from "./definition";
import { fakePaytm, merchantKey } from "./tests/wire";

const definition = paytmDefinition;
const wire = fakePaytm();

describeAdapterContract("paytm-mandates", {
  definition,
  env: { PAYTM_MID: "SampleStagingMid01", PAYTM_MERCHANT_KEY: merchantKey },
  market: "in",
  expectedHost: "securestage.paytmpayments.com",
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
    wire.approve(started.setupRef);
    const subscription = started.setupRef.split("|")[0] ?? "";
    const paid = await payments.charge(
      {
        token: {
          provider: "paytm",
          tokenRef: subscription,
          display: "UPI AutoPay (Paytm)",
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
