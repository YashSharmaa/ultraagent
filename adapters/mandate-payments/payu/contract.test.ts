import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakePayu } from "@tests/helpers/pay-fakes/india";
import { payuMandatesDefinition } from "./definition";

const fake = new FakePayu("contractKey", "contractSalt");
const token = {
  provider: "payu",
  tokenRef: "4030000001",
  display: "test",
  kind: "upi_autopay",
  instant: false,
} as const;

describeAdapterContract("payu-mandates", {
  definition: payuMandatesDefinition,
  env: { PAYU_MERCHANT_KEY: "contractKey", PAYU_MERCHANT_SALT: "contractSalt" },
  expectedHost: "test.payu.in",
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
