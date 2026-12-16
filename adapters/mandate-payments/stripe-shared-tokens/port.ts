/**
 * Stripe's shared payment tokens, issued as the agent (agent protocols, P6; decisions PM9, AGP9,
 * AGB-p6-p7-4). One token per payment: from the person's saved PaymentMethod, granted to one
 * seller's Stripe profile, with usage limits of a currency, a maximum amount and an expiry, so the
 * limits hold at Stripe whatever the seller does. The seller makes its own PaymentIntent with it;
 * we never charge, hold funds or see a card.
 *
 * The wire, as Stripe's agentic-commerce docs give it (read 2026-11-25):
 * `POST /v1/shared_payment/issued_tokens` with `payment_method`,
 * `seller_details[network_business_profile]`, `usage_limits[currency|max_amount|expires_at]` and
 * `return_url`; `GET /v1/shared_payment/issued_tokens/<id>`; and
 * `POST /v1/shared_payment/issued_tokens/<id>/revoke`. Each answer is a
 * `shared_payment.issued_token` whose `status` is `active`, `requires_action` or `deactivated`.
 * Preview API, so the `Stripe-Version` header names its preview version.
 *
 * Test mode only until the live switch is on: a live key is refused before any call, here and in
 * the composition before this adapter is built (`core/pay-mandates/test-keys.ts`).
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  AgentCommerceScheme,
  CredentialState,
} from "@core/ports/mandate-payments";

const testKey = /^(?:sk|rk)_test_[A-Za-z0-9]+$/u;
const liveKey = /^(?:sk|rk)_live_[A-Za-z0-9]+$/u;

/** Whether this key may be used with the live switch as it is. */
export function sharedTokensKeyUsable(key: string, live: boolean) {
  return testKey.test(key) || (live && liveKey.test(key));
}

const base = "https://api.stripe.com";
const callLimitMs = 15_000;
/** The preview version Stripe's docs name for shared payment tokens. */
export const sharedTokensApiVersion = "2026-09-30.preview";

const tokenSchema = z.looseObject({
  id: z.string().regex(/^spt_[A-Za-z0-9_]+$/u),
  object: z.literal("shared_payment.issued_token").optional(),
  status: z.enum(["active", "requires_action", "deactivated"]),
});

const errorSchema = z.looseObject({
  error: z.looseObject({
    code: z.string().optional(),
    type: z.string().optional(),
  }),
});

/** A seller's Stripe profile id, the one thing a token is granted to. */
const profilePattern = /^profile_[A-Za-z0-9_]+$/u;
const tokenRefPattern = /^spt_[A-Za-z0-9_]+$/u;

export function createStripeSharedTokens(
  deps: AdapterDeps
): AgentCommerceScheme {
  const key = deps.env.STRIPE_MANDATE_SECRET_KEY?.trim() ?? "";
  const live = deps.env.PAY_MANDATES_STRIPE_SHARED_TOKENS_LIVE === "on";

  async function call(
    method: "GET" | "POST",
    path: string,
    ctl: Ctl,
    options: {
      readonly form?: URLSearchParams;
      readonly idempotencyKey?: string;
    } = {}
  ): Promise<z.infer<typeof tokenSchema>> {
    if (!sharedTokensKeyUsable(key, live)) {
      throw new PortError(
        "payments.live_off",
        "Only a Stripe test-mode key may be used while the live switch is off."
      );
    }
    const headers = new Headers({
      accept: "application/json",
      authorization: `Bearer ${key}`,
      "stripe-version": sharedTokensApiVersion,
    });
    if (method === "POST") {
      headers.set("content-type", "application/x-www-form-urlencoded");
    }
    if (options.idempotencyKey) {
      headers.set("Idempotency-Key", options.idempotencyKey);
    }
    const response = await deps
      .fetch(`${base}${path}`, {
        method,
        headers,
        body: options.form?.toString(),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payments.unreachable", "Stripe did not answer.", {
          cause,
          retryable: true,
        });
      });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 401 || response.status === 403) {
      throw new PortError("payments.unauthorized", "Stripe refused the key.");
    }
    if (response.status === 429 || response.status >= 500) {
      throw new PortError(
        "payments.status",
        `Stripe answered ${String(response.status)}.`,
        { retryable: true }
      );
    }
    if (!response.ok) {
      const error = errorSchema.safeParse(body);
      throw new PortError(
        "payments.refused",
        `Stripe refused it: ${error.success ? (error.data.error.code ?? error.data.error.type ?? "unknown") : String(response.status)}.`
      );
    }
    const parsed = tokenSchema.safeParse(body);
    if (!parsed.success) {
      // A token we cannot read may still have been issued: a retry with the same key finds it.
      throw new PortError(
        "payments.unreadable",
        "Stripe's answer did not parse.",
        { retryable: true }
      );
    }
    return parsed.data;
  }

  const refOf = (credentialRef: string) => {
    if (!tokenRefPattern.test(credentialRef)) {
      throw new PortError(
        "payments.bad_reference",
        "That is not a shared payment token of ours."
      );
    }
    return encodeURIComponent(credentialRef);
  };

  return {
    scheme: "stripe-shared-tokens",

    async issue(input, ctl) {
      if (!profilePattern.test(input.sellerRef)) {
        throw new PortError(
          "payments.bad_reference",
          "The seller gave no Stripe profile, so no token can be granted to it."
        );
      }
      if (input.limits.maxUses !== 1) {
        throw new PortError(
          "payments.refused",
          "A shared payment token is issued for one payment only."
        );
      }
      const form = new URLSearchParams();
      form.set("payment_method", input.token.tokenRef);
      form.set("seller_details[network_business_profile]", input.sellerRef);
      form.set("usage_limits[currency]", input.limits.currency.toLowerCase());
      form.set("usage_limits[max_amount]", String(input.limits.maxAmountMinor));
      form.set(
        "usage_limits[expires_at]",
        String(Math.floor(Date.parse(input.limits.expiresAt) / 1000))
      );
      if (input.returnUrl !== undefined) {
        form.set("return_url", input.returnUrl);
      }
      const token = await call(
        "POST",
        "/v1/shared_payment/issued_tokens",
        ctl,
        {
          form,
          idempotencyKey: input.idempotencyKey,
        }
      );
      return {
        scheme: "stripe-shared-tokens",
        credentialRef: token.id,
        limits: input.limits,
        state: token.status,
      };
    },

    async status(credentialRef, ctl): Promise<CredentialState> {
      const token = await call(
        "GET",
        `/v1/shared_payment/issued_tokens/${refOf(credentialRef)}`,
        ctl
      );
      return token.status;
    },

    async revoke(credentialRef, ctl) {
      const token = await call(
        "POST",
        `/v1/shared_payment/issued_tokens/${refOf(credentialRef)}/revoke`,
        ctl,
        { idempotencyKey: `revoke:${credentialRef}` }
      );
      if (token.status !== "deactivated") {
        throw new PortError(
          "payments.status",
          "Stripe did not say the token was revoked.",
          { retryable: true }
        );
      }
    },
  };
}
