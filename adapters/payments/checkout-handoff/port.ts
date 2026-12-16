/**
 * The store's own checkout page, reached in a browser, handed to the person to finish on their
 * own phone, by card, UPI, cash on delivery or whatever the store offers. Nothing is paid by us,
 * and nothing is known to be paid until they say so or the store's confirmation shows it.
 */
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { PaymentsPort, Purchase } from "@core/ports/payments";

/** Only the store's own page, over HTTPS, on the store's own origin. */
function checkoutLink(purchase: Pick<Purchase, "merchant" | "checkout">) {
  const raw = purchase.checkout.checkoutUrl;
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    const store = new URL(purchase.merchant.origin);
    const sameSite =
      url.hostname === store.hostname ||
      url.hostname.endsWith(`.${store.hostname}`);
    return url.protocol === "https:" && sameSite ? url.href : undefined;
  } catch {
    return undefined;
  }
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

export function createCheckoutHandoffPort(): PaymentsPort {
  return {
    accepts: (purchase) => checkoutLink(purchase) !== undefined,
    start(purchase) {
      const url = checkoutLink(purchase);
      if (!url)
        return Promise.reject(
          new PortUnsupportedError("checkout-handoff", "this checkout")
        );
      return Promise.resolve({ kind: "pay_on_device", url, what: "checkout" });
    },
    status: notHere,
    finish: notHere,
    cancel: () => Promise.resolve(),
  };
}
