import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { squareDefinition } from "./definition";
import { fakeSquare } from "./tests/wire";

const definition = squareDefinition;
const wire = fakeSquare();

describeAdapterContract("square-mandates", {
  definition,
  env: { SQUARE_ACCESS_TOKEN: "square-sandbox-contract-token" },
  market: "us",
  expectedHost: "connect.squareupsandbox.com",
  respond: (request) =>
    wire.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  async exercise(port, ctl) {
    const payments = port;
    const paid = await payments.charge(
      {
        token: {
          provider: "square",
          tokenRef: "ccof:contract",
          customerRef: "CUST1",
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
