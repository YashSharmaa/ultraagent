import { describe, expect, it } from "vitest";
import type { AdapterDeps } from "@core/ports/common";
import type { CredentialLimits } from "@core/ports/mandate-payments";
import { FakeStripeSharedTokens } from "@tests/helpers/pay-fakes/stripe-shared-tokens";
import { stripeSharedTokensDefinition } from "../definition";
import { createStripeSharedTokens, sharedTokensApiVersion } from "../port";

const ctl = { market: "us", signal: new AbortController().signal };
const card = {
  provider: "stripe",
  tokenRef: "pm_card_visa",
  display: "Visa ending 4242",
  kind: "card",
  instant: true,
} as const;
const limits: CredentialLimits = {
  currency: "USD",
  maxAmountMinor: 4_200,
  expiresAt: "2026-11-25T12:00:00Z",
  sellerId: "https://shop.example.test",
  maxUses: 1,
};

function deps(
  fake: FakeStripeSharedTokens,
  key: string,
  live = false
): AdapterDeps {
  return {
    env: {
      STRIPE_MANDATE_SECRET_KEY: key,
      PAY_MANDATES_STRIPE_SHARED_TOKENS_LIVE: live ? "on" : undefined,
    },
    fetch: fake.wire.fetch,
    now: () => Date.parse("2026-11-25T10:00:00Z"),
    routeFor: () => {
      throw new Error("No model here.");
    },
  };
}

const testKey = `sk_test_${"x".repeat(15)}`;

describe("stripe shared payment tokens, issued as the agent", () => {
  it("puts the one payment's limits and the seller's profile on the wire, with the preview version", async () => {
    const fake = new FakeStripeSharedTokens();
    const scheme = createStripeSharedTokens(deps(fake, testKey));
    const credential = await scheme.issue(
      {
        token: card,
        limits,
        sellerRef: "profile_test_shop",
        idempotencyKey: "k".repeat(64),
        returnUrl: "https://app.example.test/pay/back",
      },
      ctl
    );
    expect(credential).toMatchObject({
      scheme: "stripe-shared-tokens",
      state: "active",
      limits,
    });
    expect(credential.credentialRef).toMatch(/^spt_/u);
    const [sent] = fake.wire.requests;
    expect(sent?.headers["stripe-version"]).toBe(sharedTokensApiVersion);
    expect(sent?.headers["idempotency-key"]).toBe("k".repeat(64));
    const form = Object.fromEntries(new URLSearchParams(sent?.body));
    expect(form).toEqual({
      payment_method: "pm_card_visa",
      "seller_details[network_business_profile]": "profile_test_shop",
      "usage_limits[currency]": "usd",
      "usage_limits[max_amount]": "4200",
      "usage_limits[expires_at]": String(
        Date.parse("2026-11-25T12:00:00Z") / 1000
      ),
      return_url: "https://app.example.test/pay/back",
    });
  });

  it("issues once for a retried key, never a second token", async () => {
    const fake = new FakeStripeSharedTokens();
    const scheme = createStripeSharedTokens(deps(fake, testKey));
    const input = {
      token: card,
      limits,
      sellerRef: "profile_test_shop",
      idempotencyKey: "r".repeat(64),
    };
    const first = await scheme.issue(input, ctl);
    const again = await scheme.issue(input, ctl);
    expect(again.credentialRef).toBe(first.credentialRef);
    expect(fake.issued).toBe(1);
  });

  it("says when the person must finish 3-D Secure, and when a revoked token is gone", async () => {
    const fake = new FakeStripeSharedTokens();
    fake.needsAction.add("pm_card_threeDSecure2Required");
    const scheme = createStripeSharedTokens(deps(fake, testKey));
    const credential = await scheme.issue(
      {
        token: { ...card, tokenRef: "pm_card_threeDSecure2Required" },
        limits,
        sellerRef: "profile_test_shop",
        idempotencyKey: "t".repeat(64),
      },
      ctl
    );
    expect(credential.state).toBe("requires_action");
    await scheme.revoke(credential.credentialRef, ctl);
    expect(await scheme.status(credential.credentialRef, ctl)).toBe(
      "deactivated"
    );
  });

  it("refuses a token for more than one payment, or for a seller with no profile", async () => {
    const fake = new FakeStripeSharedTokens();
    const scheme = createStripeSharedTokens(deps(fake, testKey));
    await expect(
      scheme.issue(
        {
          token: card,
          limits: { ...limits, maxUses: 2 },
          sellerRef: "profile_test_shop",
          idempotencyKey: "m".repeat(64),
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "payments.refused" });
    await expect(
      scheme.issue(
        {
          token: card,
          limits,
          sellerRef: "https://shop.example.test",
          idempotencyKey: "n".repeat(64),
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "payments.bad_reference" });
    expect(fake.wire.requests).toHaveLength(0);
  });

  it("refuses a live key before any call while its switch is off, and counts one as missing", async () => {
    const fake = new FakeStripeSharedTokens();
    const live = `sk_live_${"x".repeat(15)}`;
    const scheme = createStripeSharedTokens(deps(fake, live));
    await expect(
      scheme.issue(
        {
          token: card,
          limits,
          sellerRef: "profile_test_shop",
          idempotencyKey: "l".repeat(64),
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "payments.live_off" });
    expect(fake.wire.requests).toHaveLength(0);
    expect(
      stripeSharedTokensDefinition.availability({
        STRIPE_MANDATE_SECRET_KEY: live,
      })
    ).toMatchObject({
      available: false,
      missingEnv: ["STRIPE_MANDATE_SECRET_KEY"],
    });
    expect(
      stripeSharedTokensDefinition.availability({
        STRIPE_MANDATE_SECRET_KEY: live,
        PAY_MANDATES_STRIPE_SHARED_TOKENS_LIVE: "on",
      }).available
    ).toBe(true);
  });
});
