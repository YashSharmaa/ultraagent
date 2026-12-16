/**
 * Connecting Stripe with a restricted key (P4's `key` kind; wave 9, 9B; WS-34; decision MO13).
 * Stripe has no OAuth for reading an account's own payouts that an app like ours may use, so the
 * person makes a restricted key in their Stripe Dashboard (Developers, API keys, Create restricted
 * key) with Read on Payouts and Balance and nothing else, and types it on our own page. Only a
 * restricted key (`rk_`) is taken: a secret key (`sk_`) can move money and is refused before
 * anything is sent anywhere. The key is tried once, with one payout listed, before anything is
 * kept; a key Stripe refuses is kept nowhere. A key has no expiry here and only its owner can roll
 * or delete it in Stripe, so a disconnect deletes it here and tells them to delete it there too.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ConnectorPort } from "@core/ports/connector";
import { providerAbilities } from "@core/ports/connector";

const tryEndpoint = "https://api.stripe.com/v1/payouts?limit=1";
const callLimitMs = 8000;
/** A key with no expiry, held as running out in ten years, so nothing renews it. */
const tenYearsMs = 10 * 365 * 86_400_000;

const listSchema = z.looseObject({
  object: z.literal("list"),
  data: z.array(z.looseObject({ id: z.string() })),
});

const noOauth = () =>
  Promise.reject(
    new PortError(
      "connector.unsupported",
      "Stripe connects with a restricted key, not a sign-in."
    )
  );

export function createStripeKeyPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl: noOauth,
    exchange: noOauth,
    // A key Stripe refuses is one its owner rolled or deleted: only a new key helps.
    refresh: () =>
      Promise.reject(
        new PortError("connector.revoked", "A key is not renewed.")
      ),
    // Only its owner can roll or delete a key, in Stripe; it is deleted here by the caller.
    revoke: () => Promise.resolve(),
    async acceptKey({ key }, ctl) {
      const trimmed = key.trim();
      // A restricted key and nothing else: a secret or publishable key is never sent anywhere.
      if (!/^rk_(?:live|test)_[A-Za-z0-9]{16,200}$/u.test(trimmed)) {
        throw new PortError(
          "connector.unauthorized",
          "That is not a Stripe restricted key (rk_live_ or rk_test_)."
        );
      }
      const response = await deps
        .fetch(tryEndpoint, {
          headers: {
            accept: "application/json",
            authorization: `Bearer ${trimmed}`,
          },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "Stripe did not answer.",
            {
              cause,
              retryable: true,
            }
          );
        });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new PortError(
          "connector.unauthorized",
          "Stripe refused that key, or it cannot read payouts."
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortError(
          "connector.status",
          `Stripe answered ${String(response.status)}.`,
          { retryable: response.status === 429 || response.status >= 500 }
        );
      }
      const said = listSchema.safeParse(
        await response.json().catch(() => undefined)
      );
      if (!said.success) {
        throw new PortError(
          "connector.unreadable",
          "Stripe's answer did not parse."
        );
      }
      return {
        accessToken: trimmed,
        expiresAt: deps.now() + tenYearsMs,
        abilities: providerAbilities.stripe.toSorted(),
        accountShown: trimmed.startsWith("rk_test_")
          ? "a test-mode restricted key; I only read payouts with it"
          : "a restricted key; I only read payouts with it",
      };
    },
  };
}
