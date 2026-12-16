import type { VendorStringAllowance } from "./vendor-strings.ts";

const hostedCheckoutFrames =
  "Payment iframe origins for autofill. The browser adapter workstream moves them behind BrowserPort.";

/** What agent/ and db/ still name today. Entries that stop matching fail the check. */
export const vendorStringAllowlist: readonly VendorStringAllowance[] = [
  "https://assets.braintreegateway.com",
  "https://checkout.pci.shopifyinc.com",
  "https://checkout.shopifycs.com",
  "https://checkout.shopify.com",
  "https://www.paypal.com",
  "https://www.sandbox.paypal.com",
  "https://js.stripe.com",
  "https://hooks.stripe.com",
].map((match) => ({
  file: "agent/subagents/browser-agent/lib/autofill/native.ts",
  match,
  reason: hostedCheckoutFrames,
}));
