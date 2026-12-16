import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeStripeSharedTokens } from "@tests/helpers/pay-fakes/stripe-shared-tokens";
import type { AdapterFor } from "@core/ports/catalog";
import type { AgentCommerceScheme } from "@core/ports/mandate-payments";
import { stripeSharedTokensDefinition } from "./definition";

const fake = new FakeStripeSharedTokens();

/**
 * A scheme is a seam of the mandate port, not its own interface (PM9), so the contract builds it as
 * the port's definition and the exercise calls it as the scheme it is.
 */
function asPortDefinition(): AdapterFor<"mandate-payments"> {
  const definition: unknown = stripeSharedTokensDefinition;
  // SAFETY: the contract reads the declaration, the env and the wire, and hands `create`'s value to
  // the exercise below, which calls it as the scheme it is, never as the port's own interface.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A scheme is a seam of the port (PM9), as `asDeclared` in tests/compose/adapter-definitions.test.ts reads one.
  return definition as AdapterFor<"mandate-payments">;
}

describeAdapterContract("stripe-shared-tokens", {
  definition: asPortDefinition(),
  env: { STRIPE_MANDATE_SECRET_KEY: `sk_test_${"x".repeat(15)}` },
  expectedHost: "api.stripe.com",
  respond: (request) =>
    fake.wire.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  async exercise(port, ctl) {
    // SAFETY: `port` is what `createStripeSharedTokens` made, an `AgentCommerceScheme`.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The definition above is a scheme's, read as the port's.
    const scheme = port as unknown as AgentCommerceScheme;
    const credential = await scheme.issue(
      {
        token: {
          provider: "stripe",
          tokenRef: "pm_card_visa",
          display: "test",
          kind: "card",
          instant: true,
        },
        limits: {
          currency: "USD",
          maxAmountMinor: 2_500,
          expiresAt: "2026-12-01T00:00:00Z",
          sellerId: "https://shop.example.test",
          maxUses: 1,
        },
        sellerRef: "profile_test_contract",
        idempotencyKey: "c".repeat(64),
      },
      ctl
    );
    await scheme.status(credential.credentialRef, ctl);
    await scheme.revoke(credential.credentialRef, ctl);
  },
});
