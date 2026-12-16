/**
 * A Shopify cart permalink: the store's own checkout, with the cart already in it, opened on the
 * person's phone, where they pay by whatever that store takes. Nothing is sent from here and
 * nothing is paid by us, so it is a hand back with the work done, in any market.
 */
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { PaymentsPort, Purchase } from "@core/ports/payments";

/** `/cart/{variant}:{quantity},...`, Shopify's documented cart link. */
function cartPermalink(purchase: Pick<Purchase, "merchant" | "checkout">) {
  const variants = purchase.checkout.cartVariants ?? [];
  const lines = variants
    .filter(({ id, quantity }) => /^\d{1,20}$/u.test(id) && quantity > 0)
    .map(({ id, quantity }) => `${id}:${String(Math.trunc(quantity))}`);
  if (lines.length === 0 || lines.length !== variants.length) return undefined;
  const origin = new URL(purchase.merchant.origin);
  if (origin.protocol !== "https:") return undefined;
  return new URL(`/cart/${lines.join(",")}`, origin.origin).href;
}

/** Nothing follows a hand back: they pay on their own device, and say so themselves. */
function notHere(): Promise<never> {
  return Promise.reject(
    new PortError(
      "payments.on_their_device",
      "They pay on their own device; there is nothing to follow."
    )
  );
}

export function createShopifyCartPort(): PaymentsPort {
  return {
    accepts: (purchase) => cartPermalink(purchase) !== undefined,
    start(purchase) {
      const url = cartPermalink(purchase);
      if (!url)
        return Promise.reject(
          new PortUnsupportedError("shopify-cart", "this cart")
        );
      return Promise.resolve({ kind: "pay_on_device", url, what: "cart" });
    },
    status: notHere,
    finish: notHere,
    cancel: () => Promise.resolve(),
  };
}
